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
	if !checkOriginFor(sameReq, nil) {
		t.Fatal("expected same-origin WS request to be allowed")
	}

	evilReq := httptest.NewRequest(http.MethodGet, "https://desktop.example.com/ws", nil)
	evilReq.Host = "desktop.example.com"
	evilReq.Header.Set("Origin", "https://evil.example.com")
	if checkOriginFor(evilReq, nil) {
		t.Fatal("expected cross-origin WS request to be rejected")
	}
	if !checkOriginFor(evilReq, []string{"https://evil.example.com"}) {
		t.Fatal("expected explicitly allowlisted Origin to be allowed")
	}

	// Loopback dev (Vite :5173 -> Go :6080) allowed
	devReq := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:6080/ws", nil)
	devReq.Host = "127.0.0.1:6080"
	devReq.Header.Set("Origin", "http://localhost:5173")
	if !checkOriginFor(devReq, nil) {
		t.Fatal("expected loopback dev Origin to be allowed")
	}

	// Default -static falls back to installed package path when dev path is absent
	devDir := t.TempDir()
	installedDir := t.TempDir()
	if got := resolveStaticDir("", devDir, installedDir); got != devDir {
		t.Fatalf("expected existing dev dir %q, got %q", devDir, got)
	}
	if got := resolveStaticDir("", filepath.Join(devDir, "missing"), installedDir); got != installedDir {
		t.Fatalf("expected fallback to installed static dir %q, got %q", installedDir, got)
	}
	if got := resolveStaticDir("/nonexistent/explicit", devDir, installedDir); got != "/nonexistent/explicit" {
		t.Fatalf("explicit -static flag must not be overridden, got %q", got)
	}

	// GL shim directory resolution falls back from container path to package path
	missingGL := filepath.Join(devDir, "missing-gl")
	if got := resolveGLShimDir(devDir, installedDir); got != devDir {
		t.Fatalf("expected first existing GL shim dir %q, got %q", devDir, got)
	}
	if got := resolveGLShimDir(missingGL, installedDir); got != installedDir {
		t.Fatalf("expected fallback GL shim dir %q, got %q", installedDir, got)
	}
	if got := resolveGLShimDir(missingGL); got != "" {
		t.Fatalf("expected empty GL shim dir when none exist, got %q", got)
	}
}

func TestWebSocketSubprotocolSessionRestore(t *testing.T) {
	app := newBridgeApp(BridgeConfig{DisplayNum: 10})
	srv := httptest.NewServer(app.Handler())
	defer srv.Close()

	wsURL := "ws" + strings.TrimPrefix(srv.URL, "http") + "/ws"
	sid := strings.Repeat("a1", 32) // 64 hex chars
	proto := wsSessionProtocolPrefix + sid

	dialer := websocket.Dialer{Subprotocols: []string{proto}}
	headers := http.Header{"Origin": []string{srv.URL}}

	ws1, resp1, err := dialer.Dial(wsURL, headers)
	if err != nil {
		t.Fatalf("first WS dial failed: %v", err)
	}
	if resp1.Header.Get("Sec-WebSocket-Protocol") != proto {
		t.Fatalf("expected echoed subprotocol %q, got %q", proto, resp1.Header.Get("Sec-WebSocket-Protocol"))
	}

	// Send checkpoint without any cookie
	cpPayload := []byte(`{"v":1,"windows":[]}`)
	cpPkt := make([]byte, 9+len(cpPayload))
	cpPkt[0] = MsgCheckpoint
	binary.BigEndian.PutUint64(cpPkt[1:9], 1)
	copy(cpPkt[9:], cpPayload)
	if err := ws1.WriteMessage(websocket.BinaryMessage, cpPkt); err != nil {
		t.Fatalf("write checkpoint failed: %v", err)
	}
	time.Sleep(50 * time.Millisecond)
	_ = ws1.Close()
	time.Sleep(50 * time.Millisecond)

	// Reconnect using same subprotocol (no cookie) -> must receive MsgRestore + MsgRestoreDone
	ws2, _, err := dialer.Dial(wsURL, headers)
	if err != nil {
		t.Fatalf("second WS dial failed: %v", err)
	}
	defer ws2.Close()

	_ = ws2.SetReadDeadline(time.Now().Add(2 * time.Second))
	_, msg1, err := ws2.ReadMessage()
	if err != nil || len(msg1) == 0 || msg1[0] != MsgRestore {
		t.Fatalf("expected MsgRestore on reconnect, got err=%v msg=%v", err, msg1)
	}
	_, msg2, err := ws2.ReadMessage()
	if err != nil || len(msg2) == 0 || msg2[0] != MsgRestoreDone {
		t.Fatalf("expected MsgRestoreDone on reconnect, got err=%v msg=%v", err, msg2)
	}
}

func TestSessionRestoreCheckpointAndWAL(t *testing.T) {
	app := newBridgeApp(BridgeConfig{DisplayNum: 10})
	srv := httptest.NewServer(app.Handler())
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
	go app.handleX11Connection(x11ServerSide)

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

	app := newBridgeApp(BridgeConfig{FilesRoot: filesRoot})
	srv := httptest.NewServer(app.Handler())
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

func TestX11SwapDetectionInStreamProcessor(t *testing.T) {
	proc := newX11StreamProcessor(1)
	feedSwap := func(chunk []byte) bool {
		saw := false
		proc.feed(chunk, false, func(_ []byte, isSwap bool) {
			if isSwap {
				saw = true
			}
		})
		return saw
	}
	// 12-byte little-endian X11 setup request (0 auth)
	setup := []byte{0x6c, 0, 11, 0, 0, 0, 0, 0, 0, 0, 0, 0}
	if feedSwap(setup) {
		t.Fatal("handshake must not trigger swap")
	}
	// Non-GLX request containing bytes 143, 11 inside payload (must NOT false-positive)
	fakePayloadReq := []byte{72, 2, 3, 0, 143, 11, 3, 0, 0, 0, 0, 0}
	if feedSwap(fakePayloadReq) {
		t.Fatal("payload bytes matching 143,11 inside PutImage must not trigger swap")
	}
	// Real GLX SwapBuffers (major=143, minor=11, length=3 words = 12 bytes), split across 2 reads
	swapReq := []byte{143, 11, 3, 0, 1, 0, 0, 0, 2, 0, 0, 0}
	if feedSwap(swapReq[:2]) {
		t.Fatal("partial header must not trigger swap yet")
	}
	if !feedSwap(swapReq[2:]) {
		t.Fatal("complete GLX SwapBuffers must trigger swap")
	}
}

func TestWebSocketZstdCompression(t *testing.T) {
	// 1. Small frames (< zstdMinBytes) stay uncompressed
	small := make([]byte, 32)
	small[0] = MsgData
	if got := encodeZstdFrame(small); got[0] != MsgData || len(got) != len(small) {
		t.Fatalf("expected small frame to stay raw, got op=%d len=%d", got[0], len(got))
	}

	// 2. Large compressible frame wraps in MsgZstd and round-trips cleanly
	large := make([]byte, 5+4096)
	large[0] = MsgData
	binary.BigEndian.PutUint32(large[1:5], 7)
	copy(large[5:], bytes.Repeat([]byte("X11_PIXEL_ROW_"), 290))
	encoded := encodeZstdFrame(large)
	if encoded[0] != MsgZstd {
		t.Fatalf("expected MsgZstd (%d), got %d", MsgZstd, encoded[0])
	}
	if len(encoded) >= len(large)/4 {
		t.Fatalf("expected strong zstd compression, raw=%d compressed=%d", len(large), len(encoded))
	}
	decoded, err := decodeZstd(encoded[1:])
	if err != nil {
		t.Fatalf("decodeZstd failed: %v", err)
	}
	if !bytes.Equal(decoded, large) {
		t.Fatalf("decoded payload mismatch")
	}
	if _, err := decodeZstd([]byte{0x00, 0x01, 0x02}); err == nil {
		t.Fatalf("expected error on corrupt zstd frame")
	}

	// 3. End-to-end /ws?compress=zstd bidirectional frame delivery
	app := newBridgeApp(BridgeConfig{DisplayNum: 10})
	srv := httptest.NewServer(app.Handler())
	defer srv.Close()

	wsURL := "ws" + strings.TrimPrefix(srv.URL, "http") + "/ws?compress=zstd"
	ws, resp, err := websocket.DefaultDialer.Dial(wsURL, http.Header{"Origin": []string{srv.URL}})
	if err != nil {
		t.Fatalf("zstd WS dial failed: %v", err)
	}
	defer ws.Close()
	if strings.Contains(resp.Header.Get("Sec-WebSocket-Extensions"), "permessage-deflate") {
		t.Fatalf("expected permessage-deflate disabled for zstd socket, got %q", resp.Header.Get("Sec-WebSocket-Extensions"))
	}

	x11ServerSide, x11AppSide := net.Pipe()
	defer x11ServerSide.Close()
	defer x11AppSide.Close()
	cid := app.hub.registerX11Client(x11ServerSide)

	// Read MsgConnect (small -> uncompressed)
	_ = ws.SetReadDeadline(time.Now().Add(2 * time.Second))
	_, f0, err := ws.ReadMessage()
	if err != nil || f0[0] != MsgConnect {
		t.Fatalf("expected raw MsgConnect, got err=%v op=%v", err, f0)
	}

	// Broadcast large MsgData -> must arrive as MsgZstd and decode to exact frame
	pkt := make([]byte, 5+2048)
	pkt[0] = MsgData
	binary.BigEndian.PutUint32(pkt[1:5], cid)
	copy(pkt[5:], bytes.Repeat([]byte("ABCD1234"), 256))
	app.hub.recordAndBroadcast(cid, pkt, false)

	_ = ws.SetReadDeadline(time.Now().Add(2 * time.Second))
	_, f1, err := ws.ReadMessage()
	if err != nil {
		t.Fatalf("read compressed frame failed: %v", err)
	}
	if f1[0] != MsgZstd {
		t.Fatalf("expected server to send MsgZstd frame, got op=%d len=%d", f1[0], len(f1))
	}
	dec1, err := decodeZstd(f1[1:])
	if err != nil || !bytes.Equal(dec1, pkt) {
		t.Fatalf("decoded server frame mismatch: err=%v", err)
	}

	// Send MsgZstd-wrapped MsgData from browser -> server -> X11 pipe
	inMsg := make([]byte, 5+256)
	inMsg[0] = MsgData
	binary.BigEndian.PutUint32(inMsg[1:5], cid)
	copy(inMsg[5:], bytes.Repeat([]byte("ZSTD_IN!"), 32))
	zIn := encodeZstdFrame(inMsg)
	if zIn[0] != MsgZstd {
		t.Fatalf("expected inbound test frame to compress")
	}
	if err := ws.WriteMessage(websocket.BinaryMessage, zIn); err != nil {
		t.Fatalf("write zstd frame failed: %v", err)
	}
	gotBuf := make([]byte, 256)
	_ = x11AppSide.SetReadDeadline(time.Now().Add(2 * time.Second))
	if _, err := io.ReadFull(x11AppSide, gotBuf); err != nil {
		t.Fatalf("X11 client read failed: %v", err)
	}
	if !bytes.Equal(gotBuf, inMsg[5:]) {
		t.Fatalf("X11 client received wrong bytes after zstd decode")
	}
}

func buildTestIPPReq(op uint16, reqID uint32, attrs map[string]string, jobID int32, doc []byte) []byte {
	w := &ippWriter{}
	w.buf.WriteByte(2)
	w.buf.WriteByte(0)
	_ = binary.Write(&w.buf, binary.BigEndian, op)
	_ = binary.Write(&w.buf, binary.BigEndian, reqID)
	w.group(ippTagOperation)
	w.str(ippTagCharset, "attributes-charset", "utf-8")
	w.str(ippTagLanguage, "attributes-natural-language", "en")
	for k, v := range attrs {
		tag := ippTagName
		if k == "document-format" {
			tag = ippTagMimeMedia
		}
		w.str(tag, k, v)
	}
	if jobID > 0 {
		w.int32(ippTagInteger, "job-id", jobID)
	}
	w.buf.WriteByte(ippTagEnd)
	w.buf.Write(doc)
	return w.buf.Bytes()
}

func TestVirtualIPPPrinterAndPrintAPI(t *testing.T) {
	app := newBridgeApp(BridgeConfig{DisplayNum: 10})
	webSrv := httptest.NewServer(app.Handler())
	defer webSrv.Close()

	ippSrv := httptest.NewServer(app.ippHandler())
	defer ippSrv.Close()

	// 1. PPD endpoint
	ppdResp, err := http.Get(ippSrv.URL + "/printers/X-Svelte.ppd")
	if err != nil || ppdResp.StatusCode != http.StatusOK {
		t.Fatalf("GET PPD failed: err=%v resp=%v", err, ppdResp)
	}
	ppdBody, _ := io.ReadAll(ppdResp.Body)
	ppdResp.Body.Close()
	if !strings.Contains(string(ppdBody), "*cupsFilter2:") {
		t.Fatalf("expected valid PPD body")
	}

	// 2. CUPS-Get-Printers returns successful-ok with printer-name X-Svelte
	listReq := buildTestIPPReq(ippOpCupsGetPrinters, 1, nil, 0, nil)
	listResp, err := http.Post(ippSrv.URL+"/", "application/ipp", bytes.NewReader(listReq))
	if err != nil || listResp.StatusCode != http.StatusOK {
		t.Fatalf("CUPS-Get-Printers failed: err=%v resp=%v", err, listResp)
	}
	listRaw, _ := io.ReadAll(listResp.Body)
	listResp.Body.Close()
	if binary.BigEndian.Uint16(listRaw[2:4]) != ippStatusOK || !bytes.Contains(listRaw, []byte("X-Svelte Browser Printer")) {
		t.Fatalf("unexpected CUPS-Get-Printers response")
	}

	// 3. Connect browser WebSocket with session cookie to receive MsgPrintJob
	sid := "abcdef0123456789abcdef0123456789"
	wsURL := "ws" + strings.TrimPrefix(webSrv.URL, "http") + "/ws"
	ws, _, err := websocket.DefaultDialer.Dial(wsURL, http.Header{
		"Origin": []string{webSrv.URL},
		"Cookie": []string{sessionCookieName + "=" + sid},
	})
	if err != nil {
		t.Fatalf("WS dial failed: %v", err)
	}
	defer ws.Close()

	// 4. Print-Job with PDF payload -> notifies browser & serves PDF to owner only
	samplePDF := []byte("%PDF-1.4\n1 0 obj<<>>endobj\n%%EOF\n")
	pjReq := buildTestIPPReq(ippOpPrintJob, 2, map[string]string{
		"job-name":        "Quarterly Report",
		"document-format": "application/pdf",
	}, 0, samplePDF)
	pjResp, err := http.Post(ippSrv.URL+"/printers/X-Svelte", "application/ipp", bytes.NewReader(pjReq))
	if err != nil || pjResp.StatusCode != http.StatusOK {
		t.Fatalf("Print-Job failed: err=%v resp=%v", err, pjResp)
	}
	pjRaw, _ := io.ReadAll(pjResp.Body)
	pjResp.Body.Close()
	if binary.BigEndian.Uint16(pjRaw[2:4]) != ippStatusOK {
		t.Fatalf("expected IPP OK on Print-Job, got 0x%04x", binary.BigEndian.Uint16(pjRaw[2:4]))
	}

	_ = ws.SetReadDeadline(time.Now().Add(2 * time.Second))
	_, frame, err := ws.ReadMessage()
	if err != nil || frame[0] != MsgPrintJob {
		t.Fatalf("expected MsgPrintJob over WS, got err=%v frame=%v", err, frame)
	}
	var jobMeta struct {
		ID    string `json:"id"`
		Title string `json:"title"`
		URL   string `json:"url"`
		Bytes int    `json:"bytes"`
	}
	if err := json.Unmarshal(frame[1:], &jobMeta); err != nil {
		t.Fatalf("unmarshal print job metadata failed: %v", err)
	}
	if jobMeta.Title != "Quarterly Report" || jobMeta.Bytes != len(samplePDF) {
		t.Fatalf("unexpected print metadata: %+v", jobMeta)
	}

	// Foreign session must get 403
	badReq, _ := http.NewRequest(http.MethodGet, webSrv.URL+jobMeta.URL, nil)
	badReq.Header.Set("Cookie", sessionCookieName+"=00000000000000000000000000000000")
	badResp, err := http.DefaultClient.Do(badReq)
	if err != nil {
		t.Fatal(err)
	}
	badResp.Body.Close()
	if badResp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 for foreign session on /api/print, got %d", badResp.StatusCode)
	}

	// Owner session gets exact PDF with inline Content-Disposition
	okReq, _ := http.NewRequest(http.MethodGet, webSrv.URL+jobMeta.URL, nil)
	okReq.Header.Set("Cookie", sessionCookieName+"="+sid)
	okResp, err := http.DefaultClient.Do(okReq)
	if err != nil || okResp.StatusCode != http.StatusOK {
		t.Fatalf("owner /api/print failed: err=%v resp=%v", err, okResp)
	}
	gotPDF, _ := io.ReadAll(okResp.Body)
	okResp.Body.Close()
	if okResp.Header.Get("Content-Type") != "application/pdf" || !bytes.Equal(gotPDF, samplePDF) {
		t.Fatalf("unexpected PDF response: ct=%q bytes=%d", okResp.Header.Get("Content-Type"), len(gotPDF))
	}

	// 5. Two-step Create-Job -> Send-Document with plain text -> wraps as valid PDF
	cjReq := buildTestIPPReq(ippOpCreateJob, 3, map[string]string{"job-name": "Notes"}, 0, nil)
	cjResp, err := http.Post(ippSrv.URL+"/printers/X-Svelte", "application/ipp", bytes.NewReader(cjReq))
	if err != nil || cjResp.StatusCode != http.StatusOK {
		t.Fatalf("Create-Job failed: err=%v", err)
	}
	cjResp.Body.Close()

	sdReq := buildTestIPPReq(ippOpSendDocument, 4, map[string]string{"document-format": "text/plain"}, 2, []byte("Hello X-Svelte Printer\nLine 2"))
	sdResp, err := http.Post(ippSrv.URL+"/printers/X-Svelte", "application/ipp", bytes.NewReader(sdReq))
	if err != nil || sdResp.StatusCode != http.StatusOK {
		t.Fatalf("Send-Document failed: err=%v", err)
	}
	sdResp.Body.Close()

	_ = ws.SetReadDeadline(time.Now().Add(2 * time.Second))
	_, frame2, err := ws.ReadMessage()
	if err != nil || frame2[0] != MsgPrintJob {
		t.Fatalf("expected second MsgPrintJob, got err=%v", err)
	}
	var jobMeta2 struct {
		URL string `json:"url"`
	}
	_ = json.Unmarshal(frame2[1:], &jobMeta2)
	txtReq, _ := http.NewRequest(http.MethodGet, webSrv.URL+jobMeta2.URL, nil)
	txtReq.Header.Set("Cookie", sessionCookieName+"="+sid)
	txtResp, err := http.DefaultClient.Do(txtReq)
	if err != nil || txtResp.StatusCode != http.StatusOK {
		t.Fatalf("text PDF fetch failed: err=%v", err)
	}
	txtPDF, _ := io.ReadAll(txtResp.Body)
	txtResp.Body.Close()
	if !bytes.HasPrefix(txtPDF, []byte("%PDF-1.4")) || !bytes.Contains(txtPDF, []byte("Hello X-Svelte Printer")) {
		t.Fatalf("expected wrapped PDF for plain text job")
	}
}

func buildTestPutImage(drawable, gc uint32, w, h uint16, dstX, dstY int16, depth byte, pixels []byte) []byte {
	// Always use BIG-REQUESTS when total > 65535*4 bytes (256x256*4 = 262144 bytes)
	totalWords := (8 + 20 + len(pixels)) / 4
	var buf bytes.Buffer
	if totalWords > 65535 {
		buf.WriteByte(72) // PutImage
		buf.WriteByte(2)  // ZPixmap
		_ = binary.Write(&buf, binary.LittleEndian, uint16(0))
		_ = binary.Write(&buf, binary.LittleEndian, uint32(totalWords))
	} else {
		totalWords = (4 + 20 + len(pixels)) / 4
		buf.WriteByte(72)
		buf.WriteByte(2)
		_ = binary.Write(&buf, binary.LittleEndian, uint16(totalWords))
	}
	_ = binary.Write(&buf, binary.LittleEndian, drawable)
	_ = binary.Write(&buf, binary.LittleEndian, gc)
	_ = binary.Write(&buf, binary.LittleEndian, w)
	_ = binary.Write(&buf, binary.LittleEndian, h)
	_ = binary.Write(&buf, binary.LittleEndian, uint16(dstX))
	_ = binary.Write(&buf, binary.LittleEndian, uint16(dstY))
	buf.WriteByte(0) // leftPad
	buf.WriteByte(depth)
	buf.WriteByte(0)
	buf.WriteByte(0)
	buf.Write(pixels)
	return buf.Bytes()
}

func TestAdaptivePutImageEncoding(t *testing.T) {
	proc := newX11StreamProcessor(9)
	var emitted [][]byte
	var swaps int
	emit := func(frame []byte, isSwap bool) {
		emitted = append(emitted, frame)
		if isSwap {
			swaps++
		}
	}

	// 1. Handshake
	setup := []byte{0x6c, 0, 11, 0, 0, 0, 0, 0, 0, 0, 0, 0}
	proc.feed(setup, true, emit)

	// 2. High-entropy 256x256 gradient PutImage (depth 24, BIG-REQUESTS), fed in odd-sized chunks
	w, h := 256, 256
	photo := make([]byte, w*h*4)
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			off := (y*w + x) * 4
			photo[off] = byte(x)              // B
			photo[off+1] = byte(y)            // G
			photo[off+2] = byte((x + y) >> 1) // R
			photo[off+3] = 255
		}
	}
	reqPhoto := buildTestPutImage(0x2000, 0x3000, uint16(w), uint16(h), 12, -4, 24, photo)
	emitted = nil
	// Feed in tiny + medium chunks to test header & body reassembly
	proc.feed(reqPhoto[:2], true, emit)
	proc.feed(reqPhoto[2:19], true, emit)
	proc.feed(reqPhoto[19:4096], true, emit)
	proc.feed(reqPhoto[4096:], true, emit)

	if len(emitted) != 1 || emitted[0][0] != MsgImageBlit {
		t.Fatalf("expected 1 MsgImageBlit frame for high-entropy PutImage, got %d frames (op0=%v)", len(emitted), func() byte {
			if len(emitted) > 0 {
				return emitted[0][0]
			}
			return 0
		}())
	}
	blit := emitted[0]
	if binary.BigEndian.Uint32(blit[5:9]) != 0x2000 ||
		int16(binary.BigEndian.Uint16(blit[13:15])) != 12 ||
		int16(binary.BigEndian.Uint16(blit[15:17])) != -4 ||
		binary.BigEndian.Uint16(blit[17:19]) != 256 ||
		binary.BigEndian.Uint16(blit[19:21]) != 256 ||
		blit[21] != imgCodecJPEG {
		t.Fatalf("unexpected MsgImageBlit header fields")
	}
	if len(blit) >= len(photo)/10 || blit[22] != 0xff || blit[23] != 0xd8 {
		t.Fatalf("expected compact valid JPEG (<10%% raw), got len=%d magic=%x%x", len(blit), blit[22], blit[23])
	}

	// 3. Low-entropy 256x256 flat UI image -> must stay lossless MsgData
	flat := bytes.Repeat([]byte{0x1e, 0x1e, 0x2e, 0xff}, w*h)
	reqFlat := buildTestPutImage(0x2000, 0x3000, uint16(w), uint16(h), 0, 0, 24, flat)
	emitted = nil
	proc.feed(reqFlat, true, emit)
	if len(emitted) != 1 || emitted[0][0] != MsgData || !bytes.Equal(emitted[0][5:], reqFlat) {
		t.Fatalf("expected low-entropy PutImage to stay lossless MsgData")
	}

	// 4. Translucent depth-32 ARGB PutImage -> must stay lossless MsgData to preserve alpha
	argb := make([]byte, len(photo))
	copy(argb, photo)
	argb[3] = 128 // semi-transparent
	reqARGB := buildTestPutImage(0x2000, 0x3000, uint16(w), uint16(h), 0, 0, 32, argb)
	emitted = nil
	proc.feed(reqARGB, true, emit)
	if len(emitted) != 1 || emitted[0][0] != MsgData || !bytes.Equal(emitted[0][5:], reqARGB) {
		t.Fatalf("expected translucent depth-32 PutImage to stay lossless MsgData")
	}

	// 5. Small PutImage + GLX SwapBuffers -> both pass through raw and SwapBuffers is detected
	smallPx := make([]byte, 32*32*4)
	reqSmall := buildTestPutImage(0x2000, 0x3000, 32, 32, 0, 0, 24, smallPx)
	swapReq := []byte{143, 11, 3, 0, 1, 0, 0, 0, 2, 0, 0, 0}
	combined := append(append([]byte{}, reqSmall...), swapReq...)
	emitted = nil
	swaps = 0
	proc.feed(combined, true, emit)
	var reassembled []byte
	for _, f := range emitted {
		if f[0] != MsgData {
			t.Fatalf("expected raw MsgData for small PutImage + SwapBuffers, got %d", f[0])
		}
		reassembled = append(reassembled, f[5:]...)
	}
	if !bytes.Equal(reassembled, combined) {
		t.Fatalf("stream bytes altered for non-encoded requests: got %d want %d", len(reassembled), len(combined))
	}
	if swaps != 1 {
		t.Fatalf("expected GLX SwapBuffers to be detected (swaps=%d)", swaps)
	}
}

func TestPutImageDirtyBoundingBoxCrop(t *testing.T) {
	proc := newX11StreamProcessor(9)
	hs := []byte{'l', 0, 11, 0, 0, 0, 0, 0, 0, 0, 0, 0}
	var emitted [][]byte
	emit := func(frame []byte, _ bool) {
		cp := make([]byte, len(frame))
		copy(cp, frame)
		emitted = append(emitted, cp)
	}
	proc.feed(hs, true, emit)

	w, h := 256, 256
	base := bytes.Repeat([]byte{0xf0, 0xf0, 0xf0, 0xff}, w*h)

	// 1. First frame: full lossless PutImage passes through
	emitted = nil
	proc.feed(buildTestPutImage(0x5000, 0x6000, uint16(w), uint16(h), 0, 0, 24, base), true, emit)
	if len(emitted) != 1 || emitted[0][0] != MsgData || len(emitted[0]) < w*h*4 {
		t.Fatalf("expected initial full PutImage, got %d frames len=%d", len(emitted), len(emitted[0]))
	}

	// 2. Identical frame: cropped down to 1x1 PutImage
	emitted = nil
	proc.feed(buildTestPutImage(0x5000, 0x6000, uint16(w), uint16(h), 0, 0, 24, base), true, emit)
	if len(emitted) != 1 || emitted[0][0] != MsgData || len(emitted[0]) > 40 {
		t.Fatalf("expected identical frame to collapse to 1x1 PutImage, got len=%d", len(emitted[0]))
	}

	// 3. Single changed 10x10 patch at (50, 60): cropped to tight 10x10 PutImage
	mut := make([]byte, len(base))
	copy(mut, base)
	for y := 60; y < 70; y++ {
		for x := 50; x < 60; x++ {
			off := (y*w + x) * 4
			mut[off] = 0x10
			mut[off+1] = 0x20
			mut[off+2] = 0x30
		}
	}
	emitted = nil
	proc.feed(buildTestPutImage(0x5000, 0x6000, uint16(w), uint16(h), 0, 0, 24, mut), true, emit)
	if len(emitted) != 1 || emitted[0][0] != MsgData {
		t.Fatalf("expected cropped MsgData frame")
	}
	req := emitted[0][5:]
	gotW := binary.LittleEndian.Uint16(req[12:14])
	gotH := binary.LittleEndian.Uint16(req[14:16])
	gotX := int16(binary.LittleEndian.Uint16(req[16:18]))
	gotY := int16(binary.LittleEndian.Uint16(req[18:20]))
	if gotW != 10 || gotH != 10 || gotX != 50 || gotY != 60 {
		t.Fatalf("expected dirty box (50,60 10x10), got (%d,%d %dx%d)", gotX, gotY, gotW, gotH)
	}

	// 4. Large sub-rect PutImage (128x128 at (100,100)) with only 6x8 pixels changed at (110,120)
	subW, subH := 128, 128
	subPx := bytes.Repeat([]byte{0xf0, 0xf0, 0xf0, 0xff}, subW*subH)
	for y := 20; y < 28; y++ {
		for x := 10; x < 16; x++ {
			off := (y*subW + x) * 4
			subPx[off] = 0xaa
			subPx[off+1] = 0xbb
			subPx[off+2] = 0xcc
		}
	}
	emitted = nil
	proc.feed(buildTestPutImage(0x5000, 0x6000, uint16(subW), uint16(subH), 100, 100, 24, subPx), true, emit)
	if len(emitted) != 1 || emitted[0][0] != MsgData {
		t.Fatalf("expected cropped sub-rect MsgData frame")
	}
	subReq := emitted[0][5:]
	if binary.LittleEndian.Uint16(subReq[12:14]) != 6 ||
		binary.LittleEndian.Uint16(subReq[14:16]) != 8 ||
		int16(binary.LittleEndian.Uint16(subReq[16:18])) != 110 ||
		int16(binary.LittleEndian.Uint16(subReq[18:20])) != 120 {
		t.Fatalf("expected sub-rect dirty box (110,120 6x8), got (%d,%d %dx%d)",
			int16(binary.LittleEndian.Uint16(subReq[16:18])),
			int16(binary.LittleEndian.Uint16(subReq[18:20])),
			binary.LittleEndian.Uint16(subReq[12:14]),
			binary.LittleEndian.Uint16(subReq[14:16]))
	}
}
