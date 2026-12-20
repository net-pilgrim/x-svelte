import type { X11GC, X11Font } from './types';

export function pixelToHex(pixel: number): string {
  const r = (pixel >> 16) & 0xff;
  const g = (pixel >> 8) & 0xff;
  const b = pixel & 0xff;
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
}

export function applyGC(ctx: CanvasRenderingContext2D, gc: X11GC) {
  if ((ctx as any).__x11Depth === 1) {
    // 1-bit bitmap/mask: bit 0 clears alpha (transparent), bit 1 paints opaque
    ctx.globalCompositeOperation = (gc.foreground & 1) === 0 ? 'destination-out' : 'source-over';
    ctx.strokeStyle = '#ffffff';
    ctx.fillStyle = '#ffffff';
  } else {
    ctx.strokeStyle = pixelToHex(gc.foreground);
    ctx.fillStyle = pixelToHex(gc.foreground);
    ctx.globalCompositeOperation = gc.function === 6 ? 'difference' : 'source-over';
  }
  ctx.lineWidth = gc.lineWidth > 0 ? gc.lineWidth : 1;

  // Cap style: 0 NotLast, 1 Butt, 2 Round, 3 Projecting
  if (gc.capStyle === 2) ctx.lineCap = 'round';
  else if (gc.capStyle === 3) ctx.lineCap = 'square';
  else ctx.lineCap = 'butt';

  // Join style: 0 Miter, 1 Round, 2 Bevel
  if (gc.joinStyle === 1) ctx.lineJoin = 'round';
  else if (gc.joinStyle === 2) ctx.lineJoin = 'bevel';
  else ctx.lineJoin = 'miter';
}

export interface XArc {
  x: number;
  y: number;
  width: number;
  height: number;
  angle1: number; // in 64ths of a degree
  angle2: number; // in 64ths of a degree
}

export function renderPolyArc(ctx: CanvasRenderingContext2D, gc: X11GC, arcs: XArc[]) {
  ctx.save();
  applyGC(ctx, gc);

  for (const arc of arcs) {
    if (arc.width <= 0 || arc.height <= 0) continue;
    ctx.beginPath();
    const rx = arc.width / 2;
    const ry = arc.height / 2;
    const cx = arc.x + rx;
    const cy = arc.y + ry;

    // In X11: 0 degrees is 3 o'clock, angles increase counter-clockwise
    // Canvas arc: angles in radians clockwise from 3 o'clock
    const startRad = (-arc.angle1 / 64) * (Math.PI / 180);
    const endRad = (-(arc.angle1 + arc.angle2) / 64) * (Math.PI / 180);
    const anticlockwise = arc.angle2 > 0;

    ctx.ellipse(cx, cy, rx, ry, 0, startRad, endRad, anticlockwise);
    ctx.stroke();
  }

  ctx.restore();
}

export function renderPolyFillArc(ctx: CanvasRenderingContext2D, gc: X11GC, arcs: XArc[]) {
  ctx.save();
  applyGC(ctx, gc);

  for (const arc of arcs) {
    if (arc.width <= 0 || arc.height <= 0) continue;
    ctx.beginPath();
    const rx = arc.width / 2;
    const ry = arc.height / 2;
    const cx = arc.x + rx;
    const cy = arc.y + ry;

    const startRad = (-arc.angle1 / 64) * (Math.PI / 180);
    const endRad = (-(arc.angle1 + arc.angle2) / 64) * (Math.PI / 180);
    const anticlockwise = arc.angle2 > 0;

    if (Math.abs(arc.angle2) >= 360 * 64) {
      // Full circle/ellipse
      ctx.ellipse(cx, cy, rx, ry, 0, 0, 2 * Math.PI);
    } else {
      ctx.moveTo(cx, cy);
      ctx.ellipse(cx, cy, rx, ry, 0, startRad, endRad, anticlockwise);
      ctx.closePath();
    }
    ctx.fill();
  }

  ctx.restore();
}

export interface XRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function renderPolyFillRectangle(
  ctx: CanvasRenderingContext2D,
  gc: X11GC,
  rects: XRect[],
  tileCanvas?: HTMLCanvasElement | null
) {
  ctx.save();
  if (gc.fillStyle === 1 && tileCanvas) {
    try {
      const pattern = ctx.createPattern(tileCanvas, 'repeat');
      if (pattern) {
        ctx.fillStyle = pattern;
      } else {
        applyGC(ctx, gc);
      }
    } catch {
      applyGC(ctx, gc);
    }
  } else {
    applyGC(ctx, gc);
  }

  for (const r of rects) {
    if (gc.fillStyle === 1 && tileCanvas && r.width === tileCanvas.width && r.height === tileCanvas.height && ctx.drawImage) {
      ctx.drawImage(tileCanvas, r.x, r.y);
    } else {
      ctx.fillRect(r.x, r.y, r.width, r.height);
    }
  }
  ctx.restore();
}

export function renderPolyRectangle(ctx: CanvasRenderingContext2D, gc: X11GC, rects: XRect[]) {
  ctx.save();
  applyGC(ctx, gc);
  for (const r of rects) {
    ctx.strokeRect(r.x, r.y, r.width, r.height);
  }
  ctx.restore();
}

export interface XSegment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export function renderPolySegment(ctx: CanvasRenderingContext2D, gc: X11GC, segments: XSegment[]) {
  ctx.save();
  applyGC(ctx, gc);
  ctx.beginPath();
  for (const seg of segments) {
    ctx.moveTo(seg.x1, seg.y1);
    ctx.lineTo(seg.x2, seg.y2);
  }
  ctx.stroke();
  ctx.restore();
}

export function renderPolyLine(ctx: CanvasRenderingContext2D, gc: X11GC, points: Array<{ x: number; y: number }>, coordinateMode: number) {
  if (points.length < 2) return;
  ctx.save();
  applyGC(ctx, gc);
  ctx.beginPath();

  let curX = points[0].x;
  let curY = points[0].y;
  ctx.moveTo(curX, curY);

  for (let i = 1; i < points.length; i++) {
    if (coordinateMode === 1) {
      // CoordModePrevious (relative)
      curX += points[i].x;
      curY += points[i].y;
    } else {
      // CoordModeOrigin (absolute)
      curX = points[i].x;
      curY = points[i].y;
    }
    ctx.lineTo(curX, curY);
  }

  ctx.stroke();
  ctx.restore();
}

export function renderPolyPoint(
  ctx: CanvasRenderingContext2D,
  gc: X11GC,
  points: Array<{ x: number; y: number }>,
  coordinateMode: number
) {
  if (points.length === 0) return;
  ctx.save();
  applyGC(ctx, gc);

  let curX = 0;
  let curY = 0;
  for (let i = 0; i < points.length; i++) {
    if (coordinateMode === 1 && i > 0) {
      curX += points[i].x;
      curY += points[i].y;
    } else {
      curX = points[i].x;
      curY = points[i].y;
    }
    ctx.fillRect(curX, curY, 1, 1);
  }
  ctx.restore();
}


export function renderFillPoly(
  ctx: CanvasRenderingContext2D,
  gc: X11GC,
  points: Array<{ x: number; y: number }>,
  _shape: number,
  coordinateMode: number
) {
  if (points.length < 3) return;
  ctx.save();
  applyGC(ctx, gc);

  // GC fill rule: 0 = EvenOdd, 1 = Winding
  const fillRule: CanvasFillRule = gc.fillRule === 1 ? 'nonzero' : 'evenodd';

  ctx.beginPath();
  let curX = points[0].x;
  let curY = points[0].y;
  ctx.moveTo(curX, curY);

  for (let i = 1; i < points.length; i++) {
    if (coordinateMode === 1) {
      curX += points[i].x;
      curY += points[i].y;
    } else {
      curX = points[i].x;
      curY = points[i].y;
    }
    ctx.lineTo(curX, curY);
  }

  ctx.closePath();
  ctx.fill(fillRule);
  ctx.restore();
}

const X11_FONT = '13px "Courier New", "DejaVu Sans Mono", "Liberation Mono", monospace';

export function renderImageText8(
  ctx: CanvasRenderingContext2D,
  gc: X11GC,
  x: number,
  y: number,
  text: string,
  font?: X11Font
) {
  ctx.save();
  ctx.font = font?.cssFont || X11_FONT;
  ctx.textBaseline = 'alphabetic';

  const metrics = ctx.measureText(text);
  const fontAscent = font?.ascent ?? 11;
  const fontDescent = font?.descent ?? 2;
  const charWidth = font?.charWidth ?? 8;
  const boxWidth = font && !font.monospace
    ? Math.ceil(metrics.width)
    : Math.max(text.length * charWidth, Math.ceil(metrics.width));
  const boxHeight = fontAscent + fontDescent;

  // Paint background rectangle
  ctx.fillStyle = pixelToHex(gc.background);
  ctx.fillRect(x, y - fontAscent, boxWidth, boxHeight);

  // Paint foreground text
  ctx.fillStyle = pixelToHex(gc.foreground);
  ctx.fillText(text, x, y);
  ctx.restore();
}

export function renderPolyText8(
  ctx: CanvasRenderingContext2D,
  gc: X11GC,
  x: number,
  y: number,
  items: Array<{ delta: number; text: string }>,
  font?: X11Font
) {
  ctx.save();
  ctx.font = font?.cssFont || X11_FONT;
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = pixelToHex(gc.foreground);

  const charWidth = font?.charWidth ?? 8;
  let curX = x;
  for (const item of items) {
    curX += item.delta;
    ctx.fillText(item.text, curX, y);
    const measured = ctx.measureText(item.text).width;
    curX += font && !font.monospace
      ? Math.ceil(measured)
      : Math.max(item.text.length * charWidth, Math.ceil(measured));
  }
  ctx.restore();
}

let _cachedPutImgData: ImageData | null = null;
let _cachedPutCanvas: HTMLCanvasElement | null = null;
let _cachedPutCtx: CanvasRenderingContext2D | null = null;

export function renderPutImage(
  ctx: CanvasRenderingContext2D,
  gc: X11GC,
  format: number,
  dstX: number,
  dstY: number,
  width: number,
  height: number,
  depth: number,
  data: Uint8Array,
  clipActive = false
) {
  if (width <= 0 || height <= 0) return;
  if (!ctx.createImageData || !ctx.putImageData) return;

  let imgData: ImageData;
  if (
    typeof ImageData !== 'undefined' &&
    _cachedPutImgData &&
    _cachedPutImgData.width === width &&
    _cachedPutImgData.height === height
  ) {
    imgData = _cachedPutImgData;
  } else {
    imgData = ctx.createImageData(width, height);
    if (typeof ImageData !== 'undefined' && imgData instanceof ImageData && width * height >= 4096) {
      _cachedPutImgData = imgData;
    }
  }
  const dst = imgData.data;

  // Foreground and Background colors from GC
  const fgR = (gc.foreground >> 16) & 0xff;
  const fgG = (gc.foreground >> 8) & 0xff;
  const fgB = gc.foreground & 0xff;

  const bgR = (gc.background >> 16) & 0xff;
  const bgG = (gc.background >> 8) & 0xff;
  const bgB = gc.background & 0xff;

  if (format === 0 || (format === 1 && (depth === 1 || depth === 0))) {
    // format 0 = XYBitmap (1 bit per pixel), or format 1 XYPixmap with depth 1
    const scanlinePadBytes = Math.ceil(width / 32) * 4;
    for (let y = 0; y < height; y++) {
      const lineOffset = y * scanlinePadBytes;
      for (let x = 0; x < width; x++) {
        const byteIdx = lineOffset + (x >> 3);
        const bitIdx = x & 7;
        const bit = byteIdx < data.length ? ((data[byteIdx] >> bitIdx) & 1) : 0;
        const dstIdx = (y * width + x) * 4;

        if (depth === 1) {
          // 1-bit mask pixmap: 1 is opaque white, 0 is transparent black
          const c = bit ? 255 : 0;
          dst[dstIdx] = c;
          dst[dstIdx + 1] = c;
          dst[dstIdx + 2] = c;
          dst[dstIdx + 3] = bit ? 255 : 0;
        } else {
          // Drawing into a color drawable with GC foreground & background
          if (bit) {
            dst[dstIdx] = fgR;
            dst[dstIdx + 1] = fgG;
            dst[dstIdx + 2] = fgB;
            dst[dstIdx + 3] = 255;
          } else {
            dst[dstIdx] = bgR;
            dst[dstIdx + 1] = bgG;
            dst[dstIdx + 2] = bgB;
            dst[dstIdx + 3] = 255;
          }
        }
      }
    }
  } else if (format === 2) {
    // ZPixmap
    if (depth === 24 || depth === 0) {
      const totalPixels = Math.min(width * height, data.length >>> 2);
      if ((data.byteOffset & 3) === 0 && (dst.byteOffset & 3) === 0) {
        // Fast 32-bit BGRA -> RGBA swizzle (little-endian: 0xXXRRGGBB -> 0xFFBBGGRR)
        const src32 = new Uint32Array(data.buffer, data.byteOffset, totalPixels);
        const dst32 = new Uint32Array(dst.buffer, dst.byteOffset, totalPixels);
        for (let i = 0; i < totalPixels; i++) {
          const px = src32[i];
          dst32[i] = 0xff000000 | ((px & 0x00ff0000) >>> 16) | (px & 0x0000ff00) | ((px & 0x000000ff) << 16);
        }
      } else {
        for (let i = 0, p = 0; i < totalPixels; i++, p += 4) {
          dst[p] = data[p + 2];
          dst[p + 1] = data[p + 1];
          dst[p + 2] = data[p];
          dst[p + 3] = 255;
        }
      }
    } else if (depth === 32) {
      const totalPixels = Math.min(width * height, data.length >>> 2);
      for (let i = 0, p = 0; i < totalPixels; i++, p += 4) {
        let b = data[p];
        let g = data[p + 1];
        let r = data[p + 2];
        const a = data[p + 3];
        if (a > 0 && a < 255) {
          const inv = 255 / a;
          r = Math.min(255, (r * inv + 0.5) | 0);
          g = Math.min(255, (g * inv + 0.5) | 0);
          b = Math.min(255, (b * inv + 0.5) | 0);
        }
        dst[p] = r;
        dst[p + 1] = g;
        dst[p + 2] = b;
        dst[p + 3] = a;
      }
    } else if (depth === 8) {
      const stride = (width + 3) & ~3;
      for (let y = 0; y < height; y++) {
        const lineOffset = y * stride;
        for (let x = 0; x < width; x++) {
          const v = lineOffset + x < data.length ? data[lineOffset + x] : 0;
          const dstIdx = (y * width + x) * 4;
          dst[dstIdx] = 255;
          dst[dstIdx + 1] = 255;
          dst[dstIdx + 2] = 255;
          dst[dstIdx + 3] = v;
        }
      }
    } else if (depth === 1) {
      const scanlinePadBytes = Math.ceil(width / 32) * 4;
      for (let y = 0; y < height; y++) {
        const lineOffset = y * scanlinePadBytes;
        for (let x = 0; x < width; x++) {
          const byteIdx = lineOffset + (x >> 3);
          const bitIdx = x & 7;
          const bit = byteIdx < data.length ? ((data[byteIdx] >> bitIdx) & 1) : 0;
          const dstIdx = (y * width + x) * 4;
          const c = bit ? 255 : 0;
          dst[dstIdx] = c;
          dst[dstIdx + 1] = c;
          dst[dstIdx + 2] = c;
          dst[dstIdx + 3] = bit ? 255 : 0;
        }
      }
    }
  }

  if (clipActive && typeof document !== 'undefined' && document.createElement && ctx.drawImage) {
    if (!_cachedPutCanvas) {
      _cachedPutCanvas = document.createElement('canvas');
      _cachedPutCtx = _cachedPutCanvas.getContext('2d');
    }
    if (_cachedPutCanvas && _cachedPutCtx) {
      if (_cachedPutCanvas.width < width) _cachedPutCanvas.width = width;
      if (_cachedPutCanvas.height < height) _cachedPutCanvas.height = height;
      _cachedPutCtx.putImageData(imgData, 0, 0);
      ctx.drawImage(_cachedPutCanvas, 0, 0, width, height, dstX, dstY, width, height);
      return;
    }
  }

  ctx.putImageData(imgData, dstX, dstY);
}

export function renderCopyPlane(
  srcCtx: CanvasRenderingContext2D,
  dstCtx: CanvasRenderingContext2D,
  gc: X11GC,
  srcX: number,
  srcY: number,
  dstX: number,
  dstY: number,
  width: number,
  height: number,
  bitPlane: number
) {
  if (width <= 0 || height <= 0) return;
  if (!srcCtx.getImageData || !dstCtx.createImageData) return;

  try {
    const srcImgData = srcCtx.getImageData(srcX, srcY, width, height);
    const srcPixels = srcImgData.data;

    const dstImgData = dstCtx.createImageData(width, height);
    const dstPixels = dstImgData.data;

    const fgR = (gc.foreground >> 16) & 0xff;
    const fgG = (gc.foreground >> 8) & 0xff;
    const fgB = gc.foreground & 0xff;

    const bgR = (gc.background >> 16) & 0xff;
    const bgG = (gc.background >> 8) & 0xff;
    const bgB = gc.background & 0xff;

    const numPixels = width * height;
    for (let i = 0; i < numPixels; i++) {
      const idx = i * 4;
      const r = srcPixels[idx];
      const g = srcPixels[idx + 1];
      const b = srcPixels[idx + 2];
      const a = srcPixels[idx + 3];

      const pixelVal = (r << 16) | (g << 8) | b;
      const isOne = (pixelVal & bitPlane) !== 0 || (bitPlane === 1 && (r > 127 || g > 127 || b > 127 || a > 127));

      if (isOne) {
        dstPixels[idx] = fgR;
        dstPixels[idx + 1] = fgG;
        dstPixels[idx + 2] = fgB;
        dstPixels[idx + 3] = 255;
      } else {
        dstPixels[idx] = bgR;
        dstPixels[idx + 1] = bgG;
        dstPixels[idx + 2] = bgB;
        dstPixels[idx + 3] = 255;
      }
    }

    if (typeof document !== 'undefined' && document.createElement) {
      const offscreen = document.createElement('canvas');
      offscreen.width = width;
      offscreen.height = height;
      const offCtx = offscreen.getContext('2d');
      if (offCtx && offCtx.putImageData) {
        offCtx.putImageData(dstImgData, 0, 0);
        dstCtx.drawImage(offscreen, dstX, dstY);
        return;
      }
    }

    if (dstCtx.putImageData) {
      dstCtx.putImageData(dstImgData, dstX, dstY);
    }
  } catch (err) {
    console.error('renderCopyPlane error:', err);
  }
}

