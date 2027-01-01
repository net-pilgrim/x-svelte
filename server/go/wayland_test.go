package main

import (
	"bytes"
	"context"
	"encoding/binary"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

func buildWLMsg(objID uint32, opcode uint16, body []byte) []byte {
	total := 8 + len(body)
	buf := make([]byte, total)
	binary.LittleEndian.PutUint32(buf[0:4], objID)
	binary.LittleEndian.PutUint32(buf[4:8], (uint32(total)<<16)|uint32(opcode))
	copy(buf[8:], body)
	return buf
}

func buildWLBind(regID, name uint32, iface string, version, newID uint32) []byte {
	strLen := len(iface) + 1
	padded := (strLen + 3) &^ 3
	body := make([]byte, 4+4+padded+8)
	binary.LittleEndian.PutUint32(body[0:4], name)
	binary.LittleEndian.PutUint32(body[4:8], uint32(strLen))
	copy(body[8:], iface)
	binary.LittleEndian.PutUint32(body[8+padded:12+padded], version)
	binary.LittleEndian.PutUint32(body[12+padded:16+padded], newID)
	return buildWLMsg(regID, 0, body)
}

func readWSDecoded(t *testing.T, ws *websocket.Conn) []byte {
	t.Helper()
	_ = ws.SetReadDeadline(time.Now().Add(2 * time.Second))
	_, data, err := ws.ReadMessage()
	if err != nil {
		t.Fatalf("ws read failed: %v", err)
	}
	if len(data) > 1 && data[0] == MsgZstd {
		dec, err := decodeZstd(data[1:])
		if err != nil {
			t.Fatalf("zstd decode failed: %v", err)
		}
		return dec
	}
	return data
}

func TestDetectVerticalScroll(t *testing.T) {
	const h = 64
	prev := make([]uint64, h)
	cur := make([]uint64, h)
	// Static top toolbar (0..3) and bottom statusbar (60..63), unique scrolling interior (4..59)
	for y := 0; y < h; y++ {
		prev[y] = uint64(0x1000 + y*17)
	}
	copy(cur[0:4], prev[0:4])
	copy(cur[60:64], prev[60:64])
	// Scroll content up by 8 rows (dy = -8): cur[y] = prev[y + 8] for y in [4..51]
	for y := 4; y <= 51; y++ {
		cur[y] = prev[y+8]
	}
	for y := 52; y < 60; y++ {
		cur[y] = uint64(0x9000 + y*31)
	}

	dy, top, bot, ok := detectVerticalScroll(prev, cur)
	if !ok {
		t.Fatalf("expected vertical scroll detection")
	}
	if dy != -8 || top != 4 || bot != 51 {
		t.Fatalf("expected dy=-8 band=[4..51], got dy=%d band=[%d..%d]", dy, top, bot)
	}

	// Uniform blank rows must not false-trigger scroll detection
	blank := make([]uint64, h)
	for i := range blank {
		blank[i] = 42
	}
	if _, _, _, ok := detectVerticalScroll(blank, blank); ok {
		t.Fatalf("uniform frames must not trigger scroll detection")
	}
}

func TestWaylandHubShmCommitScrollKeymapAndClipboard(t *testing.T) {
	hub := newWaylandHub(func(*http.Request) bool { return true }, func(string) bool { return true })
	sockPath := filepath.Join(t.TempDir(), "wayland-0")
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

	// Wait for unix listener and connect
	var uc *net.UnixConn
	for i := 0; i < 40; i++ {
		addr, _ := net.ResolveUnixAddr("unix", sockPath)
		uc, err = net.DialUnix("unix", nil, addr)
		if err == nil {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if err != nil {
		t.Fatalf("unix dial failed: %v", err)
	}
	defer uc.Close()

	// Expect wlMsgConnect with valid clientID and non-zero peer PID
	connMsg := readWSDecoded(t, ws)
	if len(connMsg) != 9 || connMsg[0] != wlMsgConnect {
		t.Fatalf("expected wlMsgConnect, got %x", connMsg)
	}
	clientID := binary.BigEndian.Uint32(connMsg[1:5])
	peerPID := binary.BigEndian.Uint32(connMsg[5:9])
	if clientID == 0 || peerPID == 0 {
		t.Fatalf("expected non-zero clientID/pid, got id=%d pid=%d", clientID, peerPID)
	}

	// Browser uploads XKB keymap and host clipboard text
	keymapText := "xkb_keymap { /* test */ };"
	if err := ws.WriteMessage(websocket.BinaryMessage, append([]byte{wlMsgKeymap}, []byte(keymapText)...)); err != nil {
		t.Fatalf("write keymap: %v", err)
	}
	if err := ws.WriteMessage(websocket.BinaryMessage, append([]byte{wlMsgClipboardText}, []byte("hello-wayland")...)); err != nil {
		t.Fatalf("write clipboard: %v", err)
	}

	// Create 64x64 SHM backing file with distinct rows (XRGB8888: B,G,R,X)
	const w, h = 64, 64
	const poolSize = w * h * 4
	shmFile, err := os.CreateTemp(t.TempDir(), "wl-shm-*")
	if err != nil {
		t.Fatalf("create shm file: %v", err)
	}
	defer shmFile.Close()
	frame1 := make([]byte, poolSize)
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			off := (y*w + x) * 4
			frame1[off] = byte((x + y) & 0xff)   // B
			frame1[off+1] = byte((y * 3) & 0xff) // G
			frame1[off+2] = byte((x * 5) & 0xff) // R
			frame1[off+3] = 0x00                 // X (must become A=255 for XRGB8888)
		}
	}
	if _, err := shmFile.Write(frame1); err != nil {
		t.Fatalf("write shm frame1: %v", err)
	}

	// Send get_registry(2) + bind wl_compositor(3) + bind wl_shm(4) + create_surface(5)
	var setup []byte
	var arg4 [4]byte
	binary.LittleEndian.PutUint32(arg4[:], 2)
	setup = append(setup, buildWLMsg(1, 1, arg4[:])...) // wl_display.get_registry(2)
	setup = append(setup, buildWLBind(2, 1, "wl_compositor", 5, 3)...)
	setup = append(setup, buildWLBind(2, 2, "wl_shm", 1, 4)...)
	binary.LittleEndian.PutUint32(arg4[:], 5)
	setup = append(setup, buildWLMsg(3, 0, arg4[:])...) // wl_compositor.create_surface(5)
	if _, err := uc.Write(setup); err != nil {
		t.Fatalf("write setup: %v", err)
	}

	// Send wl_shm.create_pool(id=6, size=poolSize) with SCM_RIGHTS fd
	var poolBody [8]byte
	binary.LittleEndian.PutUint32(poolBody[0:4], 6)
	binary.LittleEndian.PutUint32(poolBody[4:8], uint32(poolSize))
	poolMsg := buildWLMsg(4, 0, poolBody[:])
	if _, _, err := uc.WriteMsgUnix(poolMsg, syscall.UnixRights(int(shmFile.Fd())), nil); err != nil {
		t.Fatalf("write create_pool with fd: %v", err)
	}

	// Create buffer(id=7), attach(7), damage_buffer(0,0,64,64), commit
	var bufBody [24]byte
	binary.LittleEndian.PutUint32(bufBody[0:4], 7)
	binary.LittleEndian.PutUint32(bufBody[4:8], 0)
	binary.LittleEndian.PutUint32(bufBody[8:12], w)
	binary.LittleEndian.PutUint32(bufBody[12:16], h)
	binary.LittleEndian.PutUint32(bufBody[16:20], w*4)
	binary.LittleEndian.PutUint32(bufBody[20:24], wlFormatXRGB8888)

	var attachBody [12]byte
	binary.LittleEndian.PutUint32(attachBody[0:4], 7)
	var dmgBody [16]byte
	binary.LittleEndian.PutUint32(dmgBody[8:12], w)
	binary.LittleEndian.PutUint32(dmgBody[12:16], h)

	var commitSeq []byte
	commitSeq = append(commitSeq, buildWLMsg(6, 0, bufBody[:])...)
	// Destroy wl_shm_pool immediately (standard Wayland client pattern) — buffer must remain valid
	commitSeq = append(commitSeq, buildWLMsg(6, 1, nil)...)
	commitSeq = append(commitSeq, buildWLMsg(5, 1, attachBody[:])...)
	commitSeq = append(commitSeq, buildWLMsg(5, 9, dmgBody[:])...)
	commitSeq = append(commitSeq, buildWLMsg(5, 6, nil)...)
	if _, err := uc.Write(commitSeq); err != nil {
		t.Fatalf("write commit1: %v", err)
	}

	// Browser must receive wlMsgShmBlit (among forwarded wlMsgData frames)
	var blit1 []byte
	for i := 0; i < 6; i++ {
		msg := readWSDecoded(t, ws)
		if msg[0] == wlMsgShmBlit {
			blit1 = msg
			break
		}
	}
	if blit1 == nil {
		t.Fatalf("expected wlMsgShmBlit on first commit")
	}
	if binary.BigEndian.Uint32(blit1[5:9]) != 5 || blit1[22] != wlCodecRGBA {
		t.Fatalf("unexpected blit header: surf=%d codec=%d", binary.BigEndian.Uint32(blit1[5:9]), blit1[22])
	}
	// Verify pixel (1,2) BGRX -> RGBA with A=255
	pxOff := 23 + (2*w+1)*4
	if blit1[pxOff] != 5 || blit1[pxOff+1] != 6 || blit1[pxOff+2] != 3 || blit1[pxOff+3] != 255 {
		t.Fatalf("unexpected RGBA pixel at (1,2): %v", blit1[pxOff:pxOff+4])
	}

	// Unix client must immediately receive wl_buffer.release(id=7, opcode=0)
	_ = uc.SetReadDeadline(time.Now().Add(2 * time.Second))
	var rel [8]byte
	if _, err := io.ReadFull(uc, rel[:]); err != nil {
		t.Fatalf("read wl_buffer.release failed: %v", err)
	}
	if binary.LittleEndian.Uint32(rel[0:4]) != 7 || (binary.LittleEndian.Uint32(rel[4:8])&0xffff) != 0 {
		t.Fatalf("unexpected wl_buffer.release: %x", rel)
	}

	// Second commit: scroll frame1 up by 10 rows -> must emit wlMsgScrollCopy + bottom 10-row strip blit
	frame2 := make([]byte, poolSize)
	copy(frame2[:(h-10)*w*4], frame1[10*w*4:])
	for y := h - 10; y < h; y++ {
		for x := 0; x < w; x++ {
			off := (y*w + x) * 4
			frame2[off] = 0xaa
			frame2[off+1] = byte(y)
			frame2[off+2] = byte(x)
			frame2[off+3] = 0xff
		}
	}
	if _, err := shmFile.WriteAt(frame2, 0); err != nil {
		t.Fatalf("write shm frame2: %v", err)
	}
	var commit2 []byte
	commit2 = append(commit2, buildWLMsg(5, 1, attachBody[:])...)
	commit2 = append(commit2, buildWLMsg(5, 9, dmgBody[:])...)
	commit2 = append(commit2, buildWLMsg(5, 6, nil)...)
	if _, err := uc.Write(commit2); err != nil {
		t.Fatalf("write commit2: %v", err)
	}

	sawScroll := false
	sawStrip := false
	for i := 0; i < 6 && (!sawScroll || !sawStrip); i++ {
		msg := readWSDecoded(t, ws)
		if msg[0] == wlMsgScrollCopy {
			sawScroll = true
			srcY := binary.BigEndian.Uint16(msg[13:15])
			dstY := binary.BigEndian.Uint16(msg[15:17])
			copyH := binary.BigEndian.Uint16(msg[17:19])
			if srcY != 10 || dstY != 0 || copyH != h-10 {
				t.Fatalf("unexpected scroll copy: srcY=%d dstY=%d copyH=%d", srcY, dstY, copyH)
			}
		} else if msg[0] == wlMsgShmBlit {
			sawStrip = true
			dstY := binary.BigEndian.Uint16(msg[15:17])
			rh := binary.BigEndian.Uint16(msg[19:21])
			if dstY != h-10 || rh != 10 {
				t.Fatalf("expected bottom 10-row strip, got dstY=%d rh=%d", dstY, rh)
			}
		}
	}
	if !sawScroll || !sawStrip {
		t.Fatalf("expected both wlMsgScrollCopy and strip wlMsgShmBlit (scroll=%v strip=%v)", sawScroll, sawStrip)
	}
	// Drain second wl_buffer.release
	if _, err := io.ReadFull(uc, rel[:]); err != nil {
		t.Fatalf("read second release: %v", err)
	}

	// Browser requests keymap FD delivery -> Unix client receives SCM_RIGHTS keymap FD
	var sendKM [9]byte
	sendKM[0] = wlMsgSendKeymap
	binary.BigEndian.PutUint32(sendKM[1:5], clientID)
	binary.BigEndian.PutUint32(sendKM[5:9], 42)
	if err := ws.WriteMessage(websocket.BinaryMessage, sendKM[:]); err != nil {
		t.Fatalf("write wlMsgSendKeymap: %v", err)
	}
	kmBuf := make([]byte, 64)
	oob := make([]byte, syscall.CmsgSpace(4))
	_ = uc.SetReadDeadline(time.Now().Add(2 * time.Second))
	kn, oobn, _, _, err := uc.ReadMsgUnix(kmBuf, oob)
	if err != nil || kn < 16 {
		t.Fatalf("read wl_keyboard.keymap failed: n=%d err=%v", kn, err)
	}
	if binary.LittleEndian.Uint32(kmBuf[0:4]) != 42 || binary.LittleEndian.Uint32(kmBuf[8:12]) != 1 {
		t.Fatalf("unexpected keymap header: %x", kmBuf[:kn])
	}
	scms, err := syscall.ParseSocketControlMessage(oob[:oobn])
	if err != nil || len(scms) == 0 {
		t.Fatalf("expected SCM_RIGHTS keymap fd: %v", err)
	}
	fds, err := syscall.ParseUnixRights(&scms[0])
	if err != nil || len(fds) != 1 {
		t.Fatalf("expected 1 keymap fd: %v", err)
	}
	kmFile := os.NewFile(uintptr(fds[0]), "km")
	kmGot, _ := io.ReadAll(kmFile)
	_ = kmFile.Close()
	if !bytes.HasPrefix(kmGot, []byte(keymapText)) {
		t.Fatalf("unexpected keymap fd contents: %q", string(kmGot))
	}

	// Unix client calls wl_data_offer.receive(0xff000000, opcode 1) with a pipe FD -> receives "hello-wayland"
	pr, pw, err := os.Pipe()
	if err != nil {
		t.Fatalf("pipe failed: %v", err)
	}
	defer pr.Close()
	recvMsg := encodeWLStringMsg(0xff000000, 1, "text/plain;charset=utf-8")
	if _, _, err := uc.WriteMsgUnix(recvMsg, syscall.UnixRights(int(pw.Fd())), nil); err != nil {
		_ = pw.Close()
		t.Fatalf("write wl_data_offer.receive: %v", err)
	}
	_ = pw.Close()
	_ = pr.SetReadDeadline(time.Now().Add(2 * time.Second))
	clipGot, err := io.ReadAll(pr)
	if err != nil || string(clipGot) != "hello-wayland" {
		t.Fatalf("expected clipboard 'hello-wayland', got %q (err=%v)", string(clipGot), err)
	}
}

func TestWaylandHubRejectsForeignSession(t *testing.T) {
	hub := newWaylandHub(func(*http.Request) bool { return true }, func(sid string) bool { return sid == "owner" })
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/ws/wayland", nil)
	hub.HandleWS(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for foreign session, got %d", rec.Code)
	}
}
