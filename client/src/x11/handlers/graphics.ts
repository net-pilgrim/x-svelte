import { OPCODES, EVENT_MASKS, serializeNoExposure, serializeExpose } from '../protocol';
import { BinaryWriter } from '../buffer';
import {
  pixelToHex,
  renderPolyPoint,
  renderPolyLine,
  renderPolySegment,
  renderPolyRectangle,
  renderPolyArc,
  renderFillPoly,
  renderPolyFillRectangle,
  renderPolyFillArc,
  renderPutImage,
  renderCopyPlane,
} from '../render';
import {
  svgClearArea,
  svgPolyLine,
  svgPolySegment,
  svgPolyRectangle,
  svgPolyArc,
  svgPolyFillRectangle,
  svgPolyFillArc,
} from '../svg';
import type { X11GC, X11Pixmap } from '../types';
import { createHandler } from './types';

export const handleCreatePixmap = createHandler(
  OPCODES.CreatePixmap,
  'CreatePixmap',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const depth = dataByte;
        const pid = reader.readCard32();
        const _did = reader.readCard32();
        const width = reader.readCard16();
        const height = reader.readCard16();

        const canvas = document.createElement('canvas');
        canvas.width = Math.max(width, 1);
        canvas.height = Math.max(height, 1);
        const ctx = canvas.getContext('2d', { willReadFrequently: true })!;

        const pixmap: X11Pixmap = {
          id: pid,
          width,
          height,
          depth,
          canvas,
          ctx,
        };
        server.pixmaps.set(pid, pixmap);
  }
);

export const handleFreePixmap = createHandler(
  OPCODES.FreePixmap,
  'FreePixmap',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const pid = reader.readCard32();
        server.pixmaps.delete(pid);
  }
);

export const handleCreateGC = createHandler(
  OPCODES.CreateGC,
  'CreateGC',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const gcid = reader.readCard32();
        const _did = reader.readCard32();
        const valueMask = reader.readCard32();

        const gc: X11GC = {
          id: gcid,
          function: 3, // GXcopy
          planeMask: 0xffffffff,
          foreground: 0x00000000, // Black
          background: 0x00ffffff, // White
          lineWidth: 1,
          lineStyle: 0,
          capStyle: 1,
          joinStyle: 0,
          fillStyle: 0,
          fillRule: 0,
          tile: 0,
          stipple: 0,
          tileStippleXOrigin: 0,
          tileStippleYOrigin: 0,
          font: 0,
          subwindowMode: 0,
          graphicsExposures: true,
          clipXOrigin: 0,
          clipYOrigin: 0,
          clipMask: 0,
          dashOffset: 0,
          dashes: 4,
          arcMode: 0,
        };

        server.applyGCValues(gc, valueMask, reader);
        server.graphicsContexts.set(gcid, gc);
  }
);

export const handleChangeGC = createHandler(
  OPCODES.ChangeGC,
  'ChangeGC',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const gcid = reader.readCard32();
        const valueMask = reader.readCard32();
        const gc = server.graphicsContexts.get(gcid);
        if (gc) {
          server.applyGCValues(gc, valueMask, reader);
        }
  }
);

export const handleFreeGC = createHandler(
  OPCODES.FreeGC,
  'FreeGC',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const gcid = reader.readCard32();
        server.graphicsContexts.delete(gcid);
  }
);

export const handleCopyGC = createHandler(
  OPCODES.CopyGC,
  'CopyGC',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const srcId = reader.readCard32();
        const dstId = reader.readCard32();
        const mask = reader.readCard32();
        const src = server.graphicsContexts.get(srcId);
        const dst = server.graphicsContexts.get(dstId);
        if (src && dst) {
          let bit = 1;
          for (let i = 0; i < 23; i++) {
            if (mask & bit) {
              switch (bit) {
                case 0x0001: dst.function = src.function; break;
                case 0x0002: dst.planeMask = src.planeMask; break;
                case 0x0004: dst.foreground = src.foreground; break;
                case 0x0008: dst.background = src.background; break;
                case 0x0010: dst.lineWidth = src.lineWidth; break;
                case 0x0020: dst.lineStyle = src.lineStyle; break;
                case 0x0040: dst.capStyle = src.capStyle; break;
                case 0x0080: dst.joinStyle = src.joinStyle; break;
                case 0x0100: dst.fillStyle = src.fillStyle; break;
                case 0x0200: dst.fillRule = src.fillRule; break;
                case 0x0400: dst.tile = src.tile; break;
                case 0x0800: dst.stipple = src.stipple; break;
                case 0x1000: dst.tileStippleXOrigin = src.tileStippleXOrigin; break;
                case 0x2000: dst.tileStippleYOrigin = src.tileStippleYOrigin; break;
                case 0x4000: dst.font = src.font; break;
                case 0x8000: dst.subwindowMode = src.subwindowMode; break;
                case 0x10000: dst.graphicsExposures = src.graphicsExposures; break;
                case 0x20000: dst.clipXOrigin = src.clipXOrigin; break;
                case 0x40000: dst.clipYOrigin = src.clipYOrigin; break;
                case 0x80000: dst.clipMask = src.clipMask; break;
                case 0x100000: dst.dashOffset = src.dashOffset; break;
                case 0x200000: dst.dashes = src.dashes; break;
                case 0x400000: dst.arcMode = src.arcMode; break;
              }
            }
            bit <<= 1;
          }
        }
  }
);

export const handleSetDashes = createHandler(
  OPCODES.SetDashes,
  'SetDashes',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const gcid = reader.readCard32();
        const dashOffset = reader.readCard16();
        const nDashes = reader.readCard16();
        const dashesBytes = reader.readBytes(nDashes);
        const padLen = (4 - (nDashes % 4)) % 4;
        reader.skip(padLen);
        const gc = server.graphicsContexts.get(gcid);
        if (gc) {
          gc.dashOffset = dashOffset;
          if (nDashes > 0) {
            gc.dashes = dashesBytes[0];
          }
        }
  }
);

export const handleSetClipRectangles = createHandler(OPCODES.SetClipRectangles, 'SetClipRectangles', () => {});

export const handleClearArea = createHandler(
  OPCODES.ClearArea,
  'ClearArea',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const exposures = dataByte !== 0;
        const wid = reader.readCard32();
        const x = reader.readInt16();
        const y = reader.readInt16();
        const width = reader.readCard16();
        const height = reader.readCard16();

        const ctx = server.getDrawableCtx(wid);
        const win = server.windows.get(wid);
        const offset = server.getDrawableOffset(wid);
        if (ctx && win) {
          const w = width > 0 ? width : win.width - x;
          const h = height > 0 ? height : win.height - y;
          ctx.fillStyle = pixelToHex(win.backgroundPixel ?? 0xffffff);
          ctx.fillRect(offset.x + x, offset.y + y, w, h);

          const topWin = server.getTopLevelWindow(win);
          svgClearArea(topWin, offset.x + x, offset.y + y, w, h, win.backgroundPixel ?? 0xffffff);

          if (exposures) {
            const client = server.clients.get(win.clientId);
            if (client && (win.eventMask & EVENT_MASKS.Exposure)) {
              server.sendToClient(
                client.id,
                serializeExpose(seq, win.id, x, y, w, h)
              );
            }
          }
        }
  }
);

export const handleCopyArea = createHandler(
  OPCODES.CopyArea,
  'CopyArea',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const srcId = reader.readCard32();
        const dstId = reader.readCard32();
        const gcid = reader.readCard32();
        const srcX = reader.readInt16();
        const srcY = reader.readInt16();
        const dstX = reader.readInt16();
        const dstY = reader.readInt16();
        const width = reader.readCard16();
        const height = reader.readCard16();

        const src = server.getDrawableCanvas(srcId);
        const dst = server.getDrawableCtx(dstId);
        const gc = server.graphicsContexts.get(gcid);
        const srcOff = server.getDrawableOffset(srcId);
        const dstOff = server.getDrawableOffset(dstId);

        if (src && dst && width > 0 && height > 0) {
          dst.drawImage(src, srcOff.x + srcX, srcOff.y + srcY, width, height, dstOff.x + dstX, dstOff.y + dstY, width, height);
        }

        if (gc && gc.graphicsExposures) {
          server.sendToClient(client.id, serializeNoExposure(seq, dstId, 0, OPCODES.CopyArea));
        }
  }
);

export const handleCopyPlane = createHandler(
  OPCODES.CopyPlane,
  'CopyPlane',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const srcId = reader.readCard32();
        const dstId = reader.readCard32();
        const gcid = reader.readCard32();
        const srcX = reader.readInt16();
        const srcY = reader.readInt16();
        const dstX = reader.readInt16();
        const dstY = reader.readInt16();
        const width = reader.readCard16();
        const height = reader.readCard16();
        const bitPlane = reader.readCard32();

        const srcCtx = server.getDrawableCtx(srcId);
        const dstCtx = server.getDrawableCtx(dstId);
        const gc = server.graphicsContexts.get(gcid);
        const srcOff = server.getDrawableOffset(srcId);
        const dstOff = server.getDrawableOffset(dstId);

        if (srcCtx && dstCtx && gc && width > 0 && height > 0) {
          renderCopyPlane(
            srcCtx,
            dstCtx,
            gc,
            srcOff.x + srcX,
            srcOff.y + srcY,
            dstOff.x + dstX,
            dstOff.y + dstY,
            width,
            height,
            bitPlane
          );
        }

        if (gc && gc.graphicsExposures) {
          server.sendToClient(client.id, serializeNoExposure(seq, dstId, 0, OPCODES.CopyPlane));
        }
  }
);

export const handlePolyPoint = createHandler(
  OPCODES.PolyPoint,
  'PolyPoint',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const coordMode = dataByte; // 0 Origin, 1 Previous
        const did = reader.readCard32();
        const gcid = reader.readCard32();
        const ctx = server.getDrawableCtx(did);
        const gc = server.graphicsContexts.get(gcid);
        const offset = server.getDrawableOffset(did);

        if (ctx && gc) {
          const points: Array<{ x: number; y: number }> = [];
          let isFirst = true;
          while (reader.remaining() >= 4) {
            const px = reader.readInt16();
            const py = reader.readInt16();
            if (isFirst || coordMode === 0) {
              points.push({ x: offset.x + px, y: offset.y + py });
            } else {
              points.push({ x: px, y: py });
            }
            isFirst = false;
          }
          renderPolyPoint(ctx, gc, points, coordMode);
        }
  }
);

export const handlePolyLine = createHandler(
  OPCODES.PolyLine,
  'PolyLine',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const coordMode = dataByte; // 0 Origin, 1 Previous
        const did = reader.readCard32();
        const gcid = reader.readCard32();
        const ctx = server.getDrawableCtx(did);
        const gc = server.graphicsContexts.get(gcid);
        const offset = server.getDrawableOffset(did);

        if (ctx && gc) {
          const points: Array<{ x: number; y: number }> = [];
          let isFirst = true;
          while (reader.remaining() >= 4) {
            const px = reader.readInt16();
            const py = reader.readInt16();
            if (isFirst || coordMode === 0) {
              points.push({ x: offset.x + px, y: offset.y + py });
            } else {
              points.push({ x: px, y: py });
            }
            isFirst = false;
          }
          renderPolyLine(ctx, gc, points, coordMode);

          const targetWin = server.windows.get(did);
          const topWin = targetWin ? server.getTopLevelWindow(targetWin) : null;
          if (topWin) {
            svgPolyLine(topWin, gc, 0, 0, points, coordMode);
          }
        }
  }
);

export const handlePolySegment = createHandler(
  OPCODES.PolySegment,
  'PolySegment',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const did = reader.readCard32();
        const gcid = reader.readCard32();
        const ctx = server.getDrawableCtx(did);
        const gc = server.graphicsContexts.get(gcid);
        const offset = server.getDrawableOffset(did);

        if (ctx && gc) {
          const segments = [];
          while (reader.remaining() >= 8) {
            segments.push({
              x1: offset.x + reader.readInt16(),
              y1: offset.y + reader.readInt16(),
              x2: offset.x + reader.readInt16(),
              y2: offset.y + reader.readInt16(),
            });
          }
          renderPolySegment(ctx, gc, segments);

          const targetWin = server.windows.get(did);
          const topWin = targetWin ? server.getTopLevelWindow(targetWin) : null;
          if (topWin) {
            svgPolySegment(topWin, gc, 0, 0, segments);
          }
        }
  }
);

export const handlePolyRectangle = createHandler(
  OPCODES.PolyRectangle,
  'PolyRectangle',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const did = reader.readCard32();
        const gcid = reader.readCard32();
        const ctx = server.getDrawableCtx(did);
        const gc = server.graphicsContexts.get(gcid);
        const offset = server.getDrawableOffset(did);

        if (ctx && gc) {
          const rects = [];
          while (reader.remaining() >= 8) {
            rects.push({
              x: offset.x + reader.readInt16(),
              y: offset.y + reader.readInt16(),
              width: reader.readCard16(),
              height: reader.readCard16(),
            });
          }
          renderPolyRectangle(ctx, gc, rects);

          const targetWin = server.windows.get(did);
          const topWin = targetWin ? server.getTopLevelWindow(targetWin) : null;
          if (topWin) {
            svgPolyRectangle(topWin, gc, 0, 0, rects);
          }
        }
  }
);

export const handlePolyArc = createHandler(
  OPCODES.PolyArc,
  'PolyArc',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const did = reader.readCard32();
        const gcid = reader.readCard32();
        const ctx = server.getDrawableCtx(did);
        const gc = server.graphicsContexts.get(gcid);
        const offset = server.getDrawableOffset(did);

        if (ctx && gc) {
          const arcs = [];
          while (reader.remaining() >= 12) {
            arcs.push({
              x: offset.x + reader.readInt16(),
              y: offset.y + reader.readInt16(),
              width: reader.readCard16(),
              height: reader.readCard16(),
              angle1: reader.readInt16(),
              angle2: reader.readInt16(),
            });
          }
          renderPolyArc(ctx, gc, arcs);

          const targetWin = server.windows.get(did);
          const topWin = targetWin ? server.getTopLevelWindow(targetWin) : null;
          if (topWin) {
            svgPolyArc(topWin, gc, 0, 0, arcs);
          }
        }
  }
);

export const handleFillPoly = createHandler(
  OPCODES.FillPoly,
  'FillPoly',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const did = reader.readCard32();
        const gcid = reader.readCard32();
        const shape = reader.readCard8();
        const coordMode = reader.readCard8();
        reader.skip(2); // Unused

        const ctx = server.getDrawableCtx(did);
        const gc = server.graphicsContexts.get(gcid);
        const offset = server.getDrawableOffset(did);

        if (ctx && gc) {
          const points: Array<{ x: number; y: number }> = [];
          let isFirst = true;
          while (reader.remaining() >= 4) {
            const px = reader.readInt16();
            const py = reader.readInt16();
            if (isFirst || coordMode === 0) {
              points.push({ x: offset.x + px, y: offset.y + py });
            } else {
              points.push({ x: px, y: py });
            }
            isFirst = false;
          }
          renderFillPoly(ctx, gc, points, shape, coordMode);
        }
  }
);

export const handlePolyFillRectangle = createHandler(
  OPCODES.PolyFillRectangle,
  'PolyFillRectangle',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const did = reader.readCard32();
        const gcid = reader.readCard32();
        const ctx = server.getDrawableCtx(did);
        const gc = server.graphicsContexts.get(gcid);
        const offset = server.getDrawableOffset(did);

        if (ctx && gc) {
          const rects = [];
          while (reader.remaining() >= 8) {
            rects.push({
              x: offset.x + reader.readInt16(),
              y: offset.y + reader.readInt16(),
              width: reader.readCard16(),
              height: reader.readCard16(),
            });
          }
          const tilePix = gc.fillStyle === 1 && gc.tile ? server.pixmaps.get(gc.tile) : null;
          renderPolyFillRectangle(ctx, gc, rects, tilePix?.canvas);

          const targetWin = server.windows.get(did);
          if (targetWin && targetWin.shaped && targetWin.shapeMask) {
            const maskPix = server.pixmaps.get(targetWin.shapeMask);
            if (maskPix && targetWin.ctx) {
              targetWin.ctx.save();
              targetWin.ctx.globalCompositeOperation = 'destination-in';
              targetWin.ctx.drawImage(maskPix.canvas, 0, 0);
              targetWin.ctx.restore();
            }
          }

          const topWin = targetWin ? server.getTopLevelWindow(targetWin) : null;
          if (topWin) {
            svgPolyFillRectangle(topWin, gc, 0, 0, rects);
          }
        }
  }
);

export const handlePolyFillArc = createHandler(
  OPCODES.PolyFillArc,
  'PolyFillArc',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const did = reader.readCard32();
        const gcid = reader.readCard32();
        const ctx = server.getDrawableCtx(did);
        const gc = server.graphicsContexts.get(gcid);
        const offset = server.getDrawableOffset(did);

        if (ctx && gc) {
          const arcs = [];
          while (reader.remaining() >= 12) {
            arcs.push({
              x: offset.x + reader.readInt16(),
              y: offset.y + reader.readInt16(),
              width: reader.readCard16(),
              height: reader.readCard16(),
              angle1: reader.readInt16(),
              angle2: reader.readInt16(),
            });
          }
          renderPolyFillArc(ctx, gc, arcs);

          const targetWin = server.windows.get(did);
          const topWin = targetWin ? server.getTopLevelWindow(targetWin) : null;
          if (topWin) {
            svgPolyFillArc(topWin, gc, 0, 0, arcs);
          }
        }
  }
);

export const handlePutImage = createHandler(
  OPCODES.PutImage,
  'PutImage',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const format = dataByte; // 0 XYBitmap, 1 XYPixmap, 2 ZPixmap
        const did = reader.readCard32();
        const gcid = reader.readCard32();
        const width = reader.readCard16();
        const height = reader.readCard16();
        const dstX = reader.readInt16();
        const dstY = reader.readInt16();
        const _leftPad = reader.readCard8();
        const depth = reader.readCard8();
        reader.skip(2); // Unused

        const ctx = server.getDrawableCtx(did);
        const gc = server.graphicsContexts.get(gcid);
        const offset = server.getDrawableOffset(did);
        const imgBytes = reader.readBytes(reader.remaining());

        if (ctx && gc) {
          renderPutImage(ctx, gc, format, offset.x + dstX, offset.y + dstY, width, height, depth, imgBytes);
        }
  }
);

export const handleGetImage = createHandler(
  OPCODES.GetImage,
  'GetImage',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const _format = dataByte; // 1 = XYPixmap, 2 = ZPixmap
        const did = reader.readCard32();
        const x = reader.readInt16();
        const y = reader.readInt16();
        const width = reader.readCard16();
        const height = reader.readCard16();
        const _planeMask = reader.readCard32();

        const ctx = server.getDrawableCtx(did);
        const offset = server.getDrawableOffset(did);
        const win = server.windows.get(did);
        const depth = win?.depth || 24;
        const visualId = win ? server.rootVisualId : 0;

        const numPixels = width * height;
        const dataByteLen = numPixels * 4;
        const extraWords = dataByteLen / 4;

        const w = new BinaryWriter(32 + dataByteLen, isLE);
        w.writeCard8(1); // Reply
        w.writeCard8(depth);
        w.writeCard16(seq);
        w.writeCard32(extraWords);
        w.writeCard32(visualId);
        for (let i = 0; i < 20; i++) w.writeCard8(0);

        if (ctx && width > 0 && height > 0) {
          try {
            const imgData = ctx.getImageData(offset.x + x, offset.y + y, width, height);
            const src = imgData.data;
            for (let i = 0; i < src.length; i += 4) {
              w.writeCard8(src[i + 2]); // B
              w.writeCard8(src[i + 1]); // G
              w.writeCard8(src[i]);     // R
              w.writeCard8(0);          // 0
            }
          } catch {
            for (let i = 0; i < dataByteLen; i++) w.writeCard8(0);
          }
        } else {
          for (let i = 0; i < dataByteLen; i++) w.writeCard8(0);
        }

        server.sendToClient(client.id, w.toUint8Array());
        server.addLog(`GetImage did=0x${did.toString(16)} (${width}x${height})`, 'x11');
  }
);

export const graphicsHandlers = [
  handleCreatePixmap,
  handleFreePixmap,
  handleCreateGC,
  handleChangeGC,
  handleFreeGC,
  handleCopyGC,
  handleSetDashes,
  handleSetClipRectangles,
  handleClearArea,
  handleCopyArea,
  handleCopyPlane,
  handlePolyPoint,
  handlePolyLine,
  handlePolySegment,
  handlePolyRectangle,
  handlePolyArc,
  handleFillPoly,
  handlePolyFillRectangle,
  handlePolyFillArc,
  handlePutImage,
  handleGetImage,
];
