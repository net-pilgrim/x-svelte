package main

import (
	"bytes"
	"context"
	"encoding/binary"
	"fmt"
	"image"
	"image/jpeg"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/gorilla/websocket"
)

const (
	wlMsgConnect       byte = 1
	wlMsgData          byte = 2
	wlMsgDisconnect    byte = 3
	wlMsgShmBlit       byte = 4
	wlMsgScrollCopy    byte = 5
	wlMsgKeymap        byte = 6
	wlMsgSendKeymap    byte = 7
	wlMsgAck           byte = 8
	wlMsgClipboardRead byte = 9
	wlMsgClipboardData byte = 10
	wlMsgClipboardText byte = 11

	wlCodecRGBA byte = 0
	wlCodecJPEG byte = 1

	wlFormatARGB8888 uint32 = 0
	wlFormatXRGB8888 uint32 = 1

	// 1 GiB virtual reservation cap (sparse memfd pools like foot's 512 MiB ring cost 0 RSS)
	wlMaxPoolBytes      = 1024 * 1024 * 1024
	wlMaxBufferDim      = 16384
	wlJpegMinPx         = 512 * 512 // pure-Go jpeg.Encode is ~14x slower than zstd; reserve it for large high-entropy frames
	wlMaxClipboardBytes = 4 * 1024 * 1024
	wlMaxPendingFDs     = 64
	wlBrowserQueueDepth = 128
	wlMaxInFlightBytes  = 8 * 1024 * 1024
	wlBackpressureWait  = 100 * time.Millisecond
)

type wlObjKind uint8

const (
	wlObjUnknown wlObjKind = iota
	wlObjDisplay
	wlObjRegistry
	wlObjCompositor
	wlObjShm
	wlObjShmPool
	wlObjBuffer
	wlObjSurface
)

type wlRect struct {
	x, y, w, h int
}

type wlShmPool struct {
	fd       int
	data     []byte
	refCount int
}

func (p *wlShmPool) release() {
	p.refCount--
	if p.refCount <= 0 {
		p.close()
	}
}

func (p *wlShmPool) close() {
	if p.data != nil {
		_ = syscall.Munmap(p.data)
		p.data = nil
	}
	if p.fd >= 0 {
		_ = syscall.Close(p.fd)
		p.fd = -1
	}
}

func (p *wlShmPool) resize(newSize int) error {
	if newSize <= 0 || newSize > wlMaxPoolBytes {
		return fmt.Errorf("invalid wl_shm_pool size: %d", newSize)
	}
	if newSize <= len(p.data) {
		return nil
	}
	mapped, err := syscall.Mmap(p.fd, 0, newSize, syscall.PROT_READ, syscall.MAP_SHARED)
	if err != nil {
		return err
	}
	if p.data != nil {
		_ = syscall.Munmap(p.data)
	}
	p.data = mapped
	return nil
}

type wlShmBuffer struct {
	id     uint32
	pool   *wlShmPool
	offset int
	width  int
	height int
	stride int
	format uint32
}

type wlSurfaceState struct {
	pendingBufID  uint32
	hasAttach     bool
	scale         int
	damages       []wlRect
	bufferDamages []wlRect
	prevHashes    []uint64
	prevW         int
	prevH         int
	burst         drawableRate
	rgbaBuf       []byte
	jpegBuf       bytes.Buffer
}

type wlBrowserTarget struct {
	ch      chan []byte
	useZstd bool
}

type wlUnixClient struct {
	id         uint32
	pid        uint32
	conn       *net.UnixConn
	writeMu    sync.Mutex
	objTypes   map[uint32]wlObjKind
	pools      map[uint32]*wlShmPool
	buffers    map[uint32]*wlShmBuffer
	surfaces   map[uint32]*wlSurfaceState
	pendingFDs []int
}

func (c *wlUnixClient) cleanup() {
	for _, b := range c.buffers {
		if b.pool != nil {
			b.pool.close()
		}
	}
	c.buffers = nil
	for _, p := range c.pools {
		p.close()
	}
	c.pools = nil
	for _, fd := range c.pendingFDs {
		_ = syscall.Close(fd)
	}
	c.pendingFDs = nil
}

func (c *wlUnixClient) popFD() (int, bool) {
	if len(c.pendingFDs) == 0 {
		return -1, false
	}
	fd := c.pendingFDs[0]
	c.pendingFDs = c.pendingFDs[1:]
	return fd, true
}

func (c *wlUnixClient) writeWire(data []byte, fds ...int) error {
	c.writeMu.Lock()
	defer c.writeMu.Unlock()
	if len(fds) == 0 {
		for len(data) > 0 {
			n, err := c.conn.Write(data)
			if err != nil {
				return err
			}
			data = data[n:]
		}
		return nil
	}
	oob := syscall.UnixRights(fds...)
	n, _, err := c.conn.WriteMsgUnix(data, oob, nil)
	if err != nil {
		return err
	}
	if n < len(data) {
		rem := data[n:]
		for len(rem) > 0 {
			m, err := c.conn.Write(rem)
			if err != nil {
				return err
			}
			rem = rem[m:]
		}
	}
	return nil
}

// WaylandHub is a thin FD/SHM proxy between container Wayland clients and the
// browser-side Wayland compositor on /ws/wayland. It holds no framebuffer and
// performs no window management or compositing.
type WaylandHub struct {
	wsUpgrader   websocket.Upgrader
	zstdUpgrader websocket.Upgrader
	allowSession func(sessionID string) bool

	nextID atomic.Uint32

	mu            sync.RWMutex
	clients       map[uint32]*wlUnixClient
	browsers      map[*wlBrowserTarget]struct{}
	keymapFile    *os.File
	keymapSize    uint32
	clipboardText []byte

	inFlightBytes atomic.Int64
	ackNotify     chan struct{}
}

func newWaylandHub(checkOriginFn func(*http.Request) bool, allowSession func(string) bool) *WaylandHub {
	return &WaylandHub{
		wsUpgrader:   websocket.Upgrader{CheckOrigin: checkOriginFn, EnableCompression: true},
		zstdUpgrader: websocket.Upgrader{CheckOrigin: checkOriginFn, EnableCompression: false},
		allowSession: allowSession,
		clients:      make(map[uint32]*wlUnixClient),
		browsers:     make(map[*wlBrowserTarget]struct{}),
		ackNotify:    make(chan struct{}, 1),
	}
}

func (w *WaylandHub) CloseAllClients() {
	w.mu.Lock()
	list := make([]*wlUnixClient, 0, len(w.clients))
	for id, c := range w.clients {
		delete(w.clients, id)
		list = append(list, c)
	}
	w.mu.Unlock()
	for _, c := range list {
		_ = c.conn.Close()
	}
}

func (w *WaylandHub) ClientCount() int {
	w.mu.RLock()
	defer w.mu.RUnlock()
	return len(w.clients)
}

func (w *WaylandHub) setKeymap(data []byte) error {
	if len(data) == 0 || len(data) > 256*1024 {
		return fmt.Errorf("invalid keymap length: %d", len(data))
	}
	payload := data
	if payload[len(payload)-1] != 0 {
		payload = append(append([]byte(nil), data...), 0)
	}
	f, err := os.CreateTemp("", "xs-wl-keymap-*")
	if err != nil {
		return err
	}
	_ = os.Remove(f.Name())
	if _, err := f.Write(payload); err != nil {
		_ = f.Close()
		return err
	}
	if _, err := f.Seek(0, io.SeekStart); err != nil {
		_ = f.Close()
		return err
	}

	w.mu.Lock()
	old := w.keymapFile
	w.keymapFile = f
	w.keymapSize = uint32(len(payload))
	w.mu.Unlock()
	if old != nil {
		_ = old.Close()
	}
	return nil
}

func (w *WaylandHub) sendKeymapToClient(clientID, kbdObjID uint32) {
	w.mu.RLock()
	c := w.clients[clientID]
	f := w.keymapFile
	sz := w.keymapSize
	w.mu.RUnlock()
	if c == nil || f == nil || sz == 0 {
		return
	}
	// wl_keyboard.keymap(format=1 XKB_V1, fd via SCM_RIGHTS, size=sz)
	var msg [16]byte
	binary.LittleEndian.PutUint32(msg[0:4], kbdObjID)
	binary.LittleEndian.PutUint32(msg[4:8], (16<<16)|0)
	binary.LittleEndian.PutUint32(msg[8:12], 1) // WL_KEYBOARD_KEYMAP_FORMAT_XKB_V1
	binary.LittleEndian.PutUint32(msg[12:16], sz)
	_ = c.writeWire(msg[:], int(f.Fd()))
}

func (w *WaylandHub) requestClipboardFromClient(clientID, sourceObjID uint32, mime string) {
	w.mu.RLock()
	c := w.clients[clientID]
	w.mu.RUnlock()
	if c == nil || mime == "" {
		return
	}
	r, pw, err := os.Pipe()
	if err != nil {
		return
	}
	// wl_data_source.send(mime_type: string, fd via SCM_RIGHTS) — opcode 1
	msg := encodeWLStringMsg(sourceObjID, 1, mime)
	if err := c.writeWire(msg, int(pw.Fd())); err != nil {
		_ = pw.Close()
		_ = r.Close()
		return
	}
	_ = pw.Close()

	go func() {
		defer r.Close()
		_ = r.SetReadDeadline(time.Now().Add(2 * time.Second))
		data, err := io.ReadAll(io.LimitReader(r, wlMaxClipboardBytes))
		if err != nil || len(data) == 0 {
			return
		}
		pkt := make([]byte, 5+len(data))
		pkt[0] = wlMsgClipboardData
		binary.BigEndian.PutUint32(pkt[1:5], clientID)
		copy(pkt[5:], data)
		w.sendToBrowsers(pkt, false)
	}()
}

func (w *WaylandHub) setClipboardText(data []byte) {
	if len(data) > wlMaxClipboardBytes {
		data = data[:wlMaxClipboardBytes]
	}
	cp := make([]byte, len(data))
	copy(cp, data)
	w.mu.Lock()
	w.clipboardText = cp
	w.mu.Unlock()
}

func (w *WaylandHub) getClipboardText() []byte {
	w.mu.RLock()
	defer w.mu.RUnlock()
	return w.clipboardText
}

func (w *WaylandHub) sendToBrowsers(frame []byte, isPixel bool) bool {
	if isPixel && w.inFlightBytes.Load() >= wlMaxInFlightBytes {
		select {
		case <-w.ackNotify:
		case <-time.After(wlBackpressureWait):
		}
	}
	w.mu.RLock()
	if len(w.browsers) == 0 {
		w.mu.RUnlock()
		return false
	}
	delivered := false
	for t := range w.browsers {
		select {
		case t.ch <- frame:
			delivered = true
		default:
		}
	}
	w.mu.RUnlock()
	if isPixel && delivered {
		w.inFlightBytes.Add(int64(len(frame)))
	}
	return delivered
}

func (w *WaylandHub) waitOrHandleAck(ackedBytes uint64) {
	if ackedBytes == 0 {
		w.inFlightBytes.Store(0)
	} else {
		rem := w.inFlightBytes.Add(-int64(ackedBytes))
		if rem < 0 {
			w.inFlightBytes.Store(0)
		}
	}
	select {
	case w.ackNotify <- struct{}{}:
	default:
	}
}

func readPeerPID(conn *net.UnixConn) uint32 {
	raw, err := conn.SyscallConn()
	if err != nil {
		return 0
	}
	var pid uint32
	_ = raw.Control(func(fd uintptr) {
		cred, err := syscall.GetsockoptUcred(int(fd), syscall.SOL_SOCKET, syscall.SO_PEERCRED)
		if err == nil && cred != nil && cred.Pid > 0 {
			pid = uint32(cred.Pid)
		}
	})
	return pid
}

func encodeWLStringMsg(objID uint32, opcode uint16, s string) []byte {
	strLen := len(s) + 1
	padded := (strLen + 3) &^ 3
	total := 8 + 4 + padded
	buf := make([]byte, total)
	binary.LittleEndian.PutUint32(buf[0:4], objID)
	binary.LittleEndian.PutUint32(buf[4:8], (uint32(total)<<16)|uint32(opcode))
	binary.LittleEndian.PutUint32(buf[8:12], uint32(strLen))
	copy(buf[12:], s)
	return buf
}

func readWLString(body []byte, off int) (string, int, bool) {
	if off+4 > len(body) {
		return "", off, false
	}
	n := int(binary.LittleEndian.Uint32(body[off : off+4]))
	off += 4
	padded := (n + 3) &^ 3
	if n < 0 || off+padded > len(body) {
		return "", off, false
	}
	s := string(body[off : off+n])
	if len(s) > 0 && s[len(s)-1] == 0 {
		s = s[:len(s)-1]
	}
	return s, off + padded, true
}

// fnvRowHash hashes one RGBA scanline with FNV-1a 64-bit (~8 bytes state per row).
func fnvRowHash(row []byte) uint64 {
	const offset64 = 14695981039346656037
	const prime64 = 1099511628211
	var h uint64 = offset64
	// Process 8 bytes at a time for speed on 1080p/4K rows
	i := 0
	for ; i+8 <= len(row); i += 8 {
		v := binary.LittleEndian.Uint64(row[i : i+8])
		h ^= v
		h *= prime64
	}
	for ; i < len(row); i++ {
		h ^= uint64(row[i])
		h *= prime64
	}
	return h
}

// detectVerticalScroll detects a pure vertical scroll shift using compact per-row hashes.
// Only matches unique/low-frequency rows (skipping blank/uniform rows) and verifies that
// every row inside the returned contiguous band [bandTop..bandBottom] matches prev[y-dy].
func detectVerticalScroll(prev, cur []uint64) (dy, bandTop, bandBottom int, ok bool) {
	h := len(cur)
	if len(prev) != h || h < 32 {
		return 0, 0, 0, false
	}
	counts := make(map[uint64]int, h)
	for _, hv := range prev {
		counts[hv]++
	}
	prevPos := make(map[uint64]int, h)
	for y, hv := range prev {
		if counts[hv] <= 2 {
			prevPos[hv] = y
		}
	}
	if len(prevPos) < 8 {
		return 0, 0, 0, false
	}

	maxShift := (h * 3) / 4
	votes := make(map[int]int, 32)
	bestDy, bestVotes := 0, 0
	for y, hv := range cur {
		py, found := prevPos[hv]
		if !found {
			continue
		}
		d := y - py
		if d == 0 || d > maxShift || d < -maxShift {
			continue
		}
		v := votes[d] + 1
		votes[d] = v
		if v > bestVotes {
			bestVotes = v
			bestDy = d
		}
	}
	if bestVotes < 8 {
		return 0, 0, 0, false
	}

	// Find longest contiguous band where every row matches prev[y - bestDy]
	bestTop, bestBot, bestLen := 0, -1, 0
	runTop := -1
	for y := 0; y < h; y++ {
		py := y - bestDy
		if py >= 0 && py < h && cur[y] == prev[py] {
			if runTop == -1 {
				runTop = y
			}
			if y-runTop+1 > bestLen {
				bestLen = y - runTop + 1
				bestTop = runTop
				bestBot = y
			}
		} else {
			runTop = -1
		}
	}
	if bestLen < h/3 {
		return 0, 0, 0, false
	}
	return bestDy, bestTop, bestBot, true
}

func convertWLRectToRGBA(dst, src []byte, stride int, format uint32, rx, ry, rw, rh int) []byte {
	need := rw * rh * 4
	if cap(dst) < need {
		dst = make([]byte, need)
	} else {
		dst = dst[:need]
	}
	opaque := format == wlFormatXRGB8888
	for y := 0; y < rh; y++ {
		sOff := (ry+y)*stride + rx*4
		dOff := y * rw * 4
		sRow := src[sOff : sOff+rw*4]
		dRow := dst[dOff : dOff+rw*4]
		for x := 0; x < rw*4; x += 4 {
			dRow[x] = sRow[x+2]   // R
			dRow[x+1] = sRow[x+1] // G
			dRow[x+2] = sRow[x]   // B
			if opaque {
				dRow[x+3] = 255
			} else {
				dRow[x+3] = sRow[x+3]
			}
		}
	}
	return dst
}

func encodeWLShmBlit(clientID, surfID uint32, bufW, bufH, dstX, dstY, rw, rh int, scale byte, rgba []byte, burst int, jb *bytes.Buffer) []byte {
	codec := wlCodecRGBA
	payload := rgba
	totalPx := rw * rh
	if totalPx >= wlJpegMinPx {
		stepX := rw / 16
		if stepX < 1 {
			stepX = 1
		}
		stepY := rh / 16
		if stepY < 1 {
			stepY = 1
		}
		var seen [4096]uint8
		uniqueColors := 0
		translucent := false
		for y := 0; y < rh && !translucent; y += stepY {
			rowOff := y * rw * 4
			for x := 0; x < rw; x += stepX {
				off := rowOff + x*4
				if rgba[off+3] != 255 {
					translucent = true
					break
				}
				key := (int(rgba[off]>>4) << 8) | (int(rgba[off+1]>>4) << 4) | int(rgba[off+2]>>4)
				if seen[key] == 0 {
					seen[key] = 1
					uniqueColors++
				}
			}
		}
		minColors := 32
		quality := 85
		if burst >= 3 {
			minColors = 16
			quality = 75
		}
		if !translucent && uniqueColors >= minColors {
			img := &image.RGBA{Pix: rgba, Stride: rw * 4, Rect: image.Rect(0, 0, rw, rh)}
			if jb == nil {
				jb = &bytes.Buffer{}
			} else {
				jb.Reset()
			}
			if err := jpeg.Encode(jb, img, &jpeg.Options{Quality: quality}); err == nil {
				if jb.Len()*4 < len(rgba) {
					codec = wlCodecJPEG
					payload = jb.Bytes()
				}
			}
		}
	}

	pkt := make([]byte, 23+len(payload))
	pkt[0] = wlMsgShmBlit
	binary.BigEndian.PutUint32(pkt[1:5], clientID)
	binary.BigEndian.PutUint32(pkt[5:9], surfID)
	binary.BigEndian.PutUint16(pkt[9:11], uint16(bufW))
	binary.BigEndian.PutUint16(pkt[11:13], uint16(bufH))
	binary.BigEndian.PutUint16(pkt[13:15], uint16(dstX))
	binary.BigEndian.PutUint16(pkt[15:17], uint16(dstY))
	binary.BigEndian.PutUint16(pkt[17:19], uint16(rw))
	binary.BigEndian.PutUint16(pkt[19:21], uint16(rh))
	pkt[21] = scale
	pkt[22] = codec
	copy(pkt[23:], payload)
	return pkt
}

func encodeWLScrollCopy(clientID, surfID uint32, bufW, bufH, srcY, dstY, copyH int, scale byte) []byte {
	pkt := make([]byte, 20)
	pkt[0] = wlMsgScrollCopy
	binary.BigEndian.PutUint32(pkt[1:5], clientID)
	binary.BigEndian.PutUint32(pkt[5:9], surfID)
	binary.BigEndian.PutUint16(pkt[9:11], uint16(bufW))
	binary.BigEndian.PutUint16(pkt[11:13], uint16(bufH))
	binary.BigEndian.PutUint16(pkt[13:15], uint16(srcY))
	binary.BigEndian.PutUint16(pkt[15:17], uint16(dstY))
	binary.BigEndian.PutUint16(pkt[17:19], uint16(copyH))
	pkt[19] = scale
	return pkt
}

func clampRect(r wlRect, maxW, maxH int) (wlRect, bool) {
	if r.w <= 0 || r.h <= 0 {
		return wlRect{}, false
	}
	x0, y0 := r.x, r.y
	x1, y1 := r.x+r.w, r.y+r.h
	if x0 < 0 {
		x0 = 0
	}
	if y0 < 0 {
		y0 = 0
	}
	if x1 > maxW {
		x1 = maxW
	}
	if y1 > maxH {
		y1 = maxH
	}
	if x1 <= x0 || y1 <= y0 {
		return wlRect{}, false
	}
	return wlRect{x: x0, y: y0, w: x1 - x0, h: y1 - y0}, true
}

func (w *WaylandHub) commitSurfaceSHM(c *wlUnixClient, surfID uint32, st *wlSurfaceState) {
	if !st.hasAttach || st.pendingBufID == 0 {
		st.damages = nil
		st.bufferDamages = nil
		return
	}
	buf := c.buffers[st.pendingBufID]
	st.hasAttach = false
	if buf == nil {
		st.damages = nil
		st.bufferDamages = nil
		return
	}
	pool := buf.pool
	if pool == nil || pool.data == nil || buf.width <= 0 || buf.height <= 0 || buf.width > wlMaxBufferDim || buf.height > wlMaxBufferDim || buf.stride < buf.width*4 {
		st.damages = nil
		st.bufferDamages = nil
		return
	}
	endOff := buf.offset + buf.stride*(buf.height-1) + buf.width*4
	if buf.offset < 0 || endOff > len(pool.data) {
		st.damages = nil
		st.bufferDamages = nil
		return
	}
	if buf.format != wlFormatARGB8888 && buf.format != wlFormatXRGB8888 {
		st.damages = nil
		st.bufferDamages = nil
		return
	}

	scale := st.scale
	if scale < 1 {
		scale = 1
	}

	// Merge surface-coordinate and buffer-coordinate damages into a tight bounding box
	hasDmg := false
	var box wlRect
	addBox := func(r wlRect) {
		cr, ok := clampRect(r, buf.width, buf.height)
		if !ok {
			return
		}
		if !hasDmg {
			box = cr
			hasDmg = true
			return
		}
		x0 := min(box.x, cr.x)
		y0 := min(box.y, cr.y)
		x1 := max(box.x+box.w, cr.x+cr.w)
		y1 := max(box.y+box.h, cr.y+cr.h)
		box = wlRect{x: x0, y: y0, w: x1 - x0, h: y1 - y0}
	}
	for _, r := range st.damages {
		addBox(wlRect{x: r.x * scale, y: r.y * scale, w: r.w * scale, h: r.h * scale})
	}
	for _, r := range st.bufferDamages {
		addBox(r)
	}
	st.damages = nil
	st.bufferDamages = nil
	if !hasDmg {
		box = wlRect{x: 0, y: 0, w: buf.width, h: buf.height}
	}

	now := time.Now()
	if now.Sub(st.burst.lastAt) < 250*time.Millisecond {
		if st.burst.burst < 10 {
			st.burst.burst++
		}
	} else {
		st.burst.burst = 1
	}
	st.burst.lastAt = now

	src := pool.data[buf.offset:endOff]
	usedScroll := false

	// Scroll-shift detection on tall full-width updates (terminals, editors, documents)
	if box.x == 0 && box.w == buf.width && box.h >= buf.height/2 && buf.height >= 32 {
		st.rgbaBuf = convertWLRectToRGBA(st.rgbaBuf, src, buf.stride, buf.format, 0, 0, buf.width, buf.height)
		fullRGBA := st.rgbaBuf
		curHashes := make([]uint64, buf.height)
		rowBytes := buf.width * 4
		for y := 0; y < buf.height; y++ {
			curHashes[y] = fnvRowHash(fullRGBA[y*rowBytes : (y+1)*rowBytes])
		}
		if st.prevW == buf.width && st.prevH == buf.height && len(st.prevHashes) == buf.height {
			if dy, bandTop, bandBot, ok := detectVerticalScroll(st.prevHashes, curHashes); ok {
				usedScroll = true
				srcY := bandTop - dy
				copyH := bandBot - bandTop + 1
				w.sendToBrowsers(encodeWLScrollCopy(c.id, surfID, buf.width, buf.height, srcY, bandTop, copyH, byte(scale)), true)

				// Send only changed rows above and below the scrolled band
				sendRangeIfChanged := func(yStart, yEnd int) {
					minY, maxY := -1, -1
					for y := yStart; y < yEnd; y++ {
						if curHashes[y] != st.prevHashes[y] {
							if minY == -1 {
								minY = y
							}
							maxY = y
						}
					}
					if minY >= 0 {
						rh := maxY - minY + 1
						strip := fullRGBA[minY*rowBytes : (maxY+1)*rowBytes]
						w.sendToBrowsers(encodeWLShmBlit(c.id, surfID, buf.width, buf.height, 0, minY, buf.width, rh, byte(scale), strip, st.burst.burst, &st.jpegBuf), true)
					}
				}
				if bandTop > 0 {
					sendRangeIfChanged(0, bandTop)
				}
				if bandBot+1 < buf.height {
					sendRangeIfChanged(bandBot+1, buf.height)
				}
			}
		}
		st.prevHashes = curHashes
		st.prevW = buf.width
		st.prevH = buf.height
		if !usedScroll {
			// Full-frame already converted; send just the damaged box
			var rectRGBA []byte
			if box.x == 0 && box.y == 0 && box.w == buf.width && box.h == buf.height {
				rectRGBA = fullRGBA
			} else {
				rectRGBA = make([]byte, box.w*box.h*4)
				for y := 0; y < box.h; y++ {
					sOff := (box.y+y)*rowBytes + box.x*4
					copy(rectRGBA[y*box.w*4:(y+1)*box.w*4], fullRGBA[sOff:sOff+box.w*4])
				}
			}
			w.sendToBrowsers(encodeWLShmBlit(c.id, surfID, buf.width, buf.height, box.x, box.y, box.w, box.h, byte(scale), rectRGBA, st.burst.burst, &st.jpegBuf), true)
			usedScroll = true // already sent
		}
	}

	if !usedScroll {
		st.rgbaBuf = convertWLRectToRGBA(st.rgbaBuf, src, buf.stride, buf.format, box.x, box.y, box.w, box.h)
		rgba := st.rgbaBuf
		// Update row hashes if this is a full-width sub-rect so future scrolls still match
		if st.prevW == buf.width && st.prevH == buf.height && len(st.prevHashes) == buf.height && box.x == 0 && box.w == buf.width {
			rowBytes := buf.width * 4
			for y := 0; y < box.h; y++ {
				st.prevHashes[box.y+y] = fnvRowHash(rgba[y*rowBytes : (y+1)*rowBytes])
			}
		} else if st.prevW != buf.width || st.prevH != buf.height {
			st.prevHashes = nil
			st.prevW = buf.width
			st.prevH = buf.height
		}
		w.sendToBrowsers(encodeWLShmBlit(c.id, surfID, buf.width, buf.height, box.x, box.y, box.w, box.h, byte(scale), rgba, st.burst.burst, &st.jpegBuf), true)
	}

	// Release wl_buffer immediately so client can recycle SHM without waiting on browser RTT
	var rel [8]byte
	binary.LittleEndian.PutUint32(rel[0:4], buf.id)
	binary.LittleEndian.PutUint32(rel[4:8], (8<<16)|0) // wl_buffer.release opcode 0
	_ = c.writeWire(rel[:])
}

func (w *WaylandHub) inspectClientMessage(c *wlUnixClient, objID uint32, opcode uint16, body []byte) {
	// shortcut: server-allocated IDs (>= 0xff000000) with opcode 1 + FD are wl_data_offer.receive; track offer IDs explicitly if another server-allocated FD interface is added
	if objID >= 0xff000000 && opcode == 1 {
		if fd, ok := c.popFD(); ok {
			data := w.getClipboardText()
			go func(fd int, payload []byte) {
				f := os.NewFile(uintptr(fd), "wl-clipboard-offer")
				if f != nil {
					_, _ = f.Write(payload)
					_ = f.Close()
				}
			}(fd, data)
		}
		return
	}

	kind := c.objTypes[objID]
	switch kind {
	case wlObjDisplay:
		if opcode == 1 && len(body) >= 4 { // get_registry(new_id)
			regID := binary.LittleEndian.Uint32(body[0:4])
			c.objTypes[regID] = wlObjRegistry
		}

	case wlObjRegistry:
		if opcode == 0 && len(body) >= 12 { // bind(name, iface, version, new_id)
			iface, off, ok := readWLString(body, 4)
			if ok && off+8 <= len(body) {
				newID := binary.LittleEndian.Uint32(body[off+4 : off+8])
				switch iface {
				case "wl_compositor":
					c.objTypes[newID] = wlObjCompositor
				case "wl_shm":
					c.objTypes[newID] = wlObjShm
				}
			}
		}

	case wlObjCompositor:
		if opcode == 0 && len(body) >= 4 { // create_surface(new_id)
			surfID := binary.LittleEndian.Uint32(body[0:4])
			c.objTypes[surfID] = wlObjSurface
			c.surfaces[surfID] = &wlSurfaceState{scale: 1}
		}

	case wlObjShm:
		if opcode == 0 && len(body) >= 8 { // create_pool(id, size) + SCM_RIGHTS fd
			poolID := binary.LittleEndian.Uint32(body[0:4])
			size := int(int32(binary.LittleEndian.Uint32(body[4:8])))
			fd, ok := c.popFD()
			if !ok {
				return
			}
			c.objTypes[poolID] = wlObjShmPool
			pool := &wlShmPool{fd: fd, refCount: 1}
			if err := pool.resize(size); err != nil {
				log.Printf("[Wayland] Client #%d wl_shm.create_pool mmap failed (size=%d): %v", c.id, size, err)
				pool.close()
				return
			}
			c.pools[poolID] = pool
		}

	case wlObjShmPool:
		switch opcode {
		case 0: // create_buffer(id, offset, width, height, stride, format)
			if len(body) >= 24 {
				bufID := binary.LittleEndian.Uint32(body[0:4])
				pool := c.pools[objID]
				if pool != nil {
					pool.refCount++
				}
				c.objTypes[bufID] = wlObjBuffer
				c.buffers[bufID] = &wlShmBuffer{
					id:     bufID,
					pool:   pool,
					offset: int(int32(binary.LittleEndian.Uint32(body[4:8]))),
					width:  int(int32(binary.LittleEndian.Uint32(body[8:12]))),
					height: int(int32(binary.LittleEndian.Uint32(body[12:16]))),
					stride: int(int32(binary.LittleEndian.Uint32(body[16:20]))),
					format: binary.LittleEndian.Uint32(body[20:24]),
				}
			}
		case 1: // destroy — keep mmap alive until all child wl_buffers are destroyed
			if p := c.pools[objID]; p != nil {
				delete(c.pools, objID)
				p.release()
			}
			delete(c.objTypes, objID)
		case 2: // resize(size)
			if len(body) >= 4 {
				if p := c.pools[objID]; p != nil {
					_ = p.resize(int(int32(binary.LittleEndian.Uint32(body[0:4]))))
				}
			}
		}

	case wlObjBuffer:
		if opcode == 0 { // destroy
			if b := c.buffers[objID]; b != nil && b.pool != nil {
				b.pool.release()
			}
			delete(c.buffers, objID)
			delete(c.objTypes, objID)
		}

	case wlObjSurface:
		st := c.surfaces[objID]
		if st == nil {
			st = &wlSurfaceState{scale: 1}
			c.surfaces[objID] = st
		}
		switch opcode {
		case 0: // destroy
			delete(c.surfaces, objID)
			delete(c.objTypes, objID)
		case 1: // attach(buffer, x, y)
			if len(body) >= 4 {
				st.pendingBufID = binary.LittleEndian.Uint32(body[0:4])
				st.hasAttach = true
			}
		case 2: // damage(x, y, w, h)
			if len(body) >= 16 {
				st.damages = append(st.damages, wlRect{
					x: int(int32(binary.LittleEndian.Uint32(body[0:4]))),
					y: int(int32(binary.LittleEndian.Uint32(body[4:8]))),
					w: int(int32(binary.LittleEndian.Uint32(body[8:12]))),
					h: int(int32(binary.LittleEndian.Uint32(body[12:16]))),
				})
			}
		case 6: // commit
			w.commitSurfaceSHM(c, objID, st)
		case 8: // set_buffer_scale(scale)
			if len(body) >= 4 {
				sc := int(int32(binary.LittleEndian.Uint32(body[0:4])))
				if sc >= 1 && sc <= 8 {
					st.scale = sc
				}
			}
		case 9: // damage_buffer(x, y, w, h)
			if len(body) >= 16 {
				st.bufferDamages = append(st.bufferDamages, wlRect{
					x: int(int32(binary.LittleEndian.Uint32(body[0:4]))),
					y: int(int32(binary.LittleEndian.Uint32(body[4:8]))),
					w: int(int32(binary.LittleEndian.Uint32(body[8:12]))),
					h: int(int32(binary.LittleEndian.Uint32(body[12:16]))),
				})
			}
		}
	}
}

func (w *WaylandHub) handleUnixConn(conn *net.UnixConn) {
	defer conn.Close()

	id := w.nextID.Add(1)
	pid := readPeerPID(conn)
	c := &wlUnixClient{
		id:       id,
		pid:      pid,
		conn:     conn,
		objTypes: map[uint32]wlObjKind{1: wlObjDisplay},
		pools:    make(map[uint32]*wlShmPool),
		buffers:  make(map[uint32]*wlShmBuffer),
		surfaces: make(map[uint32]*wlSurfaceState),
	}
	defer c.cleanup()

	w.mu.Lock()
	w.clients[id] = c
	w.mu.Unlock()

	var openPkt [9]byte
	openPkt[0] = wlMsgConnect
	binary.BigEndian.PutUint32(openPkt[1:5], id)
	binary.BigEndian.PutUint32(openPkt[5:9], pid)
	w.sendToBrowsers(openPkt[:], false)

	defer func() {
		w.mu.Lock()
		delete(w.clients, id)
		w.mu.Unlock()
		var closePkt [5]byte
		closePkt[0] = wlMsgDisconnect
		binary.BigEndian.PutUint32(closePkt[1:5], id)
		w.sendToBrowsers(closePkt[:], false)
	}()

	buf := make([]byte, 65536)
	oob := make([]byte, syscall.CmsgSpace(4*16))
	var acc []byte

	for {
		n, oobn, _, _, err := conn.ReadMsgUnix(buf, oob)
		if oobn > 0 {
			if scms, perr := syscall.ParseSocketControlMessage(oob[:oobn]); perr == nil {
				for _, scm := range scms {
					if fds, ferr := syscall.ParseUnixRights(&scm); ferr == nil {
						for _, fd := range fds {
							if len(c.pendingFDs) >= wlMaxPendingFDs {
								_ = syscall.Close(fd)
							} else {
								c.pendingFDs = append(c.pendingFDs, fd)
							}
						}
					}
				}
			}
		}
		if n > 0 {
			acc = append(acc, buf[:n]...)
			forwardEnd := 0
			for forwardEnd+8 <= len(acc) {
				objID := binary.LittleEndian.Uint32(acc[forwardEnd : forwardEnd+4])
				word := binary.LittleEndian.Uint32(acc[forwardEnd+4 : forwardEnd+8])
				opcode := uint16(word & 0xffff)
				msgSize := int(word >> 16)
				if msgSize < 8 || msgSize%4 != 0 {
					return
				}
				if forwardEnd+msgSize > len(acc) {
					break
				}
				body := acc[forwardEnd+8 : forwardEnd+msgSize]
				w.inspectClientMessage(c, objID, opcode, body)
				forwardEnd += msgSize
			}
			if forwardEnd > 0 {
				pkt := make([]byte, 5+forwardEnd)
				pkt[0] = wlMsgData
				binary.BigEndian.PutUint32(pkt[1:5], id)
				copy(pkt[5:], acc[:forwardEnd])
				w.sendToBrowsers(pkt, false)
				acc = append(acc[:0], acc[forwardEnd:]...)
			}
		}
		if err != nil {
			return
		}
	}
}

func (w *WaylandHub) RunUnix(ctx context.Context, sockPath string) {
	if sockPath == "" {
		return
	}
	_ = os.MkdirAll(filepath.Dir(sockPath), 0700)
	_ = os.Remove(sockPath)
	addr, err := net.ResolveUnixAddr("unix", sockPath)
	if err != nil {
		log.Printf("[Wayland] Invalid UNIX socket path %s: %v", sockPath, err)
		return
	}
	ln, err := net.ListenUnix("unix", addr)
	if err != nil {
		log.Printf("[Wayland] Failed to listen on UNIX socket %s: %v", sockPath, err)
		return
	}
	_ = os.Chmod(sockPath, 0777)
	log.Printf("[Wayland] Listening on UNIX socket %s (WAYLAND_DISPLAY=%s -> /ws/wayland)", sockPath, filepath.Base(sockPath))

	go func() {
		<-ctx.Done()
		_ = ln.Close()
	}()

	for {
		conn, err := ln.AcceptUnix()
		if err != nil {
			select {
			case <-ctx.Done():
				return
			default:
				log.Printf("[Wayland] Accept error: %v", err)
				return
			}
		}
		go w.handleUnixConn(conn)
	}
}

func (w *WaylandHub) HandleWS(hwr http.ResponseWriter, r *http.Request) {
	sessionID, selectedProto := resolveRequestSession(r)
	if !w.allowSession(sessionID) {
		http.Error(hwr, "session owned by another browser", http.StatusForbidden)
		return
	}
	useZstd := strings.EqualFold(r.URL.Query().Get("compress"), "zstd")
	up := w.wsUpgrader
	if useZstd {
		up = w.zstdUpgrader
	}
	var respHeader http.Header
	if selectedProto != "" {
		respHeader = http.Header{"Sec-WebSocket-Protocol": []string{selectedProto}}
	}
	ws, err := up.Upgrade(hwr, r, respHeader)
	if err != nil {
		log.Printf("[Wayland] WS upgrade error: %v", err)
		return
	}
	defer ws.Close()

	target := &wlBrowserTarget{
		ch:      make(chan []byte, wlBrowserQueueDepth),
		useZstd: useZstd,
	}
	w.mu.Lock()
	w.browsers[target] = struct{}{}
	w.mu.Unlock()
	w.inFlightBytes.Store(0)

	defer func() {
		w.mu.Lock()
		delete(w.browsers, target)
		w.mu.Unlock()
		close(target.ch)
		w.waitOrHandleAck(0)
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
			if len(data) < 2 {
				continue
			}
			switch data[0] {
			case wlMsgData:
				if len(data) >= 5 {
					cid := binary.BigEndian.Uint32(data[1:5])
					w.mu.RLock()
					c := w.clients[cid]
					w.mu.RUnlock()
					if c != nil {
						if err := c.writeWire(data[5:]); err != nil {
							_ = c.conn.Close()
						}
					}
				}
			case wlMsgDisconnect:
				if len(data) >= 5 {
					cid := binary.BigEndian.Uint32(data[1:5])
					w.mu.RLock()
					c := w.clients[cid]
					w.mu.RUnlock()
					if c != nil {
						_ = c.conn.Close()
					}
				}
			case wlMsgKeymap:
				_ = w.setKeymap(data[1:])
			case wlMsgSendKeymap:
				if len(data) >= 9 {
					cid := binary.BigEndian.Uint32(data[1:5])
					kbdID := binary.BigEndian.Uint32(data[5:9])
					w.sendKeymapToClient(cid, kbdID)
				}
			case wlMsgAck:
				if len(data) >= 9 {
					w.waitOrHandleAck(binary.BigEndian.Uint64(data[1:9]))
				}
			case wlMsgClipboardRead:
				if len(data) >= 11 {
					cid := binary.BigEndian.Uint32(data[1:5])
					srcID := binary.BigEndian.Uint32(data[5:9])
					mlen := int(binary.BigEndian.Uint16(data[9:11]))
					if 11+mlen <= len(data) {
						w.requestClipboardFromClient(cid, srcID, string(data[11:11+mlen]))
					}
				}
			case wlMsgClipboardText:
				w.setClipboardText(data[1:])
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
			// Skip zstd on already-compressed JPEG SHM blits to avoid wasted CPU
			isJPEG := len(frame) > 22 && frame[0] == wlMsgShmBlit && frame[22] == wlCodecJPEG
			if err := writeWSFrame(ws, target.useZstd && !isJPEG, frame); err != nil {
				return
			}
		}
	}
}
