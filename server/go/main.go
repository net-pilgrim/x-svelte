package main

import (
	"bytes"
	"context"
	"compress/flate"
	"crypto/rand"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"log"
	"mime"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/gorilla/websocket"
	"github.com/klauspost/compress/zstd"
)

const (
	MsgConnect     byte = 1
	MsgData        byte = 2
	MsgDisconnect  byte = 3
	MsgAck         byte = 4
	MsgCheckpoint  byte = 5
	MsgRestore     byte = 6
	MsgWalFrame    byte = 7
	MsgRestoreDone byte = 8
	MsgZstd        byte = 9

	zstdMinBytes      = 128
	sessionCookieName = "x_svelte_sid"
	maxWalBytes             = 32 * 1024 * 1024
	maxInFlightUnackedBytes = 8 * 1024 * 1024
	glxSwapPaceInterval     = 16 * time.Millisecond
	maxWsMessageBytes       = 64 * 1024 * 1024
	maxUploadBytes    = 100 * 1024 * 1024
	wsWriteWait       = 15 * time.Second
	wsPongWait        = 75 * time.Second
	wsPingPeriod      = 30 * time.Second
)

type walEntry struct {
	seq  uint64
	data []byte
}

type Hub struct {
	mu              sync.RWMutex
	writeMu         sync.Mutex
	walCond         *sync.Cond
	browserConns    map[*websocket.Conn]bool
	x11Clients      map[uint32]net.Conn
	nextClientID    uint32
	ownerSessionID  string
	wal             []walEntry
	walBytes        int
	walSeq          uint64
	lastAckedWalSeq uint64
	checkpointSeq   uint64
	checkpointData  []byte
	onReset         func()
}

type browserTarget struct {
	conn    *websocket.Conn
	useZstd bool
}

func newHub() *Hub {
	h := &Hub{
		browserConns: make(map[*websocket.Conn]bool),
		x11Clients:   make(map[uint32]net.Conn),
	}
	h.walCond = sync.NewCond(&h.mu)
	return h
}

type BridgeConfig struct {
	DisplayNum     int
	IPPPort        int
	StaticDir      string
	FilesRoot      string
	AllowedOrigins []string
	AudioRate      int
	AudioChannels  int
	WaylandSocket  string
}

type BridgeApp struct {
	cfg          BridgeConfig
	hub          *Hub
	audio        *AudioHub
	gl           *GLHub
	wl           *WaylandHub
	printers     *printStore
	wsUpgrader   websocket.Upgrader
	zstdUpgrader websocket.Upgrader

	launchedMu   sync.Mutex
	launchedCmds []*exec.Cmd
}

func newBridgeApp(cfg BridgeConfig) *BridgeApp {
	printers := newPrintStore()
	h := newHub()
	h.onReset = printers.clear

	originCheck := func(r *http.Request) bool {
		return checkOriginFor(r, cfg.AllowedOrigins)
	}
	return &BridgeApp{
		cfg:          cfg,
		hub:          h,
		audio:        newAudioHub(cfg.AudioRate, cfg.AudioChannels, originCheck, h.allowsSession),
		gl:           newGLHub(originCheck, h.allowsSession),
		wl:           newWaylandHub(originCheck, h.allowsSession),
		printers:     printers,
		wsUpgrader:   websocket.Upgrader{CheckOrigin: originCheck, EnableCompression: true},
		zstdUpgrader: websocket.Upgrader{CheckOrigin: originCheck, EnableCompression: false},
	}
}

func (app *BridgeApp) checkOrigin(r *http.Request) bool {
	return checkOriginFor(r, app.cfg.AllowedOrigins)
}

func (app *BridgeApp) checkSameOriginAPI(r *http.Request) bool {
	return checkSameOriginAPIFor(r, app.cfg.AllowedOrigins)
}

func isLoopbackHost(host string) bool {
	return host == "localhost" || host == "127.0.0.1" || host == "::1"
}

func hostOnly(hostport string) string {
	if h, _, err := net.SplitHostPort(hostport); err == nil {
		return h
	}
	return hostport
}

func isHTTPS(r *http.Request) bool {
	return r.TLS != nil || strings.EqualFold(r.Header.Get("X-Forwarded-Proto"), "https")
}

func checkOriginFor(r *http.Request, allowed []string) bool {
	origin := r.Header.Get("Origin")
	if origin == "" {
		// Non-browser clients (CLI/tests) omit Origin; browsers always send it on WS upgrade.
		return true
	}
	u, err := url.Parse(origin)
	if err != nil || u.Host == "" {
		return false
	}
	for _, a := range allowed {
		if strings.EqualFold(origin, a) {
			return true
		}
	}
	if strings.EqualFold(u.Host, r.Host) {
		return true
	}
	if isLoopbackHost(u.Hostname()) && isLoopbackHost(hostOnly(r.Host)) {
		return true
	}
	return false
}

func checkSameOriginAPIFor(r *http.Request, allowed []string) bool {
	if r.Header.Get("Origin") != "" {
		return checkOriginFor(r, allowed)
	}
	if strings.EqualFold(r.Header.Get("Sec-Fetch-Site"), "cross-site") {
		return false
	}
	return true
}

func isValidSessionID(sid string) bool {
	if len(sid) < 32 || len(sid) > 128 {
		return false
	}
	_, err := hex.DecodeString(sid)
	return err == nil
}

const wsSessionProtocolPrefix = "x-svelte-sid."

func readSessionCookie(r *http.Request) string {
	c, err := r.Cookie(sessionCookieName)
	if err != nil || !isValidSessionID(c.Value) {
		return ""
	}
	return c.Value
}

func readSessionProtocol(r *http.Request) (string, string) {
	for _, p := range websocket.Subprotocols(r) {
		if strings.HasPrefix(p, wsSessionProtocolPrefix) {
			candidate := strings.TrimPrefix(p, wsSessionProtocolPrefix)
			if isValidSessionID(candidate) {
				return candidate, p
			}
		}
	}
	return "", ""
}

func resolveRequestSession(r *http.Request) (string, string) {
	sessionID := readSessionCookie(r)
	protoSID, selectedProto := readSessionProtocol(r)
	if sessionID == "" {
		sessionID = protoSID
	}
	return sessionID, selectedProto
}

func ensureSessionCookie(w http.ResponseWriter, r *http.Request) string {
	if sid := readSessionCookie(r); sid != "" {
		return sid
	}
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		log.Printf("[Session] Failed to generate session ID: %v", err)
		return ""
	}
	sid := hex.EncodeToString(raw)
	http.SetCookie(w, &http.Cookie{
		Name:     sessionCookieName,
		Value:    sid,
		Path:     "/",
		MaxAge:   86400 * 30,
		HttpOnly: true,
		Secure:   isHTTPS(r),
		SameSite: http.SameSiteLaxMode,
	})
	return sid
}

var zstdEncoder *zstd.Encoder

func init() {
	var err error
	zstdEncoder, err = zstd.NewWriter(
		nil,
		zstd.WithEncoderLevel(zstd.SpeedFastest),
		zstd.WithEncoderConcurrency(2),
		zstd.WithWindowSize(128*1024),
	)
	if err != nil {
		panic(fmt.Sprintf("zstd encoder init: %v", err))
	}
}

func encodeZstdFrame(data []byte) []byte {
	if len(data) < zstdMinBytes || data[0] == MsgImageBlit {
		return data
	}
	dst := make([]byte, 1, 1+len(data)/2)
	dst[0] = MsgZstd
	dst = zstdEncoder.EncodeAll(data, dst)
	if len(dst) < len(data) {
		return dst
	}
	return data
}

func decodeZstd(src []byte) ([]byte, error) {
	dec, err := zstd.NewReader(bytes.NewReader(src), zstd.WithDecoderConcurrency(1), zstd.WithDecoderMaxMemory(maxWsMessageBytes))
	if err != nil {
		return nil, err
	}
	defer dec.Close()
	out, err := io.ReadAll(io.LimitReader(dec, maxWsMessageBytes+1))
	if err != nil {
		return nil, err
	}
	if len(out) > maxWsMessageBytes {
		return nil, fmt.Errorf("zstd payload exceeds %d bytes", maxWsMessageBytes)
	}
	return out, nil
}

func writeWSFrame(conn *websocket.Conn, useZstd bool, data []byte) error {
	if useZstd {
		data = encodeZstdFrame(data)
	}
	return conn.WriteMessage(websocket.BinaryMessage, data)
}

func (h *Hub) ownerSession() string {
	h.mu.RLock()
	defer h.mu.RUnlock()
	return h.ownerSessionID
}

func (h *Hub) allowsSession(sid string) bool {
	h.mu.RLock()
	defer h.mu.RUnlock()
	if h.ownerSessionID == "" || len(h.browserConns) == 0 {
		return true
	}
	return sid == h.ownerSessionID
}

func (h *Hub) resetSessionLocked(preserveOwner bool) {
	for id, xConn := range h.x11Clients {
		delete(h.x11Clients, id)
		_ = xConn.Close()
	}
	h.wal = nil
	h.walBytes = 0
	h.checkpointData = nil
	if h.onReset != nil {
		h.onReset()
	}
	if preserveOwner {
		h.checkpointSeq = h.walSeq
		h.lastAckedWalSeq = h.walSeq
	} else {
		h.walSeq = 0
		h.lastAckedWalSeq = 0
		h.checkpointSeq = 0
		h.ownerSessionID = ""
	}
	h.walCond.Broadcast()
}

func (h *Hub) registerBrowser(conn *websocket.Conn, sessionID string, useZstd bool) error {
	h.writeMu.Lock()
	defer h.writeMu.Unlock()

	h.mu.Lock()
	if sessionID != "" && h.ownerSessionID != "" && h.ownerSessionID != sessionID && len(h.browserConns) > 0 {
		h.mu.Unlock()
		_ = conn.WriteControl(
			websocket.CloseMessage,
			websocket.FormatCloseMessage(4003, "Session owned by another browser"),
			time.Now().Add(time.Second),
		)
		_ = conn.Close()
		return fmt.Errorf("session owned by another browser")
	}

	canRestore := sessionID != "" &&
		h.ownerSessionID == sessionID &&
		(len(h.x11Clients) > 0 || len(h.checkpointData) > 0 || len(h.wal) > 0)

	// Ensure single active browser: close any previous browser tabs with custom code 4001
	for oldConn := range h.browserConns {
		delete(h.browserConns, oldConn)
		_ = oldConn.WriteControl(
			websocket.CloseMessage,
			websocket.FormatCloseMessage(4001, "Session superseded by another tab"),
			time.Now().Add(time.Second),
		)
		_ = oldConn.Close()
	}

	if canRestore {
		cpSeq := h.checkpointSeq
		ackSeq := h.lastAckedWalSeq
		curSeq := h.walSeq
		cpData := make([]byte, len(h.checkpointData))
		copy(cpData, h.checkpointData)
		replay := make([]walEntry, 0, len(h.wal))
		for _, e := range h.wal {
			if e.seq > cpSeq {
				replay = append(replay, e)
			}
		}
		h.mu.Unlock()

		// Send MsgRestore + WAL tail + MsgRestoreDone before admitting live frames.
		restorePkt := make([]byte, 1+8+8+len(cpData))
		restorePkt[0] = MsgRestore
		binary.BigEndian.PutUint64(restorePkt[1:9], cpSeq)
		binary.BigEndian.PutUint64(restorePkt[9:17], ackSeq)
		copy(restorePkt[17:], cpData)
		if err := writeWSFrame(conn, useZstd, restorePkt); err != nil {
			_ = conn.Close()
			return err
		}

		for _, e := range replay {
			walPkt := make([]byte, 1+8+len(e.data))
			walPkt[0] = MsgWalFrame
			binary.BigEndian.PutUint64(walPkt[1:9], e.seq)
			copy(walPkt[9:], e.data)
			if err := writeWSFrame(conn, useZstd, walPkt); err != nil {
				_ = conn.Close()
				return err
			}
		}

		donePkt := make([]byte, 1+8)
		donePkt[0] = MsgRestoreDone
		binary.BigEndian.PutUint64(donePkt[1:9], curSeq)
		if err := writeWSFrame(conn, useZstd, donePkt); err != nil {
			_ = conn.Close()
			return err
		}

		h.mu.Lock()
		h.browserConns[conn] = useZstd
		h.walCond.Broadcast()
		h.mu.Unlock()
		log.Printf("[Hub] Restored session for browser (cpSeq=%d, ackSeq=%d, walReplay=%d, clients=%d, zstd=%t)",
			cpSeq, ackSeq, len(replay), len(h.x11Clients), useZstd)
		return nil
	}

	// Fresh session or different browser after prior browser disconnected: reset orphaned X11 clients.
	if len(h.x11Clients) > 0 || len(h.checkpointData) > 0 || len(h.wal) > 0 {
		log.Printf("[Hub] Resetting %d orphaned X11 clients for fresh session", len(h.x11Clients))
		h.resetSessionLocked(false)
	}
	if sessionID != "" {
		h.ownerSessionID = sessionID
	}
	h.browserConns[conn] = useZstd
	h.walCond.Broadcast()
	h.mu.Unlock()
	log.Printf("[Hub] Active browser session connected (single-session enforced, zstd=%t)", useZstd)
	return nil
}

func (h *Hub) unregisterBrowser(conn *websocket.Conn) {
	h.mu.Lock()
	defer h.mu.Unlock()
	delete(h.browserConns, conn)
	_ = conn.Close()
	h.walCond.Broadcast()
	log.Printf("[Hub] Browser disconnected (total browsers: %d, live x11 clients preserved: %d)",
		len(h.browserConns), len(h.x11Clients))
}

func (h *Hub) handleAck(walSeq uint64) {
	h.mu.Lock()
	if walSeq > h.lastAckedWalSeq {
		h.lastAckedWalSeq = walSeq
		h.walCond.Broadcast()
	}
	h.mu.Unlock()
}

func (h *Hub) handleCheckpoint(walSeq uint64, data []byte) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if walSeq < h.checkpointSeq {
		return
	}
	cp := make([]byte, len(data))
	copy(cp, data)
	h.checkpointData = cp
	h.checkpointSeq = walSeq
	if walSeq > h.lastAckedWalSeq {
		h.lastAckedWalSeq = walSeq
	}

	// Truncate WAL entries covered by this checkpoint
	keepIdx := 0
	for keepIdx < len(h.wal) && h.wal[keepIdx].seq <= walSeq {
		h.walBytes -= len(h.wal[keepIdx].data)
		keepIdx++
	}
	if keepIdx > 0 {
		remaining := make([]walEntry, len(h.wal)-keepIdx)
		copy(remaining, h.wal[keepIdx:])
		h.wal = remaining
	}
	if h.walBytes < 0 {
		h.walBytes = 0
	}
	h.walCond.Broadcast()
}

func (h *Hub) unackedBytesLocked() int {
	total := 0
	for i := len(h.wal) - 1; i >= 0; i-- {
		if h.wal[i].seq <= h.lastAckedWalSeq {
			break
		}
		total += len(h.wal[i].data)
	}
	return total
}

func (h *Hub) snapshotBrowsersLocked() []browserTarget {
	conns := make([]browserTarget, 0, len(h.browserConns))
	for conn, useZstd := range h.browserConns {
		conns = append(conns, browserTarget{conn: conn, useZstd: useZstd})
	}
	return conns
}

func writeToBrowsers(conns []browserTarget, data []byte, label string) {
	for _, t := range conns {
		_ = t.conn.SetWriteDeadline(time.Now().Add(wsWriteWait))
		if err := writeWSFrame(t.conn, t.useZstd, data); err != nil {
			log.Printf("[Hub] Error writing %s to browser: %v", label, err)
			_ = t.conn.Close()
		}
	}
}

func (h *Hub) recordAndBroadcast(clientID uint32, data []byte, allowBackpressure bool) {
	// Apply TCP backpressure when disconnected & WAL is full, OR when a slow browser exceeds maxInFlightUnackedBytes.
	if allowBackpressure {
		h.mu.Lock()
		for h.ownerSessionID != "" {
			if _, alive := h.x11Clients[clientID]; !alive {
				h.mu.Unlock()
				return
			}
			disconnectedFull := len(h.browserConns) == 0 && h.walBytes >= maxWalBytes
			slowBrowserFull := len(h.browserConns) > 0 && h.unackedBytesLocked() >= maxInFlightUnackedBytes
			if !disconnectedFull && !slowBrowserFull {
				break
			}
			h.walCond.Wait()
		}
		h.mu.Unlock()
	}

	h.writeMu.Lock()
	defer h.writeMu.Unlock()

	h.mu.Lock()
	if h.ownerSessionID != "" {
		h.walSeq++
		entryData := make([]byte, len(data))
		copy(entryData, data)
		h.wal = append(h.wal, walEntry{seq: h.walSeq, data: entryData})
		h.walBytes += len(entryData)
		// Cap WAL in memory if a connected client is not checkpointing.
		for len(h.browserConns) > 0 && h.walBytes > maxWalBytes && len(h.wal) > 1 {
			h.walBytes -= len(h.wal[0].data)
			h.wal = h.wal[1:]
		}
	}

	conns := h.snapshotBrowsersLocked()
	h.mu.Unlock()

	writeToBrowsers(conns, data, "frame")
}

func (h *Hub) hasZstdBrowser() bool {
	h.mu.RLock()
	defer h.mu.RUnlock()
	if len(h.browserConns) == 0 {
		return false
	}
	for _, useZstd := range h.browserConns {
		if !useZstd {
			return false
		}
	}
	return true
}

func (h *Hub) broadcastEphemeral(data []byte) {
	h.writeMu.Lock()
	defer h.writeMu.Unlock()

	h.mu.RLock()
	conns := h.snapshotBrowsersLocked()
	h.mu.RUnlock()

	writeToBrowsers(conns, data, "ephemeral frame")
}

func (h *Hub) registerX11Client(conn net.Conn) uint32 {
	h.mu.Lock()
	id := atomic.AddUint32(&h.nextClientID, 1)
	h.x11Clients[id] = conn
	h.mu.Unlock()

	log.Printf("[Hub] Registered X11 client #%d from %v", id, conn.RemoteAddr())

	msg := make([]byte, 5)
	msg[0] = MsgConnect
	binary.BigEndian.PutUint32(msg[1:5], id)
	h.recordAndBroadcast(id, msg, false)
	return id
}

func (h *Hub) unregisterX11Client(id uint32) {
	h.mu.Lock()
	conn, exists := h.x11Clients[id]
	if exists {
		delete(h.x11Clients, id)
		_ = conn.Close()
		h.walCond.Broadcast()
	}
	h.mu.Unlock()

	if exists {
		log.Printf("[Hub] Unregistered X11 client #%d", id)
		msg := make([]byte, 5)
		msg[0] = MsgDisconnect
		binary.BigEndian.PutUint32(msg[1:5], id)
		h.recordAndBroadcast(id, msg, false)
	}
}

func (h *Hub) sendToX11Client(id uint32, payload []byte) {
	h.mu.RLock()
	conn, ok := h.x11Clients[id]
	h.mu.RUnlock()
	if ok && conn != nil {
		_, err := conn.Write(payload)
		if err != nil {
			log.Printf("[Hub] Error writing to X11 client #%d: %v", id, err)
			h.unregisterX11Client(id)
		}
	}
}

func (app *BridgeApp) handleX11Connection(conn net.Conn) {
	clientID := app.hub.registerX11Client(conn)
	defer app.hub.unregisterX11Client(clientID)

	proc := newX11StreamProcessor(clientID)
	var lastSwapAt time.Time
	smallBufApplied := false

	buf := make([]byte, 65536)
	for {
		n, err := conn.Read(buf)
		if n > 0 {
			sawSwap := false
			proc.feed(buf[:n], app.hub.hasZstdBrowser(), func(frame []byte, isSwap bool) {
				if isSwap {
					sawSwap = true
				}
				app.hub.recordAndBroadcast(clientID, frame, true)
			})

			// Pace uncapped indirect GLX SwapBuffers loops to ~60Hz so motion stays smooth and CPU stays low
			if sawSwap {
				if !smallBufApplied {
					smallBufApplied = true
					if uc, ok := conn.(*net.UnixConn); ok {
						_ = uc.SetReadBuffer(4096)
					} else if tc, ok := conn.(*net.TCPConn); ok {
						_ = tc.SetReadBuffer(4096)
					}
				}
				now := time.Now()
				if !lastSwapAt.IsZero() {
					if wait := glxSwapPaceInterval - now.Sub(lastSwapAt); wait > 0 {
						time.Sleep(wait)
					}
				}
				lastSwapAt = time.Now()
			}
		}
		if err != nil {
			if err != io.EOF {
				log.Printf("[X11] Client #%d read error: %v", clientID, err)
			}
			break
		}
	}
}

func (app *BridgeApp) handleWS(w http.ResponseWriter, r *http.Request) {
	sessionID, selectedProto := resolveRequestSession(r)
	useZstd := strings.EqualFold(r.URL.Query().Get("compress"), "zstd")
	up := app.wsUpgrader
	if useZstd {
		up = app.zstdUpgrader
	}
	var respHeader http.Header
	if selectedProto != "" {
		respHeader = http.Header{"Sec-WebSocket-Protocol": []string{selectedProto}}
	}
	ws, err := up.Upgrade(w, r, respHeader)
	if err != nil {
		log.Printf("[WS] Upgrade error: %v", err)
		return
	}
	ws.SetReadLimit(maxWsMessageBytes)
	if !useZstd {
		ws.EnableWriteCompression(true)
		_ = ws.SetCompressionLevel(flate.BestSpeed)
	}
	_ = ws.SetReadDeadline(time.Now().Add(wsPongWait))
	ws.SetPongHandler(func(string) error {
		return ws.SetReadDeadline(time.Now().Add(wsPongWait))
	})
	if err := app.hub.registerBrowser(ws, sessionID, useZstd); err != nil {
		log.Printf("[WS] Session rejected: %v", err)
		return
	}
	defer app.hub.unregisterBrowser(ws)

	stopPing := make(chan struct{})
	defer close(stopPing)
	go func() {
		ticker := time.NewTicker(wsPingPeriod)
		defer ticker.Stop()
		for {
			select {
			case <-ticker.C:
				app.hub.writeMu.Lock()
				_ = ws.SetWriteDeadline(time.Now().Add(wsWriteWait))
				err := ws.WriteMessage(websocket.PingMessage, nil)
				app.hub.writeMu.Unlock()
				if err != nil {
					_ = ws.Close()
					return
				}
			case <-stopPing:
				return
			}
		}
	}()

	for {
		msgType, data, err := ws.ReadMessage()
		if err != nil {
			break
		}
		if msgType != websocket.BinaryMessage || len(data) < 2 {
			continue
		}
		if data[0] == MsgZstd {
			decoded, err := decodeZstd(data[1:])
			if err != nil {
				log.Printf("[WS] Invalid zstd frame: %v", err)
				continue
			}
			data = decoded
		}
		if len(data) < 5 {
			continue
		}

		op := data[0]
		switch op {
		case MsgData:
			targetClientID := binary.BigEndian.Uint32(data[1:5])
			app.hub.sendToX11Client(targetClientID, data[5:])
		case MsgDisconnect:
			targetClientID := binary.BigEndian.Uint32(data[1:5])
			app.hub.unregisterX11Client(targetClientID)
		case MsgAck:
			if len(data) >= 9 {
				app.hub.handleAck(binary.BigEndian.Uint64(data[1:9]))
			}
		case MsgCheckpoint:
			if len(data) >= 9 {
				app.hub.handleCheckpoint(binary.BigEndian.Uint64(data[1:9]), data[9:])
			}
		}
	}
}

func (app *BridgeApp) handleLaunch(w http.ResponseWriter, r *http.Request) {
	if !app.checkSameOriginAPI(r) {
		http.Error(w, "forbidden origin", http.StatusForbidden)
		return
	}
	displayNum := app.cfg.DisplayNum
	ippPort := app.cfg.IPPPort
	appName := r.URL.Query().Get("app")
	if appName == "" {
		http.Error(w, "missing app param", http.StatusBadRequest)
		return
	}

	// Resolve tk_demo.tcl location
	tkScript := "/app/scripts/tk_demo.tcl"
	if _, err := os.Stat(tkScript); os.IsNotExist(err) {
		if _, err := os.Stat("scripts/tk_demo.tcl"); err == nil {
			tkScript = "scripts/tk_demo.tcl"
		} else if _, err := os.Stat("../../scripts/tk_demo.tcl"); err == nil {
			tkScript = "../../scripts/tk_demo.tcl"
		}
		if abs, err := filepath.Abs(tkScript); err == nil {
			tkScript = abs
		}
	}

	// Security: only allow safe known demo binaries or simple args
	allowed := map[string][]string{
		"xmessage":     {"xmessage", "-center", "Hello from X11 on Svelte 5!"},
		"xeyes":        {"xeyes"},
		"xdpyinfo":     {"xdpyinfo"},
		"xprop":        {"xprop", "-root"},
		"xev":          {"xev"},
		"xlsclients":   {"xlsclients"},
		"xcalc":        {"xcalc"},
		"xterm":        {"xterm"},
		"top":          {"xterm", "-title", "xterm (top)", "-e", "top"},
		"mc":           {"xterm", "-title", "xterm (Midnight Commander)", "-e", "mc"},
		"xlogo":        {"xlogo"},
		"xclock":       {"xclock"},
		"xclock-dig":   {"xclock", "-digital", "-update", "1"},
		"xload":        {"xload"},
		"xedit":        {"xedit", "-xrm", "*geometry: 500x400"},
		"xgc":          {"xgc"},
		"oneko":        {"oneko"},
		"xosview":      {"xosview"},
		"tk_demo":      {"wish", tkScript},
		"wish":         {"wish"},
		"wine_mine":    {"wine", "winemine.exe"},
		"winemine":     {"wine", "winemine.exe"},
		"wine_notepad": {"wine", "notepad.exe"},
		"notepad":      {"wine", "notepad.exe"},
		"wine_wordpad": {"wine", "wordpad.exe"},
		"wordpad":      {"wine", "wordpad.exe"},
		"wine_regedit": {"wine", "regedit.exe"},
		"regedit":      {"wine", "regedit.exe"},
		"wine_calc":    {"xcalc"},
		"calc":         {"xcalc"},
		"wine_cfg":     {"wine", "winecfg.exe"},
		"winecfg":      {"wine", "winecfg.exe"},
		"wine_file":    {"wine", "winefile.exe"},
		"winefile":     {"wine", "winefile.exe"},
		"glxgears":     {"glxgears"},
		"glxinfo":      {"xterm", "-title", "GLX Info", "-hold", "-e", "glxinfo"},
		"es2gears":             {"es2gears_x11"},
		"es2info":              {"xterm", "-title", "ES2 Info", "-hold", "-e", "es2_info"},
		"foot":                 {"foot"},
		"weston-simple-shm":    {"weston-simple-shm"},
		"weston-simple-egl":    {"weston-simple-egl"},
		"wine_wayland_notepad": {"wine", "notepad.exe"},
		"onlyoffice":           {"onlyoffice-desktopeditors", "--no-sandbox", "--disable-gpu", "--disable-gpu-compositing", "--disable-dev-shm-usage"},
	}

	args, ok := allowed[appName]
	if !ok {
		http.Error(w, "app not in allowlist", http.StatusForbidden)
		return
	}

	if args[0] == "oneko" {
		if p, err := exec.LookPath("oneko"); err == nil {
			args[0] = p
		} else if _, err := os.Stat("/usr/games/oneko"); err == nil {
			args[0] = "/usr/games/oneko"
		}
	}

	homeDir, _ := os.UserHomeDir()

	cmd := exec.Command(args[0], args[1:]...)
	if homeDir != "" {
		cmd.Dir = homeDir
	}
	cmdEnv := append(os.Environ(),
		fmt.Sprintf("DISPLAY=:%d", displayNum),
		"WINEDEBUG=-all",
	)
	if app.cfg.WaylandSocket != "" {
		cmdEnv = append(cmdEnv,
			"XDG_RUNTIME_DIR="+filepath.Dir(app.cfg.WaylandSocket),
			"WAYLAND_DISPLAY="+filepath.Base(app.cfg.WaylandSocket),
		)
	}
	if appName == "wine_wayland_notepad" {
		cmdEnv = append(cmdEnv, "DISPLAY=")
	}
	if ippPort > 0 {
		cmdEnv = append(cmdEnv, fmt.Sprintf("CUPS_SERVER=127.0.0.1:%d", ippPort))
	}
	if appName == "glxgears" || appName == "glxinfo" {
		// Offload legacy GL 1.x apps to browser WebGL2 via Indirect GLX
		cmdEnv = append(cmdEnv, "LIBGL_ALWAYS_INDIRECT=1")
	}
	if appName == "onlyoffice" {
		// Force Qt/CEF software X11 rendering without MIT-SHM or DRI3 inside container
		cmdEnv = append(cmdEnv,
			"QT_X11_NO_MITSHM=1",
			"QT_QPA_PLATFORM=xcb",
			"LIBGL_ALWAYS_SOFTWARE=1",
			"XDG_RUNTIME_DIR=/tmp/runtime-appuser",
		)
		_ = os.MkdirAll("/tmp/runtime-appuser", 0700)
	}
	if os.Getenv("WINEPREFIX") == "" {
		if homeDir != "" {
			cmdEnv = append(cmdEnv, "WINEPREFIX="+filepath.Join(homeDir, ".wine"))
		} else {
			cmdEnv = append(cmdEnv, "WINEPREFIX=/tmp/.wine")
		}
	}
	// Include local bin paths if present
	extraPaths := []string{"/opt/wine-devel/bin", "/usr/games", "/app/bin"}
	if homeDir != "" {
		extraPaths = append([]string{filepath.Join(homeDir, ".local/bin")}, extraPaths...)
	}
	currentPath := os.Getenv("PATH")
	for _, ep := range extraPaths {
		if fi, err := os.Stat(ep); err == nil && fi.IsDir() {
			currentPath = ep + ":" + currentPath
		}
	}
	cmdEnv = append(cmdEnv, "PATH="+currentPath)

	// Set library paths if available (including browser WebGL2 EGL/GLES3 offload shim)
	var libDirs []string
	if appName != "onlyoffice" {
		if glDir := resolveGLShimDir("/opt/x-svelte/gl", "/usr/lib/x-svelte/gl"); glDir != "" {
			libDirs = append(libDirs, glDir)
		}
	}
	if homeDir != "" {
		localLib := filepath.Join(homeDir, ".local/lib")
		if fi, err := os.Stat(localLib); err == nil && fi.IsDir() {
			libDirs = append(libDirs, localLib)
		}
		tclPath := filepath.Join(homeDir, ".local/usr/share/tcltk/tcl8.6")
		if fi, err := os.Stat(tclPath); err == nil && fi.IsDir() {
			cmdEnv = append(cmdEnv, "TCL_LIBRARY="+tclPath)
		}
		tkPath := filepath.Join(homeDir, ".local/usr/share/tcltk/tk8.6")
		if fi, err := os.Stat(tkPath); err == nil && fi.IsDir() {
			cmdEnv = append(cmdEnv, "TK_LIBRARY="+tkPath)
		}
	}
	if len(libDirs) > 0 {
		existing := os.Getenv("LD_LIBRARY_PATH")
		joined := strings.Join(libDirs, ":")
		if existing != "" {
			joined = joined + ":" + existing
		}
		cmdEnv = append(cmdEnv, "LD_LIBRARY_PATH="+joined)
	}

	cmd.Env = cmdEnv

	app.launchedMu.Lock()
	app.launchedCmds = append(app.launchedCmds, cmd)
	app.launchedMu.Unlock()

	go func() {
		out, err := cmd.CombinedOutput()
		if err != nil {
			log.Printf("[Launch] Command %q exited with error: %v, out: %s", appName, err, string(out))
		} else {
			log.Printf("[Launch] Command %q completed successfully: %s", appName, string(out))
		}
	}()

	w.Header().Set("Content-Type", "application/json")
	fmt.Fprintf(w, `{"status":"launched","app":%q,"display":":%d"}`+"\n", appName, displayNum)
}

func (app *BridgeApp) handleSession(w http.ResponseWriter, r *http.Request) {
	if !app.checkSameOriginAPI(r) {
		http.Error(w, "forbidden origin", http.StatusForbidden)
		return
	}
	sid := ensureSessionCookie(w, r)
	app.hub.mu.RLock()
	hasActive := sid != "" && app.hub.ownerSessionID == sid && (len(app.hub.x11Clients) > 0 || len(app.hub.checkpointData) > 0 || len(app.hub.wal) > 0)
	x11Count := len(app.hub.x11Clients)
	cpSeq := app.hub.checkpointSeq
	walLen := len(app.hub.wal)
	app.hub.mu.RUnlock()
	w.Header().Set("Content-Type", "application/json")
	fmt.Fprintf(w, `{"session_ready":%t,"has_active_session":%t,"x11_clients":%d,"checkpoint_seq":%d,"wal_entries":%d}`+"\n",
		sid != "", hasActive, x11Count, cpSeq, walLen)
}

func (app *BridgeApp) handleKillAll(w http.ResponseWriter, r *http.Request) {
	if !app.checkSameOriginAPI(r) {
		http.Error(w, "forbidden origin", http.StatusForbidden)
		return
	}
	app.launchedMu.Lock()
	count := 0
	for _, cmd := range app.launchedCmds {
		if cmd != nil && cmd.Process != nil {
			_ = cmd.Process.Kill()
			count++
		}
	}
	app.launchedCmds = nil
	app.launchedMu.Unlock()

	// Terminate wineserver and X11 child processes
	_ = exec.Command("wineserver", "-k").Run()
	for _, bin := range []string{"winemine", "notepad", "winefile", "xterm", "xeyes", "xcalc", "xclock", "xlogo", "oneko", "wish", "DesktopEditors", "editors_helper"} {
		_ = exec.Command("pkill", "-9", "-f", bin).Run()
	}

	// Close any open X11 client connections and notify connected browser cleanly
	app.hub.mu.RLock()
	clientIDs := make([]uint32, 0, len(app.hub.x11Clients))
	for id := range app.hub.x11Clients {
		clientIDs = append(clientIDs, id)
	}
	app.hub.mu.RUnlock()
	for _, id := range clientIDs {
		app.hub.unregisterX11Client(id)
	}
	app.wl.CloseAllClients()
	app.hub.mu.Lock()
	app.hub.resetSessionLocked(len(app.hub.browserConns) > 0)
	app.hub.mu.Unlock()

	w.Header().Set("Content-Type", "application/json")
	fmt.Fprintf(w, `{"status":"killed","count":%d}`+"\n", count)
}

func (app *BridgeApp) handleStatus(w http.ResponseWriter, r *http.Request) {
	app.hub.mu.RLock()
	defer app.hub.mu.RUnlock()
	w.Header().Set("Content-Type", "application/json")
	fmt.Fprintf(w, `{"display":":%d","browsers":%d,"x11_clients":%d,"wayland_clients":%d,"checkpoint_seq":%d,"wal_bytes":%d}`+"\n",
		app.cfg.DisplayNum, len(app.hub.browserConns), len(app.hub.x11Clients), app.wl.ClientCount(), app.hub.checkpointSeq, app.hub.walBytes)
}

func (app *BridgeApp) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/ws", app.handleWS)
	mux.HandleFunc("/ws/audio", app.audio.HandleWS)
	mux.HandleFunc("/ws/gl", app.gl.HandleWS)
	mux.HandleFunc("/ws/wayland", app.wl.HandleWS)
	mux.HandleFunc("/api/session", app.handleSession)
	mux.HandleFunc("/api/launch", app.handleLaunch)
	mux.HandleFunc("/api/kill-all", app.handleKillAll)
	mux.HandleFunc("/api/status", app.handleStatus)
	if app.cfg.FilesRoot != "" {
		registerFileRoutes(mux, app.cfg.FilesRoot, app.checkSameOriginAPI)
	}
	app.registerPrintRoutes(mux)

	if app.cfg.StaticDir != "" {
		if stat, err := os.Stat(app.cfg.StaticDir); err == nil && stat.IsDir() {
			log.Printf("[HTTP] Serving static files from %s", app.cfg.StaticDir)
			fs := http.FileServer(http.Dir(app.cfg.StaticDir))
			mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path == "/" || r.URL.Path == "/index.html" {
					ensureSessionCookie(w, r)
				} else if r.URL.Path == "/manifest.webmanifest" {
					w.Header().Set("Content-Type", "application/manifest+json")
				} else if r.URL.Path == "/sw.js" {
					w.Header().Set("Cache-Control", "no-cache")
					w.Header().Set("Service-Worker-Allowed", "/")
				}
				fs.ServeHTTP(w, r)
			})
			return mux
		}
	}

	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html")
		w.Write([]byte(`<!DOCTYPE html>
<html>
<head><title>X-Svelte Bridge</title></head>
<body style="font-family:sans-serif;background:#1e1e2e;color:#cdd6f4;padding:2rem;">
  <h2>X-Svelte Remote Display Server Bridge</h2>
  <p>X11 listening on <code>DISPLAY=:` + fmt.Sprintf("%d", app.cfg.DisplayNum) + `</code></p>
  <p>WebSocket endpoint: <code>/ws</code></p>
  <p>Start the Vite dev server with <code>cd client && npm run dev</code></p>
</body>
</html>`))
	})
	return mux
}

type fileEntry struct {
	Name    string `json:"name"`
	Path    string `json:"path"`
	Size    int64  `json:"size"`
	IsDir   bool   `json:"is_dir"`
	ModTime int64  `json:"mod_time"`
}

func resolveFilesRoot(dir string) (string, error) {
	if dir == "" {
		if home, err := os.UserHomeDir(); err == nil && home != "" {
			dir = filepath.Join(home, "files")
		} else {
			dir = "/tmp/x-svelte-files"
		}
	}
	if err := os.MkdirAll(dir, 0755); err != nil {
		return "", err
	}
	abs, err := filepath.Abs(dir)
	if err != nil {
		return "", err
	}
	real, err := filepath.EvalSymlinks(abs)
	if err != nil {
		return "", err
	}
	return real, nil
}

func isWithinRoot(root, candidate string) bool {
	return candidate == root || strings.HasPrefix(candidate, root+string(filepath.Separator))
}

func resolveSafePath(root, rel string) (string, error) {
	if strings.ContainsRune(rel, '\x00') {
		return "", fmt.Errorf("invalid path")
	}
	rel = strings.ReplaceAll(rel, "\\", "/")
	rel = strings.TrimLeft(rel, "/")
	cleaned := filepath.Clean(rel)
	if cleaned == "." || cleaned == "" {
		return root, nil
	}
	if cleaned == ".." || strings.HasPrefix(cleaned, ".."+string(filepath.Separator)) || filepath.IsAbs(cleaned) {
		return "", fmt.Errorf("path escapes root")
	}
	joined := filepath.Join(root, cleaned)
	if !isWithinRoot(root, joined) {
		return "", fmt.Errorf("path escapes root")
	}
	if _, err := os.Lstat(joined); err == nil {
		real, err := filepath.EvalSymlinks(joined)
		if err != nil || !isWithinRoot(root, real) {
			return "", fmt.Errorf("symlink escapes root")
		}
		return real, nil
	}
	parentReal, err := filepath.EvalSymlinks(filepath.Dir(joined))
	if err != nil || !isWithinRoot(root, parentReal) {
		return "", fmt.Errorf("parent escapes root")
	}
	return filepath.Join(parentReal, filepath.Base(joined)), nil
}

func registerFileRoutes(mux *http.ServeMux, filesRoot string, checkSameOrigin func(*http.Request) bool) {
	if checkSameOrigin == nil {
		checkSameOrigin = func(r *http.Request) bool { return checkSameOriginAPIFor(r, nil) }
	}
	mux.HandleFunc("/api/files", func(w http.ResponseWriter, r *http.Request) {
		if !checkSameOrigin(r) {
			http.Error(w, "forbidden origin", http.StatusForbidden)
			return
		}
		rel := r.URL.Query().Get("path")

		switch r.Method {
		case http.MethodGet:
			target, err := resolveSafePath(filesRoot, rel)
			if err != nil {
				http.Error(w, err.Error(), http.StatusBadRequest)
				return
			}
			dirEntries, err := os.ReadDir(target)
			if err != nil {
				http.Error(w, "cannot list directory", http.StatusNotFound)
				return
			}
			entries := make([]fileEntry, 0, len(dirEntries))
			for _, de := range dirEntries {
				info, err := de.Info()
				if err != nil {
					continue
				}
				childRel := de.Name()
				if rel != "" && rel != "." {
					childRel = filepath.ToSlash(filepath.Join(strings.Trim(rel, "/"), de.Name()))
				}
				if _, err := resolveSafePath(filesRoot, childRel); err != nil {
					continue // skip symlinks escaping root
				}
				entries = append(entries, fileEntry{
					Name:    de.Name(),
					Path:    childRel,
					Size:    info.Size(),
					IsDir:   de.IsDir(),
					ModTime: info.ModTime().Unix(),
				})
			}
			sort.Slice(entries, func(i, j int) bool {
				if entries[i].IsDir != entries[j].IsDir {
					return entries[i].IsDir
				}
				return strings.ToLower(entries[i].Name) < strings.ToLower(entries[j].Name)
			})
			relOut := strings.Trim(filepath.ToSlash(filepath.Clean("/"+rel)), "/")
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"root":    filesRoot,
				"path":    relOut,
				"entries": entries,
			})

		case http.MethodDelete:
			if strings.TrimSpace(rel) == "" {
				http.Error(w, "missing path", http.StatusBadRequest)
				return
			}
			target, err := resolveSafePath(filesRoot, rel)
			if err != nil || target == filesRoot {
				http.Error(w, "invalid path", http.StatusBadRequest)
				return
			}
			if err := os.Remove(target); err != nil {
				http.Error(w, "delete failed: "+err.Error(), http.StatusBadRequest)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{"deleted": true, "path": rel})

		default:
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		}
	})

	mux.HandleFunc("/api/files/upload", func(w http.ResponseWriter, r *http.Request) {
		if !checkSameOrigin(r) {
			http.Error(w, "forbidden origin", http.StatusForbidden)
			return
		}
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		r.Body = http.MaxBytesReader(w, r.Body, maxUploadBytes)
		if err := r.ParseMultipartForm(16 << 20); err != nil {
			http.Error(w, "upload failed: "+err.Error(), http.StatusBadRequest)
			return
		}
		defer func() {
			if r.MultipartForm != nil {
				_ = r.MultipartForm.RemoveAll()
			}
		}()

		subPath := r.URL.Query().Get("path")
		targetDir, err := resolveSafePath(filesRoot, subPath)
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		if fi, err := os.Stat(targetDir); err != nil || !fi.IsDir() {
			http.Error(w, "target directory not found", http.StatusBadRequest)
			return
		}

		headers := append(r.MultipartForm.File["files"], r.MultipartForm.File["file"]...)
		if len(headers) == 0 {
			http.Error(w, "no files uploaded", http.StatusBadRequest)
			return
		}

		uploaded := make([]string, 0, len(headers))
		for _, fh := range headers {
			name := filepath.Base(strings.ReplaceAll(fh.Filename, "\\", "/"))
			if name == "" || name == "." || name == ".." || strings.ContainsAny(name, "/\\\x00") {
				http.Error(w, "invalid filename", http.StatusBadRequest)
				return
			}
			relTarget := name
			if subPath != "" {
				relTarget = filepath.Join(subPath, name)
			}
			destPath, err := resolveSafePath(filesRoot, relTarget)
			if err != nil {
				http.Error(w, err.Error(), http.StatusBadRequest)
				return
			}
			src, err := fh.Open()
			if err != nil {
				http.Error(w, "cannot read upload", http.StatusInternalServerError)
				return
			}
			dst, err := os.OpenFile(destPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0644)
			if err != nil {
				_ = src.Close()
				http.Error(w, "cannot write file", http.StatusInternalServerError)
				return
			}
			_, copyErr := io.Copy(dst, src)
			_ = src.Close()
			closeErr := dst.Close()
			if copyErr != nil || closeErr != nil {
				http.Error(w, "file write failed", http.StatusInternalServerError)
				return
			}
			uploaded = append(uploaded, name)
		}

		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"uploaded": uploaded,
			"path":     strings.Trim(filepath.ToSlash(filepath.Clean("/"+subPath)), "/"),
		})
	})

	mux.HandleFunc("/api/files/download", func(w http.ResponseWriter, r *http.Request) {
		if !checkSameOrigin(r) {
			http.Error(w, "forbidden origin", http.StatusForbidden)
			return
		}
		if r.Method != http.MethodGet {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		rel := r.URL.Query().Get("path")
		if strings.TrimSpace(rel) == "" {
			http.Error(w, "missing path", http.StatusBadRequest)
			return
		}
		target, err := resolveSafePath(filesRoot, rel)
		if err != nil || target == filesRoot {
			http.Error(w, "invalid path", http.StatusBadRequest)
			return
		}
		info, err := os.Stat(target)
		if err != nil || info.IsDir() {
			http.Error(w, "file not found", http.StatusNotFound)
			return
		}
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{
			"filename": filepath.Base(target),
		}))
		http.ServeFile(w, r, target)
	})
}

const (
	defaultStaticDir   = "../../client/dist"
	installedStaticDir = "/usr/share/x-svelte/dist"
)

func resolveStaticDir(configured, devDefault, installedDefault string) string {
	if configured != "" {
		return configured
	}
	for _, candidate := range []string{devDefault, installedDefault} {
		if fi, err := os.Stat(candidate); err == nil && fi.IsDir() {
			return candidate
		}
	}
	return devDefault
}

func resolveGLShimDir(candidates ...string) string {
	for _, candidate := range candidates {
		if fi, err := os.Stat(candidate); err == nil && fi.IsDir() {
			return candidate
		}
	}
	return ""
}

func main() {
	defaultBind := os.Getenv("X_SVELTE_BIND")
	if defaultBind == "" {
		defaultBind = "127.0.0.1"
	}
	bindAddr := flag.String("bind", defaultBind, "Bind address for X11 TCP and HTTP/WebSocket servers")
	wsPort := flag.Int("ws-port", 6080, "HTTP/WebSocket port")
	displayNum := flag.Int("display", 10, "X11 display number (port 6000 + display)")
	ippPort := flag.Int("ipp-port", 6631, "Virtual IPP PDF printer port (0 to disable)")
	staticDir := flag.String("static", "", "Path to client static files (default: ../../client/dist or /usr/share/x-svelte/dist)")
	filesDirFlag := flag.String("files-dir", os.Getenv("X_SVELTE_FILES_DIR"), "Root directory for browser file upload/download (default: ~/files)")
	allowedOriginsFlag := flag.String("allowed-origins", os.Getenv("X_SVELTE_ALLOWED_ORIGINS"), "Comma-separated extra allowed Origins for WebSocket/API")
	defaultAudioFIFO := os.Getenv("X_SVELTE_AUDIO_FIFO")
	if defaultAudioFIFO == "" {
		defaultAudioFIFO = "/tmp/x-svelte-audio.pcm"
	}
	audioFIFOFlag := flag.String("audio-fifo", defaultAudioFIFO, "PulseAudio pipe-sink PCM FIFO path (empty to disable audio forwarding)")
	audioRateFlag := flag.Int("audio-rate", 48000, "Audio PCM sample rate in Hz")
	audioChannelsFlag := flag.Int("audio-channels", 2, "Audio PCM channel count (1=mono, 2=stereo)")
	defaultGLSocket := os.Getenv("X_SVELTE_GL_SOCKET")
	if defaultGLSocket == "" {
		defaultGLSocket = "/tmp/x-svelte-gl.sock"
	}
	glSocketFlag := flag.String("gl-socket", defaultGLSocket, "UNIX socket path for EGL/GLES3 browser WebGL2 offload (empty to disable)")
	defaultWaylandSocket := os.Getenv("X_SVELTE_WAYLAND_SOCKET")
	if defaultWaylandSocket == "" {
		xdgRuntime := os.Getenv("XDG_RUNTIME_DIR")
		if xdgRuntime == "" {
			xdgRuntime = fmt.Sprintf("/tmp/xdg-runtime-%d", os.Getuid())
		}
		defaultWaylandSocket = filepath.Join(xdgRuntime, "wayland-0")
	}
	waylandSocketFlag := flag.String("wayland-socket", defaultWaylandSocket, "UNIX socket path for Wayland compositor bridge (empty to disable)")
	flag.Parse()

	filesRoot, err := resolveFilesRoot(*filesDirFlag)
	if err != nil {
		log.Fatalf("Failed to initialize files directory: %v", err)
	}
	log.Printf("[Files] Shared transfer directory: %s", filesRoot)

	var allowedOrigins []string
	for _, o := range strings.Split(*allowedOriginsFlag, ",") {
		if trimmed := strings.TrimSpace(o); trimmed != "" {
			allowedOrigins = append(allowedOrigins, trimmed)
		}
	}

	app := newBridgeApp(BridgeConfig{
		DisplayNum:     *displayNum,
		IPPPort:        *ippPort,
		StaticDir:      resolveStaticDir(*staticDir, defaultStaticDir, installedStaticDir),
		FilesRoot:      filesRoot,
		AllowedOrigins: allowedOrigins,
		AudioRate:      *audioRateFlag,
		AudioChannels:  *audioChannelsFlag,
		WaylandSocket:  *waylandSocketFlag,
	})

	// Ensure /opt/wine-devel/bin, /usr/games, and local paths are in process PATH for exec.LookPath
	pathList := []string{"/opt/wine-devel/bin", "/usr/games", "/app/bin"}
	if homeDir, err := os.UserHomeDir(); err == nil && homeDir != "" {
		pathList = append([]string{filepath.Join(homeDir, ".local/bin")}, pathList...)
	}
	for _, p := range pathList {
		if fi, err := os.Stat(p); err == nil && fi.IsDir() {
			if !strings.Contains(os.Getenv("PATH"), p) {
				_ = os.Setenv("PATH", p+":"+os.Getenv("PATH"))
			}
		}
	}

	// In container environments, set as child subreaper and reap adopted zombie children
	const prSetChildSubreaper = 36
	_, _, _ = syscall.RawSyscall(syscall.SYS_PRCTL, prSetChildSubreaper, 1, 0)
	go func() {
		c := make(chan os.Signal, 32)
		signal.Notify(c, syscall.SIGCHLD)
		for range c {
			for {
				var status syscall.WaitStatus
				pid, err := syscall.Wait4(-1, &status, syscall.WNOHANG, nil)
				if err != nil || pid <= 0 {
					break
				}
			}
		}
	}()

	x11Port := 6000 + *displayNum

	// 1. Start TCP listener for X11 clients
	tcpAddr := fmt.Sprintf("%s:%d", *bindAddr, x11Port)
	tcpListener, err := net.Listen("tcp", tcpAddr)
	if err != nil {
		log.Fatalf("Failed to listen on TCP %s: %v", tcpAddr, err)
	}
	log.Printf("[X11] Listening on TCP %s (DISPLAY=:%d)", tcpAddr, *displayNum)

	go func() {
		for {
			conn, err := tcpListener.Accept()
			if err != nil {
				log.Printf("[X11] TCP accept error: %v", err)
				return
			}
			go app.handleX11Connection(conn)
		}
	}()

	// 2. Start UNIX domain socket listener for local clients
	unixDir := "/tmp/.X11-unix"
	_ = os.MkdirAll(unixDir, 0777)
	unixPath := filepath.Join(unixDir, fmt.Sprintf("X%d", *displayNum))
	_ = os.Remove(unixPath)

	unixListener, err := net.Listen("unix", unixPath)
	if err == nil {
		_ = os.Chmod(unixPath, 0777)
		log.Printf("[X11] Listening on UNIX socket %s", unixPath)
		go func() {
			for {
				conn, err := unixListener.Accept()
				if err != nil {
					return
				}
				go app.handleX11Connection(conn)
			}
		}()
	} else {
		log.Printf("[X11] Note: UNIX socket %s could not be created: %v (TCP only)", unixPath, err)
	}

	// 3. Start PulseAudio pipe-sink audio streamer (optional, waits silently if FIFO is absent)
	if *audioFIFOFlag != "" {
		go app.audio.RunFIFO(context.Background(), *audioFIFOFlag)
	}

	// 3b. Start EGL/GLES3 -> Browser WebGL2 offload socket listener (optional)
	if *glSocketFlag != "" {
		go app.gl.RunUnix(context.Background(), *glSocketFlag)
	}

	// 3c. Start Wayland UNIX socket proxy -> /ws/wayland (optional)
	if *waylandSocketFlag != "" {
		go app.wl.RunUnix(context.Background(), *waylandSocketFlag)
	}

	// 4. Start Virtual IPP PDF printer (optional)
	if *ippPort > 0 {
		app.startIPPServer(fmt.Sprintf("%s:%d", *bindAddr, *ippPort))
	}

	// 5. Start HTTP & WebSocket server
	httpAddr := fmt.Sprintf("%s:%d", *bindAddr, *wsPort)
	log.Printf("[HTTP] Web/WS server running at http://%s:%d", *bindAddr, *wsPort)
	if err := http.ListenAndServe(httpAddr, app.Handler()); err != nil {
		log.Fatalf("HTTP server error: %v", err)
	}
}
