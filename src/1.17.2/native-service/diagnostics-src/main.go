// B30 read-only voice diagnostics. Single stdio frame; no networking, no
// caller-controlled path, no raw log lines or arbitrary text fields returned.
package main

import (
	"bufio"
	"bytes"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

const hostName = "com.b30.voice_diagnostics"
const origin = "chrome-extension://ppmnbomjpgoibpklpndgpbjjcedpdcfe/"
const service = "B30VoiceDiagnostics"
const maxFile = int64(2 * 1024 * 1024)
const maxRows = 320
const maxPayload = 900 * 1024

type query struct {
	Action   string `json:"action"`
	Protocol int    `json:"protocol"`
	From     int64  `json:"fromMs"`
	To       int64  `json:"toMs"`
}
type event struct {
	At      int64  `json:"atMs"`
	Stage   string `json:"stage"`
	Zone    string `json:"zone,omitempty"`
	ID      string `json:"requestId,omitempty"`
	Elapsed int    `json:"elapsedMs,omitempty"`
	Bytes   int    `json:"bytes,omitempty"`
	HTTP    int    `json:"httpStatus,omitempty"`
	Code    string `json:"errorCode,omitempty"`
}
type journal struct {
	Source       string  `json:"source"`
	Status       string  `json:"status"`
	Truncated    bool    `json:"truncated"`
	Events       []event `json:"events"`
	Omitted      int     `json:"omittedByLimit,omitempty"`
	Unclassified int     `json:"unclassifiedLines,omitempty"`
}
type bundle struct {
	OK        bool      `json:"ok"`
	Service   string    `json:"service"`
	Protocol  int       `json:"protocol"`
	From      int64     `json:"fromMs"`
	To        int64     `json:"toMs"`
	Files     []journal `json:"files"`
	Collected int64     `json:"collectedAtMs"`
	TimeBasis string    `json:"timeBasis"`
}
type failure struct {
	OK    bool   `json:"ok"`
	Error string `json:"error"`
}

var idRE = regexp.MustCompile(`(?i)\brequest=([a-f0-9]{32})\b`)
var zoneRE = regexp.MustCompile(`\bzone=([AB])\b`)
var bytesRE = regexp.MustCompile(`\bbytes=(\d{1,7})\b`)
var timeRE = regexp.MustCompile(`\belapsedMs=(\d{1,8})\b`)
var oldStats = regexp.MustCompile(`\bin (\d{1,8})ms \((\d{1,7}) bytes\)`)
var httpRE = regexp.MustCompile(`(?i)\bHTTP[\s=]*(\d{3})\b`)

func group(re *regexp.Regexp, s string) string {
	m := re.FindStringSubmatch(s)
	if len(m) == 2 {
		return m[1]
	}
	return ""
}
func integer(s string) int { i, _ := strconv.Atoi(s); return i }
func classify(msg, zone string) (event, bool) {
	e := event{Zone: zone}
	// Only allow defined stages/codes; never copy free-form exception messages,
	// output filenames, URLs, upstream headers or speech text.
	m := strings.ToLower(msg)
	switch {
	case strings.HasPrefix(m, "complete request=") || strings.HasPrefix(m, "generated request="):
		e.Stage = "complete"
	case strings.Contains(m, "retry") && (strings.Contains(m, "403") || strings.Contains(m, "clock")):
		e.Stage = "upstream-clock-retry"
	case strings.Contains(m, "stage=handshake"):
		e.Stage = "upstream-handshake-ok"
	case strings.HasPrefix(m, "started ") || strings.HasPrefix(m, "started on "):
		e.Stage = "worker-start"
	default:
		switch {
		case strings.Contains(m, "[connect-websocket-clock-retry]"):
			e.Stage = "upstream-connect-retry-error"
		case strings.Contains(m, "[connect-websocket]"):
			e.Stage = "upstream-connect-error"
		case strings.Contains(m, "[send-speech-config]"):
			e.Stage = "upstream-config-error"
		case strings.Contains(m, "[send-ssml]"):
			e.Stage = "upstream-send-error"
		case strings.Contains(m, "[receive-audio]"):
			e.Stage = "receive-audio-error"
		case strings.Contains(m, "[return-audio]"):
			e.Stage = "bridge-return-error"
		case strings.Contains(m, "[native-busy]"):
			e.Stage = "native-busy"
		case strings.Contains(m, "[bridge-health]"):
			e.Stage = "local-health-error"
		case strings.Contains(m, "[bridge-capability]"):
			e.Stage = "local-capability-error"
		case strings.Contains(m, "[bridge-request]"):
			e.Stage = "local-request-error"
		case strings.Contains(m, "[native-timeout]"):
			e.Stage = "native-deadline"
		case strings.Contains(m, "[upstream]"):
			e.Stage = "upstream-error"
		case strings.Contains(m, "[read-request]"):
			e.Stage = "bridge-read-error"
		case strings.Contains(m, "[validate"):
			e.Stage = "validation-error"
		case strings.HasPrefix(m, "request failed:"):
			e.Stage = "request-error"
		case strings.HasPrefix(m, "fatal"):
			e.Stage = "fatal"
		default:
			return e, false
		}
		codes := []struct{ needle, code string }{
			{"nameresolutionfailure", "dns"}, {"securechannelfailure", "tls"}, {"trustfailure", "certificate"},
			{"requestcanceled", "cancelled"}, {"taskcanceledexception", "cancelled"}, {"operationcanceledexception", "cancelled"},
			{"timeout", "timeout"}, {"timed out", "timeout"}, {"deadline", "deadline"}, {"connectfailure", "connect"},
			{"connectionclosed", "closed"}, {"without turn.end", "incomplete-turn"}, {"no usable audio", "empty-audio"},
			{"incomplete audio", "incomplete-audio"}, {"too large", "size-limit"}, {"protocolerror", "protocol"},
			{"service busy", "busy"}, {"receivefailure", "receive"}, {"sendfailure", "send"},
			{"websocketexception", "websocket"}, {"socketexception", "socket"}, {"ioexception", "io"},
		}
		for _, p := range codes {
			if strings.Contains(m, p.needle) {
				e.Code = p.code
				break
			}
		}
	}
	if z := group(zoneRE, msg); z != "" {
		e.Zone = z
	}
	// Only the confirmed "complete/generated request=..." format carries
	// a local request ID. Exception tails may contain URLs or unrelated tokens.
	if e.Stage == "complete" {
		e.ID = strings.ToLower(group(idRE, msg))
		e.Bytes = integer(group(bytesRE, msg))
		e.Elapsed = integer(group(timeRE, msg))
		if a := oldStats.FindStringSubmatch(msg); len(a) == 3 {
			e.Elapsed = integer(a[1])
			e.Bytes = integer(a[2])
		}
	}
	if h := integer(group(httpRE, msg)); h >= 100 && h <= 599 {
		e.HTTP = h
	}
	return e, true
}

// Reject symlinks/reparse points, including parent directories. Only paths
// built from an internal manifest of fixed filenames are passed to this.
func safePath(path string) error {
	for p := path; ; p = filepath.Dir(p) {
		fi, err := os.Lstat(p)
		if err != nil {
			return err
		}
		if fi.Mode()&os.ModeSymlink != 0 || reparse(fi) {
			return errors.New("redirected")
		}
		if filepath.Dir(p) == p {
			break
		}
	}
	return nil
}
func readJournal(root, version, name string, from, to int64, loc *time.Location) journal {
	j := journal{Source: version + "/" + name, Status: "ok", Events: []event{}}
	file := filepath.Join(root, "B30VoiceServiceAB", version, "logs", name)
	if err := safePath(file); err != nil {
		if os.IsNotExist(err) {
			j.Status = "missing"
		} else {
			j.Status = "unavailable"
		}
		return j
	}
	f, err := os.Open(file)
	if err != nil {
		j.Status = "unavailable"
		return j
	}
	defer f.Close()
	fi, err := f.Stat()
	if err != nil || !fi.Mode().IsRegular() {
		j.Status = "unavailable"
		return j
	}
	off := fi.Size() - maxFile
	if off < 0 {
		off = 0
	}
	r := bufio.NewReaderSize(io.NewSectionReader(f, off, fi.Size()-off), 16384)
	// Fixed-size input slice and bounded rows, retaining newest entries by log order.
	if off > 0 {
		j.Truncated = true
		for {
			_, err = r.ReadSlice('\n')
			if err != bufio.ErrBufferFull {
				break
			}
		}
	}
	z := ""
	if strings.HasPrefix(name, "bridge-A") {
		z = "A"
	}
	if strings.HasPrefix(name, "bridge-B") {
		z = "B"
	}
	type indexed struct {
		i   int
		row event
	}
	var latest [maxRows]indexed
	var failures [maxRows / 2]indexed
	total, failed := 0, 0
	longLine := false
	for {
		raw, e := r.ReadSlice('\n')
		if e == bufio.ErrBufferFull {
			longLine = true
			j.Truncated = true
			continue
		}
		if !longLine && len(raw) > 20 {
			s := strings.TrimPrefix(string(raw), "\ufeff")
			if len(s) > 20 && s[19] == ' ' {
				ts, err := time.ParseInLocation("2006-01-02 15:04:05", s[:19], loc)
				if err == nil {
					ms := ts.UnixMilli()
					if ms+999 >= from && ms <= to {
						row, ok := classify(strings.TrimSpace(s[20:]), z)
						if ok {
							row.At = ms
							v := indexed{total, row}
							latest[total%len(latest)] = v
							// Do not let a long tail of healthy handshakes erase every error
							// from a day export. Give failures an independent bounded ring.
							if row.Stage != "complete" && row.Stage != "upstream-handshake-ok" && row.Stage != "worker-start" {
								failures[failed%len(failures)] = v
								failed++
							}
							total++
						} else {
							j.Unclassified++
						}
					}
				}
			}
		}
		longLine = false
		if e != nil {
			if e != io.EOF {
				j.Status = "partial"
				j.Truncated = true
			}
			break
		}
	}
	sel := map[int]event{}
	for i := failed - 1; i >= 0 && i >= failed-len(failures); i-- {
		v := failures[i%len(failures)]
		sel[v.i] = v.row
	}
	for i := total - 1; i >= 0 && i >= total-len(latest) && len(sel) < maxRows; i-- {
		v := latest[i%len(latest)]
		sel[v.i] = v.row
	}
	ks := make([]int, 0, len(sel))
	for k := range sel {
		ks = append(ks, k)
	}
	sort.Ints(ks)
	for _, k := range ks {
		j.Events = append(j.Events, sel[k])
	}
	if total > len(sel) {
		j.Omitted = total - len(sel)
		j.Truncated = true
	}
	return j
}
func collect(q query, root string, loc *time.Location) (bundle, error) {
	if q.Action != "collectVoiceDiagnostics" || q.Protocol != 1 || q.From <= 0 || q.To < q.From || q.To > 4102444800000 || q.To-q.From > 32*86400000 {
		return bundle{}, errors.New("invalid-request-range")
	}
	if root == "" || !filepath.IsAbs(root) {
		return bundle{}, errors.New("no-local-data-root")
	}
	b := bundle{OK: true, Service: service, Protocol: 1, From: q.From, To: q.To, Collected: time.Now().UnixMilli(), TimeBasis: "local-system-time; second precision; missing IDs are not exact matches", Files: []journal{}}
	for _, version := range []string{"1.7.9", "1.7.7"} {
		for _, name := range []string{"native-host.log", "native-host.log.old", "bridge-A.log", "bridge-A.log.old", "bridge-B.log", "bridge-B.log.old"} {
			b.Files = append(b.Files, readJournal(root, version, name, q.From, q.To, loc))
		}
	}
	return b, nil
}
func framed(in io.Reader, out io.Writer, root string) error {
	var n uint32
	if err := binary.Read(in, binary.LittleEndian, &n); err != nil {
		return err
	}
	if n == 0 || n > 2048 {
		return errors.New("invalid-frame")
	}
	raw := make([]byte, n)
	if _, err := io.ReadFull(in, raw); err != nil {
		return err
	}
	var q query
	d := json.NewDecoder(bytes.NewReader(raw))
	d.DisallowUnknownFields()
	var answer interface{} = failure{false, "invalid-request"}
	if err := d.Decode(&q); err == nil && d.Decode(new(interface{})) == io.EOF {
		b, e := collect(q, root, time.Local)
		if e != nil {
			answer = failure{false, e.Error()}
		} else {
			answer = b
		}
	}
	result, err := json.Marshal(answer)
	if err != nil {
		return err
	}
	if len(result) > maxPayload {
		return errors.New("response-limit")
	}
	if err = binary.Write(out, binary.LittleEndian, uint32(len(result))); err != nil {
		return err
	}
	_, err = out.Write(result)
	return err
}
func main() {
	if len(os.Args) == 2 && os.Args[1] == "--install" {
		if err := install(); err != nil {
			fmt.Fprintln(os.Stderr, "Install failed:", err)
			os.Exit(1)
		}
		return
	}
	// Chrome sends its invoking extension origin as the first argument.
	if len(os.Args) < 2 || os.Args[1] != origin {
		os.Exit(2)
	}
	if err := framed(os.Stdin, os.Stdout, os.Getenv("LOCALAPPDATA")); err != nil {
		os.Exit(1)
	}
}
