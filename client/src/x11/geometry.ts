import type { XID, X11Window, X11GC, X11Pixmap } from './types';

export interface IGeometryStore {
  readonly rootWindowId: number;
  windows: Map<XID, X11Window>;
  pixmaps: Map<XID, X11Pixmap>;
}

export function getTopLevelWindow(store: IGeometryStore, win: X11Window): X11Window {
  let cur = win;
  while (!cur.isTopLevel && cur.parentId !== 0 && cur.parentId !== store.rootWindowId) {
    const p = store.windows.get(cur.parentId);
    if (!p) break;
    cur = p;
  }
  return cur;
}

export function getDrawableOffset(store: IGeometryStore, did: XID): { x: number; y: number } {
  const win = store.windows.get(did);
  if (!win) return { x: 0, y: 0 };
  let cur = win;
  let ox = 0;
  let oy = 0;
  while (!cur.isTopLevel && cur.parentId !== 0 && cur.parentId !== store.rootWindowId) {
    ox += cur.x;
    oy += cur.y;
    const p = store.windows.get(cur.parentId);
    if (!p) break;
    cur = p;
  }
  return { x: ox, y: oy };
}

export function getWindowRootOrigin(store: IGeometryStore, win: X11Window): { x: number; y: number } {
  if (win.id === store.rootWindowId || win.parentId === 0) {
    return { x: 0, y: 0 };
  }
  const top = getTopLevelWindow(store, win);
  const off = getDrawableOffset(store, win.id);
  return {
    x: top.x + off.x,
    y: top.y + off.y,
  };
}

export function findDeepestChildAt(
  store: IGeometryStore,
  win: X11Window,
  rootX: number,
  rootY: number
): X11Window {
  for (let i = win.children.length - 1; i >= 0; i--) {
    const childId = win.children[i];
    const child = store.windows.get(childId);
    if (!child || !child.mapped) continue;
    const origin = getWindowRootOrigin(store, child);
    const bw = child.borderWidth || 0;
    if (
      rootX >= origin.x &&
      rootX < origin.x + child.width + bw * 2 &&
      rootY >= origin.y &&
      rootY < origin.y + child.height + bw * 2
    ) {
      return findDeepestChildAt(store, child, rootX, rootY);
    }
  }
  return win;
}

export function findWindowAtRoot(store: IGeometryStore, rootX: number, rootY: number): X11Window {
  const topWins = Array.from(store.windows.values()).filter(
    (w) => w.isTopLevel && w.mapped && w.id !== store.rootWindowId
  );
  topWins.sort((a, b) => {
    const aOR = a.overrideRedirect ? 1 : 0;
    const bOR = b.overrideRedirect ? 1 : 0;
    if (aOR !== bOR) return bOR - aOR;
    return (b.zIndex || 0) - (a.zIndex || 0);
  });

  for (const win of topWins) {
    const bw = win.borderWidth || 0;
    if (
      rootX >= win.x &&
      rootX < win.x + win.width + bw * 2 &&
      rootY >= win.y &&
      rootY < win.y + win.height + bw * 2
    ) {
      return findDeepestChildAt(store, win, rootX, rootY);
    }
  }
  return store.windows.get(store.rootWindowId)!;
}

export function findChildWithMask(store: IGeometryStore, win: X11Window, mask: number): X11Window | null {
  if (win.eventMask & mask) return win;
  for (const childId of win.children) {
    const child = store.windows.get(childId);
    if (child && child.mapped) {
      const found = findChildWithMask(store, child, mask);
      if (found) return found;
    }
  }
  return null;
}

export function isDrawableViewable(store: IGeometryStore, did: XID): boolean {
  let cur = store.windows.get(did);
  if (!cur) return true; // Pixmap or non-window drawable
  while (cur && cur.id !== store.rootWindowId) {
    if (!cur.mapped) return false;
    if (cur.isTopLevel || cur.parentId === 0 || cur.parentId === store.rootWindowId) break;
    cur = store.windows.get(cur.parentId);
  }
  return true;
}

export function getOccludingSiblings(
  store: IGeometryStore,
  win: X11Window
): Array<{ x: number; y: number; w: number; h: number }> | null {
  let rects: Array<{ x: number; y: number; w: number; h: number }> | null = null;
  let cur: X11Window | undefined = win;
  while (cur && !cur.isTopLevel && cur.parentId !== 0 && cur.parentId !== store.rootWindowId) {
    const parent = store.windows.get(cur.parentId);
    if (!parent) break;
    const idx = parent.children.indexOf(cur.id);
    if (idx !== -1 && idx + 1 < parent.children.length) {
      const pOff = getDrawableOffset(store, parent.id);
      for (let i = idx + 1; i < parent.children.length; i++) {
        const sib = store.windows.get(parent.children[i]);
        if (sib && sib.mapped && sib.windowClass !== 2 && sib.width > 0 && sib.height > 0) {
          if (!rects) rects = [];
          rects.push({ x: pOff.x + sib.x, y: pOff.y + sib.y, w: sib.width, h: sib.height });
        }
      }
    }
    cur = parent;
  }
  return rects;
}

export function needsDrawableClip(
  store: IGeometryStore,
  did: XID,
  gc?: X11GC,
  x?: number,
  y?: number,
  w?: number,
  h?: number
): boolean {
  if (gc?.clipRects !== undefined) return true;
  const win = store.windows.get(did);
  if (!win) return false;
  if (!isDrawableViewable(store, did)) return true;
  if (!win.isTopLevel) {
    if (x === undefined || y === undefined || w === undefined || h === undefined) {
      return true;
    }
    if (x < 0 || y < 0 || x + w > win.width || y + h > win.height) {
      return true;
    }
    if (getOccludingSiblings(store, win)) return true;
  }
  if (!gc || gc.subwindowMode === 0) {
    for (const cid of win.children) {
      const c = store.windows.get(cid);
      if (c && c.mapped && c.windowClass !== 2) return true;
    }
  }
  return false;
}

function subtractRectFromClip(
  ctx: CanvasRenderingContext2D,
  wx0: number,
  wy0: number,
  w: number,
  h: number,
  rx0: number,
  ry0: number,
  rx1: number,
  ry1: number
) {
  const cx0 = Math.max(wx0, rx0);
  const cy0 = Math.max(wy0, ry0);
  const cx1 = Math.min(wx0 + w, rx1);
  const cy1 = Math.min(wy0 + h, ry1);
  if (cx1 > cx0 && cy1 > cy0) {
    const sub = new Path2D();
    sub.rect(wx0, wy0, w, h);
    sub.rect(cx0, cy0, cx1 - cx0, cy1 - cy0);
    ctx.clip(sub, 'evenodd');
  }
}

export function withDrawableClip(
  store: IGeometryStore,
  ctx: CanvasRenderingContext2D,
  did: XID,
  gc: X11GC | undefined,
  fn: () => void
): void {
  if (gc?.clipRects !== undefined && gc.clipRects.length === 0) {
    return;
  }
  if (!isDrawableViewable(store, did)) {
    return;
  }
  if (typeof Path2D === 'undefined' || !ctx.save || !ctx.clip || !ctx.restore) {
    fn();
    return;
  }

  const win = store.windows.get(did);
  const hasGcClip = gc?.clipRects !== undefined && gc.clipRects.length > 0;
  const clipChildren = Boolean(win && (!gc || gc.subwindowMode === 0));
  let mappedChildren: X11Window[] | null = null;
  if (win && clipChildren && win.children.length > 0) {
    for (const cid of win.children) {
      const c = store.windows.get(cid);
      if (c && c.mapped && c.windowClass !== 2 && c.width > 0 && c.height > 0) {
        if (!mappedChildren) mappedChildren = [];
        mappedChildren.push(c);
      }
    }
  }
  const occludingSiblings = win && !win.isTopLevel ? getOccludingSiblings(store, win) : null;

  const needsBoundsClip = Boolean(win && !win.isTopLevel);
  if (!hasGcClip && !mappedChildren && !occludingSiblings && !needsBoundsClip) {
    fn();
    return;
  }

  const off = win ? getDrawableOffset(store, did) : { x: 0, y: 0 };
  ctx.save();
  try {
    if (win && (needsBoundsClip || mappedChildren || occludingSiblings)) {
      const bounds = new Path2D();
      bounds.rect(off.x, off.y, win.width, win.height);
      ctx.clip(bounds);
    }

    if (win && mappedChildren) {
      for (const c of mappedChildren) {
        subtractRectFromClip(
          ctx,
          off.x,
          off.y,
          win.width,
          win.height,
          off.x + c.x,
          off.y + c.y,
          off.x + c.x + c.width,
          off.y + c.y + c.height
        );
      }
    }

    if (win && occludingSiblings) {
      for (const s of occludingSiblings) {
        subtractRectFromClip(ctx, off.x, off.y, win.width, win.height, s.x, s.y, s.x + s.w, s.y + s.h);
      }
    }

    if (hasGcClip && gc?.clipRects) {
      const ox = off.x + (gc.clipXOrigin || 0);
      const oy = off.y + (gc.clipYOrigin || 0);
      const rp = new Path2D();
      let anyRect = false;
      for (const r of gc.clipRects) {
        if (r.w > 0 && r.h > 0) {
          rp.rect(ox + r.x, oy + r.y, r.w, r.h);
          anyRect = true;
        }
      }
      if (!anyRect) return;
      ctx.clip(rp);
    }

    fn();
  } finally {
    ctx.restore();
  }
}

export function getDrawableCanvas(store: IGeometryStore, did: XID): HTMLCanvasElement | null {
  const win = store.windows.get(did);
  if (win) return getTopLevelWindow(store, win).canvas;
  const pix = store.pixmaps.get(did);
  return pix ? pix.canvas : null;
}

export function getDrawableCtx(store: IGeometryStore, did: XID): CanvasRenderingContext2D | null {
  const win = store.windows.get(did);
  if (win) return getTopLevelWindow(store, win).ctx;
  const pix = store.pixmaps.get(did);
  return pix ? pix.ctx : null;
}
