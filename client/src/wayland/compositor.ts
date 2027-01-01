// Browser-side Wayland compositor (wl_shm + xdg-shell + subsurfaces + decorations + HiDPI + clipboard).
// Registers mapped Wayland windows into X11Server.windows (IDs >= WL_WIN_ID_BASE) so Window.svelte,
// Desktop.svelte, and RemoteGLClient (/ws/gl) handle X11 and Wayland windows uniformly.

import { decompress as zstdDecompress } from 'fzstd';
import type { X11Window, XID } from '../x11/types';
import { domEventToKeycode, getKeyboardLayout } from '../x11/keysyms';
import { buildXkbKeymap, domModsToXkbMask } from './keymap';
import {
  WL_MSG,
  WL_ZSTD_ENVELOPE,
  WL_CODEC,
  WL_WIN_ID_BASE,
  WL_SERVER_OBJ_BASE,
  WL_GLOBALS,
  WL_SHM_FORMAT,
  WL_SEAT_CAP,
  LINUX_BTN,
  XDG_TOPLEVEL_STATE,
  ZXDG_DECORATION_MODE,
  WlReader,
  WlWriter,
  deriveWaylandWsUrl,
} from './protocol';

export { deriveWaylandWsUrl, WL_WIN_ID_BASE, WL_MSG };

const WS_SESSION_PROTOCOL_PREFIX = 'x-svelte-sid.';
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export interface IWaylandWindowHost {
  readonly rootWindowId: number;
  windows: Map<XID, X11Window>;
  activeWindowId: XID | null;
  nextZIndex: number;
  screenWidth: number;
  screenHeight: number;
  dpr: number;
  keyboardLayout: string;
  notifyGeomChange(): void;
  focusWindow(windowId: XID): void;
  onAppCopiedText(text: string): void;
  addLog(msg: string, type?: 'info' | 'warn' | 'error' | 'x11'): void;
  recordTraffic?(rxBytes: number, txBytes: number): void;
}

export type WaylandFrameSender = (frame: Uint8Array<ArrayBuffer>) => void;

interface WlSubsurface {
  objId: number;
  surfaceId: number;
  parentId: number;
  x: number;
  y: number;
}

interface WlSurface {
  id: number;
  clientId: number;
  winId: number;
  canvas: HTMLCanvasElement | null;
  ctx: CanvasRenderingContext2D | null;
  bufWidth: number;
  bufHeight: number;
  logicalWidth: number;
  logicalHeight: number;
  bufferScale: number;
  pendingScale: number;
  pendingFrameCallbacks: number[];
  xdgSurfaceId: number;
  subsurfaces: WlSubsurface[];
  parentSurfaceId: number;
  hasBuffer: boolean;
  mapped: boolean;
  // Staged SHM updates waiting for commit (or applied on commit)
  dirty: boolean;
}

interface WlXdgSurface {
  objId: number;
  surfaceId: number;
  role: 'none' | 'toplevel' | 'popup';
  roleObjId: number;
  geomX: number;
  geomY: number;
  geomW: number;
  geomH: number;
  configured: boolean;
  ackedConfigure: boolean;
}

interface WlXdgToplevel {
  objId: number;
  xdgSurfaceId: number;
  surfaceId: number;
  title: string;
  appId: string;
  maximized: boolean;
  fullscreen: boolean;
  decorationObjId: number;
  serverDecorated: boolean;
}

interface WlPositioner {
  objId: number;
  w: number;
  h: number;
  anchorX: number;
  anchorY: number;
  anchorW: number;
  anchorH: number;
  offsetX: number;
  offsetY: number;
}

interface WlXdgPopup {
  objId: number;
  xdgSurfaceId: number;
  surfaceId: number;
  parentXdgSurfaceId: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

interface WlDataSource {
  objId: number;
  mimes: string[];
}

interface WlClient {
  id: number;
  pid: number;
  objects: Map<number, string>;
  objVersions: Map<number, number>;
  surfaces: Map<number, WlSurface>;
  subsurfaces: Map<number, WlSubsurface>;
  xdgSurfaces: Map<number, WlXdgSurface>;
  toplevels: Map<number, WlXdgToplevel>;
  popups: Map<number, WlXdgPopup>;
  positioners: Map<number, WlPositioner>;
  decorations: Map<number, number>; // decorationObjId -> toplevelObjId
  fractionalScales: Map<number, number>; // fracObjId -> surfaceId
  outputs: Set<number>;
  pointers: Set<number>;
  keyboards: Set<number>;
  dataDevices: Set<number>;
  dataSources: Map<number, WlDataSource>;
  nextServerObjId: number;
  lastKeyMods: number;
}

function nowU32(): number {
  return (typeof performance !== 'undefined' ? performance.now() : Date.now()) >>> 0;
}

function createSurfaceCanvas(w: number, h: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, w);
  canvas.height = Math.max(1, h);
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  return { canvas, ctx };
}

export class WaylandCompositor {
  private clients = new Map<number, WlClient>();
  private winToSurface = new Map<number, { clientId: number; surfaceId: number }>();
  private nextWinId = WL_WIN_ID_BASE + 1;
  private serial = 1;
  private hoveredWinId: number | null = null;
  private focusedWinId: number | null = null;
  private pressedEvdevKeys = new Set<number>();
  private activePopups: Array<{ clientId: number; popupObjId: number; winId: number }> = [];
  private unackedPixelBytes = 0;
  private ackTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingCallbacks: Array<{ clientId: number; cbId: number }> = [];
  private rafHandle: number | null = null;
  private cbTimer: ReturnType<typeof setTimeout> | null = null;
  private lastCbFlushAt = 0;
  private hostClipboardText = '';
  private cascadeOffset = 0;

  constructor(
    private readonly host: IWaylandWindowHost,
    private readonly sendFrame: WaylandFrameSender,
  ) {}

  private nextSerial(): number {
    this.serial = (this.serial + 1) >>> 0;
    if (this.serial === 0) this.serial = 1;
    return this.serial;
  }

  private sendWire(clientId: number, payload: Uint8Array) {
    if (payload.byteLength === 0) return;
    const pkt = new Uint8Array(5 + payload.byteLength);
    pkt[0] = WL_MSG.DATA;
    new DataView(pkt.buffer).setUint32(1, clientId, false);
    pkt.set(payload, 5);
    this.sendFrame(pkt);
  }

  public sendKeymapUpdate(layoutId = getKeyboardLayout()) {
    const keymapBytes = textEncoder.encode(buildXkbKeymap(layoutId));
    const pkt = new Uint8Array(1 + keymapBytes.byteLength);
    pkt[0] = WL_MSG.KEYMAP;
    pkt.set(keymapBytes, 1);
    this.sendFrame(pkt);

    for (const c of this.clients.values()) {
      for (const kbdId of c.keyboards) {
        this.requestBridgeSendKeymap(c.id, kbdId);
      }
    }
  }

  private requestBridgeSendKeymap(clientId: number, kbdObjId: number) {
    const pkt = new Uint8Array(9);
    const dv = new DataView(pkt.buffer);
    pkt[0] = WL_MSG.SEND_KEYMAP;
    dv.setUint32(1, clientId, false);
    dv.setUint32(5, kbdObjId, false);
    this.sendFrame(pkt);
  }

  private schedulePixelAck(bytes: number) {
    this.unackedPixelBytes += bytes;
    if (this.unackedPixelBytes >= 256 * 1024) {
      this.flushPixelAck();
      return;
    }
    if (this.ackTimer === null && typeof setTimeout === 'function') {
      this.ackTimer = setTimeout(() => {
        this.ackTimer = null;
        this.flushPixelAck();
      }, 16);
    }
  }

  private flushPixelAck() {
    if (this.ackTimer !== null) {
      clearTimeout(this.ackTimer);
      this.ackTimer = null;
    }
    if (this.unackedPixelBytes <= 0) return;
    const acked = BigInt(this.unackedPixelBytes);
    this.unackedPixelBytes = 0;
    const pkt = new Uint8Array(9);
    pkt[0] = WL_MSG.ACK;
    new DataView(pkt.buffer).setBigUint64(1, acked, false);
    this.sendFrame(pkt);
  }

  private queueFrameCallback(clientId: number, cbId: number) {
    this.pendingCallbacks.push({ clientId, cbId });
    if (typeof requestAnimationFrame !== 'function') {
      this.flushFrameCallbacks();
      return;
    }
    if (this.rafHandle !== null || this.cbTimer !== null) return;
    // Cap wl_callback delivery to ~60Hz (16ms) so 120/144/240Hz displays don't over-drive container apps
    const now = performance.now();
    const wait = Math.max(0, 16 - (now - this.lastCbFlushAt));
    const scheduleRaf = () => {
      this.rafHandle = requestAnimationFrame(() => {
        this.rafHandle = null;
        this.lastCbFlushAt = performance.now();
        this.flushFrameCallbacks();
      });
    };
    if (wait > 2) {
      this.cbTimer = setTimeout(() => {
        this.cbTimer = null;
        scheduleRaf();
      }, wait);
    } else {
      scheduleRaf();
    }
  }

  private flushFrameCallbacks() {
    if (this.pendingCallbacks.length === 0) return;
    const batch = this.pendingCallbacks;
    this.pendingCallbacks = [];
    const now = nowU32();
    const byClient = new Map<number, WlWriter>();
    for (const { clientId, cbId } of batch) {
      const c = this.clients.get(clientId);
      if (!c) continue;
      let w = byClient.get(clientId);
      if (!w) {
        w = new WlWriter();
        byClient.set(clientId, w);
      }
      w.message(cbId, 0, (b) => b.u32(now)); // wl_callback.done
      w.message(1, 1, (b) => b.u32(cbId)); // wl_display.delete_id
      c.objects.delete(cbId);
    }
    for (const [cid, w] of byClient) {
      this.sendWire(cid, w.toUint8Array());
    }
  }

  public isWaylandWindow(winId: number | null | undefined): boolean {
    return typeof winId === 'number' && winId >= WL_WIN_ID_BASE && this.winToSurface.has(winId);
  }

  // Used by RemoteGLClient (/ws/gl) to attach WebGL2 canvases to Wayland windows by (pid, wlSurfaceId).
  public resolveSurfaceWindow(pid: number, wlSurfaceId: number): X11Window | undefined {
    let fallback: X11Window | undefined;
    for (const c of this.clients.values()) {
      const surf = c.surfaces.get(wlSurfaceId);
      if (!surf || !surf.winId) continue;
      const win = this.host.windows.get(surf.winId);
      if (!win) continue;
      if (pid !== 0 && c.pid === pid) return win;
      fallback = win;
    }
    return fallback;
  }

  public handleBridgeFrame(raw: Uint8Array) {
    let frame = raw;
    if (frame.byteLength > 1 && frame[0] === WL_ZSTD_ENVELOPE) {
      try {
        frame = zstdDecompress(frame.subarray(1));
      } catch {
        return;
      }
    }
    if (frame.byteLength < 5) return;
    const dv = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
    const op = frame[0];

    switch (op) {
      case WL_MSG.CONNECT: {
        const cid = dv.getUint32(1, false);
        const pid = frame.byteLength >= 9 ? dv.getUint32(5, false) : 0;
        this.onClientConnect(cid, pid);
        break;
      }
      case WL_MSG.DISCONNECT: {
        const cid = dv.getUint32(1, false);
        this.onClientDisconnect(cid);
        break;
      }
      case WL_MSG.DATA: {
        const cid = dv.getUint32(1, false);
        this.onClientWire(cid, frame.subarray(5));
        break;
      }
      case WL_MSG.SHM_BLIT: {
        if (frame.byteLength < 23) return;
        const cid = dv.getUint32(1, false);
        const surfId = dv.getUint32(5, false);
        const bufW = dv.getUint16(9, false);
        const bufH = dv.getUint16(11, false);
        const dstX = dv.getUint16(13, false);
        const dstY = dv.getUint16(15, false);
        const rw = dv.getUint16(17, false);
        const rh = dv.getUint16(19, false);
        const scale = Math.max(1, frame[21]);
        const codec = frame[22];
        const payload = frame.subarray(23);
        void this.onShmBlit(cid, surfId, bufW, bufH, dstX, dstY, rw, rh, scale, codec, payload);
        this.schedulePixelAck(frame.byteLength);
        break;
      }
      case WL_MSG.SCROLL_COPY: {
        if (frame.byteLength < 20) return;
        const cid = dv.getUint32(1, false);
        const surfId = dv.getUint32(5, false);
        const bufW = dv.getUint16(9, false);
        const bufH = dv.getUint16(11, false);
        const srcY = dv.getUint16(13, false);
        const dstY = dv.getUint16(15, false);
        const copyH = dv.getUint16(17, false);
        const scale = Math.max(1, frame[19]);
        this.onScrollCopy(cid, surfId, bufW, bufH, srcY, dstY, copyH, scale);
        this.schedulePixelAck(frame.byteLength);
        break;
      }
      case WL_MSG.CLIPBOARD_DATA: {
        const text = textDecoder.decode(frame.subarray(5));
        if (text) {
          this.hostClipboardText = text;
          this.host.onAppCopiedText(text);
        }
        break;
      }
    }
  }

  private onClientConnect(clientId: number, pid: number) {
    this.onClientDisconnect(clientId);
    const client: WlClient = {
      id: clientId,
      pid,
      objects: new Map([[1, 'wl_display']]),
      objVersions: new Map([[1, 1]]),
      surfaces: new Map(),
      subsurfaces: new Map(),
      xdgSurfaces: new Map(),
      toplevels: new Map(),
      popups: new Map(),
      positioners: new Map(),
      decorations: new Map(),
      fractionalScales: new Map(),
      outputs: new Set(),
      pointers: new Set(),
      keyboards: new Set(),
      dataDevices: new Set(),
      dataSources: new Map(),
      nextServerObjId: WL_SERVER_OBJ_BASE,
      lastKeyMods: 0,
    };
    this.clients.set(clientId, client);
    this.host.addLog(`Wayland client #${clientId} connected (pid=${pid})`, 'info');
  }

  private onClientDisconnect(clientId: number) {
    const c = this.clients.get(clientId);
    if (!c) return;
    let removedAny = false;
    for (const surf of c.surfaces.values()) {
      if (surf.winId) {
        if (this.hoveredWinId === surf.winId) this.hoveredWinId = null;
        if (this.focusedWinId === surf.winId) this.focusedWinId = null;
        if (this.host.activeWindowId === surf.winId) this.host.activeWindowId = null;
        this.winToSurface.delete(surf.winId);
        if (this.host.windows.delete(surf.winId)) removedAny = true;
      }
    }
    this.activePopups = this.activePopups.filter((p) => p.clientId !== clientId);
    this.clients.delete(clientId);
    if (removedAny) {
      this.host.windows = new Map(this.host.windows);
      this.host.notifyGeomChange();
    }
  }

  private ensureSurfaceCanvas(surf: WlSurface, bufW: number, bufH: number, scale: number) {
    const safeW = Math.max(1, bufW);
    const safeH = Math.max(1, bufH);
    const safeScale = Math.max(1, scale);
    surf.bufWidth = safeW;
    surf.bufHeight = safeH;
    surf.bufferScale = safeScale;
    surf.logicalWidth = Math.max(1, Math.round(safeW / safeScale));
    surf.logicalHeight = Math.max(1, Math.round(safeH / safeScale));

    if (!surf.canvas) {
      const created = createSurfaceCanvas(safeW, safeH);
      if (created) {
        surf.canvas = created.canvas;
        surf.ctx = created.ctx;
      }
    } else if (surf.canvas.width !== safeW || surf.canvas.height !== safeH) {
      surf.canvas.width = safeW;
      surf.canvas.height = safeH;
    }

    if (surf.winId) {
      const win = this.host.windows.get(surf.winId);
      if (win) {
        let changed = false;
        // Don't let fixed-size clients (e.g. weston-simple-shm) snap a maximized window back down
        if (!win.maximized && (win.width !== surf.logicalWidth || win.height !== surf.logicalHeight)) {
          win.width = surf.logicalWidth;
          win.height = surf.logicalHeight;
          changed = true;
        }
        if (surf.canvas && win.canvas !== surf.canvas) {
          win.canvas = surf.canvas;
          win.ctx = surf.ctx!;
          changed = true;
        }
        if (changed) this.host.notifyGeomChange();
      }
    }
  }

  private onScrollCopy(
    clientId: number,
    surfId: number,
    bufW: number,
    bufH: number,
    srcY: number,
    dstY: number,
    copyH: number,
    scale: number,
  ) {
    const c = this.clients.get(clientId);
    const surf = c?.surfaces.get(surfId);
    if (!surf) return;
    this.ensureSurfaceCanvas(surf, bufW, bufH, scale);
    surf.hasBuffer = true;
    surf.dirty = true;
    if (!surf.canvas || !surf.ctx || copyH <= 0) return;
    surf.ctx.drawImage(surf.canvas, 0, srcY, bufW, copyH, 0, dstY, bufW, copyH);
  }

  private async onShmBlit(
    clientId: number,
    surfId: number,
    bufW: number,
    bufH: number,
    dstX: number,
    dstY: number,
    rw: number,
    rh: number,
    scale: number,
    codec: number,
    payload: Uint8Array,
  ) {
    const c = this.clients.get(clientId);
    const surf = c?.surfaces.get(surfId);
    if (!surf || rw <= 0 || rh <= 0) return;
    this.ensureSurfaceCanvas(surf, bufW, bufH, scale);
    surf.hasBuffer = true;
    surf.dirty = true;
    if (!surf.ctx) return;

    if (codec === WL_CODEC.JPEG && typeof createImageBitmap === 'function') {
      try {
        const blob = new Blob([new Uint8Array(payload)], { type: 'image/jpeg' });
        const bmp = await createImageBitmap(blob);
        surf.ctx.drawImage(bmp, dstX, dstY, rw, rh);
        bmp.close();
      } catch {}
      return;
    }

    if (codec === WL_CODEC.RGBA && payload.byteLength >= rw * rh * 4 && typeof ImageData !== 'undefined') {
      const clamped = new Uint8ClampedArray(rw * rh * 4);
      clamped.set(payload.subarray(0, rw * rh * 4));
      surf.ctx.putImageData(new ImageData(clamped, rw, rh), dstX, dstY);
    }
  }

  private pendingFocusWinId: number | null = null;

  private onClientWire(clientId: number, chunk: Uint8Array) {
    const c = this.clients.get(clientId);
    if (!c) return;
    const dv = new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    let off = 0;
    const reply = new WlWriter();
    this.pendingFocusWinId = null;

    while (off + 8 <= chunk.byteLength) {
      const objId = dv.getUint32(off, true);
      const word = dv.getUint32(off + 4, true);
      const opcode = word & 0xffff;
      const size = word >>> 16;
      if (size < 8 || off + size > chunk.byteLength) break;
      const r = new WlReader(chunk, off + 8, size - 8);
      this.dispatchRequest(c, objId, opcode, r, reply);
      off += size;
    }

    const out = reply.toUint8Array();
    if (out.byteLength > 0) this.sendWire(clientId, out);

    // Defer keyboard enter/focus until after configure replies in this batch are sent
    const toFocus = this.pendingFocusWinId;
    this.pendingFocusWinId = null;
    if (toFocus !== null && this.host.windows.has(toFocus)) {
      this.host.focusWindow(toFocus);
    }
  }

  private dispatchRequest(c: WlClient, objId: number, opcode: number, r: WlReader, reply: WlWriter) {
    const iface = c.objects.get(objId);
    if (!iface) return;

    switch (iface) {
      case 'wl_display':
        if (opcode === 0) {
          // sync(callback)
          const cbId = r.u32();
          reply.message(cbId, 0, (b) => b.u32(this.nextSerial()));
          reply.message(1, 1, (b) => b.u32(cbId));
        } else if (opcode === 1) {
          // get_registry(registry)
          const regId = r.u32();
          c.objects.set(regId, 'wl_registry');
          for (const g of WL_GLOBALS) {
            reply.message(regId, 0, (b) => b.u32(g.name).str(g.iface).u32(g.version));
          }
        }
        return;

      case 'wl_registry':
        if (opcode === 0) {
          // bind(name, iface, version, new_id)
          r.u32(); // name
          const bindIface = r.str();
          const version = r.u32();
          const newId = r.u32();
          c.objects.set(newId, bindIface);
          c.objVersions.set(newId, version);

          if (bindIface === 'wl_shm') {
            reply.message(newId, 0, (b) => b.u32(WL_SHM_FORMAT.ARGB8888));
            reply.message(newId, 0, (b) => b.u32(WL_SHM_FORMAT.XRGB8888));
          } else if (bindIface === 'wl_seat') {
            reply.message(newId, 0, (b) => b.u32(WL_SEAT_CAP.POINTER | WL_SEAT_CAP.KEYBOARD));
            if (version >= 2) {
              reply.message(newId, 1, (b) => b.str('seat0'));
            }
          } else if (bindIface === 'wl_output') {
            c.outputs.add(newId);
            this.writeOutputInfo(reply, newId, version);
          }
        }
        return;

      case 'wl_compositor':
        if (opcode === 0) {
          // create_surface(id)
          const surfId = r.u32();
          c.objects.set(surfId, 'wl_surface');
          c.surfaces.set(surfId, {
            id: surfId,
            clientId: c.id,
            winId: 0,
            canvas: null,
            ctx: null,
            bufWidth: 0,
            bufHeight: 0,
            logicalWidth: 0,
            logicalHeight: 0,
            bufferScale: 1,
            pendingScale: 1,
            pendingFrameCallbacks: [],
            xdgSurfaceId: 0,
            subsurfaces: [],
            parentSurfaceId: 0,
            hasBuffer: false,
            mapped: false,
            dirty: false,
          });
        } else if (opcode === 1) {
          c.objects.set(r.u32(), 'wl_region');
        }
        return;

      case 'wl_region':
        if (opcode === 0) c.objects.delete(objId);
        return;

      case 'wl_shm':
        if (opcode === 0) c.objects.set(r.u32(), 'wl_shm_pool');
        return;

      case 'wl_shm_pool':
        if (opcode === 0) c.objects.set(r.u32(), 'wl_buffer');
        else if (opcode === 1) c.objects.delete(objId);
        return;

      case 'wl_buffer':
        if (opcode === 0) c.objects.delete(objId);
        return;

      case 'wl_surface': {
        const surf = c.surfaces.get(objId);
        if (!surf) return;
        switch (opcode) {
          case 0: // destroy
            this.unmapSurface(c, surf);
            c.surfaces.delete(objId);
            c.objects.delete(objId);
            return;
          case 1: {
            // attach(buffer, x, y)
            const bufId = r.u32();
            if (bufId === 0) {
              surf.hasBuffer = false;
              this.unmapSurface(c, surf);
            }
            return;
          }
          case 3: {
            // frame(callback)
            const cbId = r.u32();
            c.objects.set(cbId, 'wl_callback');
            surf.pendingFrameCallbacks.push(cbId);
            return;
          }
          case 6: // commit
            this.commitSurface(c, surf, reply);
            return;
          case 8: {
            // set_buffer_scale(scale)
            const sc = r.i32();
            if (sc >= 1 && sc <= 8) surf.pendingScale = sc;
            return;
          }
        }
        return;
      }

      case 'wl_subcompositor':
        if (opcode === 0) {
          c.objects.delete(objId);
        } else if (opcode === 1) {
          const subId = r.u32();
          const surfId = r.u32();
          const parentId = r.u32();
          c.objects.set(subId, 'wl_subsurface');
          const sub: WlSubsurface = { objId: subId, surfaceId: surfId, parentId, x: 0, y: 0 };
          c.subsurfaces.set(subId, sub);
          const child = c.surfaces.get(surfId);
          const parent = c.surfaces.get(parentId);
          if (child) child.parentSurfaceId = parentId;
          if (parent) parent.subsurfaces.push(sub);
        }
        return;

      case 'wl_subsurface': {
        const sub = c.subsurfaces.get(objId);
        if (!sub) return;
        if (opcode === 0) {
          const parent = c.surfaces.get(sub.parentId);
          if (parent) parent.subsurfaces = parent.subsurfaces.filter((s) => s.objId !== objId);
          c.subsurfaces.delete(objId);
          c.objects.delete(objId);
        } else if (opcode === 1) {
          sub.x = r.i32();
          sub.y = r.i32();
        }
        return;
      }

      case 'wl_output':
        if (opcode === 0) {
          c.outputs.delete(objId);
          c.objects.delete(objId);
        }
        return;

      case 'wl_seat': {
        const seatVer = c.objVersions.get(objId) ?? 1;
        if (opcode === 0) {
          const ptrId = r.u32();
          c.objects.set(ptrId, 'wl_pointer');
          c.objVersions.set(ptrId, seatVer);
          c.pointers.add(ptrId);
        } else if (opcode === 1) {
          const kbdId = r.u32();
          c.objects.set(kbdId, 'wl_keyboard');
          c.objVersions.set(kbdId, seatVer);
          c.keyboards.add(kbdId);
          this.requestBridgeSendKeymap(c.id, kbdId);
          if (seatVer >= 4) {
            reply.message(kbdId, 5, (b) => b.i32(25).i32(400)); // repeat_info(25Hz, 400ms)
          }
        } else if (opcode === 2) {
          c.objects.set(r.u32(), 'wl_touch');
        } else if (opcode === 3) {
          c.objects.delete(objId);
        }
        return;
      }

      case 'wl_pointer':
        if (opcode === 1) {
          c.pointers.delete(objId);
          c.objects.delete(objId);
        }
        return;

      case 'wl_keyboard':
        if (opcode === 0) {
          c.keyboards.delete(objId);
          c.objects.delete(objId);
        }
        return;

      case 'wl_data_device_manager':
        if (opcode === 0) {
          const srcId = r.u32();
          c.objects.set(srcId, 'wl_data_source');
          c.dataSources.set(srcId, { objId: srcId, mimes: [] });
        } else if (opcode === 1) {
          const devId = r.u32();
          c.objects.set(devId, 'wl_data_device');
          c.dataDevices.add(devId);
          if (this.hostClipboardText) {
            this.advertiseHostClipboardToDevice(c, devId, reply);
          }
        }
        return;

      case 'wl_data_source': {
        const src = c.dataSources.get(objId);
        if (!src) return;
        if (opcode === 0) {
          src.mimes.push(r.str());
        } else if (opcode === 1) {
          c.dataSources.delete(objId);
          c.objects.delete(objId);
        }
        return;
      }

      case 'wl_data_device':
        if (opcode === 1) {
          // set_selection(source, serial)
          const srcId = r.u32();
          const src = c.dataSources.get(srcId);
          if (src) {
            const mime =
              src.mimes.find((m) => m === 'text/plain;charset=utf-8') ||
              src.mimes.find((m) => m === 'UTF8_STRING') ||
              src.mimes.find((m) => m === 'text/plain');
            if (mime) {
              const mb = textEncoder.encode(mime);
              const pkt = new Uint8Array(11 + mb.byteLength);
              const dv = new DataView(pkt.buffer);
              pkt[0] = WL_MSG.CLIPBOARD_READ;
              dv.setUint32(1, c.id, false);
              dv.setUint32(5, srcId, false);
              dv.setUint16(9, mb.byteLength, false);
              pkt.set(mb, 11);
              this.sendFrame(pkt);
            }
          }
        } else if (opcode === 2) {
          c.dataDevices.delete(objId);
          c.objects.delete(objId);
        }
        return;

      case 'wl_data_offer':
        if (opcode === 2) c.objects.delete(objId);
        return;

      case 'xdg_wm_base':
        if (opcode === 0) {
          c.objects.delete(objId);
        } else if (opcode === 1) {
          const posId = r.u32();
          c.objects.set(posId, 'xdg_positioner');
          c.positioners.set(posId, { objId: posId, w: 200, h: 150, anchorX: 0, anchorY: 0, anchorW: 1, anchorH: 1, offsetX: 0, offsetY: 0 });
        } else if (opcode === 2) {
          const xdgId = r.u32();
          const surfId = r.u32();
          c.objects.set(xdgId, 'xdg_surface');
          c.xdgSurfaces.set(xdgId, {
            objId: xdgId,
            surfaceId: surfId,
            role: 'none',
            roleObjId: 0,
            geomX: 0,
            geomY: 0,
            geomW: 0,
            geomH: 0,
            configured: false,
            ackedConfigure: false,
          });
          const surf = c.surfaces.get(surfId);
          if (surf) surf.xdgSurfaceId = xdgId;
        }
        return;

      case 'xdg_positioner': {
        const p = c.positioners.get(objId);
        if (!p) return;
        switch (opcode) {
          case 0: c.positioners.delete(objId); c.objects.delete(objId); return;
          case 1: p.w = r.i32(); p.h = r.i32(); return;
          case 2: p.anchorX = r.i32(); p.anchorY = r.i32(); p.anchorW = r.i32(); p.anchorH = r.i32(); return;
          case 6: p.offsetX = r.i32(); p.offsetY = r.i32(); return;
        }
        return;
      }

      case 'xdg_surface': {
        const xs = c.xdgSurfaces.get(objId);
        if (!xs) return;
        if (opcode === 0) {
          const surf = c.surfaces.get(xs.surfaceId);
          if (surf) this.unmapSurface(c, surf);
          c.xdgSurfaces.delete(objId);
          c.objects.delete(objId);
        } else if (opcode === 1) {
          // get_toplevel(id)
          const topId = r.u32();
          c.objects.set(topId, 'xdg_toplevel');
          xs.role = 'toplevel';
          xs.roleObjId = topId;
          const top: WlXdgToplevel = {
            objId: topId,
            xdgSurfaceId: objId,
            surfaceId: xs.surfaceId,
            title: 'Wayland App',
            appId: '',
            maximized: false,
            fullscreen: false,
            decorationObjId: 0,
            serverDecorated: true,
          };
          c.toplevels.set(topId, top);
          // Per xdg-shell spec, initial configure is emitted on the initial wl_surface.commit
        } else if (opcode === 2) {
          // get_popup(id, parent, positioner)
          const popId = r.u32();
          const parentXdgId = r.u32();
          const posId = r.u32();
          const pos = c.positioners.get(posId);
          const px = (pos?.anchorX ?? 0) + (pos?.offsetX ?? 0);
          const py = (pos?.anchorY ?? 0) + (pos?.anchorH ?? 0) + (pos?.offsetY ?? 0);
          const pw = pos?.w || 200;
          const ph = pos?.h || 150;
          c.objects.set(popId, 'xdg_popup');
          xs.role = 'popup';
          xs.roleObjId = popId;
          c.popups.set(popId, {
            objId: popId,
            xdgSurfaceId: objId,
            surfaceId: xs.surfaceId,
            parentXdgSurfaceId: parentXdgId,
            x: px,
            y: py,
            w: pw,
            h: ph,
          });
          reply.message(popId, 0, (b) => b.i32(px).i32(py).i32(pw).i32(ph));
          reply.message(objId, 0, (b) => b.u32(this.nextSerial()));
          xs.configured = true;
        } else if (opcode === 3) {
          xs.geomX = r.i32();
          xs.geomY = r.i32();
          xs.geomW = r.i32();
          xs.geomH = r.i32();
        } else if (opcode === 4) {
          // ack_configure(serial)
          xs.ackedConfigure = true;
          const surf = c.surfaces.get(xs.surfaceId);
          if (surf && !surf.mapped && (xs.role === 'toplevel' || xs.role === 'popup')) {
            this.mapXdgSurface(c, surf, xs);
          }
        }
        return;
      }

      case 'xdg_toplevel': {
        const top = c.toplevels.get(objId);
        if (!top) return;
        const surf = c.surfaces.get(top.surfaceId);
        switch (opcode) {
          case 0: // destroy
            if (surf) this.unmapSurface(c, surf);
            c.toplevels.delete(objId);
            c.objects.delete(objId);
            return;
          case 2: // set_title
            top.title = r.str() || top.appId || 'Wayland App';
            if (surf?.winId) {
              const win = this.host.windows.get(surf.winId);
              if (win) {
                win.title = top.title;
                this.host.windows = new Map(this.host.windows);
              }
            }
            return;
          case 3: // set_app_id
            top.appId = r.str();
            if (top.title === 'Wayland App' && top.appId) top.title = top.appId;
            return;
          case 9: // set_maximized
            top.maximized = true;
            this.sendToplevelConfigure(c, top, this.host.screenWidth, Math.max(120, this.host.screenHeight - 60), reply);
            return;
          case 10: // unset_maximized
            top.maximized = false;
            this.sendToplevelConfigure(c, top, 0, 0, reply);
            return;
          case 11: // set_fullscreen
            top.fullscreen = true;
            this.sendToplevelConfigure(c, top, this.host.screenWidth, this.host.screenHeight, reply);
            return;
          case 12: // unset_fullscreen
            top.fullscreen = false;
            this.sendToplevelConfigure(c, top, 0, 0, reply);
            return;
          case 13: // set_minimized
            if (surf?.winId) {
              const win = this.host.windows.get(surf.winId);
              if (win) {
                win.minimized = true;
                this.host.windows = new Map(this.host.windows);
              }
            }
            return;
        }
        return;
      }

      case 'xdg_popup': {
        const pop = c.popups.get(objId);
        if (!pop) return;
        if (opcode === 0) {
          const surf = c.surfaces.get(pop.surfaceId);
          if (surf) this.unmapSurface(c, surf);
          this.activePopups = this.activePopups.filter((p) => !(p.clientId === c.id && p.popupObjId === objId));
          c.popups.delete(objId);
          c.objects.delete(objId);
        }
        return;
      }

      case 'zxdg_decoration_manager_v1':
        if (opcode === 0) {
          c.objects.delete(objId);
        } else if (opcode === 1) {
          const decId = r.u32();
          const topId = r.u32();
          c.objects.set(decId, 'zxdg_toplevel_decoration_v1');
          c.decorations.set(decId, topId);
          const top = c.toplevels.get(topId);
          if (top) {
            top.decorationObjId = decId;
            top.serverDecorated = true;
          }
          // Request server-side decoration so Window.svelte draws the titlebar
          reply.message(decId, 0, (b) => b.u32(ZXDG_DECORATION_MODE.SERVER_SIDE));
        }
        return;

      case 'zxdg_toplevel_decoration_v1':
        if (opcode === 0) {
          c.decorations.delete(objId);
          c.objects.delete(objId);
        } else if (opcode === 1 || opcode === 2) {
          // Always negotiate server-side decorations for desktop consistency
          reply.message(objId, 0, (b) => b.u32(ZXDG_DECORATION_MODE.SERVER_SIDE));
        }
        return;

      case 'wp_fractional_scale_manager_v1':
        if (opcode === 0) {
          c.objects.delete(objId);
        } else if (opcode === 1) {
          const fracId = r.u32();
          const surfId = r.u32();
          c.objects.set(fracId, 'wp_fractional_scale_v1');
          c.fractionalScales.set(fracId, surfId);
          reply.message(fracId, 0, (b) => b.u32(Math.max(120, Math.round((this.host.dpr || 1) * 120))));
        }
        return;

      case 'wp_fractional_scale_v1':
        if (opcode === 0) {
          c.fractionalScales.delete(objId);
          c.objects.delete(objId);
        }
        return;
    }
  }

  private writeOutputInfo(w: WlWriter, outId: number, version = 4) {
    const scale = Math.max(1, Math.ceil(this.host.dpr || 1));
    const physW = Math.round((this.host.screenWidth * 25.4) / 96);
    const physH = Math.round((this.host.screenHeight * 25.4) / 96);
    w.message(outId, 0, (b) =>
      b.i32(0).i32(0).i32(physW).i32(physH).i32(0).str('X-Svelte').str('Browser').i32(0)
    );
    w.message(outId, 1, (b) =>
      b.u32(3).i32(this.host.screenWidth * scale).i32(this.host.screenHeight * scale).i32(60000)
    );
    if (version >= 2) {
      w.message(outId, 3, (b) => b.i32(scale));
    }
    if (version >= 4) {
      w.message(outId, 4, (b) => b.str('X-Svelte-0')); // name
      w.message(outId, 5, (b) => b.str('X-Svelte Browser Display')); // description
    }
    if (version >= 2) {
      w.message(outId, 2); // done
    }
  }

  private sendToplevelConfigure(c: WlClient, top: WlXdgToplevel, width: number, height: number, reply?: WlWriter) {
    const states: number[] = [];
    if (top.maximized) states.push(XDG_TOPLEVEL_STATE.MAXIMIZED);
    if (top.fullscreen) states.push(XDG_TOPLEVEL_STATE.FULLSCREEN);
    const surf = c.surfaces.get(top.surfaceId);
    if (surf && surf.winId && this.focusedWinId === surf.winId) {
      states.push(XDG_TOPLEVEL_STATE.ACTIVATED);
    }
    const w = reply ?? new WlWriter();
    w.message(top.objId, 0, (b) => b.i32(width).i32(height).u32Array(states));
    w.message(top.xdgSurfaceId, 0, (b) => b.u32(this.nextSerial()));
    if (!reply) this.sendWire(c.id, w.toUint8Array());
  }

  private commitSurface(c: WlClient, surf: WlSurface, reply: WlWriter) {
    surf.bufferScale = surf.pendingScale;
    if (surf.bufWidth > 0 && surf.bufHeight > 0) {
      surf.logicalWidth = Math.max(1, Math.round(surf.bufWidth / surf.bufferScale));
      surf.logicalHeight = Math.max(1, Math.round(surf.bufHeight / surf.bufferScale));
    }

    // Composite child subsurfaces onto this surface's canvas
    if (surf.ctx && surf.subsurfaces.length > 0) {
      for (const sub of surf.subsurfaces) {
        const child = c.surfaces.get(sub.surfaceId);
        if (child?.canvas && child.hasBuffer) {
          surf.ctx.drawImage(
            child.canvas,
            0,
            0,
            child.bufWidth || child.canvas.width,
            child.bufHeight || child.canvas.height,
            sub.x * surf.bufferScale,
            sub.y * surf.bufferScale,
            child.logicalWidth * surf.bufferScale,
            child.logicalHeight * surf.bufferScale,
          );
        }
      }
    }

    // If this surface is a child subsurface, redraw onto its parent immediately
    if (surf.parentSurfaceId) {
      const parent = c.surfaces.get(surf.parentSurfaceId);
      if (parent?.ctx && surf.canvas && surf.hasBuffer) {
        const sub = parent.subsurfaces.find((s) => s.surfaceId === surf.id);
        if (sub) {
          parent.ctx.drawImage(
            surf.canvas,
            0,
            0,
            surf.bufWidth || surf.canvas.width,
            surf.bufHeight || surf.canvas.height,
            sub.x * parent.bufferScale,
            sub.y * parent.bufferScale,
            surf.logicalWidth * parent.bufferScale,
            surf.logicalHeight * parent.bufferScale,
          );
        }
      }
    }

    // Initial xdg_toplevel commit emits decoration + toplevel + xdg_surface configure in spec order
    if (surf.xdgSurfaceId) {
      const xs = c.xdgSurfaces.get(surf.xdgSurfaceId);
      if (xs && xs.role === 'toplevel' && !xs.configured) {
        const top = c.toplevels.get(xs.roleObjId);
        if (top) {
          if (top.decorationObjId) {
            reply.message(top.decorationObjId, 0, (b) => b.u32(ZXDG_DECORATION_MODE.SERVER_SIDE));
          }
          reply.message(top.objId, 0, (b) => b.i32(0).i32(0).u32Array([XDG_TOPLEVEL_STATE.ACTIVATED]));
          reply.message(xs.objId, 0, (b) => b.u32(this.nextSerial()));
          xs.configured = true;
        }
      }
      if (xs && !surf.mapped && (xs.role === 'toplevel' || xs.role === 'popup') && (surf.hasBuffer || xs.ackedConfigure)) {
        this.mapXdgSurface(c, surf, xs);
      }
    }

    // Pace wl_callback.done with browser rAF
    if (surf.pendingFrameCallbacks.length > 0) {
      const cbs = surf.pendingFrameCallbacks;
      surf.pendingFrameCallbacks = [];
      for (const cbId of cbs) {
        this.queueFrameCallback(c.id, cbId);
      }
    }
    surf.dirty = false;
  }

  private mapXdgSurface(c: WlClient, surf: WlSurface, xs: WlXdgSurface) {
    const isPopup = xs.role === 'popup';
    const top = !isPopup ? c.toplevels.get(xs.roleObjId) : undefined;
    const pop = isPopup ? c.popups.get(xs.roleObjId) : undefined;

    const w = surf.logicalWidth || xs.geomW || pop?.w || 640;
    const h = surf.logicalHeight || xs.geomH || pop?.h || 480;
    if (!surf.canvas) {
      this.ensureSurfaceCanvas(surf, w, h, surf.bufferScale);
    }

    let x = 80 + ((this.cascadeOffset++ * 28) % 240);
    let y = 60 + ((this.cascadeOffset * 22) % 160);
    if (pop) {
      const parentXs = c.xdgSurfaces.get(pop.parentXdgSurfaceId);
      const parentSurf = parentXs ? c.surfaces.get(parentXs.surfaceId) : undefined;
      const parentWin = parentSurf?.winId ? this.host.windows.get(parentSurf.winId) : undefined;
      x = (parentWin?.x ?? 0) + pop.x;
      y = (parentWin?.y ?? 0) + pop.y;
    }

    const winId = surf.winId || this.nextWinId++;
    surf.winId = winId;
    surf.mapped = true;
    this.winToSurface.set(winId, { clientId: c.id, surfaceId: surf.id });

    const canvas = surf.canvas ?? ({ width: w, height: h, style: {} } as unknown as HTMLCanvasElement);
    const ctx = surf.ctx ?? ({} as CanvasRenderingContext2D);

    const win: X11Window = {
      id: winId,
      clientId: 0,
      parentId: this.host.rootWindowId,
      children: [],
      x,
      y,
      width: w,
      height: h,
      depth: 32,
      borderWidth: 0,
      windowClass: 1,
      mapped: true,
      eventMask: 0,
      allEventMasks: 0,
      clientEventMasks: new Map(),
      properties: new Map(),
      title: top?.title || 'Wayland App',
      canvas,
      ctx,
      isTopLevel: true,
      overrideRedirect: isPopup,
      zIndex: ++this.host.nextZIndex,
    };

    this.host.windows.set(winId, win);
    this.host.windows = new Map(this.host.windows);
    this.host.notifyGeomChange();

    if (isPopup && pop) {
      this.activePopups.push({ clientId: c.id, popupObjId: pop.objId, winId });
    } else {
      this.pendingFocusWinId = winId;
    }
  }

  private unmapSurface(c: WlClient, surf: WlSurface) {
    if (!surf.mapped && !surf.winId) return;
    surf.mapped = false;
    if (surf.winId) {
      if (this.hoveredWinId === surf.winId) this.hoveredWinId = null;
      if (this.focusedWinId === surf.winId) this.focusedWinId = null;
      if (this.host.activeWindowId === surf.winId) this.host.activeWindowId = null;
      this.winToSurface.delete(surf.winId);
      this.host.windows.delete(surf.winId);
      this.host.windows = new Map(this.host.windows);
      this.host.notifyGeomChange();
      surf.winId = 0;
    }
  }

  // --- Host -> Wayland Input & Window Management ---

  public focusWindow(winId: number | null) {
    const prevId = this.focusedWinId;
    if (prevId === winId) return;
    this.focusedWinId = winId;

    if (prevId && this.winToSurface.has(prevId)) {
      const ref = this.winToSurface.get(prevId)!;
      const c = this.clients.get(ref.clientId);
      const surf = c?.surfaces.get(ref.surfaceId);
      if (c && surf) {
        const w = new WlWriter();
        for (const kbdId of c.keyboards) {
          w.message(kbdId, 2, (b) => b.u32(this.nextSerial()).u32(surf.id)); // leave
        }
        const xs = c.xdgSurfaces.get(surf.xdgSurfaceId);
        const top = xs?.role === 'toplevel' ? c.toplevels.get(xs.roleObjId) : undefined;
        if (top) this.sendToplevelConfigure(c, top, surf.logicalWidth, surf.logicalHeight, w);
        this.sendWire(c.id, w.toUint8Array());
      }
    }

    if (winId && this.winToSurface.has(winId)) {
      const ref = this.winToSurface.get(winId)!;
      const c = this.clients.get(ref.clientId);
      const surf = c?.surfaces.get(ref.surfaceId);
      if (c && surf) {
        const w = new WlWriter();
        const keys = Array.from(this.pressedEvdevKeys);
        for (const kbdId of c.keyboards) {
          w.message(kbdId, 1, (b) => b.u32(this.nextSerial()).u32(surf.id).u32Array(keys)); // enter
          w.message(kbdId, 4, (b) => b.u32(this.nextSerial()).u32(c.lastKeyMods).u32(0).u32(0).u32(0));
        }
        const xs = c.xdgSurfaces.get(surf.xdgSurfaceId);
        const top = xs?.role === 'toplevel' ? c.toplevels.get(xs.roleObjId) : undefined;
        if (top) this.sendToplevelConfigure(c, top, surf.logicalWidth, surf.logicalHeight, w);
        this.sendWire(c.id, w.toUint8Array());
      }
    }
  }

  public resizeWindow(winId: number, width: number, height: number) {
    const ref = this.winToSurface.get(winId);
    if (!ref) return;
    const c = this.clients.get(ref.clientId);
    const surf = c?.surfaces.get(ref.surfaceId);
    if (!c || !surf) return;
    const xs = c.xdgSurfaces.get(surf.xdgSurfaceId);
    const top = xs?.role === 'toplevel' ? c.toplevels.get(xs.roleObjId) : undefined;
    if (!top) return;
    const win = this.host.windows.get(winId);
    if (win) top.maximized = Boolean(win.maximized);
    this.sendToplevelConfigure(c, top, Math.max(60, Math.round(width)), Math.max(40, Math.round(height)));
  }

  public sendDeleteWindow(winId: number) {
    const ref = this.winToSurface.get(winId);
    if (!ref) return;
    const c = this.clients.get(ref.clientId);
    const surf = c?.surfaces.get(ref.surfaceId);
    const xs = surf ? c?.xdgSurfaces.get(surf.xdgSurfaceId) : undefined;
    if (!c) return;
    if (xs && xs.role === 'toplevel') {
      const w = new WlWriter().message(xs.roleObjId, 1); // xdg_toplevel.close
      this.sendWire(c.id, w.toUint8Array());
    }
    // Fallback for clients that ignore xdg_toplevel.close (e.g. weston-simple-egl):
    // disconnect the client cleanly if the window hasn't closed after 400ms.
    if (typeof setTimeout === 'function') {
      const cid = c.id;
      setTimeout(() => {
        if (!this.winToSurface.has(winId)) return;
        const pkt = new Uint8Array(5);
        pkt[0] = WL_MSG.DISCONNECT;
        new DataView(pkt.buffer).setUint32(1, cid, false);
        this.sendFrame(pkt);
        this.onClientDisconnect(cid);
      }, 400);
    }
  }

  private getSurfaceLocalCoords(winId: number, e: MouseEvent): { sx: number; sy: number } {
    const target = e.currentTarget as HTMLElement | null;
    if (target && typeof target.getBoundingClientRect === 'function') {
      const rect = target.getBoundingClientRect();
      return { sx: e.clientX - rect.left, sy: e.clientY - rect.top };
    }
    const win = this.host.windows.get(winId);
    return { sx: e.clientX - (win?.x ?? 0), sy: e.clientY - (win?.y ?? 0) };
  }

  private updatePointerHover(winId: number, sx: number, sy: number) {
    if (this.hoveredWinId === winId) return;
    const oldId = this.hoveredWinId;
    this.hoveredWinId = winId;

    if (oldId && this.winToSurface.has(oldId)) {
      const oldRef = this.winToSurface.get(oldId)!;
      const oldClient = this.clients.get(oldRef.clientId);
      if (oldClient && oldClient.pointers.size > 0) {
        const w = new WlWriter();
        for (const ptrId of oldClient.pointers) {
          w.message(ptrId, 1, (b) => b.u32(this.nextSerial()).u32(oldRef.surfaceId)); // leave
          if ((oldClient.objVersions.get(ptrId) ?? 1) >= 5) w.message(ptrId, 5); // frame
        }
        this.sendWire(oldClient.id, w.toUint8Array());
      }
    }

    const ref = this.winToSurface.get(winId);
    const c = ref ? this.clients.get(ref.clientId) : undefined;
    if (ref && c && c.pointers.size > 0) {
      const w = new WlWriter();
      for (const ptrId of c.pointers) {
        w.message(ptrId, 0, (b) => b.u32(this.nextSerial()).u32(ref.surfaceId).fixed(sx).fixed(sy)); // enter
        if ((c.objVersions.get(ptrId) ?? 1) >= 5) w.message(ptrId, 5); // frame
      }
      this.sendWire(c.id, w.toUint8Array());
    }
  }

  public handlePointerMotion(winId: number, e: MouseEvent) {
    const ref = this.winToSurface.get(winId);
    const c = ref ? this.clients.get(ref.clientId) : undefined;
    if (!ref || !c || c.pointers.size === 0) return;
    const { sx, sy } = this.getSurfaceLocalCoords(winId, e);
    this.updatePointerHover(winId, sx, sy);
    const time = nowU32();
    const w = new WlWriter();
    for (const ptrId of c.pointers) {
      w.message(ptrId, 2, (b) => b.u32(time).fixed(sx).fixed(sy)); // motion
      if ((c.objVersions.get(ptrId) ?? 1) >= 5) w.message(ptrId, 5); // frame
    }
    this.sendWire(c.id, w.toUint8Array());
  }

  public handleButtonEvent(winId: number, e: MouseEvent, isPress: boolean) {
    if (isPress && this.activePopups.length > 0 && !this.activePopups.some((p) => p.winId === winId)) {
      this.dismissPopups();
    }
    const ref = this.winToSurface.get(winId);
    const c = ref ? this.clients.get(ref.clientId) : undefined;
    if (!ref || !c || c.pointers.size === 0) return;
    if (isPress && !this.host.windows.get(winId)?.overrideRedirect) {
      this.host.focusWindow(winId);
    }
    const { sx, sy } = this.getSurfaceLocalCoords(winId, e);
    this.updatePointerHover(winId, sx, sy);
    const btn = e.button === 2 ? LINUX_BTN.RIGHT : e.button === 1 ? LINUX_BTN.MIDDLE : LINUX_BTN.LEFT;
    const time = nowU32();
    const serial = this.nextSerial();
    const w = new WlWriter();
    for (const ptrId of c.pointers) {
      w.message(ptrId, 3, (b) => b.u32(serial).u32(time).u32(btn).u32(isPress ? 1 : 0)); // button
      if ((c.objVersions.get(ptrId) ?? 1) >= 5) w.message(ptrId, 5); // frame
    }
    this.sendWire(c.id, w.toUint8Array());
  }

  public handleWheelEvent(winId: number, e: WheelEvent) {
    const ref = this.winToSurface.get(winId);
    const c = ref ? this.clients.get(ref.clientId) : undefined;
    if (!ref || !c || c.pointers.size === 0) return;
    const time = nowU32();
    const scale = e.deltaMode === 1 ? 15 : e.deltaMode === 2 ? 120 : 1;
    const dy = e.deltaY * scale;
    const dx = e.deltaX * scale;
    const w = new WlWriter();
    for (const ptrId of c.pointers) {
      const pver = c.objVersions.get(ptrId) ?? 1;
      if (pver >= 5) w.message(ptrId, 6, (b) => b.u32(0)); // axis_source = wheel
      if (dy !== 0) {
        if (pver >= 5) w.message(ptrId, 8, (b) => b.u32(0).i32(dy > 0 ? 1 : -1)); // axis_discrete vertical
        w.message(ptrId, 4, (b) => b.u32(time).u32(0).fixed(dy)); // axis vertical
      }
      if (dx !== 0) {
        if (pver >= 5) w.message(ptrId, 8, (b) => b.u32(1).i32(dx > 0 ? 1 : -1)); // axis_discrete horizontal
        w.message(ptrId, 4, (b) => b.u32(time).u32(1).fixed(dx)); // axis horizontal
      }
      if (pver >= 5) w.message(ptrId, 5); // frame
    }
    this.sendWire(c.id, w.toUint8Array());
  }

  public handleKeyEvent(winId: number, e: KeyboardEvent, isPress: boolean) {
    const ref = this.winToSurface.get(winId);
    const c = ref ? this.clients.get(ref.clientId) : undefined;
    if (!ref || !c || c.keyboards.size === 0) return;
    const x11Code = domEventToKeycode(e);
    if (!x11Code || x11Code < 8) return;
    const evdevKey = x11Code - 8;
    if (isPress) this.pressedEvdevKeys.add(evdevKey);
    else this.pressedEvdevKeys.delete(evdevKey);

    const mods = domModsToXkbMask(e);
    const time = nowU32();
    const w = new WlWriter();
    for (const kbdId of c.keyboards) {
      w.message(kbdId, 3, (b) => b.u32(this.nextSerial()).u32(time).u32(evdevKey).u32(isPress ? 1 : 0)); // key
      if (mods !== c.lastKeyMods) {
        w.message(kbdId, 4, (b) => b.u32(this.nextSerial()).u32(mods).u32(0).u32(0).u32(0)); // modifiers
      }
    }
    c.lastKeyMods = mods;
    this.sendWire(c.id, w.toUint8Array());
  }

  public releaseAllKeys() {
    if (this.pressedEvdevKeys.size === 0) return;
    const keys = Array.from(this.pressedEvdevKeys);
    this.pressedEvdevKeys.clear();
    if (!this.focusedWinId) return;
    const ref = this.winToSurface.get(this.focusedWinId);
    const c = ref ? this.clients.get(ref.clientId) : undefined;
    if (!c || c.keyboards.size === 0) return;
    const time = nowU32();
    const w = new WlWriter();
    for (const kbdId of c.keyboards) {
      for (const key of keys) {
        w.message(kbdId, 3, (b) => b.u32(this.nextSerial()).u32(time).u32(key).u32(0));
      }
      w.message(kbdId, 4, (b) => b.u32(this.nextSerial()).u32(0).u32(0).u32(0).u32(0));
    }
    c.lastKeyMods = 0;
    this.sendWire(c.id, w.toUint8Array());
  }

  public dismissPopups() {
    const popups = this.activePopups;
    this.activePopups = [];
    for (const p of popups) {
      if (this.clients.has(p.clientId)) {
        this.sendWire(p.clientId, new WlWriter().message(p.popupObjId, 1).toUint8Array()); // popup_done
      }
    }
  }

  public updateScreenDimensions() {
    const fracScale = Math.max(120, Math.round((this.host.dpr || 1) * 120));
    for (const c of this.clients.values()) {
      const w = new WlWriter();
      for (const outId of c.outputs) this.writeOutputInfo(w, outId, c.objVersions.get(outId) ?? 4);
      for (const fracId of c.fractionalScales.keys()) {
        w.message(fracId, 0, (b) => b.u32(fracScale)); // preferred_scale
      }
      const out = w.toUint8Array();
      if (out.byteLength > 0) this.sendWire(c.id, out);
    }
  }

  private advertiseHostClipboardToDevice(c: WlClient, devId: number, reply: WlWriter) {
    const offerId = c.nextServerObjId++;
    c.objects.set(offerId, 'wl_data_offer');
    reply.message(devId, 0, (b) => b.u32(offerId)); // data_offer
    reply.message(offerId, 0, (b) => b.str('text/plain;charset=utf-8'));
    reply.message(offerId, 0, (b) => b.str('UTF8_STRING'));
    reply.message(offerId, 0, (b) => b.str('text/plain'));
    reply.message(devId, 5, (b) => b.u32(offerId)); // selection
  }

  public setHostClipboardText(text: string) {
    this.hostClipboardText = text;
    const enc = textEncoder.encode(text);
    const pkt = new Uint8Array(1 + enc.byteLength);
    pkt[0] = WL_MSG.CLIPBOARD_TEXT;
    pkt.set(enc, 1);
    this.sendFrame(pkt);

    for (const c of this.clients.values()) {
      if (c.dataDevices.size === 0) continue;
      const w = new WlWriter();
      for (const devId of c.dataDevices) {
        this.advertiseHostClipboardToDevice(c, devId, w);
      }
      this.sendWire(c.id, w.toUint8Array());
    }
  }

  public destroyAll() {
    if (this.ackTimer !== null) {
      clearTimeout(this.ackTimer);
      this.ackTimer = null;
    }
    if (this.cbTimer !== null) {
      clearTimeout(this.cbTimer);
      this.cbTimer = null;
    }
    if (this.rafHandle !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.rafHandle);
      this.rafHandle = null;
    }
    for (const cid of Array.from(this.clients.keys())) {
      this.onClientDisconnect(cid);
    }
    this.pendingCallbacks = [];
    this.pressedEvdevKeys.clear();
  }
}

export class WaylandClient {
  public readonly compositor: WaylandCompositor;
  private ws: WebSocket | null = null;
  private url = '';
  private sessionId = '';
  private wantConnected = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly host: IWaylandWindowHost) {
    this.compositor = new WaylandCompositor(host, (frame) => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.send(frame);
        this.host.recordTraffic?.(0, frame.byteLength);
      }
    });
  }

  public connect(wsUrl: string, sessionId = '') {
    if (typeof WebSocket === 'undefined') return;
    if (this.ws && this.url === wsUrl && this.sessionId === sessionId && this.wantConnected) {
      return;
    }
    this.disconnect();
    this.url = wsUrl;
    this.sessionId = sessionId;
    this.wantConnected = true;
    this.openSocket();
  }

  private openSocket() {
    if (!this.wantConnected || !this.url) return;
    try {
      const protocols = this.sessionId ? [`${WS_SESSION_PROTOCOL_PREFIX}${this.sessionId}`] : undefined;
      const ws = protocols ? new WebSocket(this.url, protocols) : new WebSocket(this.url);
      ws.binaryType = 'arraybuffer';
      this.ws = ws;

      ws.onopen = () => {
        this.compositor.sendKeymapUpdate();
      };
      ws.onmessage = (ev) => {
        if (ev.data instanceof ArrayBuffer) {
          this.host.recordTraffic?.(ev.data.byteLength, 0);
          this.compositor.handleBridgeFrame(new Uint8Array(ev.data));
        }
      };
      ws.onclose = () => {
        if (this.ws === ws) this.ws = null;
        this.compositor.destroyAll();
        if (this.wantConnected && !this.reconnectTimer) {
          this.reconnectTimer = setTimeout(() => {
            this.reconnectTimer = null;
            this.openSocket();
          }, 1500);
        }
      };
      ws.onerror = () => {
        try { ws.close(); } catch {}
      };
    } catch {
      this.ws = null;
    }
  }

  public disconnect() {
    this.wantConnected = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      const ws = this.ws;
      this.ws = null;
      try { ws.close(); } catch {}
    }
    this.compositor.destroyAll();
  }
}
