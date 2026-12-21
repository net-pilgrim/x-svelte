import type { AtomTable } from './atoms';
import { pixelToHex } from './render';
import type {
  XID,
  X11Window,
  X11GC,
  X11Pixmap,
  X11Colormap,
  X11Property,
  X11Font,
  X11ClientConnection,
  PointerGrab,
  KeyboardGrab,
} from './types';
import {
  exportRenderState,
  importRenderState,
  type IX11ServerContext,
  type SerializedRenderState,
} from './handlers';

export interface ISnapshotHost extends IX11ServerContext {
  pointerGrab: PointerGrab | null;
  keyboardGrab: KeyboardGrab | null;
  lastHoverWindowId: XID | null;
  initRootWindow(): void;
  initDefaultColormap(): void;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 8192) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return btoa(bin);
}

export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function drawDataUrlToCanvas(ctx: CanvasRenderingContext2D, dataUrl: string): Promise<void> {
  return new Promise((resolve) => {
    if (typeof Image === 'undefined') {
      resolve();
      return;
    }
    const img = new Image();
    img.onload = () => {
      ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
      ctx.drawImage(img, 0, 0);
      resolve();
    };
    img.onerror = () => resolve();
    img.src = dataUrl;
  });
}

function createCanvas2D(width: number, height: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  if (typeof document !== 'undefined') {
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, width);
    canvas.height = Math.max(1, height);
    return { canvas, ctx: canvas.getContext('2d')! };
  }
  // Headless/Node fallback so snapshot round-trips work without a DOM
  const canvas = { width: Math.max(1, width), height: Math.max(1, height) } as unknown as HTMLCanvasElement;
  const ctx = { canvas, fillStyle: '', fillRect() {}, clearRect() {}, drawImage() {} } as unknown as CanvasRenderingContext2D;
  return { canvas, ctx };
}

export function exportSnapshotBytes(host: ISnapshotHost): Uint8Array {
  const clients = Array.from(host.clients.values()).map((c) => ({
    id: c.id,
    resourceIdBase: c.resourceIdBase,
    resourceIdMask: c.resourceIdMask,
    sequenceNumber: c.sequenceNumber,
    lastSeq: c.lastSeq,
    handshakeDone: c.handshakeDone,
    byteOrder: c.byteOrder,
    isLE: c.isLE,
    bufferB64: c.buffer.length > 0 ? bytesToBase64(c.buffer) : '',
  }));

  const windows = Array.from(host.windows.values()).map((w) => ({
    id: w.id,
    clientId: w.clientId,
    parentId: w.parentId,
    children: [...w.children],
    x: w.x,
    y: w.y,
    width: w.width,
    height: w.height,
    depth: w.depth,
    borderWidth: w.borderWidth,
    windowClass: w.windowClass,
    backgroundPixel: w.backgroundPixel,
    mapped: w.mapped,
    eventMask: w.eventMask,
    allEventMasks: w.allEventMasks,
    clientEventMasks: Array.from(w.clientEventMasks.entries()),
    xi2EventMasks: w.xi2EventMasks
      ? Array.from(w.xi2EventMasks.entries()).map(([cid, dm]) => [cid, Array.from(dm.entries())])
      : undefined,
    properties: Array.from(w.properties.entries()).map(([atom, prop]) => [
      atom,
      {
        type: prop.type,
        format: prop.format,
        dataB64: prop.data.length > 0 ? bytesToBase64(prop.data) : '',
      },
    ]),
    title: w.title,
    isTopLevel: w.isTopLevel,
    overrideRedirect: w.overrideRedirect,
    shaped: w.shaped,
    shapeMask: w.shapeMask,
    shapeMaskUrl:
      w.shapeMaskCanvas && typeof w.shapeMaskCanvas.toDataURL === 'function'
        ? w.shapeMaskCanvas.toDataURL('image/png')
        : undefined,
    minimized: w.minimized,
    maximized: w.maximized,
    prevBounds: w.prevBounds,
    supportsWmDelete: w.supportsWmDelete,
    supportsWmTakeFocus: w.supportsWmTakeFocus,
    transientFor: w.transientFor,
    zIndex: w.zIndex,
    // shortcut: omit window canvas PNGs so checkpoints stay process/protocol-only and windows repaint live via Expose on reconnect; draw-once apps ignoring Expose stay blank until interacted with
  }));

  const pixmaps = Array.from(host.pixmaps.values()).map((p) => ({
    id: p.id,
    width: p.width,
    height: p.height,
    depth: p.depth,
    dataUrl: p.canvas && typeof p.canvas.toDataURL === 'function' ? p.canvas.toDataURL('image/png') : undefined,
  }));

  const colormaps = Array.from(host.colormaps.values()).map((cm) => ({
    id: cm.id,
    entries: Array.from(cm.entries.entries()),
  }));

  const snapshot = {
    v: 1,
    atoms: host.atoms.exportState(),
    render: exportRenderState(host),
    clients,
    windows,
    pixmaps,
    graphicsContexts: Array.from(host.graphicsContexts.entries()),
    colormaps,
    fonts: Array.from(host.fonts.entries()),
    selections: Array.from(host.selections.entries()),
    randrEventMasks: Array.from(host.randrEventMasks.entries()),
    xiRawMotionClients: Array.from(host.xiRawMotionClients.values()),
    activeWindowId: host.activeWindowId,
    inputFocusWindowId: host.inputFocusWindowId,
    nextZIndex: host.nextZIndex,
    clipboardText: host.clipboardText,
    hostClipboardText: host.hostClipboardText,
  };

  return new TextEncoder().encode(JSON.stringify(snapshot));
}

export async function importSnapshotBytes(host: ISnapshotHost, bytes: Uint8Array): Promise<void> {
  host.pointerGrab = null;
  host.keyboardGrab = null;
  host.lastHoverWindowId = null;

  if (bytes.length === 0) {
    host.windows.clear();
    host.pixmaps.clear();
    host.graphicsContexts.clear();
    host.colormaps.clear();
    host.fonts.clear();
    host.clients.clear();
    host.selections.clear();
    host.randrEventMasks.clear();
    host.xiRawMotionClients.clear();
    importRenderState(host, null);
    host.initRootWindow();
    host.initDefaultColormap();
    return;
  }

  const snap = JSON.parse(new TextDecoder().decode(bytes)) as {
    v: number;
    atoms?: ReturnType<AtomTable['exportState']>;
    render?: SerializedRenderState;
    clients?: Array<any>;
    windows?: Array<any>;
    pixmaps?: Array<any>;
    graphicsContexts?: Array<[number, X11GC]>;
    colormaps?: Array<{ id: number; entries: Array<[number, { red: number; green: number; blue: number }]> }>;
    fonts?: Array<[number, X11Font]>;
    selections?: Array<[number, { owner: number; time: number }]>;
    randrEventMasks?: Array<[number, number]>;
    xiRawMotionClients?: number[];
    activeWindowId?: XID | null;
    inputFocusWindowId?: XID | null;
    nextZIndex?: number;
    clipboardText?: string;
    hostClipboardText?: string;
  };

  if (snap.atoms) {
    host.atoms.importState(snap.atoms);
  }
  importRenderState(host, snap.render || null);

  host.clients.clear();
  for (const c of snap.clients || []) {
    host.clients.set(c.id, {
      id: c.id,
      resourceIdBase: c.resourceIdBase,
      resourceIdMask: c.resourceIdMask,
      sequenceNumber: c.sequenceNumber,
      lastSeq: c.lastSeq,
      handshakeDone: c.handshakeDone,
      byteOrder: c.byteOrder,
      isLE: c.isLE,
      buffer: c.bufferB64 ? base64ToBytes(c.bufferB64) : new Uint8Array(0),
    } as X11ClientConnection);
  }

  host.graphicsContexts.clear();
  for (const [id, gc] of snap.graphicsContexts || []) {
    host.graphicsContexts.set(id, gc);
  }

  host.colormaps.clear();
  for (const cm of snap.colormaps || []) {
    host.colormaps.set(cm.id, { id: cm.id, entries: new Map(cm.entries) } as X11Colormap);
  }
  if (!host.colormaps.has(host.defaultColormapId)) {
    host.initDefaultColormap();
  }

  host.fonts.clear();
  for (const [id, font] of snap.fonts || []) {
    host.fonts.set(id, font);
  }

  host.selections.clear();
  for (const [atom, sel] of snap.selections || []) {
    host.selections.set(atom, sel);
  }

  host.randrEventMasks.clear();
  for (const [cid, mask] of snap.randrEventMasks || []) {
    host.randrEventMasks.set(cid, mask);
  }

  host.xiRawMotionClients.clear();
  for (const cid of snap.xiRawMotionClients || []) {
    host.xiRawMotionClients.add(cid);
  }

  const imageLoads: Promise<void>[] = [];

  host.pixmaps.clear();
  for (const p of snap.pixmaps || []) {
    const { canvas, ctx } = createCanvas2D(p.width, p.height);
    if (p.depth === 1) (ctx as any).__x11Depth = 1;
    host.pixmaps.set(p.id, { id: p.id, width: p.width, height: p.height, depth: p.depth, canvas, ctx } as X11Pixmap);
    if (p.dataUrl) {
      imageLoads.push(drawDataUrlToCanvas(ctx, p.dataUrl));
    }
  }

  const restoredWindows = new Map<XID, X11Window>();
  for (const w of snap.windows || []) {
    const { canvas, ctx } = createCanvas2D(w.width, w.height);
    let shapeMaskCanvas: HTMLCanvasElement | undefined;
    if (w.shapeMaskUrl) {
      const shape = createCanvas2D(w.width, w.height);
      shapeMaskCanvas = shape.canvas;
      imageLoads.push(drawDataUrlToCanvas(shape.ctx, w.shapeMaskUrl));
    }
    const props = new Map<number, X11Property>();
    for (const [atom, prop] of w.properties || []) {
      props.set(atom, {
        type: prop.type,
        format: prop.format,
        data: prop.dataB64 ? base64ToBytes(prop.dataB64) : new Uint8Array(0),
      });
    }
    restoredWindows.set(w.id, {
      id: w.id,
      clientId: w.clientId,
      parentId: w.parentId,
      children: w.children || [],
      x: w.x,
      y: w.y,
      width: w.width,
      height: w.height,
      depth: w.depth,
      borderWidth: w.borderWidth,
      windowClass: w.windowClass,
      backgroundPixel: w.backgroundPixel,
      mapped: w.mapped,
      eventMask: w.eventMask,
      allEventMasks: w.allEventMasks,
      clientEventMasks: new Map(w.clientEventMasks || []),
      xi2EventMasks: w.xi2EventMasks
        ? new Map(w.xi2EventMasks.map(([cid, dm]: [number, Array<[number, number]>]) => [cid, new Map(dm)]))
        : undefined,
      properties: props,
      title: w.title,
      canvas,
      ctx,
      isTopLevel: w.isTopLevel,
      overrideRedirect: w.overrideRedirect,
      shaped: w.shaped,
      shapeMask: w.shapeMask,
      shapeMaskCanvas,
      minimized: w.minimized,
      maximized: w.maximized,
      prevBounds: w.prevBounds,
      supportsWmDelete: w.supportsWmDelete,
      supportsWmTakeFocus: w.supportsWmTakeFocus,
      transientFor: w.transientFor,
      zIndex: w.zIndex,
    });
    if (w.canvasUrl) {
      imageLoads.push(drawDataUrlToCanvas(ctx, w.canvasUrl));
    } else if (w.backgroundPixel !== undefined && !w.shaped && !w.overrideRedirect) {
      ctx.fillStyle = pixelToHex(w.backgroundPixel);
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
  }

  host.windows = restoredWindows;
  if (!host.windows.has(host.rootWindowId)) {
    host.initRootWindow();
  }

  host.activeWindowId = snap.activeWindowId ?? null;
  host.inputFocusWindowId = snap.inputFocusWindowId ?? null;
  host.nextZIndex = snap.nextZIndex ?? 10;
  host.clipboardText = snap.clipboardText ?? '';
  host.hostClipboardText = snap.hostClipboardText ?? '';

  if (imageLoads.length > 0) {
    await Promise.all(imageLoads);
  }
}
