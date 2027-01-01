package main

import (
	"context"
	"encoding/binary"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/gorilla/websocket"
)

const (
	glMsgOpen    byte = 0x01
	glMsgClose   byte = 0x02
	glMsgCmd     byte = 0x03
	glMsgReply   byte = 0x04
	glMsgSwapAck byte = 0x05

	glOpSwapBuffers uint16 = 0x0005
	glOpSyncMin     uint16 = 0x00f0

	glBrowserQueueDepth = 64
	glMaxFramesInFlight = 2
	glSwapAckTimeout    = 100 * time.Millisecond
	glSwapMinInterval   = 16 * time.Millisecond
	// Skip zstd on tiny per-frame draw batches; compress textures, buffers & shaders >= 1 KB.
	glZstdMinBytes = 1024
)

type glUnixClient struct {
	id      uint32
	conn    net.Conn
	writeMu sync.Mutex
	swapAck chan struct{}
}

func (c *glUnixClient) writeReply(payload []byte) error {
	c.writeMu.Lock()
	defer c.writeMu.Unlock()
	var hdr [4]byte
	binary.LittleEndian.PutUint32(hdr[:], uint32(len(payload)))
	if _, err := c.conn.Write(hdr[:]); err != nil {
		return err
	}
	_, err := c.conn.Write(payload)
	return err
}

type glBrowserTarget struct {
	ch      chan []byte
	useZstd bool
}

// GLHub multiplexes container EGL/GLES3 Unix socket streams onto /ws/gl
// so apps execute WebGL2 commands directly on the user's browser GPU.
type GLHub struct {
	upgrader     websocket.Upgrader
	zstdUpgrader websocket.Upgrader
	allowSession func(sessionID string) bool

	nextID atomic.Uint32

	mu       sync.RWMutex
	clients  map[uint32]*glUnixClient
	browsers map[*glBrowserTarget]struct{}
}

func newGLHub(checkOriginFn func(*http.Request) bool, allowSession func(string) bool) *GLHub {
	if checkOriginFn == nil {
		checkOriginFn = func(r *http.Request) bool { return checkOriginFor(r, nil) }
	}
	if allowSession == nil {
		allowSession = func(string) bool { return true }
	}
	return &GLHub{
		upgrader: websocket.Upgrader{
			CheckOrigin:       checkOriginFn,
			EnableCompression: false,
		},
		zstdUpgrader: websocket.Upgrader{
			CheckOrigin:       checkOriginFn,
			EnableCompression: false,
		},
		allowSession: allowSession,
		clients:      make(map[uint32]*glUnixClient),
		browsers:     make(map[*glBrowserTarget]struct{}),
	}
}

func encodeGLFrame(msgType byte, connID uint32, payload []byte) []byte {
	frame := make([]byte, 5+len(payload))
	frame[0] = msgType
	binary.LittleEndian.PutUint32(frame[1:5], connID)
	copy(frame[5:], payload)
	return frame
}

// inspectGLBatch scans packed [u16 op][u32 argLen][args...] commands to detect
// SwapBuffers (plus optional sync reqId for vsync backpressure) and sync queries.
func inspectGLBatch(batch []byte) (hasSwap bool, swapReqID uint32, syncReqIDs []uint32) {
	off := 0
	for off+6 <= len(batch) {
		op := binary.LittleEndian.Uint16(batch[off : off+2])
		argLen := int(binary.LittleEndian.Uint32(batch[off+2 : off+6]))
		if argLen < 0 || off+6+argLen > len(batch) {
			break
		}
		if op == glOpSwapBuffers {
			hasSwap = true
			if argLen >= 16 {
				swapReqID = binary.LittleEndian.Uint32(batch[off+6+12 : off+6+16])
			}
		} else if op >= glOpSyncMin && argLen >= 4 {
			syncReqIDs = append(syncReqIDs, binary.LittleEndian.Uint32(batch[off+6:off+10]))
		}
		off += 6 + argLen
	}
	return hasSwap, swapReqID, syncReqIDs
}

func (g *GLHub) sendToBrowsers(frame []byte) bool {
	g.mu.RLock()
	if len(g.browsers) == 0 {
		g.mu.RUnlock()
		return false
	}
	for t := range g.browsers {
		select {
		case t.ch <- frame:
		default:
		}
	}
	g.mu.RUnlock()
	return true
}

func (g *GLHub) handleUnixConn(conn net.Conn) {
	defer conn.Close()

	id := g.nextID.Add(1)
	client := &glUnixClient{
		id:      id,
		conn:    conn,
		swapAck: make(chan struct{}, glMaxFramesInFlight),
	}
	for i := 0; i < glMaxFramesInFlight; i++ {
		client.swapAck <- struct{}{}
	}

	g.mu.Lock()
	g.clients[id] = client
	g.mu.Unlock()

	g.sendToBrowsers(encodeGLFrame(glMsgOpen, id, nil))

	defer func() {
		g.mu.Lock()
		delete(g.clients, id)
		g.mu.Unlock()
		g.sendToBrowsers(encodeGLFrame(glMsgClose, id, nil))
	}()

	var lenBuf [4]byte
	var lastSwapAt time.Time

	for {
		if _, err := io.ReadFull(conn, lenBuf[:]); err != nil {
			return
		}
		frameLen := binary.LittleEndian.Uint32(lenBuf[:])
		if frameLen == 0 || frameLen > maxWsMessageBytes {
			return
		}
		batch := make([]byte, frameLen)
		if _, err := io.ReadFull(conn, batch); err != nil {
			return
		}

		hasSwap, swapReqID, syncReqs := inspectGLBatch(batch)
		if hasSwap {
			// Browser-driven vsync backpressure + 60 Hz cap so high-refresh tabs don't over-drive container CPU.
			select {
			case <-client.swapAck:
			case <-time.After(glSwapAckTimeout):
			}
			if !lastSwapAt.IsZero() {
				if wait := glSwapMinInterval - time.Since(lastSwapAt); wait > 0 {
					time.Sleep(wait)
				}
			}
			lastSwapAt = time.Now()
		}

		delivered := g.sendToBrowsers(encodeGLFrame(glMsgCmd, id, batch))
		if hasSwap && swapReqID != 0 {
			var ack [8]byte
			binary.LittleEndian.PutUint32(ack[0:4], swapReqID)
			binary.LittleEndian.PutUint32(ack[4:8], 0)
			if err := client.writeReply(ack[:]); err != nil {
				return
			}
		}
		if !delivered {
			// Restore token when offline; answer sync queries so container apps never stall.
			if hasSwap {
				select {
				case client.swapAck <- struct{}{}:
				default:
				}
			}
			for _, rid := range syncReqs {
				var rep [8]byte
				binary.LittleEndian.PutUint32(rep[0:4], rid)
				binary.LittleEndian.PutUint32(rep[4:8], 1)
				if err := client.writeReply(rep[:]); err != nil {
					return
				}
			}
		}
	}
}

func (g *GLHub) RunUnix(ctx context.Context, sockPath string) {
	if sockPath == "" {
		return
	}
	_ = os.Remove(sockPath)
	ln, err := net.Listen("unix", sockPath)
	if err != nil {
		log.Printf("[GL] Failed to listen on UNIX socket %s: %v", sockPath, err)
		return
	}
	_ = os.Chmod(sockPath, 0777)
	log.Printf("[GL] Listening on UNIX socket %s (WebGL2 offload -> /ws/gl)", sockPath)

	go func() {
		<-ctx.Done()
		_ = ln.Close()
	}()

	for {
		conn, err := ln.Accept()
		if err != nil {
			select {
			case <-ctx.Done():
				return
			default:
				log.Printf("[GL] Accept error: %v", err)
				return
			}
		}
		go g.handleUnixConn(conn)
	}
}

func (g *GLHub) HandleWS(w http.ResponseWriter, r *http.Request) {
	sessionID, selectedProto := resolveRequestSession(r)
	if !g.allowSession(sessionID) {
		http.Error(w, "session owned by another browser", http.StatusForbidden)
		return
	}

	useZstd := strings.EqualFold(r.URL.Query().Get("compress"), "zstd")
	var respHeader http.Header
	if selectedProto != "" {
		respHeader = http.Header{"Sec-WebSocket-Protocol": []string{selectedProto}}
	}
	up := g.upgrader
	if useZstd {
		up = g.zstdUpgrader
	}
	ws, err := up.Upgrade(w, r, respHeader)
	if err != nil {
		log.Printf("[GL] WS upgrade error: %v", err)
		return
	}
	defer ws.Close()

	target := &glBrowserTarget{
		ch:      make(chan []byte, glBrowserQueueDepth),
		useZstd: useZstd,
	}
	g.mu.Lock()
	g.browsers[target] = struct{}{}
	g.mu.Unlock()

	defer func() {
		g.mu.Lock()
		delete(g.browsers, target)
		g.mu.Unlock()
		close(target.ch)
	}()

	done := make(chan struct{})
	go func() {
		defer close(done)
		ws.SetReadLimit(maxWsMessageBytes)
		_ = ws.SetReadDeadline(time.Now().Add(wsPongWait))
		ws.SetPongHandler(func(string) error {
			return ws.SetReadDeadline(time.Now().Add(wsPongWait))
		})
		for {
			msgType, data, err := ws.ReadMessage()
			if err != nil {
				return
			}
			if msgType != websocket.BinaryMessage || len(data) < 2 {
				continue
			}
			if data[0] == MsgZstd {
				decoded, err := decodeZstd(data[1:])
				if err != nil {
					continue
				}
				data = decoded
			}
			if len(data) < 5 {
				continue
			}
			connID := binary.LittleEndian.Uint32(data[1:5])
			g.mu.RLock()
			client := g.clients[connID]
			g.mu.RUnlock()
			if client == nil {
				continue
			}
			if data[0] == glMsgSwapAck {
				select {
				case client.swapAck <- struct{}{}:
				default:
				}
				continue
			}
			if data[0] == glMsgReply && len(data) >= 13 {
				_ = client.writeReply(data[5:])
			}
		}
	}()

	pingTicker := time.NewTicker(wsPingPeriod)
	defer pingTicker.Stop()

	for {
		select {
		case <-done:
			return
		case <-pingTicker.C:
			_ = ws.SetWriteDeadline(time.Now().Add(wsWriteWait))
			if err := ws.WriteMessage(websocket.PingMessage, nil); err != nil {
				return
			}
		case frame, ok := <-target.ch:
			if !ok {
				return
			}
			_ = ws.SetWriteDeadline(time.Now().Add(wsWriteWait))
			if err := writeWSFrame(ws, target.useZstd && len(frame) >= glZstdMinBytes, frame); err != nil {
				return
			}
		}
	}
}
