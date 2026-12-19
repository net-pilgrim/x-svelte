package main

import (
	"bytes"
	"encoding/binary"
	"image"
	"image/jpeg"
	"time"
)

const (
	MsgImageBlit    byte = 11
	imgCodecJPEG    byte = 1
	putImageMinPx        = 16384 // 128x128 pixels
	putImageMaxReq       = 16 * 1024 * 1024
)

type x11FrameEmitter func(frame []byte, isSwap bool)

// x11StreamProcessor frames X11 client requests, detects GLX SwapBuffers for pacing,
// and adaptively JPEG-encodes large high-entropy ZPixmap PutImage blits when a zstd-capable
// browser is connected (leaving low-entropy UI/text and translucent regions lossless).
type x11StreamProcessor struct {
	clientID      uint32
	handshakeDone bool
	isLE          bool
	hdrBuf        [12]byte
	hdrLen        int
	skipBytes     int

	// Active PutImage capture state
	holdingPutHdr bool
	capturing     bool
	captureBuf    []byte
	captureWant   int
	captureHdr    int // 4 for normal request, 8 for BIG-REQUESTS

	// Per-drawable rapid-update tracking for adaptive quality
	drawableHits map[uint32]drawableRate
}

type drawableRate struct {
	lastAt time.Time
	burst  int
}

func newX11StreamProcessor(clientID uint32) *x11StreamProcessor {
	return &x11StreamProcessor{
		clientID:     clientID,
		drawableHits: make(map[uint32]drawableRate),
	}
}

func (p *x11StreamProcessor) feed(chunk []byte, allowAdaptive bool, emit x11FrameEmitter) {
	i := 0
	rawStart := 0
	sawSwap := false

	flushRaw := func(end int) {
		if end <= rawStart {
			return
		}
		seg := chunk[rawStart:end]
		pkt := make([]byte, 5+len(seg))
		pkt[0] = MsgData
		binary.BigEndian.PutUint32(pkt[1:5], p.clientID)
		copy(pkt[5:], seg)
		emit(pkt, sawSwap)
		sawSwap = false
		rawStart = end
	}

	for i < len(chunk) {
		if p.capturing {
			need := p.captureWant - len(p.captureBuf)
			n := len(chunk) - i
			if n > need {
				n = need
			}
			p.captureBuf = append(p.captureBuf, chunk[i:i+n]...)
			i += n
			rawStart = i
			if len(p.captureBuf) == p.captureWant {
				p.finishPutImage(emit)
			}
			continue
		}

		if p.skipBytes > 0 {
			n := len(chunk) - i
			if n > p.skipBytes {
				n = p.skipBytes
			}
			p.skipBytes -= n
			i += n
			continue
		}

		if !p.handshakeDone {
			need := 12 - p.hdrLen
			n := len(chunk) - i
			if n > need {
				n = need
			}
			copy(p.hdrBuf[p.hdrLen:], chunk[i:i+n])
			p.hdrLen += n
			i += n
			if p.hdrLen < 12 {
				break
			}
			p.isLE = p.hdrBuf[0] != 0x42
			var authNameLen, authDataLen uint16
			if p.isLE {
				authNameLen = binary.LittleEndian.Uint16(p.hdrBuf[6:8])
				authDataLen = binary.LittleEndian.Uint16(p.hdrBuf[8:10])
			} else {
				authNameLen = binary.BigEndian.Uint16(p.hdrBuf[6:8])
				authDataLen = binary.BigEndian.Uint16(p.hdrBuf[8:10])
			}
			p.skipBytes = int((authNameLen+3)&^3) + int((authDataLen+3)&^3)
			p.hdrLen = 0
			p.handshakeDone = true
			continue
		}

		// Accumulate 4-byte X11 request header (or 8-byte BIG-REQUESTS header)
		reqStartInChunk := i
		targetHdr := 4
		if p.hdrLen >= 4 {
			targetHdr = 8
		}
		need := targetHdr - p.hdrLen
		n := len(chunk) - i
		if n > need {
			n = need
		}
		// If we are about to read the first bytes of a potential PutImage (opcode 72),
		// flush prior raw bytes cleanly so a split header doesn't leak into MsgData if we capture it.
		if p.hdrLen == 0 && chunk[i] == 72 && allowAdaptive {
			flushRaw(reqStartInChunk)
			p.holdingPutHdr = true
		}
		copy(p.hdrBuf[p.hdrLen:], chunk[i:i+n])
		p.hdrLen += n
		i += n

		// If holding a PutImage header, keep rawStart past these bytes until header completes
		if p.holdingPutHdr {
			rawStart = i
		}
		if p.hdrLen < 4 {
			break
		}

		var lenWords uint16
		if p.isLE {
			lenWords = binary.LittleEndian.Uint16(p.hdrBuf[2:4])
		} else {
			lenWords = binary.BigEndian.Uint16(p.hdrBuf[2:4])
		}

		var totalBytes int
		hdrSize := 4
		if lenWords == 0 {
			if p.hdrLen < 8 {
				continue // wait for BIG-REQUESTS length
			}
			hdrSize = 8
			var extWords uint32
			if p.isLE {
				extWords = binary.LittleEndian.Uint32(p.hdrBuf[4:8])
			} else {
				extWords = binary.BigEndian.Uint32(p.hdrBuf[4:8])
			}
			if extWords < 2 {
				if p.holdingPutHdr {
					pkt := make([]byte, 5+p.hdrLen)
					pkt[0] = MsgData
					binary.BigEndian.PutUint32(pkt[1:5], p.clientID)
					copy(pkt[5:], p.hdrBuf[:p.hdrLen])
					emit(pkt, false)
					p.holdingPutHdr = false
					rawStart = i
				}
				p.hdrLen = 0
				break
			}
			totalBytes = int(extWords) * 4
		} else {
			totalBytes = int(lenWords) * 4
		}

		if p.hdrBuf[0] == 143 && p.hdrBuf[1] == 11 {
			sawSwap = true
		}

		isCandidatePutImage := p.holdingPutHdr &&
			allowAdaptive &&
			p.hdrBuf[0] == 72 &&
			p.hdrBuf[1] == 2 && // ZPixmap
			totalBytes >= hdrSize+20+putImageMinPx*4 &&
			totalBytes <= putImageMaxReq

		if isCandidatePutImage {
			p.holdingPutHdr = false
			p.capturing = true
			p.captureWant = totalBytes
			p.captureHdr = hdrSize
			p.captureBuf = make([]byte, hdrSize, totalBytes)
			copy(p.captureBuf, p.hdrBuf[:hdrSize])
			p.hdrLen = 0
			rawStart = i
			continue
		}

		// If we held back a non-candidate PutImage header (e.g. small PutImage or XYPixmap), emit its header now
		if p.holdingPutHdr {
			p.holdingPutHdr = false
			pkt := make([]byte, 5+hdrSize)
			pkt[0] = MsgData
			binary.BigEndian.PutUint32(pkt[1:5], p.clientID)
			copy(pkt[5:], p.hdrBuf[:hdrSize])
			emit(pkt, false)
			rawStart = i
		}

		p.skipBytes = totalBytes - hdrSize
		p.hdrLen = 0
	}

	flushRaw(len(chunk))
}

func (p *x11StreamProcessor) finishPutImage(emit x11FrameEmitter) {
	req := p.captureBuf
	hdrSize := p.captureHdr
	p.capturing = false
	p.captureBuf = nil
	p.captureWant = 0

	if blit := p.tryEncodePutImage(req, hdrSize); blit != nil {
		emit(blit, false)
		return
	}

	// Fallback: send original lossless PutImage as MsgData (zstd-compressed downstream)
	pkt := make([]byte, 5+len(req))
	pkt[0] = MsgData
	binary.BigEndian.PutUint32(pkt[1:5], p.clientID)
	copy(pkt[5:], req)
	emit(pkt, false)
}

func (p *x11StreamProcessor) tryEncodePutImage(req []byte, hdrSize int) []byte {
	if len(req) < hdrSize+20 {
		return nil
	}
	b := req[hdrSize:]
	var drawable, gc uint32
	var width, height uint16
	var dstX, dstY int16
	if p.isLE {
		drawable = binary.LittleEndian.Uint32(b[0:4])
		gc = binary.LittleEndian.Uint32(b[4:8])
		width = binary.LittleEndian.Uint16(b[8:10])
		height = binary.LittleEndian.Uint16(b[10:12])
		dstX = int16(binary.LittleEndian.Uint16(b[12:14]))
		dstY = int16(binary.LittleEndian.Uint16(b[14:16]))
	} else {
		drawable = binary.BigEndian.Uint32(b[0:4])
		gc = binary.BigEndian.Uint32(b[4:8])
		width = binary.BigEndian.Uint16(b[8:10])
		height = binary.BigEndian.Uint16(b[10:12])
		dstX = int16(binary.BigEndian.Uint16(b[12:14]))
		dstY = int16(binary.BigEndian.Uint16(b[14:16]))
	}
	leftPad := b[16]
	depth := b[17]
	if leftPad != 0 || (depth != 24 && depth != 32) {
		return nil
	}
	w, h := int(width), int(height)
	totalPx := w * h
	if w <= 0 || h <= 0 || totalPx < putImageMinPx {
		return nil
	}
	pixels := b[20:]
	if len(pixels) < totalPx*4 {
		return nil
	}

	// Track per-drawable burst rate for adaptive JPEG quality (faster scrolling/video -> lower Q)
	now := time.Now()
	dr := p.drawableHits[drawable]
	if now.Sub(dr.lastAt) < 250*time.Millisecond {
		if dr.burst < 10 {
			dr.burst++
		}
	} else {
		dr.burst = 1
	}
	dr.lastAt = now
	p.drawableHits[drawable] = dr

	// Fast 16x16 2D grid entropy & alpha scan (~10us; avoids power-of-2 column aliasing)
	stepX := w / 16
	if stepX < 1 {
		stepX = 1
	}
	stepY := h / 16
	if stepY < 1 {
		stepY = 1
	}
	var seen [4096]uint8
	uniqueColors := 0
	for y := 0; y < h; y += stepY {
		rowOff := y * w * 4
		for x := 0; x < w; x += stepX {
			off := rowOff + x*4
			if depth == 32 && pixels[off+3] != 255 {
				// Translucent ARGB region (e.g., GTK CSD shadows): keep lossless to preserve alpha
				return nil
			}
			key := (int(pixels[off+2]>>4) << 8) | (int(pixels[off+1]>>4) << 4) | int(pixels[off]>>4)
			if seen[key] == 0 {
				seen[key] = 1
				uniqueColors++
			}
		}
	}

	minColors := 32
	quality := 85
	if dr.burst >= 3 {
		minColors = 16
		quality = 75
	}
	if uniqueColors < minColors {
		// Low-entropy UI / sharp text / flat fills: keep lossless zstd
		return nil
	}

	rgba := image.NewRGBA(image.Rect(0, 0, w, h))
	dst := rgba.Pix
	for i := 0; i < totalPx*4; i += 4 {
		dst[i] = pixels[i+2]   // R
		dst[i+1] = pixels[i+1] // G
		dst[i+2] = pixels[i]   // B
		dst[i+3] = 255         // A
	}

	var jpegBuf bytes.Buffer
	if err := jpeg.Encode(&jpegBuf, rgba, &jpeg.Options{Quality: quality}); err != nil {
		return nil
	}
	jpegBytes := jpegBuf.Bytes()
	// Only use lossy JPEG if it beats raw pixels by at least 4x
	if len(jpegBytes)*4 >= totalPx*4 {
		return nil
	}

	pkt := make([]byte, 22+len(jpegBytes))
	pkt[0] = MsgImageBlit
	binary.BigEndian.PutUint32(pkt[1:5], p.clientID)
	binary.BigEndian.PutUint32(pkt[5:9], drawable)
	binary.BigEndian.PutUint32(pkt[9:13], gc)
	binary.BigEndian.PutUint16(pkt[13:15], uint16(dstX))
	binary.BigEndian.PutUint16(pkt[15:17], uint16(dstY))
	binary.BigEndian.PutUint16(pkt[17:19], width)
	binary.BigEndian.PutUint16(pkt[19:21], height)
	pkt[21] = imgCodecJPEG
	copy(pkt[22:], jpegBytes)
	return pkt
}
