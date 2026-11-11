import type { X11GC, X11Window, SVGNode } from './types';
import type { XArc, XRect, XSegment } from './render';
import { pixelToHex } from './render';

let nextSvgNodeId = 1;

export function svgClearArea(
  win: X11Window,
  x: number,
  y: number,
  w: number,
  h: number,
  bgPixel: number
) {
  if (!win.svgNodes) win.svgNodes = [];

  // Filter out any older nodes that are completely inside this cleared rectangle
  // This prevents accumulation of redundant overlapping DOM nodes
  const right = x + w;
  const bottom = y + h;

  win.svgNodes = win.svgNodes.filter((node) => {
    if (node.type === 'rect') {
      const nodeRight = node.x + node.width;
      const nodeBottom = node.y + node.height;
      if (node.x >= x && nodeRight <= right && node.y >= y && nodeBottom <= bottom) {
        return false;
      }
    } else if (node.type === 'text') {
      if (node.x >= x && node.x <= right && node.y >= y && node.y <= bottom) {
        return false;
      }
    } else if (node.type === 'ellipse') {
      if (node.cx - node.rx >= x && node.cx + node.rx <= right && node.cy - node.ry >= y && node.cy + node.ry <= bottom) {
        return false;
      }
    } else if (node.type === 'segment') {
      const minX = Math.min(node.x1, node.x2);
      const maxX = Math.max(node.x1, node.x2);
      const minY = Math.min(node.y1, node.y2);
      const maxY = Math.max(node.y1, node.y2);
      if (minX >= x && maxX <= right && minY >= y && maxY <= bottom) {
        return false;
      }
    } else if (node.type === 'polyline') {
      const pts = node.points.trim().split(/\s+/).map((p) => {
        const [px, py] = p.split(',').map(Number);
        return { x: px, y: py };
      });
      if (pts.length > 0 && pts.every((pt) => pt.x >= x && pt.x <= right && pt.y >= y && pt.y <= bottom)) {
        return false;
      }
    }
    return true;
  });

  win.svgNodes.push({
    id: nextSvgNodeId++,
    type: 'rect',
    x,
    y,
    width: w,
    height: h,
    fill: pixelToHex(bgPixel),
  });
}

export function svgPolyFillRectangle(
  win: X11Window,
  gc: X11GC,
  offX: number,
  offY: number,
  rects: XRect[]
) {
  if (!win.svgNodes) win.svgNodes = [];
  const fill = pixelToHex(gc.foreground);

  for (const r of rects) {
    win.svgNodes.push({
      id: nextSvgNodeId++,
      type: 'rect',
      x: offX + r.x,
      y: offY + r.y,
      width: r.width,
      height: r.height,
      fill,
    });
  }
}

export function svgPolyRectangle(
  win: X11Window,
  gc: X11GC,
  offX: number,
  offY: number,
  rects: XRect[]
) {
  if (!win.svgNodes) win.svgNodes = [];
  const stroke = pixelToHex(gc.foreground);
  const strokeWidth = gc.lineWidth > 0 ? gc.lineWidth : 1;

  for (const r of rects) {
    win.svgNodes.push({
      id: nextSvgNodeId++,
      type: 'rect',
      x: offX + r.x,
      y: offY + r.y,
      width: r.width,
      height: r.height,
      fill: 'none',
      stroke,
      strokeWidth,
    });
  }
}

export function svgPolySegment(
  win: X11Window,
  gc: X11GC,
  offX: number,
  offY: number,
  segs: XSegment[]
) {
  if (!win.svgNodes) win.svgNodes = [];
  const stroke = pixelToHex(gc.foreground);
  const strokeWidth = gc.lineWidth > 0 ? gc.lineWidth : 1;

  for (const s of segs) {
    win.svgNodes.push({
      id: nextSvgNodeId++,
      type: 'segment',
      x1: offX + s.x1,
      y1: offY + s.y1,
      x2: offX + s.x2,
      y2: offY + s.y2,
      stroke,
      strokeWidth,
    });
  }
}

export function svgPolyLine(
  win: X11Window,
  gc: X11GC,
  offX: number,
  offY: number,
  points: Array<{ x: number; y: number }>,
  coordinateMode: number
) {
  if (points.length < 2) return;
  if (!win.svgNodes) win.svgNodes = [];

  const stroke = pixelToHex(gc.foreground);
  const strokeWidth = gc.lineWidth > 0 ? gc.lineWidth : 1;

  let curX = offX + points[0].x;
  let curY = offY + points[0].y;
  const pts: string[] = [`${curX},${curY}`];

  for (let i = 1; i < points.length; i++) {
    if (coordinateMode === 1) {
      curX += points[i].x;
      curY += points[i].y;
    } else {
      curX = offX + points[i].x;
      curY = offY + points[i].y;
    }
    pts.push(`${curX},${curY}`);
  }

  win.svgNodes.push({
    id: nextSvgNodeId++,
    type: 'polyline',
    points: pts.join(' '),
    stroke,
    strokeWidth,
    fill: 'none',
  });
}

export function svgPolyArc(
  win: X11Window,
  gc: X11GC,
  offX: number,
  offY: number,
  arcs: XArc[]
) {
  if (!win.svgNodes) win.svgNodes = [];
  const stroke = pixelToHex(gc.foreground);
  const strokeWidth = gc.lineWidth > 0 ? gc.lineWidth : 1;

  for (const arc of arcs) {
    if (arc.width <= 0 || arc.height <= 0) continue;
    const rx = arc.width / 2;
    const ry = arc.height / 2;
    const cx = offX + arc.x + rx;
    const cy = offY + arc.y + ry;

    if (Math.abs(arc.angle2) >= 360 * 64) {
      win.svgNodes.push({
        id: nextSvgNodeId++,
        type: 'ellipse',
        cx,
        cy,
        rx,
        ry,
        fill: 'none',
        stroke,
        strokeWidth,
      });
    } else {
      // Arc path
      const startRad = (-arc.angle1 / 64) * (Math.PI / 180);
      const endRad = (-(arc.angle1 + arc.angle2) / 64) * (Math.PI / 180);
      const x1 = cx + rx * Math.cos(startRad);
      const y1 = cy + ry * Math.sin(startRad);
      const x2 = cx + rx * Math.cos(endRad);
      const y2 = cy + ry * Math.sin(endRad);
      const largeArc = Math.abs(arc.angle2) > 180 * 64 ? 1 : 0;
      const sweep = arc.angle2 > 0 ? 0 : 1;

      win.svgNodes.push({
        id: nextSvgNodeId++,
        type: 'path',
        d: `M ${x1} ${y1} A ${rx} ${ry} 0 ${largeArc} ${sweep} ${x2} ${y2}`,
        fill: 'none',
        stroke,
        strokeWidth,
      });
    }
  }
}

export function svgPolyFillArc(
  win: X11Window,
  gc: X11GC,
  offX: number,
  offY: number,
  arcs: XArc[]
) {
  if (!win.svgNodes) win.svgNodes = [];
  const fill = pixelToHex(gc.foreground);

  for (const arc of arcs) {
    if (arc.width <= 0 || arc.height <= 0) continue;
    const rx = arc.width / 2;
    const ry = arc.height / 2;
    const cx = offX + arc.x + rx;
    const cy = offY + arc.y + ry;

    if (Math.abs(arc.angle2) >= 360 * 64) {
      win.svgNodes.push({
        id: nextSvgNodeId++,
        type: 'ellipse',
        cx,
        cy,
        rx,
        ry,
        fill,
      });
    } else {
      const startRad = (-arc.angle1 / 64) * (Math.PI / 180);
      const endRad = (-(arc.angle1 + arc.angle2) / 64) * (Math.PI / 180);
      const x1 = cx + rx * Math.cos(startRad);
      const y1 = cy + ry * Math.sin(startRad);
      const x2 = cx + rx * Math.cos(endRad);
      const y2 = cy + ry * Math.sin(endRad);
      const largeArc = Math.abs(arc.angle2) > 180 * 64 ? 1 : 0;
      const sweep = arc.angle2 > 0 ? 0 : 1;

      win.svgNodes.push({
        id: nextSvgNodeId++,
        type: 'path',
        d: `M ${cx} ${cy} L ${x1} ${y1} A ${rx} ${ry} 0 ${largeArc} ${sweep} ${x2} ${y2} Z`,
        fill,
      });
    }
  }
}

export function svgPolyText8(
  win: X11Window,
  gc: X11GC,
  offX: number,
  offY: number,
  x: number,
  y: number,
  items: Array<{ delta: number; text: string }>
) {
  if (!win.svgNodes) win.svgNodes = [];
  const fill = pixelToHex(gc.foreground);
  let curX = offX + x;
  const curY = offY + y;

  for (const item of items) {
    curX += item.delta;
    win.svgNodes.push({
      id: nextSvgNodeId++,
      type: 'text',
      x: curX,
      y: curY,
      text: item.text,
      fill,
      fontSize: '13px',
      fontFamily: '"Courier New", "DejaVu Sans Mono", monospace',
    });
    curX += item.text.length * 8;
  }
}

export function svgImageText8(
  win: X11Window,
  gc: X11GC,
  offX: number,
  offY: number,
  x: number,
  y: number,
  text: string
) {
  if (!win.svgNodes) win.svgNodes = [];
  const fontAscent = 11;
  const fontDescent = 2;
  const boxWidth = text.length * 8;
  const boxHeight = fontAscent + fontDescent;

  win.svgNodes.push({
    id: nextSvgNodeId++,
    type: 'text',
    x: offX + x,
    y: offY + y,
    text,
    fill: pixelToHex(gc.foreground),
    fontSize: '13px',
    fontFamily: '"Courier New", "DejaVu Sans Mono", monospace',
    bgBox: {
      x: offX + x,
      y: offY + y - fontAscent,
      width: boxWidth,
      height: boxHeight,
      fill: pixelToHex(gc.background),
    },
  });
}
