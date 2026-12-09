package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"
	"unsafe"
)

func reparse(fi os.FileInfo) bool {
	v, ok := fi.Sys().(*syscall.Win32FileAttributeData)
	return ok && v.FileAttributes&syscall.FILE_ATTRIBUTE_REPARSE_POINT != 0
}

const keyPath = `Software\Google\Chrome\NativeMessagingHosts\` + hostName

func regExisting(view uint32) (string, bool, error) {
	sub, err := syscall.UTF16PtrFromString(keyPath)
	if err != nil {
		return "", false, err
	}
	var k syscall.Handle
	if err = syscall.RegOpenKeyEx(syscall.HKEY_CURRENT_USER, sub, 0, syscall.KEY_QUERY_VALUE|view, &k); err != nil {
		if err == syscall.ERROR_FILE_NOT_FOUND {
			return "", false, nil
		}
		return "", false, err
	}
	defer syscall.RegCloseKey(k)
	var kind, n uint32
	if err = syscall.RegQueryValueEx(k, nil, nil, &kind, nil, &n); err != nil {
		if err == syscall.ERROR_FILE_NOT_FOUND {
			return "", false, nil
		}
		return "", false, err
	}
	if kind != syscall.REG_SZ || n < 2 || n > 65536 || n%2 != 0 {
		return "", false, errors.New("existing registration is not a standard path; not changed")
	}
	raw := make([]uint16, n/2)
	if err = syscall.RegQueryValueEx(k, nil, nil, &kind, (*byte)(unsafe.Pointer(&raw[0])), &n); err != nil {
		return "", false, err
	}
	return syscall.UTF16ToString(raw), true, nil
}
func install() error {
	root := os.Getenv("LOCALAPPDATA")
	if !filepath.IsAbs(root) {
		return errors.New("LOCALAPPDATA is unavailable")
	}
	dir := filepath.Join(root, "B30VoiceDiagnostics", "1.0.0")
	manifest := filepath.Join(dir, hostName+".json")
	exe := filepath.Join(dir, "B30VoiceDiagnostics.exe")
	if e := safePath(root); e != nil {
		return e
	}
	// Only the diagnostic host's registration is inspected. Never touch the voice
	// service, other host registrations, Run keys, ports or cached audio.
	for _, view := range []uint32{0x200, 0x100} {
		v, ok, e := regExisting(view)
		if e != nil {
			return e
		}
		if ok && !strings.EqualFold(v, manifest) {
			return errors.New("another diagnostic host owns this name; not changed")
		}
	}
	for _, part := range []string{filepath.Dir(dir), dir} {
		if e := os.Mkdir(part, 0700); e != nil && !os.IsExist(e) {
			return e
		}
		if e := safePath(part); e != nil {
			return e
		}
	}
	current, e := os.Executable()
	if e != nil {
		return e
	}
	bin, e := os.ReadFile(current)
	if e != nil {
		return e
	}
	def := struct {
		Name        string   `json:"name"`
		Description string   `json:"description"`
		Path        string   `json:"path"`
		Type        string   `json:"type"`
		Allowed     []string `json:"allowed_origins"`
	}{hostName, "B30 read-only voice diagnostics", exe, "stdio", []string{origin}}
	raw, e := json.Marshal(def)
	if e != nil {
		return e
	}
	for _, item := range []struct {
		path string
		data []byte
	}{{exe, bin}, {manifest, raw}} {
		if fi, e := os.Lstat(item.path); e == nil {
			if !fi.Mode().IsRegular() || reparse(fi) || fi.Mode()&os.ModeSymlink != 0 || fi.Size() != int64(len(item.data)) {
				return errors.New("existing diagnostics files differ; not replaced")
			}
			old, e := os.ReadFile(item.path)
			if e != nil {
				return e
			}
			if sha256.Sum256(old) != sha256.Sum256(item.data) {
				return errors.New("existing diagnostics files differ; not replaced")
			}
			continue
		} else if !os.IsNotExist(e) {
			return e
		}
		tmp, e := os.CreateTemp(dir, "install-")
		if e != nil {
			return e
		}
		defer os.Remove(tmp.Name())
		_, e = tmp.Write(item.data)
		if cerr := tmp.Close(); e == nil {
			e = cerr
		}
		if e != nil {
			return e
		}
		if e = os.Rename(tmp.Name(), item.path); e != nil {
			return e
		}
	}
	// Verify the installed executable using real length-prefixed stdin/stdout,
	// without contacting any synthesis service. Missing log files are valid.
	now := time.Now().UnixMilli()
	q, _ := json.Marshal(query{"collectVoiceDiagnostics", 1, now - 1500, now})
	var wire bytes.Buffer
	binary.Write(&wire, binary.LittleEndian, uint32(len(q)))
	wire.Write(q)
	child := exec.Command(exe, origin)
	child.Stdin = &wire
	out, e := child.Output()
	if e != nil {
		return fmt.Errorf("local self-test: %w", e)
	}
	if len(out) < 5 || int(binary.LittleEndian.Uint32(out[:4])) != len(out)-4 {
		return errors.New("invalid diagnostic self-test frame")
	}
	var res bundle
	if json.Unmarshal(out[4:], &res) != nil || !res.OK || res.Service != service || len(res.Files) != 12 {
		return errors.New("diagnostic self-test failed")
	}
	existing, ok, e := regExisting(0x200)
	if e != nil {
		return e
	}
	if !ok || !strings.EqualFold(existing, manifest) {
		reg := filepath.Join(os.Getenv("SystemRoot"), "System32", "reg.exe")
		if !filepath.IsAbs(reg) {
			return errors.New("Windows registry utility not located")
		}
		if out, e = exec.Command(reg, "add", `HKCU\`+keyPath, "/ve", "/t", "REG_SZ", "/d", manifest, "/f", "/reg:32").CombinedOutput(); e != nil {
			return fmt.Errorf("could not register diagnosis helper: %v", e)
		}
	}
	existing, ok, e = regExisting(0x200)
	if e != nil || !ok || !strings.EqualFold(existing, manifest) {
		return errors.New("registration readback failed")
	}
	fmt.Println("PASS: read-only diagnostic helper installed and locally tested. No voice service was changed.")
	return nil
}
