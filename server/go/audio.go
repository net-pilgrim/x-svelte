package main

import (
	"context"
	"encoding/binary"
	"io"
	"log"
	"net/http"
	"os"
	"sync"
	"time"

	"github.com/gorilla/websocket"
)

const (
	audioCodecPCM16LE byte = 0x01
	audioFrameMs           = 20
	audioHangoverFrames    = 12 // 240 ms silence tail before gating
	audioClientQueueDepth  = 4  // 80 ms max per-client queue before dropping frames
	audioSilenceThreshold  = 2  // |sample| <= 2 treated as digital silence
)

// AudioHub fans out 20 ms silence-gated PCM frames from a PulseAudio pipe-sink
// FIFO to connected browser /ws/audio clients over a dedicated WebSocket.
type AudioHub struct {
	sampleRate   uint16
	channels     uint8
	chunkBytes   int
	upgrader     websocket.Upgrader
	allowSession func(sessionID string) bool

	mu          sync.RWMutex
	subscribers map[chan []byte]struct{}
}

func newAudioHub(sampleRate int, channels int, checkOriginFn func(*http.Request) bool, allowSession func(string) bool) *AudioHub {
	if sampleRate < 8000 || sampleRate > 65535 {
		sampleRate = 48000
	}
	if channels < 1 || channels > 2 {
		channels = 2
	}
	if checkOriginFn == nil {
		checkOriginFn = func(r *http.Request) bool { return checkOriginFor(r, nil) }
	}
	if allowSession == nil {
		allowSession = func(string) bool { return true }
	}
	chunkBytes := (sampleRate * audioFrameMs / 1000) * channels * 2
	return &AudioHub{
		sampleRate:   uint16(sampleRate),
		channels:     uint8(channels),
		chunkBytes:   chunkBytes,
		upgrader:     websocket.Upgrader{CheckOrigin: checkOriginFn, EnableCompression: false},
		allowSession: allowSession,
		subscribers:  make(map[chan []byte]struct{}),
	}
}

func (a *AudioHub) Subscribe() chan []byte {
	ch := make(chan []byte, audioClientQueueDepth)
	a.mu.Lock()
	a.subscribers[ch] = struct{}{}
	a.mu.Unlock()
	return ch
}

func (a *AudioHub) Unsubscribe(ch chan []byte) {
	a.mu.Lock()
	if _, ok := a.subscribers[ch]; ok {
		delete(a.subscribers, ch)
		close(ch)
	}
	a.mu.Unlock()
}

func (a *AudioHub) SubscriberCount() int {
	a.mu.RLock()
	n := len(a.subscribers)
	a.mu.RUnlock()
	return n
}

func isSilentPCM16LE(pcm []byte) bool {
	for i := 0; i+1 < len(pcm); i += 2 {
		v := int16(binary.LittleEndian.Uint16(pcm[i : i+2]))
		if v > audioSilenceThreshold || v < -audioSilenceThreshold {
			return false
		}
	}
	return true
}

func (a *AudioHub) encodeFrame(pcm []byte) []byte {
	frame := make([]byte, 4+len(pcm))
	frame[0] = audioCodecPCM16LE
	binary.BigEndian.PutUint16(frame[1:3], a.sampleRate)
	frame[3] = a.channels
	copy(frame[4:], pcm)
	return frame
}

func (a *AudioHub) BroadcastPCM(pcm []byte) {
	a.mu.RLock()
	if len(a.subscribers) == 0 {
		a.mu.RUnlock()
		return
	}
	frame := a.encodeFrame(pcm)
	for ch := range a.subscribers {
		// Drop frame if client is behind so audio latency never builds up
		select {
		case ch <- frame:
		default:
		}
	}
	a.mu.RUnlock()
}

// StreamReader drains PCM chunks continuously (even with zero subscribers so
// PulseAudio's pipe-sink never stalls) and broadcasts non-silent frames.
func (a *AudioHub) StreamReader(r io.Reader) error {
	buf := make([]byte, a.chunkBytes)
	hangover := 0
	for {
		if _, err := io.ReadFull(r, buf); err != nil {
			return err
		}
		if !isSilentPCM16LE(buf) {
			hangover = audioHangoverFrames
			a.BroadcastPCM(buf)
		} else if hangover > 0 {
			hangover--
			a.BroadcastPCM(buf)
		}
	}
}

func (a *AudioHub) RunFIFO(ctx context.Context, fifoPath string) {
	if fifoPath == "" {
		return
	}
	loggedWaiting := false
	for {
		select {
		case <-ctx.Done():
			return
		default:
		}

		f, err := os.OpenFile(fifoPath, os.O_RDONLY, 0)
		if err != nil {
			if !loggedWaiting {
				log.Printf("[Audio] Waiting for PulseAudio pipe-sink FIFO at %s", fifoPath)
				loggedWaiting = true
			}
			select {
			case <-ctx.Done():
				return
			case <-time.After(1500 * time.Millisecond):
				continue
			}
		}

		loggedWaiting = false
		log.Printf("[Audio] Streaming PCM from %s (%d Hz, %d ch, %d ms frames)", fifoPath, a.sampleRate, a.channels, audioFrameMs)
		_ = a.StreamReader(f)
		_ = f.Close()

		select {
		case <-ctx.Done():
			return
		case <-time.After(250 * time.Millisecond):
		}
	}
}

func (a *AudioHub) HandleWS(w http.ResponseWriter, r *http.Request) {
	sessionID, selectedProto := resolveRequestSession(r)

	// Enforce same session ownership as /ws so another browser cannot eavesdrop on audio
	if !a.allowSession(sessionID) {
		http.Error(w, "session owned by another browser", http.StatusForbidden)
		return
	}

	var respHeader http.Header
	if selectedProto != "" {
		respHeader = http.Header{"Sec-WebSocket-Protocol": []string{selectedProto}}
	}
	ws, err := a.upgrader.Upgrade(w, r, respHeader)
	if err != nil {
		log.Printf("[Audio] WS upgrade error: %v", err)
		return
	}
	defer ws.Close()

	ch := a.Subscribe()
	defer a.Unsubscribe(ch)

	done := make(chan struct{})
	go func() {
		defer close(done)
		ws.SetReadLimit(1024)
		_ = ws.SetReadDeadline(time.Now().Add(wsPongWait))
		ws.SetPongHandler(func(string) error {
			return ws.SetReadDeadline(time.Now().Add(wsPongWait))
		})
		for {
			if _, _, err := ws.ReadMessage(); err != nil {
				return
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
			_ = ws.SetWriteDeadline(time.Now().Add(2 * time.Second))
			if err := ws.WriteMessage(websocket.PingMessage, nil); err != nil {
				return
			}
		case frame, ok := <-ch:
			if !ok {
				return
			}
			_ = ws.SetWriteDeadline(time.Now().Add(2 * time.Second))
			if err := ws.WriteMessage(websocket.BinaryMessage, frame); err != nil {
				return
			}
		}
	}
}
