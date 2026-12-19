import { OPCODES, RENDER_OPCODES } from '../protocol';
import { BinaryWriter } from '../buffer';
import { createHandler } from './types';

function pictOpToComposite(op: number): GlobalCompositeOperation | null {
  switch (op) {
    case 0: return 'destination-out';
    case 1: return 'source-over';
    case 2: return null;
    case 3: return 'source-over';
    case 4: return 'destination-over';
    case 5: return 'source-in';
    case 6: return 'destination-in';
    case 7: return 'source-out';
    case 8: return 'destination-out';
    case 9: return 'source-atop';
    case 10: return 'destination-atop';
    case 11: return 'xor';
    case 12: return 'lighter';
    default: return 'source-over';
  }
}

interface RenderPicture {
  id: number;
  drawable: number;
  format: number;
  repeat: number;
  clipOrigin: { x: number; y: number };
  clipRects: Array<{ x: number; y: number; w: number; h: number }>;
  solidColor?: { r: number; g: number; b: number; a: number; css: string };
  gradient?: {
    type: 'linear' | 'radial';
    x1: number;
    y1: number;
    x2: number;
    y2: number;
    stops: Array<{ offset: number; color: { r: number; g: number; b: number; a: number; css: string } }>;
  };
  transform?: { a: number; b: number; c: number; d: number; e: number; f: number } | null;
  filter?: 'nearest' | 'bilinear';
}

interface RenderGlyph {
  w: number;
  h: number;
  x: number;
  y: number;
  xOff: number;
  yOff: number;
  stride: number;
  data: Uint8Array;
}

interface RenderGlyphSet {
  id: number;
  format: number;
  glyphs: Map<number, RenderGlyph>;
}

interface RenderState {
  pictures: Map<number, RenderPicture>;
  glyphSets: Map<number, RenderGlyphSet>;
}

const renderStates = new WeakMap<object, RenderState>();

function getRenderState(server: any): RenderState {
  let state = renderStates.get(server);
  if (!state) {
    state = {
      pictures: new Map(),
      glyphSets: new Map(),
    };
    renderStates.set(server, state);
  }
  return state;
}

function parseFixed(val: number): number {
  return val / 65536;
}

function renderColorToRgba(r16: number, g16: number, b16: number, a16: number): { r: number; g: number; b: number; a: number; css: string } {
  if (a16 === 0) return { r: 0, g: 0, b: 0, a: 0, css: 'rgba(0,0,0,0)' };
  const r = Math.min(255, Math.round((r16 / a16) * 255));
  const g = Math.min(255, Math.round((g16 / a16) * 255));
  const b = Math.min(255, Math.round((b16 / a16) * 255));
  const a = Number((a16 / 65535).toFixed(3));
  return { r, g, b, a, css: `rgba(${r}, ${g}, ${b}, ${a})` };
}

function applyClip(ctx: CanvasRenderingContext2D, dstPic: RenderPicture, offset: { x: number; y: number }) {
  if (dstPic.clipRects && dstPic.clipRects.length > 0) {
    ctx.beginPath();
    for (const r of dstPic.clipRects) {
      ctx.rect(r.x + dstPic.clipOrigin.x + offset.x, r.y + dstPic.clipOrigin.y + offset.y, r.w, r.h);
    }
    ctx.clip();
  }
}


export const handleRender = createHandler(
  OPCODES.Render,
  'Render',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
    const minorOpcode = dataByte;
    const state = getRenderState(server);

    switch (minorOpcode) {
      case RENDER_OPCODES.QueryVersion: {
        const clientMajor = reader.readCard32();
        const clientMinor = reader.readCard32();
        const w = new BinaryWriter(32, isLE);
        w.writeCard8(1); // Reply
        w.writeCard8(0);
        w.writeCard16(seq);
        w.writeCard32(0); // length = 0
        w.writeCard32(0); // major version = 0
        w.writeCard32(10); // minor version = 10
        for (let i = 0; i < 16; i++) w.writeCard8(0);
        server.sendToClient(client.id, w.toUint8Array());
        return;
      }

      case RENDER_OPCODES.QueryPictFormats: {
        const w = new BinaryWriter(172, isLE);
        w.writeCard8(1); // Reply
        w.writeCard8(0);
        w.writeCard16(seq);
        w.writeCard32(35); // length = 35 words
        w.writeCard32(4); // numFormats
        w.writeCard32(1); // numScreens
        w.writeCard32(1); // numDepths
        w.writeCard32(1); // numVisuals
        w.writeCard32(0); // numSubpixel
        w.writeCard32(0); // pad

        // Format 1 (A1)
        w.writeCard32(1);
        w.writeCard8(1);
        w.writeCard8(1);
        w.writeCard16(0);
        w.writeCard16(0); w.writeCard16(0); w.writeCard16(0); w.writeCard16(0);
        w.writeCard16(0); w.writeCard16(0); w.writeCard16(0); w.writeCard16(1);
        w.writeCard32(0);

        // Format 2 (A8)
        w.writeCard32(2);
        w.writeCard8(1);
        w.writeCard8(8);
        w.writeCard16(0);
        w.writeCard16(0); w.writeCard16(0); w.writeCard16(0); w.writeCard16(0);
        w.writeCard16(0); w.writeCard16(0); w.writeCard16(0); w.writeCard16(0xff);
        w.writeCard32(0);

        // Format 3 (RGB24)
        w.writeCard32(3);
        w.writeCard8(1);
        w.writeCard8(24);
        w.writeCard16(0);
        w.writeCard16(16); w.writeCard16(0xff);
        w.writeCard16(8);  w.writeCard16(0xff);
        w.writeCard16(0);  w.writeCard16(0xff);
        w.writeCard16(0);  w.writeCard16(0);
        w.writeCard32(0);

        // Format 4 (ARGB32)
        w.writeCard32(4);
        w.writeCard8(1);
        w.writeCard8(32);
        w.writeCard16(0);
        w.writeCard16(16); w.writeCard16(0xff);
        w.writeCard16(8);  w.writeCard16(0xff);
        w.writeCard16(0);  w.writeCard16(0xff);
        w.writeCard16(24); w.writeCard16(0xff);
        w.writeCard32(0);

        // PICTSCREEN (8B)
        w.writeCard32(1); // numDepths
        w.writeCard32(3); // fallback format = 3 (RGB24)

        // PICTDEPTH (8B)
        w.writeCard8(24); // depth
        w.writeCard8(0);  // pad
        w.writeCard16(1); // numVisuals
        w.writeCard32(0); // pad

        // PICTVISUAL (8B)
        w.writeCard32(server.rootVisualId);
        w.writeCard32(3); // format = 3

        // subpixel (4B)
        w.writeCard32(0);

        server.sendToClient(client.id, w.toUint8Array());
        return;
      }

      case RENDER_OPCODES.QueryFilters: {
        const drawable = reader.readCard32();
        const w = new BinaryWriter(52, isLE);
        w.writeCard8(1); // Reply
        w.writeCard8(0);
        w.writeCard16(seq);
        w.writeCard32(5); // length = 5 words
        w.writeCard32(0); // numAliases = 0
        w.writeCard32(2); // numFilters = 2
        for (let i = 0; i < 16; i++) w.writeCard8(0);

        w.writeCard8(7);
        w.writeString('nearest');
        w.writeCard8(8);
        w.writeString('bilinear');
        w.writeCard8(0);
        w.writeCard8(0);
        w.writeCard8(0);

        server.sendToClient(client.id, w.toUint8Array());
        return;
      }

      case RENDER_OPCODES.CreatePicture: {
        const pid = reader.readCard32();
        const drawable = reader.readCard32();
        const format = reader.readCard32();
        const valueMask = reader.readCard32();
        const picture: RenderPicture = {
          id: pid,
          drawable,
          format,
          repeat: 0,
          clipOrigin: { x: 0, y: 0 },
          clipRects: [],
        };
        // Parse value mask fields if present (repeat=1, clip-x=2, clip-y=4, clip-mask=8, etc.)
        // For simplicity, read valueMask bits and skip/extract known values
        // Parse value mask fields in ascending bit order (CPRepeat, CPAlphaMap, CPAlphaXOrigin, CPAlphaYOrigin, CPClipXOrigin, CPClipYOrigin, CPClipMask)
        let maskBits = valueMask;
        if (maskBits & 0x0001) { // CPRepeat
          picture.repeat = reader.readCard32();
          maskBits &= ~0x0001;
        }
        if (maskBits & 0x0002) { // CPAlphaMap
          reader.skip(4);
          maskBits &= ~0x0002;
        }
        if (maskBits & 0x0004) { // CPAlphaXOrigin
          reader.skip(4);
          maskBits &= ~0x0004;
        }
        if (maskBits & 0x0008) { // CPAlphaYOrigin
          reader.skip(4);
          maskBits &= ~0x0008;
        }
        if (maskBits & 0x0010) { // CPClipXOrigin
          picture.clipOrigin.x = reader.readInt32();
          maskBits &= ~0x0010;
        }
        if (maskBits & 0x0020) { // CPClipYOrigin
          picture.clipOrigin.y = reader.readInt32();
          maskBits &= ~0x0020;
        }
        if (maskBits & 0x0040) { // CPClipMask
          const clipMask = reader.readCard32();
          if (clipMask === 0) picture.clipRects = [];
          maskBits &= ~0x0040;
        }
        // Skip any higher set bits (valueMask >> 7)
        let remMask = maskBits >> 7;
        while (remMask > 0) {
          if (remMask & 1) reader.skip(4);
          remMask >>= 1;
        }
        state.pictures.set(pid, picture);
        return;
      }

      case RENDER_OPCODES.ChangePicture: {
        const pid = reader.readCard32();
        const valueMask = reader.readCard32();
        const picture = state.pictures.get(pid);
        if (picture) {
          let maskBits = valueMask;
          if (maskBits & 0x0001) { // CPRepeat
            picture.repeat = reader.readCard32();
            maskBits &= ~0x0001;
          }
          if (maskBits & 0x0002) { // CPAlphaMap
            reader.skip(4);
            maskBits &= ~0x0002;
          }
          if (maskBits & 0x0004) { // CPAlphaXOrigin
            reader.skip(4);
            maskBits &= ~0x0004;
          }
          if (maskBits & 0x0008) { // CPAlphaYOrigin
            reader.skip(4);
            maskBits &= ~0x0008;
          }
          if (maskBits & 0x0010) { // CPClipXOrigin
            picture.clipOrigin.x = reader.readInt32();
            maskBits &= ~0x0010;
          }
          if (maskBits & 0x0020) { // CPClipYOrigin
            picture.clipOrigin.y = reader.readInt32();
            maskBits &= ~0x0020;
          }
          if (maskBits & 0x0040) { // CPClipMask
            const clipMask = reader.readCard32();
            if (clipMask === 0) picture.clipRects = [];
            maskBits &= ~0x0040;
          }
          let remMask = maskBits >> 7;
          while (remMask > 0) {
            if (remMask & 1) reader.skip(4);
            remMask >>= 1;
          }
        }
        return;
      }

      case RENDER_OPCODES.SetPictureClipRectangles: {
        const pid = reader.readCard32();
        const clipX = reader.readInt16();
        const clipY = reader.readInt16();
        const nRects = Math.floor((payload.byteLength - reader.offset) / 8);
        const clipRects: Array<{ x: number; y: number; w: number; h: number }> = [];
        for (let i = 0; i < nRects; i++) {
          const x = reader.readInt16();
          const y = reader.readInt16();
          const w = reader.readCard16();
          const h = reader.readCard16();
          clipRects.push({ x, y, w, h });
        }
        const picture = state.pictures.get(pid);
        if (picture) {
          picture.clipOrigin = { x: clipX, y: clipY };
          picture.clipRects = clipRects;
        }
        return;
      }

      case RENDER_OPCODES.FreePicture: {
        const pid = reader.readCard32();
        state.pictures.delete(pid);
        return;
      }

      case RENDER_OPCODES.CreateSolidFill: {
        const pid = reader.readCard32();
        const r16 = reader.readCard16();
        const g16 = reader.readCard16();
        const b16 = reader.readCard16();
        const a16 = reader.readCard16();
        const color = renderColorToRgba(r16, g16, b16, a16);
        state.pictures.set(pid, {
          id: pid,
          drawable: 0,
          format: 0,
          repeat: 1,
          clipOrigin: { x: 0, y: 0 },
          clipRects: [],
          solidColor: color,
        });
        return;
      }

      case RENDER_OPCODES.CreateLinearGradient: {
        const pid = reader.readCard32();
        const p1x = parseFixed(reader.readInt32());
        const p1y = parseFixed(reader.readInt32());
        const p2x = parseFixed(reader.readInt32());
        const p2y = parseFixed(reader.readInt32());
        const nStops = reader.readCard32();
        const stops: Array<{ offset: number; color: { r: number; g: number; b: number; a: number; css: string } }> = [];
        const stopsOffsets: number[] = [];
        for (let i = 0; i < nStops; i++) {
          stopsOffsets.push(reader.readCard32());
        }
        for (let i = 0; i < nStops; i++) {
          const offset = parseFixed(stopsOffsets[i]);
          const r16 = reader.readCard16();
          const g16 = reader.readCard16();
          const b16 = reader.readCard16();
          const a16 = reader.readCard16();
          const color = renderColorToRgba(r16, g16, b16, a16);
          stops.push({ offset, color });
        }
        state.pictures.set(pid, {
          id: pid,
          drawable: 0,
          format: 0,
          repeat: 1,
          clipOrigin: { x: 0, y: 0 },
          clipRects: [],
          gradient: { type: 'linear', x1: p1x, y1: p1y, x2: p2x, y2: p2y, stops },
        });
        return;
      }

      case RENDER_OPCODES.CreateRadialGradient: {
        const pid = reader.readCard32();
        const innerX = parseFixed(reader.readInt32());
        const innerY = parseFixed(reader.readInt32());
        const innerRadius = parseFixed(reader.readInt32());
        const outerX = parseFixed(reader.readInt32());
        const outerY = parseFixed(reader.readInt32());
        const outerRadius = parseFixed(reader.readInt32());
        const nStops = reader.readCard32();
        const stops: Array<{ offset: number; color: { r: number; g: number; b: number; a: number; css: string } }> = [];
        const stopsOffsets: number[] = [];
        for (let i = 0; i < nStops; i++) {
          stopsOffsets.push(reader.readCard32());
        }
        for (let i = 0; i < nStops; i++) {
          const offset = parseFixed(stopsOffsets[i]);
          const r16 = reader.readCard16();
          const g16 = reader.readCard16();
          const b16 = reader.readCard16();
          const a16 = reader.readCard16();
          const color = renderColorToRgba(r16, g16, b16, a16);
          stops.push({ offset, color });
        }
        state.pictures.set(pid, {
          id: pid,
          drawable: 0,
          format: 0,
          repeat: 1,
          clipOrigin: { x: 0, y: 0 },
          clipRects: [],
          gradient: { type: 'radial', x1: outerX, y1: outerY, x2: outerRadius, y2: outerRadius, stops },
        });
        return;
      }

      case RENDER_OPCODES.FillRectangles: {
        const op = reader.readCard8();
        reader.skip(3);
        const dstPid = reader.readCard32();
        const r16 = reader.readCard16();
        const g16 = reader.readCard16();
        const b16 = reader.readCard16();
        const a16 = reader.readCard16();
        const color = renderColorToRgba(r16, g16, b16, a16);

        const compositeOp = pictOpToComposite(op);
        if (compositeOp === null) return;

        const dstPic = state.pictures.get(dstPid);
        if (!dstPic) return;
        const ctx = server.getDrawableCtx(dstPic.drawable);
        const offset = server.getDrawableOffset(dstPic.drawable);
        if (!ctx) return;

        ctx.save();
        applyClip(ctx, dstPic, offset);

        while (reader.offset + 8 <= payload.byteLength) {
          const x = reader.readInt16() + offset.x;
          const y = reader.readInt16() + offset.y;
          const w = reader.readCard16();
          const h = reader.readCard16();

          if (op === 0 || op === 1) {
            ctx.clearRect(x, y, w, h);
          }
          if (op === 1) {
            ctx.globalCompositeOperation = 'source-over';
            ctx.fillStyle = color.css;
            ctx.fillRect(x, y, w, h);
          } else if (op !== 0) {
            if (op === 5 || op === 6 || op === 7) {
              ctx.save();
              ctx.beginPath();
              ctx.rect(x, y, w, h);
              ctx.clip();
              ctx.globalCompositeOperation = compositeOp;
              ctx.fillStyle = color.css;
              ctx.fillRect(x, y, w, h);
              ctx.restore();
            } else {
              ctx.globalCompositeOperation = compositeOp;
              ctx.fillStyle = color.css;
              ctx.fillRect(x, y, w, h);
            }
          }
        }
        ctx.restore();
        const dstWin = server.windows.get(dstPic.drawable);
        if (dstWin) server.applyShapeMask(server.getTopLevelWindow(dstWin));
        return;
      }

      case RENDER_OPCODES.Composite: {
        const op = reader.readCard8();
        reader.skip(3);
        const srcPid = reader.readCard32();
        const maskPid = reader.readCard32();
        const dstPid = reader.readCard32();
        const srcX = reader.readInt16();
        const srcY = reader.readInt16();
        const maskX = reader.readInt16();
        const maskY = reader.readInt16();
        const dstX = reader.readInt16();
        const dstY = reader.readInt16();
        const width = reader.readCard16();
        const height = reader.readCard16();

        const compositeOp = pictOpToComposite(op);
        if (compositeOp === null) return;

        const dstPic = state.pictures.get(dstPid);
        const srcPic = state.pictures.get(srcPid);
        if (!dstPic) return;

        const dstCtx = server.getDrawableCtx(dstPic.drawable);
        const dstOff = server.getDrawableOffset(dstPic.drawable);
        if (!dstCtx) return;

        dstCtx.save();
        applyClip(dstCtx, dstPic, dstOff);

        const finalX = dstX + dstOff.x;
        const finalY = dstY + dstOff.y;

        if (op === 0 || op === 1) {
          dstCtx.clearRect(finalX, finalY, width, height);
        }
        if (op === 1) {
          dstCtx.globalCompositeOperation = 'source-over';
        } else if (op !== 0) {
          if (op === 5 || op === 6 || op === 7) {
            dstCtx.save();
            dstCtx.beginPath();
            dstCtx.rect(finalX, finalY, width, height);
            dstCtx.clip();
            dstCtx.globalCompositeOperation = compositeOp;
          } else {
            dstCtx.globalCompositeOperation = compositeOp;
          }
        }

        const applySourceToCtx = (targetCtx: CanvasRenderingContext2D, dx: number, dy: number, dw: number, dh: number) => {
          targetCtx.imageSmoothingEnabled = srcPic?.filter !== 'nearest';
          if (!srcPic) {
            const srcCanvas = server.getDrawableCanvas(srcPid);
            const srcOff = server.getDrawableOffset(srcPid);
            if (srcCanvas) {
              targetCtx.drawImage(srcCanvas, srcX + srcOff.x, srcY + srcOff.y, width, height, dx, dy, dw, dh);
            }
          } else if (srcPic.solidColor) {
            targetCtx.fillStyle = srcPic.solidColor.css;
            if (srcPic.transform) {
              targetCtx.save();
              targetCtx.translate(dx, dy);
              targetCtx.transform(srcPic.transform.a, srcPic.transform.b, srcPic.transform.c, srcPic.transform.d, srcPic.transform.e, srcPic.transform.f);
              targetCtx.fillRect(0, 0, dw, dh);
              targetCtx.restore();
            } else {
              targetCtx.fillRect(dx, dy, dw, dh);
            }
          } else if (srcPic.gradient) {
            const grad = srcPic.gradient;
            targetCtx.save();
            if (srcPic.transform) {
              targetCtx.beginPath();
              targetCtx.rect(dx, dy, dw, dh);
              targetCtx.clip();
              targetCtx.translate(dx - srcX, dy - srcY);
              targetCtx.transform(srcPic.transform.a, srcPic.transform.b, srcPic.transform.c, srcPic.transform.d, srcPic.transform.e, srcPic.transform.f);
            } else {
              targetCtx.translate(dx - srcX, dy - srcY);
            }
            if (grad.type === 'linear') {
              const canvasGrad = targetCtx.createLinearGradient(grad.x1, grad.y1, grad.x2, grad.y2);
              for (const stop of grad.stops) {
                canvasGrad.addColorStop(Math.max(0, Math.min(1, stop.offset)), stop.color.css);
              }
              targetCtx.fillStyle = canvasGrad;
            } else if (grad.type === 'radial') {
              const canvasGrad = targetCtx.createRadialGradient(grad.x1, grad.y1, 0, grad.x1, grad.y1, grad.x2);
              for (const stop of grad.stops) {
                canvasGrad.addColorStop(Math.max(0, Math.min(1, stop.offset)), stop.color.css);
              }
              targetCtx.fillStyle = canvasGrad;
            }
            targetCtx.fillRect(srcX, srcY, dw, dh);
            targetCtx.restore();
          } else if (srcPic.drawable) {
            const srcCanvas = server.getDrawableCanvas(srcPic.drawable);
            const srcOff = server.getDrawableOffset(srcPic.drawable);
            if (srcCanvas) {
              if (srcPic.repeat === 1 || srcPic.repeat === 3) {
                targetCtx.save();
                if (srcPic.transform) {
                  targetCtx.beginPath();
                  targetCtx.rect(dx, dy, dw, dh);
                  targetCtx.clip();
                  targetCtx.translate(dx - srcX, dy - srcY);
                  targetCtx.transform(srcPic.transform.a, srcPic.transform.b, srcPic.transform.c, srcPic.transform.d, srcPic.transform.e, srcPic.transform.f);
                } else {
                  targetCtx.translate(dx - srcX, dy - srcY);
                }
                const pattern = targetCtx.createPattern(srcCanvas, 'repeat');
                if (pattern) {
                  targetCtx.fillStyle = pattern;
                  targetCtx.fillRect(srcX, srcY, dw, dh);
                } else {
                  targetCtx.drawImage(srcCanvas, srcX + srcOff.x, srcY + srcOff.y, width, height, srcX, srcY, dw, dh);
                }
                targetCtx.restore();
              } else if (srcPic.repeat === 2) {
                // shortcut: RepeatPad border-pixel clamping approximated as non-tiled draw for multi-pixel sources
                if (srcCanvas.width === 1 && srcCanvas.height === 1) {
                  targetCtx.drawImage(srcCanvas, srcX + srcOff.x, srcY + srcOff.y, 1, 1, dx, dy, dw, dh);
                } else {
                  targetCtx.drawImage(srcCanvas, srcX + srcOff.x, srcY + srcOff.y, width, height, dx, dy, dw, dh);
                }
              } else if (srcPic.repeat !== 0) {
                targetCtx.save();
                if (srcPic.transform) {
                  targetCtx.beginPath();
                  targetCtx.rect(dx, dy, dw, dh);
                  targetCtx.clip();
                  targetCtx.translate(dx - srcX, dy - srcY);
                  targetCtx.transform(srcPic.transform.a, srcPic.transform.b, srcPic.transform.c, srcPic.transform.d, srcPic.transform.e, srcPic.transform.f);
                } else {
                  targetCtx.translate(dx - srcX, dy - srcY);
                }
                const pattern = targetCtx.createPattern(srcCanvas, 'repeat');
                if (pattern) {
                  targetCtx.fillStyle = pattern;
                  targetCtx.fillRect(srcX, srcY, dw, dh);
                } else {
                  targetCtx.drawImage(srcCanvas, srcX + srcOff.x, srcY + srcOff.y, width, height, srcX, srcY, dw, dh);
                }
                targetCtx.restore();
              } else if (srcPic.transform) {
                targetCtx.save();
                targetCtx.beginPath();
                targetCtx.rect(dx, dy, dw, dh);
                targetCtx.clip();
                targetCtx.translate(dx - srcX, dy - srcY);
                targetCtx.transform(srcPic.transform.a, srcPic.transform.b, srcPic.transform.c, srcPic.transform.d, srcPic.transform.e, srcPic.transform.f);
                targetCtx.drawImage(srcCanvas, srcX + srcOff.x, srcY + srcOff.y, width, height, srcX, srcY, dw, dh);
                targetCtx.restore();
              } else {
                targetCtx.drawImage(srcCanvas, srcX + srcOff.x, srcY + srcOff.y, width, height, dx, dy, dw, dh);
              }
            }
          }
        };

        if (maskPid !== 0) {
          const maskPic = state.pictures.get(maskPid);
          const scratch = document.createElement('canvas');
          scratch.width = width;
          scratch.height = height;
          const sCtx = scratch.getContext('2d');
          if (sCtx) {
            sCtx.imageSmoothingEnabled = maskPic?.filter !== 'nearest';
            applySourceToCtx(sCtx, 0, 0, width, height);
            sCtx.globalCompositeOperation = 'destination-in';
            if (!maskPic) {
              const maskCanvas = server.getDrawableCanvas(maskPid);
              const mOff = server.getDrawableOffset(maskPid);
              if (maskCanvas) {
                sCtx.drawImage(maskCanvas, maskX + mOff.x, maskY + mOff.y, width, height, 0, 0, width, height);
              }
            } else if (maskPic.drawable) {
              const maskCanvas = server.getDrawableCanvas(maskPic.drawable);
              const mOff = server.getDrawableOffset(maskPic.drawable);
              if (maskCanvas) {
                if (maskPic.transform) {
                  sCtx.save();
                  sCtx.translate(-maskX, -maskY);
                  sCtx.transform(maskPic.transform.a, maskPic.transform.b, maskPic.transform.c, maskPic.transform.d, maskPic.transform.e, maskPic.transform.f);
                  sCtx.drawImage(maskCanvas, 0, 0);
                  sCtx.restore();
                } else {
                  sCtx.drawImage(maskCanvas, maskX + mOff.x, maskY + mOff.y, width, height, 0, 0, width, height);
                }
              }
            }
            dstCtx.drawImage(scratch, finalX, finalY);
          }
        } else {
          applySourceToCtx(dstCtx, finalX, finalY, width, height);
        }

        if (op === 5 || op === 6 || op === 7) {
          dstCtx.restore();
        }
        dstCtx.restore();
        return;
      }

      case RENDER_OPCODES.Trapezoids: {
        const op = reader.readCard8();
        reader.skip(3);
        const srcPid = reader.readCard32();
        const dstPid = reader.readCard32();
        reader.skip(4); // maskFormat
        const srcX = reader.readInt16();
        const srcY = reader.readInt16();

        const compositeOp = pictOpToComposite(op);
        if (compositeOp === null) return;

        const dstPic = state.pictures.get(dstPid);
        if (!dstPic) return;
        const ctx = server.getDrawableCtx(dstPic.drawable);
        const dstOff = server.getDrawableOffset(dstPic.drawable);
        if (!ctx) return;

        ctx.save();
        applyClip(ctx, dstPic, dstOff);
        ctx.globalCompositeOperation = compositeOp;

        const srcPic = state.pictures.get(srcPid);
        ctx.imageSmoothingEnabled = srcPic?.filter !== 'nearest';
        if (srcPic?.solidColor) {
          ctx.fillStyle = srcPic.solidColor.css;
        } else if (srcPic?.gradient) {
          const grad = srcPic.gradient;
          const t = srcPic.transform;
          const x1 = grad.x1 + srcX, y1 = grad.y1 + srcY, x2 = grad.x2 + srcX, y2 = grad.y2 + srcY;
          const tx1 = t ? t.a * x1 + t.c * y1 + t.e : x1;
          const ty1 = t ? t.b * x1 + t.d * y1 + t.f : y1;
          const tx2 = t ? t.a * x2 + t.c * y2 + t.e : x2;
          const ty2 = t ? t.b * x2 + t.d * y2 + t.f : y2;
          const canvasGrad = grad.type === 'linear'
            ? ctx.createLinearGradient(tx1, ty1, tx2, ty2)
            : ctx.createRadialGradient(tx1, ty1, 0, tx1, ty1, grad.x2);
          for (const stop of grad.stops) {
            canvasGrad.addColorStop(Math.max(0, Math.min(1, stop.offset)), stop.color.css);
          }
          ctx.fillStyle = canvasGrad;
        } else if (srcPic?.drawable) {
          const srcCanvas = server.getDrawableCanvas(srcPic.drawable);
          if (srcCanvas) {
            const pattern = ctx.createPattern(srcCanvas, 'repeat');
            if (pattern) {
              ctx.fillStyle = pattern;
            } else {
              ctx.fillStyle = '#000';
            }
          } else {
            ctx.fillStyle = '#000';
          }
        } else {
          ctx.fillStyle = '#000';
        }

        ctx.beginPath();
        while (reader.offset + 40 <= payload.byteLength) {
          const top = parseFixed(reader.readInt32());
          const bottom = parseFixed(reader.readInt32());
          const p1x = parseFixed(reader.readInt32());
          const p1y = parseFixed(reader.readInt32());
          const p2x = parseFixed(reader.readInt32());
          const p2y = parseFixed(reader.readInt32());
          // right p1, p2
          const r1x = parseFixed(reader.readInt32());
          const r1y = parseFixed(reader.readInt32());
          const r2x = parseFixed(reader.readInt32());
          const r2y = parseFixed(reader.readInt32());

          const x1 = p1x + (top - p1y) * ((p2x - p1x) / (p2y - p1y || 1));
          const x2 = p1x + (bottom - p1y) * ((p2x - p1x) / (p2y - p1y || 1));
          const rx1 = r1x + (top - r1y) * ((r2x - r1x) / (r2y - r1y || 1));
          const rx2 = r1x + (bottom - r1y) * ((r2x - r1x) / (r2y - r1y || 1));

          ctx.moveTo(x1 + dstOff.x, top + dstOff.y);
          ctx.lineTo(rx1 + dstOff.x, top + dstOff.y);
          ctx.lineTo(rx2 + dstOff.x, bottom + dstOff.y);
          ctx.lineTo(x2 + dstOff.x, bottom + dstOff.y);
          ctx.closePath();
        }
        ctx.fill();
        ctx.restore();
        const dstWin = server.windows.get(dstPic.drawable);
        if (dstWin) server.applyShapeMask(server.getTopLevelWindow(dstWin));
        return;
      }

      case RENDER_OPCODES.CreateGlyphSet: {
        const gsid = reader.readCard32();
        const format = reader.readCard32();
        state.glyphSets.set(gsid, { id: gsid, format, glyphs: new Map() });
        return;
      }

      case RENDER_OPCODES.ReferenceGlyphSet: {
        const gsid = reader.readCard32();
        const existing = state.glyphSets.get(reader.readCard32());
        if (existing) {
          state.glyphSets.set(gsid, { ...existing, id: gsid });
        }
        return;
      }

      case RENDER_OPCODES.FreeGlyphSet: {
        const gsid = reader.readCard32();
        state.glyphSets.delete(gsid);
        return;
      }

      case RENDER_OPCODES.AddGlyphs: {
        const gsid = reader.readCard32();
        const numGlyphs = reader.readCard32();
        const glyphIds: number[] = [];
        for (let i = 0; i < numGlyphs; i++) {
          glyphIds.push(reader.readCard32());
        }
        const infos: Array<{ w: number; h: number; x: number; y: number; xOff: number; yOff: number }> = [];
        for (let i = 0; i < numGlyphs; i++) {
          infos.push({
            w: reader.readCard16(),
            h: reader.readCard16(),
            x: reader.readInt16(),
            y: reader.readInt16(),
            xOff: reader.readInt16(),
            yOff: reader.readInt16(),
          });
        }
        const gs = state.glyphSets.get(gsid);
        if (gs) {
          for (let i = 0; i < numGlyphs; i++) {
            const info = infos[i];
            const format = gs.format;
            let stride = (info.w + 3) & ~3;
            if (format === 4) {
              stride = info.w * 4;
            } else if (format === 2) {
              stride = (info.w + 3) & ~3;
            } else if (format === 1) {
              stride = (((info.w + 7) >> 3) + 3) & ~3;
            }
            const dataBytes = info.h * stride;
            const data = reader.readBytes(Math.min(dataBytes, payload.byteLength - reader.offset));
            gs.glyphs.set(glyphIds[i], { ...info, stride, data });
          }
        }
        return;
      }

      case RENDER_OPCODES.FreeGlyphs: {
        const gsid = reader.readCard32();
        const numGlyphs = reader.readCard32();
        const glyphIds: number[] = [];
        for (let i = 0; i < numGlyphs; i++) {
          glyphIds.push(reader.readCard32());
        }
        const gs = state.glyphSets.get(gsid);
        if (gs) {
          for (const id of glyphIds) {
            gs.glyphs.delete(id);
          }
        }
        return;
      }

      case RENDER_OPCODES.CompositeGlyphs8:
      case RENDER_OPCODES.CompositeGlyphs16:
      case RENDER_OPCODES.CompositeGlyphs32: {
        const op = reader.readCard8();
        reader.skip(3);
        const srcPid = reader.readCard32();
        const dstPid = reader.readCard32();
        reader.skip(4); // maskFormat
        let gsid = reader.readCard32();
        const srcX = reader.readInt16();
        const srcY = reader.readInt16();

        const compositeOp = pictOpToComposite(op);
        if (compositeOp === null) return;

        const dstPic = state.pictures.get(dstPid);
        const srcPic = state.pictures.get(srcPid);
        if (!dstPic) return;
        const ctx = server.getDrawableCtx(dstPic.drawable);
        const dstOff = server.getDrawableOffset(dstPic.drawable);
        if (!ctx) return;

        ctx.save();
        applyClip(ctx, dstPic, dstOff);
        ctx.globalCompositeOperation = compositeOp;

        let curX = dstOff.x;
        let curY = dstOff.y;

        let srcColor = { r: 0, g: 0, b: 0, a: 1 };
        if (srcPic?.solidColor) {
          srcColor = { r: srcPic.solidColor.r, g: srcPic.solidColor.g, b: srcPic.solidColor.b, a: srcPic.solidColor.a };
        } else if (srcPic?.drawable) {
          const sCtx = server.getDrawableCtx(srcPic.drawable);
          if (sCtx) {
            try {
              const imgData = sCtx.getImageData(0, 0, 1, 1);
              srcColor = { r: imgData.data[0], g: imgData.data[1], b: imgData.data[2], a: imgData.data[3] / 255 };
            } catch {}
          }
        }

        while (reader.offset + 8 <= payload.byteLength) {
          const len = reader.readCard8();
          reader.skip(3);
          const ddx = reader.readInt16();
          const ddy = reader.readInt16();

          if (len === 255) {
            gsid = reader.readCard32();
            continue;
          }

          curX += ddx;
          curY += ddy;

          const glyphIds: number[] = [];
          for (let i = 0; i < len; i++) {
            if (minorOpcode === RENDER_OPCODES.CompositeGlyphs8) glyphIds.push(reader.readCard8());
            else if (minorOpcode === RENDER_OPCODES.CompositeGlyphs16) glyphIds.push(reader.readCard16());
            else glyphIds.push(reader.readCard32());
          }
          const bytesRead = len * (minorOpcode === RENDER_OPCODES.CompositeGlyphs8 ? 1 : minorOpcode === RENDER_OPCODES.CompositeGlyphs16 ? 2 : 4);
          const padBytes = (4 - (bytesRead % 4)) % 4;
          reader.skip(padBytes);

          const gs = state.glyphSets.get(gsid);
          if (gs) {
            for (const gid of glyphIds) {
              const glyph = gs.glyphs.get(gid);
              if (glyph) {
                if (glyph.w > 0 && glyph.h > 0) {
                  const scratch = document.createElement('canvas');
                  scratch.width = glyph.w;
                  scratch.height = glyph.h;
                  const sCtx = scratch.getContext('2d');
                  if (sCtx) {
                    const imgData = sCtx.createImageData(glyph.w, glyph.h);
                    for (let y = 0; y < glyph.h; y++) {
                      for (let x = 0; x < glyph.w; x++) {
                        const targetIdx = (y * glyph.w + x) * 4;
                        if (gs.format === 4) {
                          const srcIdx = y * glyph.stride + x * 4;
                          imgData.data[targetIdx] = glyph.data[srcIdx + 2];     // R
                          imgData.data[targetIdx + 1] = glyph.data[srcIdx + 1]; // G
                          imgData.data[targetIdx + 2] = glyph.data[srcIdx];     // B
                          imgData.data[targetIdx + 3] = glyph.data[srcIdx + 3]; // A
                        } else if (gs.format === 1) {
                          const byteIdx = y * glyph.stride + (x >> 3);
                          const bit = (glyph.data[byteIdx] >> (x & 7)) & 1;
                          imgData.data[targetIdx] = srcColor.r;
                          imgData.data[targetIdx + 1] = srcColor.g;
                          imgData.data[targetIdx + 2] = srcColor.b;
                          imgData.data[targetIdx + 3] = bit ? Math.round(255 * srcColor.a) : 0;
                        } else {
                          const alpha = glyph.data[y * glyph.stride + x];
                          imgData.data[targetIdx] = srcColor.r;
                          imgData.data[targetIdx + 1] = srcColor.g;
                          imgData.data[targetIdx + 2] = srcColor.b;
                          imgData.data[targetIdx + 3] = Math.round(alpha * srcColor.a);
                        }
                      }
                    }
                    sCtx.putImageData(imgData, 0, 0);
                    ctx.drawImage(scratch, curX - glyph.x, curY - glyph.y);
                  }
                }
              }
              if (glyph) {
                curX += glyph.xOff;
                curY += glyph.yOff;
              }
            }
          }
        }
        ctx.restore();
        return;
      }

      case RENDER_OPCODES.SetPictureTransform: {
        const pid = reader.readCard32();
        const m00 = parseFixed(reader.readInt32());
        const m01 = parseFixed(reader.readInt32());
        const m02 = parseFixed(reader.readInt32());
        const m10 = parseFixed(reader.readInt32());
        const m11 = parseFixed(reader.readInt32());
        const m12 = parseFixed(reader.readInt32());
        const m20 = parseFixed(reader.readInt32());
        const m21 = parseFixed(reader.readInt32());
        const m22 = parseFixed(reader.readInt32());
        // shortcut: projective (non-zero m20/m21) transforms are approximated as affine
        const picture = state.pictures.get(pid);
        if (picture) {
          if (Math.abs(m22) >= 1e-6) {
            if (m00 === 1 && m01 === 0 && m02 === 0 && m10 === 0 && m11 === 1 && m12 === 0 && m20 === 0 && m21 === 0 && m22 === 1) {
              picture.transform = null;
            } else {
              const a = m00 / m22, b = m01 / m22, c = m02 / m22;
              const d = m10 / m22, e = m11 / m22, f = m12 / m22;
              const det = a * e - b * d;
              if (Math.abs(det) > 1e-6) {
                const ia = e / det, ib = -d / det, ic = -b / det, id = a / det;
                const ie = -(ia * c + ic * f), if_ = -(ib * c + id * f);
                picture.transform = { a: ia, b: ib, c: ic, d: id, e: ie, f: if_ };
              }
            }
          }
        }
        return;
      }

      case RENDER_OPCODES.SetPictureFilter: {
        const pid = reader.readCard32();
        const nameLen = reader.readCard16();
        reader.skip(2);
        const name = reader.readString(nameLen);
        // shortcut: convolution filter kernels are mapped to bilinear smoothing
        const picture = state.pictures.get(pid);
        if (picture) {
          picture.filter = (name === 'nearest' || name === 'fast') ? 'nearest' : 'bilinear';
        }
        return;
      }
      case RENDER_OPCODES.CreateCursor:
      case RENDER_OPCODES.CreateAnimCursor:
      case RENDER_OPCODES.Triangles:
      case RENDER_OPCODES.CreateConicalGradient: {
        // shortcut: RENDER advanced transforms/filters/cursors/triangles/conical gradients are no-op in minimal impl
        return;
      }
    }
  }
);

export const renderHandlers = [handleRender];

function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 8192) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return btoa(bin);
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export interface SerializedRenderState {
  pictures: RenderPicture[];
  glyphSets: Array<{
    id: number;
    format: number;
    glyphs: Array<[number, Omit<RenderGlyph, 'data'> & { dataB64: string }]>;
  }>;
}

export function exportRenderState(server: object): SerializedRenderState {
  const state = renderStates.get(server);
  if (!state) return { pictures: [], glyphSets: [] };
  const pictures = Array.from(state.pictures.values());
  const glyphSets = Array.from(state.glyphSets.values()).map((gs) => ({
    id: gs.id,
    format: gs.format,
    glyphs: Array.from(gs.glyphs.entries()).map(([gid, g]) => [
      gid,
      {
        w: g.w,
        h: g.h,
        x: g.x,
        y: g.y,
        xOff: g.xOff,
        yOff: g.yOff,
        stride: g.stride,
        dataB64: bytesToBase64(g.data),
      },
    ] as [number, Omit<RenderGlyph, 'data'> & { dataB64: string }]),
  }));
  return { pictures, glyphSets };
}

export function importRenderState(server: object, data?: SerializedRenderState | null) {
  const state: RenderState = {
    pictures: new Map(),
    glyphSets: new Map(),
  };
  if (data) {
    for (const pic of data.pictures || []) {
      state.pictures.set(pic.id, pic);
    }
    for (const gs of data.glyphSets || []) {
      const glyphs = new Map<number, RenderGlyph>();
      for (const [gid, g] of gs.glyphs || []) {
        glyphs.set(gid, {
          w: g.w,
          h: g.h,
          x: g.x,
          y: g.y,
          xOff: g.xOff,
          yOff: g.yOff,
          stride: g.stride,
          data: base64ToBytes(g.dataB64),
        });
      }
      state.glyphSets.set(gs.id, { id: gs.id, format: gs.format, glyphs });
    }
  }
  renderStates.set(server, state);
}
