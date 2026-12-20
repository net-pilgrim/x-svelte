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
import type { GraphicsRequest, X11Point } from '../requests';
import type { X11GC, X11Pixmap } from '../types';
import type { TypedHandlerMap } from './types';

function offsetPoints(points: X11Point[], offset: { x: number; y: number }, coordMode: number): X11Point[] {
  return points.map((pt, i) =>
    i === 0 || coordMode === 0 ? { x: offset.x + pt.x, y: offset.y + pt.y } : { x: pt.x, y: pt.y }
  );
}

export const graphicsHandlerMap: TypedHandlerMap<GraphicsRequest> = {
  CreatePixmap(server, req) {
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(req.width, 1);
    canvas.height = Math.max(req.height, 1);
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    if (req.depth === 1) {
      (ctx as unknown as { __x11Depth?: number }).__x11Depth = 1;
    }
    const pixmap: X11Pixmap = {
      id: req.pid,
      width: req.width,
      height: req.height,
      depth: req.depth,
      canvas,
      ctx,
    };
    server.pixmaps.set(req.pid, pixmap);
  },

  FreePixmap(server, req) {
    server.pixmaps.delete(req.pid);
  },

  CreateGC(server, req) {
    const gc: X11GC = {
      id: req.gcid,
      function: 3, // GXcopy
      planeMask: 0xffffffff,
      foreground: 0x00000000,
      background: 0x00ffffff,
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
    server.applyGCValueList(gc, req.valueMask, req.values);
    server.graphicsContexts.set(req.gcid, gc);
  },

  ChangeGC(server, req) {
    const gc = server.graphicsContexts.get(req.gcid);
    if (gc) {
      server.applyGCValueList(gc, req.valueMask, req.values);
    }
  },

  FreeGC(server, req) {
    server.graphicsContexts.delete(req.gcid);
  },

  CopyGC(server, req) {
    const src = server.graphicsContexts.get(req.srcId);
    const dst = server.graphicsContexts.get(req.dstId);
    if (!src || !dst) return;
    for (let i = 0, bit = 1; i < 23; i++, bit <<= 1) {
      if (!(req.mask & bit)) continue;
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
        case 0x80000:
          dst.clipMask = src.clipMask;
          dst.clipRects = src.clipRects ? src.clipRects.map((r) => ({ ...r })) : undefined;
          break;
        case 0x100000: dst.dashOffset = src.dashOffset; break;
        case 0x200000: dst.dashes = src.dashes; break;
        case 0x400000: dst.arcMode = src.arcMode; break;
      }
    }
  },

  SetDashes(server, req) {
    const gc = server.graphicsContexts.get(req.gcid);
    if (!gc) return;
    gc.dashOffset = req.dashOffset;
    if (req.dashes.length > 0) {
      gc.dashes = req.dashes[0];
    }
  },

  SetClipRectangles(server, req) {
    const gc = server.graphicsContexts.get(req.gcid);
    if (!gc) return;
    gc.clipXOrigin = req.clipXOrigin;
    gc.clipYOrigin = req.clipYOrigin;
    gc.clipMask = 0;
    gc.clipRects = req.rects.map((r) => ({ x: r.x, y: r.y, w: r.width, h: r.height }));
  },

  ClearArea(server, req, { seq }) {
    const ctx = server.getDrawableCtx(req.wid);
    const win = server.windows.get(req.wid);
    if (!ctx || !win) return;
    const offset = server.getDrawableOffset(req.wid);
    const w = req.width > 0 ? req.width : win.width - req.x;
    const h = req.height > 0 ? req.height : win.height - req.y;
    server.withDrawableClip(ctx, req.wid, undefined, () => {
      ctx.fillStyle = pixelToHex(win.backgroundPixel ?? 0xffffff);
      ctx.fillRect(offset.x + req.x, offset.y + req.y, w, h);
    });
    server.applyShapeMask(server.getTopLevelWindow(win));

    if (req.exposures) {
      const owner = server.clients.get(win.clientId);
      if (owner && (win.eventMask & EVENT_MASKS.Exposure)) {
        server.sendToClient(owner.id, serializeExpose(seq, win.id, req.x, req.y, w, h));
      }
    }
  },

  CopyArea(server, req, { client, seq }) {
    const src = server.getDrawableCanvas(req.srcId);
    const dst = server.getDrawableCtx(req.dstId);
    const gc = server.graphicsContexts.get(req.gcid);
    const srcOff = server.getDrawableOffset(req.srcId);
    const dstOff = server.getDrawableOffset(req.dstId);

    if (src && dst && req.width > 0 && req.height > 0) {
      server.withDrawableClip(dst, req.dstId, gc, () => {
        dst.drawImage(src, srcOff.x + req.srcX, srcOff.y + req.srcY, req.width, req.height, dstOff.x + req.dstX, dstOff.y + req.dstY, req.width, req.height);
      });
    }

    if (gc && gc.graphicsExposures) {
      server.sendToClient(client.id, serializeNoExposure(seq, req.dstId, 0, OPCODES.CopyArea));
    }
  },

  CopyPlane(server, req, { client, seq }) {
    const srcCtx = server.getDrawableCtx(req.srcId);
    const dstCtx = server.getDrawableCtx(req.dstId);
    const gc = server.graphicsContexts.get(req.gcid);
    const srcOff = server.getDrawableOffset(req.srcId);
    const dstOff = server.getDrawableOffset(req.dstId);

    if (srcCtx && dstCtx && gc && req.width > 0 && req.height > 0) {
      renderCopyPlane(
        srcCtx, dstCtx, gc,
        srcOff.x + req.srcX, srcOff.y + req.srcY,
        dstOff.x + req.dstX, dstOff.y + req.dstY,
        req.width, req.height, req.bitPlane
      );
    }

    if (gc && gc.graphicsExposures) {
      server.sendToClient(client.id, serializeNoExposure(seq, req.dstId, 0, OPCODES.CopyPlane));
    }
  },

  PolyPoint(server, req) {
    const ctx = server.getDrawableCtx(req.did);
    const gc = server.graphicsContexts.get(req.gcid);
    if (!ctx || !gc) return;
    const offset = server.getDrawableOffset(req.did);
    renderPolyPoint(ctx, gc, offsetPoints(req.points, offset, req.coordinateMode), req.coordinateMode);
  },

  PolyLine(server, req) {
    const ctx = server.getDrawableCtx(req.did);
    const gc = server.graphicsContexts.get(req.gcid);
    if (!ctx || !gc) return;
    const offset = server.getDrawableOffset(req.did);
    renderPolyLine(ctx, gc, offsetPoints(req.points, offset, req.coordinateMode), req.coordinateMode);
  },

  PolySegment(server, req) {
    const ctx = server.getDrawableCtx(req.did);
    const gc = server.graphicsContexts.get(req.gcid);
    if (!ctx || !gc) return;
    const offset = server.getDrawableOffset(req.did);
    renderPolySegment(
      ctx, gc,
      req.segments.map((s) => ({ x1: offset.x + s.x1, y1: offset.y + s.y1, x2: offset.x + s.x2, y2: offset.y + s.y2 }))
    );
  },

  PolyRectangle(server, req) {
    const ctx = server.getDrawableCtx(req.did);
    const gc = server.graphicsContexts.get(req.gcid);
    if (!ctx || !gc) return;
    const offset = server.getDrawableOffset(req.did);
    renderPolyRectangle(
      ctx, gc,
      req.rects.map((r) => ({ x: offset.x + r.x, y: offset.y + r.y, width: r.width, height: r.height }))
    );
  },

  PolyArc(server, req) {
    const ctx = server.getDrawableCtx(req.did);
    const gc = server.graphicsContexts.get(req.gcid);
    if (!ctx || !gc) return;
    const offset = server.getDrawableOffset(req.did);
    renderPolyArc(
      ctx, gc,
      req.arcs.map((a) => ({ ...a, x: offset.x + a.x, y: offset.y + a.y }))
    );
  },

  FillPoly(server, req) {
    const ctx = server.getDrawableCtx(req.did);
    const gc = server.graphicsContexts.get(req.gcid);
    if (!ctx || !gc) return;
    const offset = server.getDrawableOffset(req.did);
    renderFillPoly(ctx, gc, offsetPoints(req.points, offset, req.coordinateMode), req.shape, req.coordinateMode);
    const targetWin = server.windows.get(req.did);
    if (targetWin) {
      server.applyShapeMask(server.getTopLevelWindow(targetWin));
    }
  },

  PolyFillRectangle(server, req) {
    const ctx = server.getDrawableCtx(req.did);
    const gc = server.graphicsContexts.get(req.gcid);
    if (!ctx || !gc) return;
    const offset = server.getDrawableOffset(req.did);
    const rects = req.rects.map((r) => ({ x: offset.x + r.x, y: offset.y + r.y, width: r.width, height: r.height }));
    const tilePix = gc.fillStyle === 1 && gc.tile ? server.pixmaps.get(gc.tile) : null;
    server.withDrawableClip(ctx, req.did, gc, () => {
      renderPolyFillRectangle(ctx, gc, rects, tilePix?.canvas);
    });
    const targetWin = server.windows.get(req.did);
    if (targetWin) {
      server.applyShapeMask(server.getTopLevelWindow(targetWin));
    }
  },

  PolyFillArc(server, req) {
    const ctx = server.getDrawableCtx(req.did);
    const gc = server.graphicsContexts.get(req.gcid);
    if (!ctx || !gc) return;
    const offset = server.getDrawableOffset(req.did);
    renderPolyFillArc(
      ctx, gc,
      req.arcs.map((a) => ({ ...a, x: offset.x + a.x, y: offset.y + a.y }))
    );
    const targetWin = server.windows.get(req.did);
    if (targetWin) {
      server.applyShapeMask(server.getTopLevelWindow(targetWin));
    }
  },

  PutImage(server, req) {
    const ctx = server.getDrawableCtx(req.did);
    const gc = server.graphicsContexts.get(req.gcid);
    if (!ctx || !gc) return;
    const offset = server.getDrawableOffset(req.did);
    const clipActive = server.needsDrawableClip(req.did, gc, req.dstX, req.dstY, req.width, req.height);
    if (clipActive) {
      server.withDrawableClip(ctx, req.did, gc, () => {
        renderPutImage(ctx, gc, req.format, offset.x + req.dstX, offset.y + req.dstY, req.width, req.height, req.depth, req.data, true);
      });
    } else {
      renderPutImage(ctx, gc, req.format, offset.x + req.dstX, offset.y + req.dstY, req.width, req.height, req.depth, req.data, false);
    }
  },

  GetImage(server, req, { client, seq, isLE }) {
    const ctx = server.getDrawableCtx(req.did);
    const offset = server.getDrawableOffset(req.did);
    const win = server.windows.get(req.did);
    const depth = win?.depth || 24;
    const visualId = win ? server.rootVisualId : 0;

    const dataByteLen = req.width * req.height * 4;
    const w = new BinaryWriter(32 + dataByteLen, isLE);
    w.writeCard8(1);
    w.writeCard8(depth);
    w.writeCard16(seq);
    w.writeCard32(dataByteLen / 4);
    w.writeCard32(visualId);
    for (let i = 0; i < 20; i++) w.writeCard8(0);

    if (ctx && req.width > 0 && req.height > 0) {
      try {
        const src = ctx.getImageData(offset.x + req.x, offset.y + req.y, req.width, req.height).data;
        for (let i = 0; i < src.length; i += 4) {
          w.writeCard8(src[i + 2]);
          w.writeCard8(src[i + 1]);
          w.writeCard8(src[i]);
          w.writeCard8(0);
        }
      } catch {
        for (let i = 0; i < dataByteLen; i++) w.writeCard8(0);
      }
    } else {
      for (let i = 0; i < dataByteLen; i++) w.writeCard8(0);
    }

    server.sendToClient(client.id, w.toUint8Array());
    server.addLog(`GetImage did=0x${req.did.toString(16)} (${req.width}x${req.height})`, 'x11');
  },
};
