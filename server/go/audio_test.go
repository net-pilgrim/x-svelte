package main

import (
	"bytes"
	"encoding/binary"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

func TestAudioSilenceGateAndWebSocketStream(t *testing.T) {
	ah := newAudioHub(48000, 2, nil, nil)
	if ah.chunkBytes != 3840 {
		t.Fatalf("expected 3840 bytes per 20ms stereo 48kHz frame, got %d", ah.chunkBytes)
	}

	// Silence check
	silent := make([]byte, ah.chunkBytes)
	if !isSilentPCM16LE(silent) {
		t.Fatal("all-zero chunk should be detected as silent")
	}
	tone := make([]byte, ah.chunkBytes)
	binary.LittleEndian.PutUint16(tone[0:2], uint16(12000))
	if isSilentPCM16LE(tone) {
		t.Fatal("non-zero PCM tone should not be detected as silent")
	}

	// Start /ws/audio server
	mux := http.NewServeMux()
	mux.HandleFunc("/ws/audio", ah.HandleWS)
	srv := httptest.NewServer(mux)
	defer srv.Close()

	wsURL := "ws" + strings.TrimPrefix(srv.URL, "http") + "/ws/audio"
	sid := strings.Repeat("b2", 32)
	proto := wsSessionProtocolPrefix + sid
	dialer := websocket.Dialer{Subprotocols: []string{proto}}
	headers := http.Header{"Origin": []string{srv.URL}}

	ws, resp, err := dialer.Dial(wsURL, headers)
	if err != nil {
		t.Fatalf("audio WS dial failed: %v", err)
	}
	defer ws.Close()
	if resp.Header.Get("Sec-WebSocket-Protocol") != proto {
		t.Fatalf("expected echoed subprotocol %q, got %q", proto, resp.Header.Get("Sec-WebSocket-Protocol"))
	}

	// Feed: 2 silent frames (must be gated) + 1 tone frame (must be delivered) + 1 silent hangover frame (delivered)
	var stream bytes.Buffer
	stream.Write(silent)
	stream.Write(silent)
	stream.Write(tone)
	stream.Write(silent)

	go func() {
		_ = ah.StreamReader(&stream)
	}()

	_ = ws.SetReadDeadline(time.Now().Add(2 * time.Second))
	mt, msg, err := ws.ReadMessage()
	if err != nil {
		t.Fatalf("failed reading audio frame: %v", err)
	}
	if mt != websocket.BinaryMessage {
		t.Fatalf("expected binary message, got %d", mt)
	}
	if len(msg) != 4+ah.chunkBytes {
		t.Fatalf("expected frame len %d, got %d", 4+ah.chunkBytes, len(msg))
	}
	if msg[0] != audioCodecPCM16LE || binary.BigEndian.Uint16(msg[1:3]) != 48000 || msg[3] != 2 {
		t.Fatalf("unexpected audio header: %v", msg[:4])
	}
	if binary.LittleEndian.Uint16(msg[4:6]) != 12000 {
		t.Fatalf("first delivered frame should be the tone frame (silent prefix gated), got sample %d", binary.LittleEndian.Uint16(msg[4:6]))
	}

	// Hangover silent frame should arrive right after tone
	_, msg2, err := ws.ReadMessage()
	if err != nil {
		t.Fatalf("expected hangover frame after tone: %v", err)
	}
	if binary.LittleEndian.Uint16(msg2[4:6]) != 0 {
		t.Fatalf("expected hangover silent frame, got sample %d", binary.LittleEndian.Uint16(msg2[4:6]))
	}
}

func TestAudioSessionOwnershipEnforced(t *testing.T) {
	app := newBridgeApp(BridgeConfig{DisplayNum: 10, AudioRate: 48000, AudioChannels: 2})
	srv := httptest.NewServer(app.Handler())
	defer srv.Close()

	ownerSID := strings.Repeat("c3", 32)
	foreignSID := strings.Repeat("d4", 32)
	headers := http.Header{"Origin": []string{srv.URL}}

	// Owner connects to /ws
	wsURL := "ws" + strings.TrimPrefix(srv.URL, "http") + "/ws"
	ownerWS, _, err := (&websocket.Dialer{Subprotocols: []string{wsSessionProtocolPrefix + ownerSID}}).Dial(wsURL, headers)
	if err != nil {
		t.Fatalf("owner /ws dial failed: %v", err)
	}
	defer ownerWS.Close()

	// Foreign session must get 403 on /ws/audio
	audioURL := "ws" + strings.TrimPrefix(srv.URL, "http") + "/ws/audio"
	if _, resp, err := (&websocket.Dialer{Subprotocols: []string{wsSessionProtocolPrefix + foreignSID}}).Dial(audioURL, headers); err == nil || resp == nil || resp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 for foreign /ws/audio session, got err=%v resp=%v", err, resp)
	}

	// Owner session succeeds on /ws/audio
	audioWS, _, err := (&websocket.Dialer{Subprotocols: []string{wsSessionProtocolPrefix + ownerSID}}).Dial(audioURL, headers)
	if err != nil {
		t.Fatalf("owner /ws/audio dial failed: %v", err)
	}
	_ = audioWS.Close()
}
