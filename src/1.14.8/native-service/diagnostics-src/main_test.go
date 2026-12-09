package main

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func base(t *testing.T) string {
	d := t.TempDir()
	s, e := filepath.EvalSymlinks(d)
	if e != nil {
		t.Fatal(e)
	}
	return s
}
func journalPath(root, name string) string {
	return filepath.Join(root, "B30VoiceServiceAB", "1.7.9", "logs", name)
}
func put(t *testing.T, p, data string) {
	if e := os.MkdirAll(filepath.Dir(p), 0755); e != nil {
		t.Fatal(e)
	}
	if e := os.WriteFile(p, []byte(data), 0600); e != nil {
		t.Fatal(e)
	}
}
func TestClassification(t *testing.T) {
	for _, tc := range []struct{ in, stage, code string }{
		{"complete request=1234567890abcdef1234567890abcdef zone=B bytes=54321 elapsedMs=765", "complete", ""},
		{"[upstream] InvalidDataException [connect-websocket] WebException NameResolutionFailure", "upstream-connect-error", "dns"},
		{"[upstream] InvalidDataException [receive-audio] TaskCanceledException", "receive-audio-error", "cancelled"},
		{"[return-audio] IOException", "bridge-return-error", "io"},
		{"request failed: InvalidOperationException: [bridge-health] ConnectFailure", "local-health-error", "connect"},
		{"HTTP403; retry once with response Date offset; system clock unchanged", "upstream-clock-retry", ""},
		{"request failed: [upstream] [send-ssml] WebSocketException", "upstream-send-error", "websocket"},
		{"stage=handshake zone=B HTTP=101", "upstream-handshake-ok", ""},
	} {
		r, ok := classify(tc.in, "B")
		if !ok || r.Stage != tc.stage || r.Code != tc.code {
			t.Fatalf("%s => %+v", tc.in, r)
		}
	}
}
func TestRangeRedactionFilesAndBounds(t *testing.T) {
	root := base(t)
	id := "0123456789abcdef0123456789abcdef"
	note := " 欲泄漏的车牌 与 URL https://resolver.invalid/path?token=SECRET token=SECRET"
	put(t, journalPath(root, "bridge-B.log"), "2026-11-20 01:39:09 complete request="+id+" bytes=9\n"+
		"2026-11-20 01:40:38 [upstream] InvalidDataException [connect-websocket] WebException ProtocolError HTTP 403"+note+"\n"+
		"2026-11-20 01:40:42 complete request="+id+" zone=B bytes=4088 elapsedMs=376\n"+
		"2026-11-20 01:40:43 "+note+"\n")
	put(t, journalPath(root, "bridge-A.log.old"), strings.Repeat("2026-11-20 01:40:40 stage=handshake zone=A HTTP=101\n", maxRows+3))
	a := time.Date(2026, 11, 20, 1, 40, 35, 100000000, time.UTC).UnixMilli()
	b, e := collect(query{"collectVoiceDiagnostics", 1, a, a + 9000}, root, time.UTC)
	if e != nil || len(b.Files) != 12 {
		t.Fatal(e)
	}
	raw, _ := json.Marshal(b)
	if strings.Contains(string(raw), "SECRET") || strings.Contains(string(raw), "resolver") || strings.Contains(string(raw), "车牌") {
		t.Fatalf("raw content escaped filtering")
	}
	for _, j := range b.Files {
		switch j.Source {
		case "1.7.9/bridge-B.log":
			if len(j.Events) != 2 || j.Events[0].HTTP != 403 || j.Events[0].ID != "" || j.Events[1].Bytes != 4088 || j.Events[1].Elapsed != 376 || j.Events[1].ID != id || j.Unclassified != 1 {
				t.Fatalf("%+v", j)
			}
		case "1.7.9/bridge-A.log.old":
			if len(j.Events) != maxRows || j.Omitted != 3 || !j.Truncated {
				t.Fatalf("%+v", j)
			}
		default:
			if j.Status != "missing" {
				t.Fatal(j.Source, j.Status)
			}
		}
	}
}
func TestRingOrderAndSeek(t *testing.T) {
	root := base(t)
	var b strings.Builder
	b.WriteString(strings.Repeat("x", int(maxFile)+15))
	b.WriteByte('\n')
	for i := 1; i <= maxRows+7; i++ {
		fmt.Fprintf(&b, "2026-11-20 00:00:00 complete request=00000000000000000000000000000000 elapsedMs=%d\n", i)
	}
	put(t, journalPath(root, "native-host.log"), b.String())
	j := readJournal(root, "1.7.9", "native-host.log", 1, 4102444700000, time.UTC)
	if !j.Truncated || len(j.Events) != maxRows || j.Events[0].Elapsed != 8 || j.Events[maxRows-1].Elapsed != maxRows+7 {
		t.Fatalf("unexpected file bound or ring")
	}
}
func TestRejectRedirection(t *testing.T) {
	root := base(t)
	p := journalPath(root, "bridge-A.log")
	os.MkdirAll(filepath.Dir(p), 0755)
	target := filepath.Join(root, "external")
	put(t, target, "2026-01-01 00:00:00 complete request=1234567890abcdef1234567890abcdef\n")
	if err := os.Symlink(target, p); err != nil {
		t.Skip(err)
	}
	j := readJournal(root, "1.7.9", "bridge-A.log", 1, 4102444700000, time.UTC)
	if j.Status != "unavailable" || len(j.Events) != 0 {
		t.Fatal(j)
	}
}
func TestFrames(t *testing.T) {
	root := base(t)
	for _, v := range []struct {
		json string
		ok   bool
	}{
		{`{"protocol":1,"action":"collectVoiceDiagnostics","fromMs":1,"toMs":2}`, true},
		{`{"protocol":1,"action":"collectVoiceDiagnostics","fromMs":1,"toMs":2,"path":"../leak"}`, false},
		{`{"protocol":1,"action":"collectVoiceDiagnostics","fromMs":1,"toMs":99999999999}`, false},
		{`{} {}`, false}, {`{"protocol":1,"action":"tts","fromMs":1,"toMs":2}`, false},
	} {
		var in, out bytes.Buffer
		binary.Write(&in, binary.LittleEndian, uint32(len(v.json)))
		in.WriteString(v.json)
		if e := framed(&in, &out, root); e != nil || int(binary.LittleEndian.Uint32(out.Bytes()[:4])) != out.Len()-4 {
			t.Fatal(e)
		}
		var res struct{ OK bool }
		if e := json.Unmarshal(out.Bytes()[4:], &res); e != nil || res.OK != v.ok {
			t.Fatal(v.json, e)
		}
	}
	var in, out bytes.Buffer
	binary.Write(&in, binary.LittleEndian, uint32(2049))
	if framed(&in, &out, root) == nil {
		t.Fatal("oversize accepted")
	}
}
func TestOldFailuresNotOverwrittenBySuccess(t *testing.T) {
	root := base(t)
	s := "2026-11-20 00:00:00 [upstream] InvalidDataException [connect-websocket] WebException ProtocolError HTTP 403 request=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n" + strings.Repeat("2026-11-20 00:00:01 stage=handshake zone=B HTTP=101\n", maxRows+24)
	put(t, journalPath(root, "bridge-B.log"), s)
	j := readJournal(root, "1.7.9", "bridge-B.log", 1, 4102444700000, time.UTC)
	if len(j.Events) != maxRows || j.Omitted != 25 || j.Events[0].Stage != "upstream-connect-error" || j.Events[0].ID != "" {
		t.Fatalf("did not isolate or preserve error")
	}
}
