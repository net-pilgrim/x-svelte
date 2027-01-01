package main

import (
	"bytes"
	"context"
	"encoding/binary"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

func buildTestGLCmd(op uint16, args []byte) []byte {
	buf := make([]byte, 6+len(args))
	binary.LittleEndian.PutUint16(buf[0:2], op)
	binary.LittleEndian.PutUint32(buf[2:6], uint32(len(args)))
	copy(buf[6:], args)
	return buf
}

func TestInspectGLBatch(t *testing.T) {
	var swapArg [16]byte
	binary.LittleEndian.PutUint32(swapArg[12:16], 11)
	var reqArg [4]byte
	binary.LittleEndian.PutUint32(reqArg[:], 42)
	batch := append(buildTestGLCmd(glOpSwapBuffers, swapArg[:]), buildTestGLCmd(0x00f1, reqArg[:])...)

	hasSwap, swapReqID, reqs := inspectGLBatch(batch)
	if !hasSwap || swapReqID != 11 {
		t.Fatalf("expected SwapBuffers detection with swapReqID=11, got hasSwap=%v id=%d", hasSwap, swapReqID)
	}
	if len(reqs) != 1 || reqs[0] != 42 {
		t.Fatalf("expected sync reqId [42], got %v", reqs)
	}
}

func TestGLHubUnixToWebSocketRoundTrip(t *testing.T) {
	hub := newGLHub(func(*http.Request) bool { return true }, func(string) bool { return true })
	sockPath := filepath.Join(t.TempDir(), "gl.sock")
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	go hub.RunUnix(ctx, sockPath)

	// Wait briefly for socket listener
	var unixConn net.Conn
	var err error
	for i := 0; i < 40; i++ {
		unixConn, err = net.Dial("unix", sockPath)
		if err == nil {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if err != nil {
		t.Fatalf("failed to dial GL unix socket: %v", err)
	}

	// 1. Offline sync query (no browser connected yet) must return fallback reply immediately
	var reqArgs [4]byte
	binary.LittleEndian.PutUint32(reqArgs[:], 7)
	syncBatch := buildTestGLCmd(0x00f1, reqArgs[:])
	var hdr [4]byte
	binary.LittleEndian.PutUint32(hdr[:], uint32(len(syncBatch)))
	if _, err := unixConn.Write(append(hdr[:], syncBatch...)); err != nil {
		t.Fatalf("write offline sync batch: %v", err)
	}
	_ = unixConn.SetReadDeadline(time.Now().Add(2 * time.Second))
	var repLenBuf [4]byte
	if _, err := io.ReadFull(unixConn, repLenBuf[:]); err != nil {
		t.Fatalf("read offline fallback reply len: %v", err)
	}
	rep := make([]byte, binary.LittleEndian.Uint32(repLenBuf[:]))
	if _, err := io.ReadFull(unixConn, rep); err != nil {
		t.Fatalf("read offline fallback reply: %v", err)
	}
	if binary.LittleEndian.Uint32(rep[0:4]) != 7 || binary.LittleEndian.Uint32(rep[4:8]) != 1 {
		t.Fatalf("unexpected offline reply: %x", rep)
	}
	_ = unixConn.Close()

	// 2. Connect browser WebSocket on /ws/gl, then dial a new Unix client and test bidirectional CMD + REPLY
	srv := httptest.NewServer(http.HandlerFunc(hub.HandleWS))
	defer srv.Close()

	wsURL := "ws" + strings.TrimPrefix(srv.URL, "http")
	ws, _, err := websocket.DefaultDialer.Dial(wsURL, nil)
	if err != nil {
		t.Fatalf("ws dial failed: %v", err)
	}
	defer ws.Close()

	unixConn2, err := net.Dial("unix", sockPath)
	if err != nil {
		t.Fatalf("second unix dial failed: %v", err)
	}
	defer unixConn2.Close()

	// Expect GL_MSG_OPEN
	_ = ws.SetReadDeadline(time.Now().Add(2 * time.Second))
	_, openMsg, err := ws.ReadMessage()
	if err != nil || len(openMsg) != 5 || openMsg[0] != glMsgOpen {
		t.Fatalf("expected GL_MSG_OPEN, got err=%v msg=%x", err, openMsg)
	}
	connID := binary.LittleEndian.Uint32(openMsg[1:5])

	// Send sync command from container shim -> browser receives GL_MSG_CMD
	binary.LittleEndian.PutUint32(reqArgs[:], 99)
	cmdBatch := buildTestGLCmd(0x00f1, reqArgs[:])
	binary.LittleEndian.PutUint32(hdr[:], uint32(len(cmdBatch)))
	if _, err := unixConn2.Write(append(hdr[:], cmdBatch...)); err != nil {
		t.Fatalf("write cmd batch: %v", err)
	}
	_, cmdMsg, err := ws.ReadMessage()
	if err != nil || len(cmdMsg) < 5 || cmdMsg[0] != glMsgCmd {
		t.Fatalf("expected GL_MSG_CMD, got err=%v msg=%x", err, cmdMsg)
	}
	if !bytes.Equal(cmdMsg[5:], cmdBatch) {
		t.Fatalf("command payload mismatch")
	}

	// Browser sends GL_MSG_REPLY back -> Unix client receives exact payload
	replyBody := make([]byte, 12)
	binary.LittleEndian.PutUint32(replyBody[0:4], 99)  // reqId
	binary.LittleEndian.PutUint32(replyBody[4:8], 0)   // status=OK
	binary.LittleEndian.PutUint32(replyBody[8:12], 0x500) // GL_INVALID_ENUM
	if err := ws.WriteMessage(websocket.BinaryMessage, encodeGLFrame(glMsgReply, connID, replyBody)); err != nil {
		t.Fatalf("ws write reply: %v", err)
	}

	_ = unixConn2.SetReadDeadline(time.Now().Add(2 * time.Second))
	if _, err := io.ReadFull(unixConn2, repLenBuf[:]); err != nil {
		t.Fatalf("unix read reply len: %v", err)
	}
	gotRep := make([]byte, binary.LittleEndian.Uint32(repLenBuf[:]))
	if _, err := io.ReadFull(unixConn2, gotRep); err != nil {
		t.Fatalf("unix read reply: %v", err)
	}
	if !bytes.Equal(gotRep, replyBody) {
		t.Fatalf("reply mismatch: got %x want %x", gotRep, replyBody)
	}

	// Closing Unix client must emit GL_MSG_CLOSE to browser
	_ = unixConn2.Close()
	_, closeMsg, err := ws.ReadMessage()
	if err != nil || len(closeMsg) != 5 || closeMsg[0] != glMsgClose {
		t.Fatalf("expected GL_MSG_CLOSE, got err=%v msg=%x", err, closeMsg)
	}
}

func TestGLHubRejectsForeignSession(t *testing.T) {
	hub := newGLHub(func(*http.Request) bool { return true }, func(sid string) bool { return sid == "owner" })
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/ws/gl?sid=intruder", nil)
	hub.HandleWS(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for foreign session, got %d", rec.Code)
	}
}

func TestGLHubZstdCompression(t *testing.T) {
	hub := newGLHub(func(*http.Request) bool { return true }, func(string) bool { return true })
	sockPath := filepath.Join(t.TempDir(), "gl-zstd.sock")
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go hub.RunUnix(ctx, sockPath)

	srv := httptest.NewServer(http.HandlerFunc(hub.HandleWS))
	defer srv.Close()

	wsURL := "ws" + strings.TrimPrefix(srv.URL, "http") + "?compress=zstd"
	ws, _, err := websocket.DefaultDialer.Dial(wsURL, nil)
	if err != nil {
		t.Fatalf("ws dial failed: %v", err)
	}
	defer ws.Close()

	var unixConn net.Conn
	for i := 0; i < 40; i++ {
		unixConn, err = net.Dial("unix", sockPath)
		if err == nil {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if err != nil {
		t.Fatalf("unix dial failed: %v", err)
	}
	defer unixConn.Close()

	_ = ws.SetReadDeadline(time.Now().Add(2 * time.Second))
	_, openMsg, err := ws.ReadMessage()
	if err != nil || len(openMsg) != 5 || openMsg[0] != glMsgOpen {
		t.Fatalf("expected GL_MSG_OPEN, got err=%v msg=%x", err, openMsg)
	}

	// Send a large compressible GL texture-like batch -> must arrive wrapped in MsgZstd
	bigArg := bytes.Repeat([]byte{0x41, 0x42, 0x43, 0x44}, 1024)
	batch := buildTestGLCmd(0x0075, bigArg)
	var hdr [4]byte
	binary.LittleEndian.PutUint32(hdr[:], uint32(len(batch)))
	if _, err := unixConn.Write(append(hdr[:], batch...)); err != nil {
		t.Fatalf("write batch: %v", err)
	}
	_, msg, err := ws.ReadMessage()
	if err != nil {
		t.Fatalf("read zstd gl frame: %v", err)
	}
	if len(msg) < 2 || msg[0] != MsgZstd || len(msg) >= len(batch) {
		t.Fatalf("expected compressed MsgZstd frame smaller than %d bytes, got first=%d len=%d", len(batch), msg[0], len(msg))
	}
	dec, err := decodeZstd(msg[1:])
	if err != nil || dec[0] != glMsgCmd || !bytes.Equal(dec[5:], batch) {
		t.Fatalf("decoded zstd GL frame mismatch: err=%v", err)
	}
}
