package main

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"io"
	"mime/multipart"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

func TestSessionCookieAndOriginChecks(t *testing.T) {
	// Cookie issued on HTTP and HTTPS
	req := httptest.NewRequest(http.MethodGet, "http://desktop.example.com/", nil)
	rec := httptest.NewRecorder()
	sid := ensureSessionCookie(rec, req)
	if !isValidSessionID(sid) {
		t.Fatalf("expected valid session ID, got %q", sid)
	}
	cookies := rec.Result().Cookies()
	if len(cookies) != 1 || cookies[0].Name != sessionCookieName || !cookies[0].HttpOnly || cookies[0].SameSite != http.SameSiteLaxMode || cookies[0].Secure {
		t.Fatalf("unexpected HTTP cookie attributes: %+v", cookies)
	}

	// HTTPS sets Secure flag
	reqHTTPS := httptest.NewRequest(http.MethodGet, "https://desktop.example.com/", nil)
	reqHTTPS.Header.Set("X-Forwarded-Proto", "https")
	recHTTPS := httptest.NewRecorder()
	ensureSessionCookie(recHTTPS, reqHTTPS)
	if c := recHTTPS.Result().Cookies(); len(c) != 1 || !c[0].Secure {
		t.Fatalf("expected Secure cookie on HTTPS, got %+v", c)
	}

	// Same-origin allowed, cross-origin rejected
	sameReq := httptest.NewRequest(http.MethodGet, "https://desktop.example.com/ws", nil)
	sameReq.Host = "desktop.example.com"
	sameReq.Header.Set("Origin", "https://desktop.example.com")
	if !checkOrigin(sameReq) {
		t.Fatal("expected same-origin WS request to be allowed")
	}

	evilReq := httptest.NewRequest(http.MethodGet, "https://desktop.example.com/ws", nil)
	evilReq.Host = "desktop.example.com"
	evilReq.Header.Set("Origin", "https://evil.example.com")
	if checkOrigin(evilReq) {
		t.Fatal("expected cross-origin WS request to be rejected")
	}

	// Loopback dev (Vite :5173 -> Go :6080) allowed
	devReq := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:6080/ws", nil)
	devReq.Host = "127.0.0.1:6080"
	devReq.Header.Set("Origin", "http://localhost:5173")
	if !checkOrigin(devReq) {
		t.Fatal("expected loopback dev Origin to be allowed")
	}
}

func TestSessionRestoreCheckpointAndWAL(t *testing.T) {
	origHub := hub
	hub = newHub()
	defer func() { hub = origHub }()

	mux := http.NewServeMux()
	mux.HandleFunc("/ws", handleWS)
	mux.HandleFunc("/api/session", func(w http.ResponseWriter, r *http.Request) {
		ensureSessionCookie(w, r)
		w.WriteHeader(http.StatusOK)
	})
	srv := httptest.NewServer(mux)
	defer srv.Close()

	// 1. Obtain persistent HttpOnly session cookie
	resp, err := http.Get(srv.URL + "/api/session")
	if err != nil {
		t.Fatalf("GET /api/session failed: %v", err)
	}
	resp.Body.Close()
	if len(resp.Cookies()) == 0 {
		t.Fatal("expected session cookie from /api/session")
	}
	cookieHeader := resp.Cookies()[0].Name + "=" + resp.Cookies()[0].Value
	wsURL := "ws" + strings.TrimPrefix(srv.URL, "http") + "/ws"

	// Cross-origin WS upgrade must fail with 403
	evilHeaders := http.Header{
		"Origin": []string{"https://attacker.example"},
		"Cookie": []string{cookieHeader},
	}
	if _, r, err := websocket.DefaultDialer.Dial(wsURL, evilHeaders); err == nil || (r != nil && r.StatusCode != http.StatusForbidden) {
		t.Fatalf("expected 403 on cross-origin WS upgrade, got err=%v resp=%v", err, r)
	}

	// 2. Connect Browser 1 with session cookie
	sameHeaders := http.Header{
		"Origin": []string{srv.URL},
		"Cookie": []string{cookieHeader},
	}
	ws1, _, err := websocket.DefaultDialer.Dial(wsURL, sameHeaders)
	if err != nil {
		t.Fatalf("Browser 1 WS dial failed: %v", err)
	}

	// 3. Connect simulated X11 client via net.Pipe
	x11ServerSide, x11AppSide := net.Pipe()
	defer x11AppSide.Close()
	go handleX11Connection(x11ServerSide)

	readFrame := func(ws *websocket.Conn) []byte {
		t.Helper()
		_ = ws.SetReadDeadline(time.Now().Add(3 * time.Second))
		_, data, err := ws.ReadMessage()
		if err != nil {
			t.Fatalf("ws read failed: %v", err)
		}
		return data
	}

	// Expect MsgConnect (walSeq=1)
	f1 := readFrame(ws1)
	if f1[0] != MsgConnect {
		t.Fatalf("expected MsgConnect, got %d", f1[0])
	}
	clientID := binary.BigEndian.Uint32(f1[1:5])

	// X11 app sends packet A (walSeq=2)
	_, _ = x11AppSide.Write([]byte("HELLO_X11"))
	f2 := readFrame(ws1)
	if f2[0] != MsgData || string(f2[5:]) != "HELLO_X11" {
		t.Fatalf("expected MsgData HELLO_X11, got type=%d payload=%q", f2[0], string(f2[5:]))
	}

	// Browser 1 checkpoints at walSeq=2
	snapPayload := []byte(`{"v":1,"marker":"live-state"}`)
	cpPkt := make([]byte, 9+len(snapPayload))
	cpPkt[0] = MsgCheckpoint
	binary.BigEndian.PutUint64(cpPkt[1:9], 2)
	copy(cpPkt[9:], snapPayload)
	if err := ws1.WriteMessage(websocket.BinaryMessage, cpPkt); err != nil {
		t.Fatalf("write checkpoint failed: %v", err)
	}

	// X11 app sends packet B (walSeq=3) and Browser 1 ACKs it
	_, _ = x11AppSide.Write([]byte("FRAME_3"))
	f3 := readFrame(ws1)
	if f3[0] != MsgData || string(f3[5:]) != "FRAME_3" {
		t.Fatalf("expected FRAME_3, got %q", string(f3[5:]))
	}
	ackPkt := make([]byte, 9)
	ackPkt[0] = MsgAck
	binary.BigEndian.PutUint64(ackPkt[1:9], 3)
	_ = ws1.WriteMessage(websocket.BinaryMessage, ackPkt)
	time.Sleep(30 * time.Millisecond)

	// 4. Simulate browser reload: close Browser 1, X11 client sends packet C while disconnected!
	_ = ws1.Close()
	time.Sleep(30 * time.Millisecond)

	_, err = x11AppSide.Write([]byte("WHILE_RELOADING"))
	if err != nil {
		t.Fatalf("X11 client write while browser reloading failed (socket was closed!): %v", err)
	}
	time.Sleep(30 * time.Millisecond)

	// 5. Browser 2 reconnects with SAME cookie -> must receive MsgRestore + WAL(3, 4) + MsgRestoreDone
	ws2, _, err := websocket.DefaultDialer.Dial(wsURL, sameHeaders)
	if err != nil {
		t.Fatalf("Browser 2 WS dial failed: %v", err)
	}
	defer ws2.Close()

	restore := readFrame(ws2)
	if restore[0] != MsgRestore {
		t.Fatalf("expected MsgRestore (6), got %d", restore[0])
	}
	cpSeq := binary.BigEndian.Uint64(restore[1:9])
	ackSeq := binary.BigEndian.Uint64(restore[9:17])
	if cpSeq != 2 || ackSeq != 3 || !bytes.Equal(restore[17:], snapPayload) {
		t.Fatalf("unexpected restore header: cpSeq=%d ackSeq=%d snap=%q", cpSeq, ackSeq, string(restore[17:]))
	}

	wal3 := readFrame(ws2)
	if wal3[0] != MsgWalFrame || binary.BigEndian.Uint64(wal3[1:9]) != 3 || string(wal3[14:]) != "FRAME_3" {
		t.Fatalf("unexpected WAL frame 3: type=%d seq=%d payload=%q", wal3[0], binary.BigEndian.Uint64(wal3[1:9]), string(wal3[14:]))
	}

	wal4 := readFrame(ws2)
	if wal4[0] != MsgWalFrame || binary.BigEndian.Uint64(wal4[1:9]) != 4 || string(wal4[14:]) != "WHILE_RELOADING" {
		t.Fatalf("unexpected WAL frame 4: type=%d seq=%d payload=%q", wal4[0], binary.BigEndian.Uint64(wal4[1:9]), string(wal4[14:]))
	}

	done := readFrame(ws2)
	if done[0] != MsgRestoreDone || binary.BigEndian.Uint64(done[1:9]) != 4 {
		t.Fatalf("expected MsgRestoreDone(4), got type=%d seq=%d", done[0], binary.BigEndian.Uint64(done[1:9]))
	}

	// Verify X11 client is STILL alive and receives replies from Browser 2
	reply := make([]byte, 5+len("PONG"))
	reply[0] = MsgData
	binary.BigEndian.PutUint32(reply[1:5], clientID)
	copy(reply[5:], "PONG")
	if err := ws2.WriteMessage(websocket.BinaryMessage, reply); err != nil {
		t.Fatalf("Browser 2 write failed: %v", err)
	}
	buf := make([]byte, 16)
	_ = x11AppSide.SetReadDeadline(time.Now().Add(2 * time.Second))
	n, err := x11AppSide.Read(buf)
	if err != nil || string(buf[:n]) != "PONG" {
		t.Fatalf("expected X11 client to receive PONG after reload, got %q err=%v", string(buf[:n]), err)
	}

	// 6. Different browser (different cookie) cannot hijack active Browser 2 session -> close 4003
	otherHeaders := http.Header{
		"Origin": []string{srv.URL},
		"Cookie": []string{sessionCookieName + "=0123456789abcdef0123456789abcdef"},
	}
	ws3, _, err := websocket.DefaultDialer.Dial(wsURL, otherHeaders)
	if err != nil {
		t.Fatalf("unexpected dial error before 4003 close: %v", err)
	}
	defer ws3.Close()
	_ = ws3.SetReadDeadline(time.Now().Add(2 * time.Second))
	_, _, err = ws3.ReadMessage()
	if !websocket.IsCloseError(err, 4003) {
		t.Fatalf("expected WebSocket close 4003 for foreign session, got %v", err)
	}
}

func TestFileTransferAPIAndSecurity(t *testing.T) {
	tmpRoot := t.TempDir()
	filesRoot, err := resolveFilesRoot(filepath.Join(tmpRoot, "files"))
	if err != nil {
		t.Fatalf("resolveFilesRoot failed: %v", err)
	}
	outsideFile := filepath.Join(tmpRoot, "secret.txt")
	if err := os.WriteFile(outsideFile, []byte("TOP_SECRET"), 0600); err != nil {
		t.Fatalf("write outside file failed: %v", err)
	}
	// Symlink inside filesRoot pointing outside root (must be blocked)
	if err := os.Symlink(outsideFile, filepath.Join(filesRoot, "escape-link.txt")); err != nil {
		t.Fatalf("symlink failed: %v", err)
	}

	mux := http.NewServeMux()
	registerFileRoutes(mux, filesRoot)
	srv := httptest.NewServer(mux)
	defer srv.Close()

	// 1. Upload file via multipart POST
	var body bytes.Buffer
	mw := multipart.NewWriter(&body)
	fw, err := mw.CreateFormFile("files", "report.txt")
	if err != nil {
		t.Fatal(err)
	}
	_, _ = fw.Write([]byte("quarterly numbers"))
	_ = mw.Close()

	upReq, _ := http.NewRequest(http.MethodPost, srv.URL+"/api/files/upload", &body)
	upReq.Header.Set("Content-Type", mw.FormDataContentType())
	upReq.Header.Set("Origin", srv.URL)
	upResp, err := http.DefaultClient.Do(upReq)
	if err != nil || upResp.StatusCode != http.StatusOK {
		t.Fatalf("upload failed: err=%v status=%v", err, upResp)
	}
	upResp.Body.Close()

	// 2. List files -> must include report.txt and omit escape-link.txt
	listResp, err := http.Get(srv.URL + "/api/files")
	if err != nil || listResp.StatusCode != http.StatusOK {
		t.Fatalf("list failed: err=%v resp=%v", err, listResp)
	}
	var listData struct {
		Entries []fileEntry `json:"entries"`
	}
	_ = json.NewDecoder(listResp.Body).Decode(&listData)
	listResp.Body.Close()
	if len(listData.Entries) != 1 || listData.Entries[0].Name != "report.txt" {
		t.Fatalf("expected only report.txt in listing, got %+v", listData.Entries)
	}

	// 3. Download report.txt -> verify content + safe headers
	dlResp, err := http.Get(srv.URL + "/api/files/download?path=report.txt")
	if err != nil || dlResp.StatusCode != http.StatusOK {
		t.Fatalf("download failed: err=%v resp=%v", err, dlResp)
	}
	dlBytes, _ := io.ReadAll(dlResp.Body)
	dlResp.Body.Close()
	if string(dlBytes) != "quarterly numbers" {
		t.Fatalf("unexpected download payload: %q", string(dlBytes))
	}
	if dlResp.Header.Get("X-Content-Type-Options") != "nosniff" || !strings.Contains(dlResp.Header.Get("Content-Disposition"), "attachment") {
		t.Fatalf("missing safe download headers: %+v", dlResp.Header)
	}

	// 4. Path traversal & symlink escape must fail with 400
	for _, bad := range []string{"../secret.txt", "escape-link.txt", "..\\secret.txt"} {
		r, err := http.Get(srv.URL + "/api/files/download?path=" + bad)
		if err != nil {
			t.Fatal(err)
		}
		r.Body.Close()
		if r.StatusCode != http.StatusBadRequest {
			t.Fatalf("expected 400 for %q, got %d", bad, r.StatusCode)
		}
	}

	// 5. Cross-origin request must be rejected with 403
	evilReq, _ := http.NewRequest(http.MethodGet, srv.URL+"/api/files", nil)
	evilReq.Header.Set("Origin", "https://evil.example")
	evilResp, err := http.DefaultClient.Do(evilReq)
	if err != nil {
		t.Fatal(err)
	}
	evilResp.Body.Close()
	if evilResp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 on cross-origin /api/files, got %d", evilResp.StatusCode)
	}

	// 6. Delete report.txt
	delReq, _ := http.NewRequest(http.MethodDelete, srv.URL+"/api/files?path=report.txt", nil)
	delReq.Header.Set("Origin", srv.URL)
	delResp, err := http.DefaultClient.Do(delReq)
	if err != nil || delResp.StatusCode != http.StatusOK {
		t.Fatalf("delete failed: err=%v resp=%v", err, delResp)
	}
	delResp.Body.Close()
	if _, err := os.Stat(filepath.Join(filesRoot, "report.txt")); !os.IsNotExist(err) {
		t.Fatalf("expected report.txt to be deleted")
	}
}

func TestX11SwapDetector(t *testing.T) {
	var d x11SwapDetector
	// 12-byte little-endian X11 setup request (0 auth)
	setup := []byte{0x6c, 0, 11, 0, 0, 0, 0, 0, 0, 0, 0, 0}
	if d.feed(setup) {
		t.Fatal("handshake must not trigger swap")
	}
	// Non-GLX request containing bytes 143, 11 inside payload (must NOT false-positive)
	fakePayloadReq := []byte{72, 2, 3, 0, 143, 11, 3, 0, 0, 0, 0, 0}
	if d.feed(fakePayloadReq) {
		t.Fatal("payload bytes matching 143,11 inside PutImage must not trigger swap")
	}
	// Real GLX SwapBuffers (major=143, minor=11, length=3 words = 12 bytes), split across 2 reads
	swapReq := []byte{143, 11, 3, 0, 1, 0, 0, 0, 2, 0, 0, 0}
	if d.feed(swapReq[:2]) {
		t.Fatal("partial header must not trigger swap yet")
	}
	if !d.feed(swapReq[2:]) {
		t.Fatal("complete GLX SwapBuffers must trigger swap")
	}
}
