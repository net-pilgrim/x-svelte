import { decompress as zstdDecompress } from 'fzstd';
import {
  createDefaultOpcodeRegistry,
  OpcodeRegistry,
  exportRenderState,
  importRenderState,
  resetGLXState,
  resetExtensionState,
  type IX11ServerContext,
  type X11RequestContext,
  type SerializedRenderState,
} from './handlers';
import type { XID, X11Window, X11GC, X11Pixmap, X11Colormap, X11Property, X11Font, X11ClientConnection, PointerGrab, KeyboardGrab } from './types';
import { BinaryReader, BinaryWriter } from './buffer';
import {
  BRIDGE_MSG,
  decodeBridgeFrame,
  type BridgeCoreFrame,
} from './requests';
import {
  OPCODES,
  OpcodeCategory,
  getOpcodeCategory,
  EVENT_MASKS,
  XI2_EVENTS,
  buildConnectionSetupReply,
  buildErrorPacket,
  buildReplyPacket,
  serializeMotionNotify,
  serializeButtonEvent,
  serializeKeyEvent,
  serializeCrossingEvent,
  serializeFocusEvent,
  serializeXIDeviceEvent,
  serializeXICrossingEvent,
  serializeExpose,
  serializeConfigureNotify,
  serializeMapNotify,
  serializeReparentNotify,
  serializeUnmapNotify,
  serializeClientMessage,
  serializeNoExposure,
  serializePropertyNotify,
  serializeRRScreenChangeNotify,
  serializeXkbMapNotify,
} from './protocol';
import { AtomTable } from './atoms';
import { DEFAULT_RESOURCE_MANAGER } from './resources';
import {
  KEYCODE_MAP,
  KEYSYMS,
  MODIFIER_KEYCODES,
  domEventToKeycode,
  resolveDomKeyEvent,
  resolveUnicodeChar,
  getKeyboardLayout,
  setKeyboardLayout as applyKeyboardLayout,
} from './keysyms';
import {
  pixelToHex,
  renderPolyArc,
  renderPolyFillArc,
  renderPolyFillRectangle,
  renderPolyRectangle,
  renderPolySegment,
  renderPolyLine,
  renderPolyPoint,
  renderFillPoly,
  renderCopyPlane,
  renderImageText8,
  renderPolyText8,
  renderPutImage,
} from './render';

export interface StoredWindowProcess {
  id: number;
  clientId: number;
  title: string;
  x: number;
  y: number;
  width: number;
  height: number;
  minimized: boolean;
  maximized: boolean;
}

export interface StoredHostSession {
  wsUrl: string;
  apiBase: string;
  sessionId: string;
  updatedAt: number;
  clientIds: number[];
  launchedApps: string[];
  windows: StoredWindowProcess[];
}

const SESSION_STORAGE_PREFIX = 'x_svelte_session:';
const WS_SESSION_PROTOCOL_PREFIX = 'x-svelte-sid.';

export function normalizeWsSessionUrl(rawUrl: string): string {
  try {
    const u = new URL(rawUrl, typeof window !== 'undefined' ? window.location.href : 'http://localhost');
    u.searchParams.delete('compress');
    const qs = u.searchParams.toString();
    return `${u.protocol}//${u.host}${u.pathname}${qs ? '?' + qs : ''}`;
  } catch {
    return rawUrl.replace(/[?&]compress=[^&]*/g, '').replace(/\?$/, '');
  }
}

function generateSessionIdHex(): string {
  const bytes = new Uint8Array(32);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function isValidHexSessionId(sid: unknown): sid is string {
  return typeof sid === 'string' && sid.length >= 16 && sid.length <= 128 && /^[0-9a-f]+$/i.test(sid);
}

export function listStoredHostSessions(): StoredHostSession[] {
  if (typeof sessionStorage === 'undefined') return [];
  const out: StoredHostSession[] = [];
  try {
    for (let i = 0; i < sessionStorage.length; i++) {
      const k = sessionStorage.key(i);
      if (!k || !k.startsWith(SESSION_STORAGE_PREFIX)) continue;
      const raw = sessionStorage.getItem(k);
      if (!raw) continue;
      const parsed = JSON.parse(raw) as StoredHostSession;
      if (parsed && parsed.wsUrl && isValidHexSessionId(parsed.sessionId)) {
        out.push(parsed);
      }
    }
  } catch {}
  return out.sort((a, b) => b.updatedAt - a.updatedAt);
}

export function clearStoredHostSession(wsUrl?: string) {
  if (typeof sessionStorage === 'undefined') return;
  try {
    if (wsUrl) {
      sessionStorage.removeItem(SESSION_STORAGE_PREFIX + normalizeWsSessionUrl(wsUrl));
      return;
    }
    const keys: string[] = [];
    for (let i = 0; i < sessionStorage.length; i++) {
      const k = sessionStorage.key(i);
      if (k && k.startsWith(SESSION_STORAGE_PREFIX)) keys.push(k);
    }
    for (const k of keys) sessionStorage.removeItem(k);
  } catch {}
}

export class X11Server implements IX11ServerContext {
  private opcodeRegistry: OpcodeRegistry = createDefaultOpcodeRegistry();
  public bandwidth = $state({ rxBps: 0, txBps: 0, rxTotal: 0, txTotal: 0 });
  private _rxWindow = 0;
  private _txWindow = 0;
  private _rxTotal = 0;
  private _txTotal = 0;
  private _bwTimer: ReturnType<typeof setInterval> | null = null;
  public windows = $state(new Map<XID, X11Window>());
  public activeWindowId = $state<XID | null>(null);
  public connected = $state<boolean>(false);
  public sessionSuperseded = $state<boolean>(false);
  public logEntries = $state<Array<{ id: number; time: string; msg: string; type: string }>>([]);
  private _logRing: Array<{ id: number; time: string; msg: string; type: string }> = [];
  private _logFlushTimer: ReturnType<typeof setTimeout> | null = null;
  public pointerGrab = $state<PointerGrab | null>(null);
  public keyboardGrab = $state<KeyboardGrab | null>(null);

  // Internal resources
  public pixmaps = new Map<XID, X11Pixmap>();
  public graphicsContexts = new Map<XID, X11GC>();
  public colormaps = new Map<XID, X11Colormap>();
  public fonts = new Map<XID, X11Font>();
  public atoms = new AtomTable();
  public clients = new Map<number, X11ClientConnection>();
  public selections = new Map<number, { owner: number; time: number }>();
  public xiRawMotionClients = new Set<number>();
  public xkbEventClients = new Set<number>();
  public keyboardLayout = $state<string>(getKeyboardLayout());
  private _lastRawMotionAt = 0;
  private _rawMotionTimer: ReturnType<typeof setTimeout> | null = null;
  private _wheelAccumX = 0;
  private _wheelAccumY = 0;
  private _lastWheelAt = 0;
  public readonly clipboardWindowId = 0x00fffffe;
  public clipboardText = $state<string>('');
  public clipboardImageUrl = $state<string | null>(null);
  public hostClipboardText = '';
  public clipboardImageBytes: Uint8Array | null = null;
  public pendingPrintJobs = $state<Array<{ id: string; title: string; url: string; bytes: number }>>([]);
  private clipboardIncr = new Map<number, { chunks: Uint8Array[]; typeAtom: number; totalBytes: number }>();

  public screenWidth = typeof window !== 'undefined' ? (window.innerWidth || 1920) : 1920;
  public screenHeight = typeof window !== 'undefined' ? (window.innerHeight || 1080) : 1080;
  public dpr = typeof window !== 'undefined' ? (window.devicePixelRatio || 1) : 1;
  public configTimestamp = Date.now();
  public randrEventMasks = new Map<number, number>();

  public updateScreenDimensions(width: number, height: number) {
    if (width <= 0 || height <= 0) return;
    if (this.screenWidth === width && this.screenHeight === height) return;
    this.screenWidth = width;
    this.screenHeight = height;
    this.configTimestamp = Date.now();

    const root = this.windows.get(this.rootWindowId);
    if (root) {
      root.width = width;
      root.height = height;
      if (root.canvas) {
        root.canvas.width = width;
        root.canvas.height = height;
      }
    }
    this.broadcastRRScreenChangeNotify();
  }

  public broadcastRRScreenChangeNotify() {
    const now = Date.now() & 0xffffffff;
    const cfgTime = this.configTimestamp & 0xffffffff;
    const dpi = 96 * (this.dpr || 1);
    const widthMm = Math.round((this.screenWidth * 25.4) / dpi);
    const heightMm = Math.round((this.screenHeight * 25.4) / dpi);

    for (const client of this.clients.values()) {
      // RandR RRScreenChangeNotify event (opcode 65)
      const event = serializeRRScreenChangeNotify(
        client.lastSeq || 0,
        this.rootWindowId,
        this.rootWindowId,
        now,
        cfgTime,
        this.screenWidth,
        this.screenHeight,
        widthMm,
        heightMm,
        65,
        client.isLE ?? true
      );
      this.sendToClient(client.id, event);

      // Root window synthetic ConfigureNotify (event 22 | 0x80)
      const rootConf = serializeConfigureNotify(
        client.lastSeq || 0,
        this.rootWindowId,
        this.rootWindowId,
        0,
        0,
        0,
        this.screenWidth,
        this.screenHeight,
        0,
        false,
        true
      );
      this.sendToClient(client.id, rootConf);
    }
  }

  public rootWindowId = 1;
  public defaultColormapId = 2;
  public rootVisualId = 0x20;
  public rootPointerX = 100;
  public rootPointerY = 100;
  public pointerButtons = 0;
  public pressedKeycodes = new Set<number>();
  public lockedModifiers = 0;
  private activeDomCodeToKeycode = new Map<string, number>();
  public workspaceRect: { left: number; top: number; width: number; height: number } | null = null;
  public inputFocusWindowId: XID | null = null;
  public lastHoverWindowId: XID | null = null;
  private ws: WebSocket | null = null;
  public nextZIndex = 10;
  public geomSeq = $state(0);
  private logIdCounter = 0;

  // WAL & Checkpoint persistence state (survives browser refresh & tab takeover)
  private walSeq = 0n;
  private lastAckedWalSeq = 0n;
  private lastCheckpointedWalSeq = 0n;
  private restoreLastAckedWalSeq = 0n;
  private suppressOutbound = false;
  private isRestoring = false;
  private isProcessingFrames = false;
  private pendingWsFrames: Uint8Array[] = [];
  private _checkpointTimer: ReturnType<typeof setInterval> | null = null;
  private _lastCheckpointAt = 0;
  private _ackTimer: ReturnType<typeof setTimeout> | null = null;
  private _reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private _lifecycleBound = false;
  private _manualDisconnect = false;
  private _destroyed = false;
  private stateDirty = false;
  public apiBase = '';
  public wsUrl = '';
  public autoPrint = true;
  public onBell?: (percent?: number) => void;
  private _activeWsUrl = '';
  private _sessionKeyUrl = '';
  private _sessionId = '';
  private _launchedApps: string[] = [];
  private _onPageHide = () => this.flushSession();
  private _onVisibilityChange = () => {
    if (document.visibilityState === 'hidden') this.flushSession();
  };

  public notifyGeomChange() {
    this.geomSeq++;
    this.stateDirty = true;
  }

  public getWindowRootOrigin(win: X11Window): { x: number; y: number } {
    if (win.id === this.rootWindowId || win.parentId === 0) {
      return { x: 0, y: 0 };
    }
    const top = this.getTopLevelWindow(win);
    const off = this.getDrawableOffset(win.id);
    return {
      x: top.x + off.x,
      y: top.y + off.y,
    };
  }

  public findDeepestChildAt(win: X11Window, rootX: number, rootY: number): X11Window {
    for (let i = win.children.length - 1; i >= 0; i--) {
      const childId = win.children[i];
      const child = this.windows.get(childId);
      if (!child || !child.mapped) continue;
      const origin = this.getWindowRootOrigin(child);
      const bw = child.borderWidth || 0;
      if (
        rootX >= origin.x &&
        rootX < origin.x + child.width + bw * 2 &&
        rootY >= origin.y &&
        rootY < origin.y + child.height + bw * 2
      ) {
        return this.findDeepestChildAt(child, rootX, rootY);
      }
    }
    return win;
  }

  public findWindowAtRoot(rootX: number, rootY: number): X11Window {
    const topWins = Array.from(this.windows.values()).filter(
      (w) => w.isTopLevel && w.mapped && w.id !== this.rootWindowId
    );
    topWins.sort((a, b) => {
      const aOR = a.overrideRedirect ? 1 : 0;
      const bOR = b.overrideRedirect ? 1 : 0;
      if (aOR !== bOR) return bOR - aOR; // override-redirect first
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
        return this.findDeepestChildAt(win, rootX, rootY);
      }
    }
    return this.windows.get(this.rootWindowId)!;
  }

  public findChildWithMask(win: X11Window, mask: number): X11Window | null {
    if (win.eventMask & mask) return win;
    for (const childId of win.children) {
      const child = this.windows.get(childId);
      if (child && child.mapped) {
        const found = this.findChildWithMask(child, mask);
        if (found) return found;
      }
    }
    return null;
  }

  public applyShapeMask(win: X11Window | null | undefined) {
    if (!win || !win.shaped || !win.shapeMaskCanvas || !win.ctx) return;
    win.ctx.save();
    win.ctx.globalCompositeOperation = 'destination-in';
    win.ctx.drawImage(win.shapeMaskCanvas, 0, 0);
    win.ctx.restore();
  }

  private emitRawMotion() {
    if (this.xiRawMotionClients.size === 0) return;
    const now = (typeof performance !== 'undefined' ? performance.now() : Date.now()) >>> 0;
    for (const cid of this.xiRawMotionClients) {
      const client = this.clients.get(cid);
      if (!client) continue;
      const isLE = client.byteOrder !== 'big';
      const w = new BinaryWriter(32, isLE);
      w.writeCard8(35); // GenericEvent
      w.writeCard8(OPCODES.XInput); // extension = 131
      w.writeCard16(client.sequenceNumber);
      w.writeCard32(0); // extra length = 0 (32-byte xXIRawEvent with valuators_len=0)
      w.writeCard16(17); // XI_RawMotion
      w.writeCard16(2); // deviceid = Master Pointer
      w.writeCard32(now); // time
      w.writeCard32(0); // detail
      w.writeCard16(2); // sourceid = Master Pointer
      w.writeCard16(0); // valuators_len
      w.writeCard32(0); // flags
      w.writeCard32(0); // pad2
      this.sendToClient(cid, w.toUint8Array());
    }
  }

  public updateRootPointer(clientX: number, clientY: number, buttons?: number) {
    const prevX = this.rootPointerX;
    const prevY = this.rootPointerY;
    if (this.workspaceRect) {
      this.rootPointerX = Math.max(0, clientX - this.workspaceRect.left);
      this.rootPointerY = Math.max(0, clientY - this.workspaceRect.top);
    } else {
      this.rootPointerX = clientX;
      this.rootPointerY = clientY;
    }
    if (buttons !== undefined) {
      let mask = 0;
      if (buttons & 1) mask |= 0x100; // Button1
      if (buttons & 4) mask |= 0x200; // Button2
      if (buttons & 2) mask |= 0x400; // Button3
      this.pointerButtons = mask;
    }

    if ((this.rootPointerX !== prevX || this.rootPointerY !== prevY) && this.xiRawMotionClients.size > 0) {
      const now = Date.now();
      const elapsed = now - this._lastRawMotionAt;
      if (elapsed >= 16) {
        this._lastRawMotionAt = now;
        if (this._rawMotionTimer) {
          clearTimeout(this._rawMotionTimer);
          this._rawMotionTimer = null;
        }
        this.emitRawMotion();
      } else if (!this._rawMotionTimer) {
        this._rawMotionTimer = setTimeout(() => {
          this._rawMotionTimer = null;
          this._lastRawMotionAt = Date.now();
          this.emitRawMotion();
        }, 16 - elapsed);
      }
    }
  }

  constructor() {
    this.initRootWindow();
    this.initDefaultColormap();
  }

  public addLog(msg: string, type: 'info' | 'warn' | 'error' | 'x11' = 'info') {
    if (type !== 'x11') {
      console.log(`[${type.toUpperCase()}] ${msg}`);
    }
    const time = new Date().toLocaleTimeString();
    this._logRing.push({ id: ++this.logIdCounter, time, msg, type });
    if (this._logRing.length > 100) {
      this._logRing.splice(0, this._logRing.length - 100);
    }
    if (typeof window === 'undefined') {
      this.logEntries = this._logRing.slice();
      return;
    }
    if (!this._logFlushTimer) {
      this._logFlushTimer = setTimeout(() => {
        this._logFlushTimer = null;
        this.logEntries = this._logRing.slice();
      }, 250);
    }
  }

  private initRootWindow() {
    const canvas = document.createElement('canvas');
    canvas.width = this.screenWidth;
    canvas.height = this.screenHeight;
    const ctx = canvas.getContext('2d')!;

    const rootProps = new Map<number, X11Property>();
    const resourceMgrText = `${DEFAULT_RESOURCE_MANAGER}\nXft.dpi:\t${Math.round(96 * (this.dpr || 1))}\n`;
    rootProps.set(23, { // XA_RESOURCE_MANAGER
      type: 31, // XA_STRING
      format: 8,
      data: new TextEncoder().encode(resourceMgrText),
    });

    const wmCheckWinId = 2;
    const netSupportingWmCheckAtom = this.atoms.getId('_NET_SUPPORTING_WM_CHECK')!;
    const netSupportedAtom = this.atoms.getId('_NET_SUPPORTED')!;
    const netActiveWindowAtom = this.atoms.getId('_NET_ACTIVE_WINDOW')!;
    const netNumDesktopsAtom = this.atoms.getId('_NET_NUMBER_OF_DESKTOPS')!;
    const netCurrentDesktopAtom = this.atoms.getId('_NET_CURRENT_DESKTOP')!;
    const netWmNameAtom = this.atoms.getId('_NET_WM_NAME')!;
    const utf8Atom = this.atoms.getId('UTF8_STRING')!;

    // _NET_SUPPORTING_WM_CHECK on root
    const wmCheckBuf = new Uint8Array(4);
    new DataView(wmCheckBuf.buffer).setUint32(0, wmCheckWinId, true);
    rootProps.set(netSupportingWmCheckAtom, {
      type: 33, // WINDOW
      format: 32,
      data: wmCheckBuf,
    });

    // _NET_SUPPORTED on root
    const supportedAtoms = [
      netSupportingWmCheckAtom,
      netSupportedAtom,
      netWmNameAtom,
      netActiveWindowAtom,
      this.atoms.getId('_NET_FRAME_EXTENTS')!,
      this.atoms.getId('_NET_WM_STATE')!,
      this.atoms.getId('_NET_WM_STATE_MAXIMIZED_VERT')!,
      this.atoms.getId('_NET_WM_STATE_MAXIMIZED_HORZ')!,
      this.atoms.getId('_NET_WM_STATE_FULLSCREEN')!,
      this.atoms.getId('_NET_WM_STATE_SKIP_TASKBAR')!,
      this.atoms.getId('_NET_WM_STATE_SKIP_PAGER')!,
      this.atoms.getId('_NET_WM_WINDOW_TYPE')!,
      netNumDesktopsAtom,
      netCurrentDesktopAtom,
      this.atoms.getId('_NET_CLIENT_LIST')!,
    ].filter(Boolean);

    const supportedBuf = new Uint8Array(supportedAtoms.length * 4);
    const sDv = new DataView(supportedBuf.buffer);
    for (let i = 0; i < supportedAtoms.length; i++) {
      sDv.setUint32(i * 4, supportedAtoms[i], true);
    }
    rootProps.set(netSupportedAtom, {
      type: 4, // ATOM
      format: 32,
      data: supportedBuf,
    });

    // Desktops
    const numDskBuf = new Uint8Array(4);
    new DataView(numDskBuf.buffer).setUint32(0, 1, true);
    rootProps.set(netNumDesktopsAtom, {
      type: 6, // CARDINAL
      format: 32,
      data: numDskBuf,
    });

    const curDskBuf = new Uint8Array(4);
    new DataView(curDskBuf.buffer).setUint32(0, 0, true);
    rootProps.set(netCurrentDesktopAtom, {
      type: 6, // CARDINAL
      format: 32,
      data: curDskBuf,
    });

    const actWinBuf = new Uint8Array(4);
    new DataView(actWinBuf.buffer).setUint32(0, 0, true);
    rootProps.set(netActiveWindowAtom, {
      type: 33, // WINDOW
      format: 32,
      data: actWinBuf,
    });

    const root: X11Window = {
      id: this.rootWindowId,
      clientId: 0,
      parentId: 0,
      children: [wmCheckWinId],
      x: 0,
      y: 0,
      width: this.screenWidth,
      height: this.screenHeight,
      borderWidth: 0,
      windowClass: 1, // InputOutput
      mapped: true,
      eventMask: 0,
      allEventMasks: 0,
      clientEventMasks: new Map(),
      properties: rootProps,
      title: 'Desktop Root Window',
      canvas,
      ctx,
      isTopLevel: false,
    };
    this.windows.set(this.rootWindowId, root);

    // WM check window
    const wmCheckProps = new Map<number, X11Property>();
    wmCheckProps.set(netSupportingWmCheckAtom, {
      type: 33, // WINDOW
      format: 32,
      data: wmCheckBuf,
    });
    wmCheckProps.set(netWmNameAtom, {
      type: utf8Atom,
      format: 8,
      data: new TextEncoder().encode('x-svelte'),
    });

    const wmCheckCanvas = document.createElement('canvas');
    wmCheckCanvas.width = 1;
    wmCheckCanvas.height = 1;
    const wmCheckWin: X11Window = {
      id: wmCheckWinId,
      clientId: 0,
      parentId: this.rootWindowId,
      children: [],
      x: 0,
      y: 0,
      width: 1,
      height: 1,
      borderWidth: 0,
      windowClass: 1,
      mapped: true,
      eventMask: 0,
      allEventMasks: 0,
      clientEventMasks: new Map(),
      properties: wmCheckProps,
      title: 'x-svelte',
      canvas: wmCheckCanvas,
      ctx: wmCheckCanvas.getContext('2d')!,
      isTopLevel: false,
    };
    this.windows.set(wmCheckWinId, wmCheckWin);

    // Virtual Clipboard Window for bidirectional clipboard bridging
    const clipCanvas = document.createElement('canvas');
    clipCanvas.width = 1;
    clipCanvas.height = 1;
    const clipWin: X11Window = {
      id: this.clipboardWindowId,
      clientId: 0,
      parentId: this.rootWindowId,
      children: [],
      x: 0,
      y: 0,
      width: 1,
      height: 1,
      borderWidth: 0,
      windowClass: 1,
      mapped: true,
      eventMask: 0,
      allEventMasks: 0,
      clientEventMasks: new Map(),
      properties: new Map(),
      title: 'x-svelte-clipboard',
      canvas: clipCanvas,
      ctx: clipCanvas.getContext('2d')!,
      isTopLevel: false,
    };
    this.windows.set(this.clipboardWindowId, clipWin);
  }

  private initDefaultColormap() {
    const cm: X11Colormap = {
      id: this.defaultColormapId,
      entries: new Map(),
    };
    this.colormaps.set(this.defaultColormapId, cm);
  }

  private resolveWsUrl(wsUrl?: string): string {
    const explicit = wsUrl || this.wsUrl;
    if (explicit) {
      if (explicit.startsWith('ws://') || explicit.startsWith('wss://')) return explicit;
      if (typeof window !== 'undefined') {
        const u = new URL(explicit, window.location.href);
        u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
        return u.toString();
      }
      return explicit;
    }
    if (this.apiBase && typeof window !== 'undefined') {
      const base = this.apiBase.replace(/\/+$/, '');
      const u = new URL(`${base}/ws`, window.location.href);
      u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
      return u.toString();
    }
    const proto = typeof window !== 'undefined' && window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const host = (typeof window !== 'undefined' && window.location.hostname) || 'localhost';
    const rawPort = typeof window !== 'undefined' ? window.location.port : '6080';
    const port = rawPort === '5173' ? '6080' : rawPort;
    const portPart = port ? `:${port}` : '';
    return `${proto}//${host}${portPart}/ws`;
  }

  private loadOrCreateHostSession(normalizedUrl: string): StoredHostSession {
    if (typeof sessionStorage !== 'undefined') {
      try {
        const raw = sessionStorage.getItem(SESSION_STORAGE_PREFIX + normalizedUrl);
        if (raw) {
          const parsed = JSON.parse(raw) as StoredHostSession;
          if (parsed && isValidHexSessionId(parsed.sessionId)) {
            this._sessionKeyUrl = normalizedUrl;
            this._sessionId = parsed.sessionId;
            this._launchedApps = Array.isArray(parsed.launchedApps) ? parsed.launchedApps.slice(0, 20) : [];
            return parsed;
          }
        }
      } catch {}
    }
    this._sessionKeyUrl = normalizedUrl;
    this._sessionId = generateSessionIdHex();
    this._launchedApps = [];
    const created: StoredHostSession = {
      wsUrl: normalizedUrl,
      apiBase: this.apiBase,
      sessionId: this._sessionId,
      updatedAt: Date.now(),
      clientIds: [],
      launchedApps: [],
      windows: [],
    };
    this.saveHostSession(created);
    return created;
  }

  private saveHostSession(entry: StoredHostSession) {
    if (typeof sessionStorage === 'undefined' || !entry.wsUrl) return;
    try {
      sessionStorage.setItem(SESSION_STORAGE_PREFIX + entry.wsUrl, JSON.stringify(entry));
    } catch {}
  }

  public getSessionId(): string {
    return this._sessionId;
  }

  public getResolvedWsUrl(): string {
    return this.resolveWsUrl();
  }

  public getSessionInfo(): StoredHostSession | null {
    const keyUrl = this._sessionKeyUrl || normalizeWsSessionUrl(this.resolveWsUrl());
    if (!keyUrl) return null;
    if (!this._sessionId) {
      return this.loadOrCreateHostSession(keyUrl);
    }
    const windows: StoredWindowProcess[] = [];
    for (const w of this.windows.values()) {
      if (!w.isTopLevel || !w.mapped || w.overrideRedirect || (w.width <= 1 && w.height <= 1)) continue;
      windows.push({
        id: w.id,
        clientId: w.clientId,
        title: w.title,
        x: w.x,
        y: w.y,
        width: w.width,
        height: w.height,
        minimized: Boolean(w.minimized),
        maximized: Boolean(w.maximized),
      });
    }
    return {
      wsUrl: keyUrl,
      apiBase: this.apiBase,
      sessionId: this._sessionId,
      updatedAt: Date.now(),
      clientIds: Array.from(this.clients.keys()),
      launchedApps: this._launchedApps.slice(),
      windows,
    };
  }

  public persistHostSession() {
    const info = this.getSessionInfo();
    if (info) this.saveHostSession(info);
  }

  public recordLaunchedApp(app: string) {
    const name = app.trim();
    if (!name) return;
    this._launchedApps = [name, ...this._launchedApps.filter((a) => a !== name)].slice(0, 20);
    this.persistHostSession();
  }

  public resetState() {
    if (this._ackTimer) {
      clearTimeout(this._ackTimer);
      this._ackTimer = null;
    }
    this.windows = new Map();
    this.pixmaps.clear();
    this.graphicsContexts.clear();
    this.colormaps.clear();
    this.fonts.clear();
    this.clients.clear();
    this.selections.clear();
    this.xiRawMotionClients.clear();
    this.xkbEventClients.clear();
    this.randrEventMasks.clear();
    this.clipboardIncr.clear();
    this.pressedKeycodes.clear();
    this.atoms = new AtomTable();
    this.activeWindowId = null;
    this.inputFocusWindowId = null;
    this.lastHoverWindowId = null;
    this.pointerGrab = null;
    this.keyboardGrab = null;
    this.pendingPrintJobs = [];
    this.sessionSuperseded = false;
    this.nextZIndex = 10;
    this.walSeq = 0n;
    this.lastAckedWalSeq = 0n;
    this.lastCheckpointedWalSeq = 0n;
    this.restoreLastAckedWalSeq = 0n;
    this.suppressOutbound = false;
    this.isRestoring = false;
    this.isProcessingFrames = false;
    this.pendingWsFrames = [];
    this.stateDirty = false;
    this._rxWindow = 0;
    this._txWindow = 0;
    this._rxTotal = 0;
    this._txTotal = 0;
    this.bandwidth = { rxBps: 0, txBps: 0, rxTotal: 0, txTotal: 0 };
    importRenderState(this, null);
    resetGLXState(this);
    resetExtensionState(this);
    this.initRootWindow();
    this.initDefaultColormap();
    this.notifyGeomChange();
  }

  public connect(wsUrl?: string) {
    if (this._destroyed) return;
    this._manualDisconnect = false;
    this.sessionSuperseded = false;
    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }

    const baseUrl = this.resolveWsUrl(wsUrl);
    const normalizedKey = normalizeWsSessionUrl(baseUrl);
    const url = baseUrl.includes('compress=')
      ? baseUrl
      : `${baseUrl}${baseUrl.includes('?') ? '&' : '?'}compress=zstd`;

    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      if (this._activeWsUrl === url) {
        return;
      }
      // Switching to a different host URL: checkpoint old session, tear down, and reset local X11 state
      this.flushSession();
      this.disconnect();
      this._manualDisconnect = false;
      this.resetState();
    }

    const hostSession = this.loadOrCreateHostSession(normalizedKey);
    this._activeWsUrl = url;
    this.addLog(`Connecting to bridge WebSocket: ${url}`, 'info');

    const socket = new WebSocket(url, [`${WS_SESSION_PROTOCOL_PREFIX}${hostSession.sessionId}`]);
    this.ws = socket;
    this.ws.binaryType = 'arraybuffer';

    if (typeof window !== 'undefined' && !this._bwTimer) {
      this._bwTimer = setInterval(() => {
        this.bandwidth = {
          rxBps: this._rxWindow,
          txBps: this._txWindow,
          rxTotal: this._rxTotal,
          txTotal: this._txTotal,
        };
        this._rxWindow = 0;
        this._txWindow = 0;
      }, 1000);
    }

    if (typeof window !== 'undefined' && !this._checkpointTimer) {
      this._checkpointTimer = setInterval(() => {
        this.sendCheckpoint();
      }, 30000);
    }

    if (typeof window !== 'undefined' && !this._lifecycleBound) {
      this._lifecycleBound = true;
      window.addEventListener('pagehide', this._onPageHide);
      document.addEventListener('visibilitychange', this._onVisibilityChange);
    }

    socket.onopen = () => {
      if (this.ws !== socket) return;
      this.connected = true;
      this.walSeq = 0n;
      this.lastAckedWalSeq = 0n;
      this.lastCheckpointedWalSeq = 0n;
      this.restoreLastAckedWalSeq = 0n;
      this.suppressOutbound = false;
      this.isRestoring = false;
      this.isProcessingFrames = false;
      this.pendingWsFrames = [];
      this.addLog('Connected to X11 WebSocket bridge!', 'info');
    };

    socket.onclose = (event) => {
      if (this.ws !== socket) return;
      this.connected = false;
      if (this._manualDisconnect || this._destroyed) {
        return;
      }
      if (event.code === 4001 || event.code === 4003 || event.code === 1008) {
        this.sessionSuperseded = true;
        this.addLog(`Session closed (${event.code}: ${event.reason || 'superseded by another tab'}). Reconnect paused.`, 'warn');
        return;
      }
      this.addLog('Disconnected from X11 bridge. Reconnecting in 3s...', 'warn');
      this._reconnectTimer = setTimeout(() => {
        this._reconnectTimer = null;
        this.connect(wsUrl);
      }, 3000);
    };

    socket.onerror = (err) => {
      if (this.ws !== socket) return;
      this.addLog(`WebSocket error: ${err}`, 'error');
    };

    socket.onmessage = async (event) => {
      if (this.ws !== socket) return;
      let data: Uint8Array;
      if (event.data instanceof ArrayBuffer) {
        data = new Uint8Array(event.data);
      } else if (event.data instanceof Blob) {
        data = new Uint8Array(await event.data.arrayBuffer());
      } else {
        return;
      }
      if (data.length < 2) return;
      this._rxWindow += data.length;
      this._rxTotal += data.length;

      // shortcut: browser-to-server frames stay uncompressed (fzstd is decode-only); upgrade to a WASM zstd encoder if outbound checkpoints become bandwidth-bound
      if (data[0] === BRIDGE_MSG.Zstd) {
        try {
          data = zstdDecompress(data.subarray(1));
        } catch (err) {
          this.addLog(`Failed to decompress zstd frame: ${err}`, 'error');
          return;
        }
      }
      if (data.length < 5) return;

      this.pendingWsFrames.push(data);
      if (!this.isProcessingFrames) {
        void this.drainWsFrames();
      }
    };
  }

  private async drainWsFrames() {
    if (this.isProcessingFrames) return;
    this.isProcessingFrames = true;
    try {
      while (this.pendingWsFrames.length > 0) {
        const next = this.pendingWsFrames.shift()!;
        await this.processWsFrame(next);
      }
    } finally {
      this.isProcessingFrames = false;
    }
  }

  private async handleImageBlit(frame: Extract<BridgeCoreFrame, { kind: 'ImageBlit' }>) {
    const client = this.clients.get(frame.clientId);
    if (client) {
      client.sequenceNumber = (client.sequenceNumber + 1) & 0xffff;
    }

    const ctx = this.getDrawableCtx(frame.drawableId);
    if (!ctx || frame.width <= 0 || frame.height <= 0) return;

    const mime = frame.codec === 1 ? 'image/jpeg' : frame.codec === 2 ? 'image/webp' : 'image/png';
    try {
      const blob = new Blob([new Uint8Array(frame.encoded)], { type: mime });
      const bitmap = await createImageBitmap(blob);
      const offset = this.getDrawableOffset(frame.drawableId);
      const gc = this.graphicsContexts.get(frame.gcId);
      this.withDrawableClip(ctx, frame.drawableId, gc, () => {
        ctx.drawImage(bitmap, offset.x + frame.dstX, offset.y + frame.dstY, frame.width, frame.height);
      });
      bitmap.close();
      const win = this.windows.get(frame.drawableId);
      if (win) {
        this.applyShapeMask(this.getTopLevelWindow(win));
      }
    } catch (err) {
      this.addLog(`ImageBlit decode failed for 0x${frame.drawableId.toString(16)}: ${err}`, 'warn');
    }
  }

  private async dispatchCoreFrame(frame: BridgeCoreFrame) {
    switch (frame.kind) {
      case 'Connect':
        this.handleClientConnect(frame.clientId);
        return;
      case 'Data':
        this.handleClientData(frame.clientId, frame.payload);
        return;
      case 'Disconnect':
        this.handleClientDisconnect(frame.clientId);
        return;
      case 'ImageBlit':
        await this.handleImageBlit(frame);
        return;
    }
  }

  private async processWsFrame(data: Uint8Array) {
    const frame = decodeBridgeFrame(data);
    if (!frame) return;

    switch (frame.kind) {
      case 'Connect':
      case 'Data':
      case 'Disconnect':
      case 'ImageBlit':
        this.walSeq += 1n;
        await this.dispatchCoreFrame(frame);
        if (data.length >= 256 * 1024) {
          this.sendWalAck();
        } else {
          this.scheduleAck();
        }
        if (this.walSeq - this.lastCheckpointedWalSeq >= 4000n && Date.now() - this._lastCheckpointAt >= 30000) {
          this.sendCheckpoint();
        }
        return;

      case 'Restore':
        this.isRestoring = true;
        this.walSeq = frame.checkpointSeq;
        this.lastCheckpointedWalSeq = frame.checkpointSeq;
        this.lastAckedWalSeq = frame.lastAckedWalSeq;
        this.restoreLastAckedWalSeq = frame.lastAckedWalSeq;
        try {
          await this.importSnapshotBytes(frame.snapshot);
        } catch (err) {
          this.addLog(`Checkpoint restore failed: ${err}`, 'error');
        } finally {
          this.isRestoring = false;
        }
        return;

      case 'WalFrame':
        this.walSeq = frame.walSeq;
        this.suppressOutbound = frame.walSeq <= this.restoreLastAckedWalSeq;
        await this.dispatchCoreFrame(frame.inner);
        return;

      case 'PrintJob':
        try {
          const job = JSON.parse(new TextDecoder().decode(frame.rawJson)) as {
            id: string;
            title: string;
            url: string;
            bytes: number;
          };
          if (job && job.id && job.url) {
            const base = this.apiBase.replace(/\/+$/, '');
            const resolvedJob = {
              ...job,
              url: base && job.url.startsWith('/') ? `${base}${job.url}` : job.url,
            };
            this.pendingPrintJobs = [resolvedJob, ...this.pendingPrintJobs.filter((j) => j.id !== resolvedJob.id)].slice(0, 5);
            this.addLog(`Print job ready: ${resolvedJob.title} (${resolvedJob.bytes} bytes)`, 'info');
            if (this.autoPrint) {
              void this.triggerBrowserPrint(resolvedJob);
            }
          }
        } catch (err) {
          this.addLog(`Invalid print job payload: ${err}`, 'warn');
        }
        return;

      case 'RestoreDone':
        this.suppressOutbound = false;
        this.walSeq = frame.currentWalSeq;
        this.windows = new Map(this.windows);
        this.notifyGeomChange();
        this.sendWalAck();
        this.exposeAllMappedWindows();
        this.persistHostSession();
        this.addLog(
          `Session restored (walSeq=${frame.currentWalSeq}, clients=${this.clients.size}, windows=${this.windows.size})`,
          'info'
        );
        return;
    }
  }

  public disconnect() {
    this._manualDisconnect = true;
    this._activeWsUrl = '';
    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
    if (this.ws) {
      const ws = this.ws;
      this.ws = null;
      try {
        ws.close();
      } catch {}
    }
    this.connected = false;
  }

  public destroy() {
    this._destroyed = true;
    this.disconnect();
    if (this._bwTimer) {
      clearInterval(this._bwTimer);
      this._bwTimer = null;
    }
    if (this._checkpointTimer) {
      clearInterval(this._checkpointTimer);
      this._checkpointTimer = null;
    }
    if (this._ackTimer) {
      clearTimeout(this._ackTimer);
      this._ackTimer = null;
    }
    if (this._logFlushTimer) {
      clearTimeout(this._logFlushTimer);
      this._logFlushTimer = null;
    }
    if (this._rawMotionTimer) {
      clearTimeout(this._rawMotionTimer);
      this._rawMotionTimer = null;
    }
    if (typeof window !== 'undefined' && this._lifecycleBound) {
      this._lifecycleBound = false;
      window.removeEventListener('pagehide', this._onPageHide);
      document.removeEventListener('visibilitychange', this._onVisibilityChange);
    }
  }

  public dismissPrintJob(id: string) {
    this.pendingPrintJobs = this.pendingPrintJobs.filter((j) => j.id !== id);
  }

  public async triggerBrowserPrint(job: { id: string; title: string; url: string }) {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    try {
      const res = await fetch(job.url, { credentials: 'same-origin' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      const blobUrl = URL.createObjectURL(blob);
      const iframe = document.createElement('iframe');
      iframe.style.position = 'fixed';
      iframe.style.right = '0';
      iframe.style.bottom = '0';
      iframe.style.width = '0';
      iframe.style.height = '0';
      iframe.style.border = '0';
      iframe.src = blobUrl;

      let cleaned = false;
      const cleanup = () => {
        if (cleaned) return;
        cleaned = true;
        iframe.remove();
        URL.revokeObjectURL(blobUrl);
      };

      iframe.onload = () => {
        try {
          iframe.contentWindow?.addEventListener('afterprint', cleanup, { once: true });
          iframe.contentWindow?.focus();
          iframe.contentWindow?.print();
        } catch {
          // Fallback: user can click Print / Open PDF in the toast
        }
        setTimeout(cleanup, 60000);
      };
      document.body.appendChild(iframe);
    } catch (err) {
      this.addLog(`Failed to load print job ${job.title}: ${err}`, 'warn');
    }
  }

  private exposeAllMappedWindows() {
    for (const win of this.windows.values()) {
      if (!win.mapped || win.clientId === 0 || win.windowClass !== 1) continue;
      this.sendEventToMask(win, EVENT_MASKS.Exposure, (seq) =>
        serializeExpose(seq, win.id, 0, 0, win.width, win.height)
      );
    }
  }

  private scheduleAck() {
    if (this._ackTimer) return;
    this._ackTimer = setTimeout(() => {
      this._ackTimer = null;
      this.sendWalAck();
    }, 16);
  }

  private sendWalAck() {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || this.isRestoring) return;
    if (this.walSeq <= this.lastAckedWalSeq) return;
    const pkt = new Uint8Array(9);
    pkt[0] = 4; // MsgAck
    new DataView(pkt.buffer).setBigUint64(1, this.walSeq, false);
    this.ws.send(pkt);
    this.lastAckedWalSeq = this.walSeq;
  }

  public flushSession() {
    this.persistHostSession();
    this.sendWalAck();
    this.sendCheckpoint(true);
  }

  public sendCheckpoint(force = false) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || this.isRestoring) return;
    if (this.walSeq === 0n) return;
    if (!force && !this.stateDirty && this.walSeq <= this.lastCheckpointedWalSeq) return;

    try {
      const snap = this.exportSnapshotBytes();
      const pkt = new Uint8Array(9 + snap.length);
      pkt[0] = 5; // MsgCheckpoint
      new DataView(pkt.buffer).setBigUint64(1, this.walSeq, false);
      pkt.set(snap, 9);
      this.ws.send(pkt);
      this.lastCheckpointedWalSeq = this.walSeq;
      this._lastCheckpointAt = Date.now();
      this.stateDirty = false;
      if (this.walSeq > this.lastAckedWalSeq) {
        this.lastAckedWalSeq = this.walSeq;
      }
    } catch (err) {
      this.addLog(`Checkpoint export failed: ${err}`, 'warn');
    }
  }

  private bytesToBase64(bytes: Uint8Array): string {
    let bin = '';
    for (let i = 0; i < bytes.length; i += 8192) {
      bin += String.fromCharCode(...bytes.subarray(i, i + 8192));
    }
    return btoa(bin);
  }

  private base64ToBytes(b64: string): Uint8Array {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  public exportSnapshotBytes(): Uint8Array {
    const clients = Array.from(this.clients.values()).map((c) => ({
      id: c.id,
      resourceIdBase: c.resourceIdBase,
      resourceIdMask: c.resourceIdMask,
      sequenceNumber: c.sequenceNumber,
      lastSeq: c.lastSeq,
      handshakeDone: c.handshakeDone,
      byteOrder: c.byteOrder,
      isLE: c.isLE,
      bufferB64: c.buffer.length > 0 ? this.bytesToBase64(c.buffer) : '',
    }));

    const windows = Array.from(this.windows.values()).map((w) => ({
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
          dataB64: prop.data.length > 0 ? this.bytesToBase64(prop.data) : '',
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

    const pixmaps = Array.from(this.pixmaps.values()).map((p) => ({
      id: p.id,
      width: p.width,
      height: p.height,
      depth: p.depth,
      dataUrl: p.canvas && typeof p.canvas.toDataURL === 'function' ? p.canvas.toDataURL('image/png') : undefined,
    }));

    const colormaps = Array.from(this.colormaps.values()).map((cm) => ({
      id: cm.id,
      entries: Array.from(cm.entries.entries()),
    }));

    const snapshot = {
      v: 1,
      atoms: this.atoms.exportState(),
      render: exportRenderState(this),
      clients,
      windows,
      pixmaps,
      graphicsContexts: Array.from(this.graphicsContexts.entries()),
      colormaps,
      fonts: Array.from(this.fonts.entries()),
      selections: Array.from(this.selections.entries()),
      randrEventMasks: Array.from(this.randrEventMasks.entries()),
      xiRawMotionClients: Array.from(this.xiRawMotionClients.values()),
      activeWindowId: this.activeWindowId,
      inputFocusWindowId: this.inputFocusWindowId,
      nextZIndex: this.nextZIndex,
      clipboardText: this.clipboardText,
      hostClipboardText: this.hostClipboardText,
    };

    return new TextEncoder().encode(JSON.stringify(snapshot));
  }

  private drawDataUrlToCanvas(ctx: CanvasRenderingContext2D, dataUrl: string): Promise<void> {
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

  public async importSnapshotBytes(bytes: Uint8Array): Promise<void> {
    this.pointerGrab = null;
    this.keyboardGrab = null;
    this.lastHoverWindowId = null;

    if (bytes.length === 0) {
      this.windows.clear();
      this.pixmaps.clear();
      this.graphicsContexts.clear();
      this.colormaps.clear();
      this.fonts.clear();
      this.clients.clear();
      this.selections.clear();
      this.randrEventMasks.clear();
      this.xiRawMotionClients.clear();
      importRenderState(this, null);
      this.initRootWindow();
      this.initDefaultColormap();
      return;
    }

    const snap = JSON.parse(new TextDecoder().decode(bytes)) as {
      v: number;
      atoms?: { nextId: number; custom: Array<[string, number]> };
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
      this.atoms.importState(snap.atoms);
    }
    importRenderState(this, snap.render || null);

    this.clients.clear();
    for (const c of snap.clients || []) {
      this.clients.set(c.id, {
        id: c.id,
        resourceIdBase: c.resourceIdBase,
        resourceIdMask: c.resourceIdMask,
        sequenceNumber: c.sequenceNumber,
        lastSeq: c.lastSeq,
        handshakeDone: c.handshakeDone,
        byteOrder: c.byteOrder,
        isLE: c.isLE,
        buffer: c.bufferB64 ? this.base64ToBytes(c.bufferB64) : new Uint8Array(0),
      });
    }

    this.graphicsContexts.clear();
    for (const [id, gc] of snap.graphicsContexts || []) {
      this.graphicsContexts.set(id, gc);
    }

    this.colormaps.clear();
    for (const cm of snap.colormaps || []) {
      this.colormaps.set(cm.id, { id: cm.id, entries: new Map(cm.entries) });
    }
    if (!this.colormaps.has(this.defaultColormapId)) {
      this.initDefaultColormap();
    }

    this.fonts.clear();
    for (const [id, font] of snap.fonts || []) {
      this.fonts.set(id, font);
    }

    this.selections.clear();
    for (const [atom, sel] of snap.selections || []) {
      this.selections.set(atom, sel);
    }

    this.randrEventMasks.clear();
    for (const [cid, mask] of snap.randrEventMasks || []) {
      this.randrEventMasks.set(cid, mask);
    }

    this.xiRawMotionClients.clear();
    for (const cid of snap.xiRawMotionClients || []) {
      this.xiRawMotionClients.add(cid);
    }

    const imageLoads: Promise<void>[] = [];

    this.pixmaps.clear();
    for (const p of snap.pixmaps || []) {
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, p.width);
      canvas.height = Math.max(1, p.height);
      const ctx = canvas.getContext('2d')!;
      if (p.depth === 1) (ctx as any).__x11Depth = 1;
      this.pixmaps.set(p.id, { id: p.id, width: p.width, height: p.height, depth: p.depth, canvas, ctx });
      if (p.dataUrl) {
        imageLoads.push(this.drawDataUrlToCanvas(ctx, p.dataUrl));
      }
    }

    const restoredWindows = new Map<XID, X11Window>();
    for (const w of snap.windows || []) {
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, w.width);
      canvas.height = Math.max(1, w.height);
      const ctx = canvas.getContext('2d')!;
      let shapeMaskCanvas: HTMLCanvasElement | undefined;
      if (w.shapeMaskUrl) {
        shapeMaskCanvas = document.createElement('canvas');
        shapeMaskCanvas.width = Math.max(1, w.width);
        shapeMaskCanvas.height = Math.max(1, w.height);
        imageLoads.push(this.drawDataUrlToCanvas(shapeMaskCanvas.getContext('2d')!, w.shapeMaskUrl));
      }
      const props = new Map<number, X11Property>();
      for (const [atom, prop] of w.properties || []) {
        props.set(atom, {
          type: prop.type,
          format: prop.format,
          data: prop.dataB64 ? this.base64ToBytes(prop.dataB64) : new Uint8Array(0),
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
          ? new Map(
              w.xi2EventMasks.map(([cid, dm]: [number, Array<[number, number]>]) => [cid, new Map(dm)])
            )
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
        imageLoads.push(this.drawDataUrlToCanvas(ctx, w.canvasUrl));
      } else if (w.backgroundPixel !== undefined && !w.shaped && !w.overrideRedirect) {
        ctx.fillStyle = pixelToHex(w.backgroundPixel);
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      }
    }

    this.windows = restoredWindows;
    if (!this.windows.has(this.rootWindowId)) {
      this.initRootWindow();
    }

    this.activeWindowId = snap.activeWindowId ?? null;
    this.inputFocusWindowId = snap.inputFocusWindowId ?? null;
    this.nextZIndex = snap.nextZIndex ?? 10;
    this.clipboardText = snap.clipboardText ?? '';
    this.hostClipboardText = snap.hostClipboardText ?? '';

    if (imageLoads.length > 0) {
      await Promise.all(imageLoads);
    }
  }

  public sendToClient(clientId: number, data: Uint8Array) {
    if (this.suppressOutbound) return;
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const packet = new Uint8Array(5 + data.length);
    packet[0] = 2; // MSG_DATA
    const view = new DataView(packet.buffer);
    view.setUint32(1, clientId, false);
    packet.set(data, 5);
    this.ws.send(packet);
    this._txWindow += packet.length;
    this._txTotal += packet.length;
  }

  public sendEventToMask(win: X11Window, mask: number, buildPacket: (seq: number) => Uint8Array, excludeClients?: Set<number>) {
    const sentClients = new Set<number>();
    if (win.clientEventMasks) {
      for (const [cid, cMask] of win.clientEventMasks.entries()) {
        if ((cMask & mask) !== 0 && !excludeClients?.has(cid)) {
          const c = this.clients.get(cid);
          if (c) {
            this.sendToClient(cid, buildPacket(c.sequenceNumber));
            sentClients.add(cid);
          }
        }
      }
    }
    if (!sentClients.has(win.clientId) && !excludeClients?.has(win.clientId) && (win.eventMask & mask) !== 0) {
      const c = this.clients.get(win.clientId);
      if (c) {
        this.sendToClient(c.id, buildPacket(c.sequenceNumber));
      }
    }
  }

  private getXI2ClientsForEvent(win: X11Window, evtype: number, deviceId: number): number[] {
    if (!win.xi2EventMasks || win.xi2EventMasks.size === 0) return [];
    const bit = 1 << evtype;
    const result: number[] = [];
    for (const [cid, devMap] of win.xi2EventMasks.entries()) {
      const combined = (devMap.get(0) ?? 0) | (devMap.get(1) ?? 0) | (devMap.get(deviceId) ?? 0);
      if ((combined & bit) !== 0) {
        result.push(cid);
      }
    }
    return result;
  }

  private hasXI2EventMask(win: X11Window, evtype: number, deviceId: number): boolean {
    return this.getXI2ClientsForEvent(win, evtype, deviceId).length > 0;
  }

  private sendCrossingEvent(
    win: X11Window,
    isEnter: boolean,
    time: number,
    rootX: number,
    rootY: number,
    state: number
  ) {
    const xiEvtype = isEnter ? XI2_EVENTS.Enter : XI2_EVENTS.Leave;
    const coreMask = isEnter ? EVENT_MASKS.EnterWindow : EVENT_MASKS.LeaveWindow;
    const origin = this.getWindowRootOrigin(win);
    const winRelX = rootX - origin.x;
    const winRelY = rootY - origin.y;

    const xiClients = new Set<number>();
    for (const cid of this.getXI2ClientsForEvent(win, xiEvtype, 2)) {
      const c = this.clients.get(cid);
      if (c) {
        this.sendToClient(
          cid,
          serializeXICrossingEvent(
            xiEvtype,
            2,
            c.sequenceNumber,
            time,
            this.rootWindowId,
            win.id,
            0,
            rootX,
            rootY,
            winRelX,
            winRelY,
            state,
            0,
            3,
            this.inputFocusWindowId === win.id,
            c.byteOrder !== 'big'
          )
        );
        xiClients.add(cid);
      }
    }

    this.sendEventToMask(
      win,
      coreMask,
      (seq) =>
        serializeCrossingEvent(
          isEnter,
          seq,
          time,
          this.rootWindowId,
          win.id,
          0,
          rootX,
          rootY,
          winRelX,
          winRelY,
          state
        ),
      xiClients
    );
  }

  public sendFocusEvent(win: X11Window, isIn: boolean) {
    const xiEvtype = isIn ? XI2_EVENTS.FocusIn : XI2_EVENTS.FocusOut;
    const time = (typeof performance !== 'undefined' ? performance.now() : Date.now()) >>> 0;
    const rootX = Math.round(this.rootPointerX);
    const rootY = Math.round(this.rootPointerY);
    const origin = this.getWindowRootOrigin(win);
    const state = this.getKeyboardModifierState() | (this.pointerButtons & 0x1f00);

    const xiClients = new Set<number>();
    for (const cid of this.getXI2ClientsForEvent(win, xiEvtype, 3)) {
      const c = this.clients.get(cid);
      if (c) {
        this.sendToClient(
          cid,
          serializeXICrossingEvent(
            xiEvtype,
            3,
            c.sequenceNumber,
            time,
            this.rootWindowId,
            win.id,
            0,
            rootX,
            rootY,
            rootX - origin.x,
            rootY - origin.y,
            state,
            0,
            3,
            isIn,
            c.byteOrder !== 'big'
          )
        );
        xiClients.add(cid);
      }
    }

    this.sendEventToMask(
      win,
      EVENT_MASKS.FocusChange,
      (seq) => serializeFocusEvent(isIn, seq, win.id),
      xiClients
    );
  }

  public notifyPropertyChange(win: X11Window, atom: number, state: number) {
    const now = Date.now() & 0xffffffff;
    this.sendEventToMask(win, EVENT_MASKS.PropertyChange, (seq) =>
      serializePropertyNotify(seq, win.id, atom, now, state)
    );
  }

  public destroyWindowInternal(wid: number) {
    // Per X11 protocol spec, DestroyWindow on a root window has no effect.
    if (wid === this.rootWindowId) return;
    if (this.pointerGrab?.grabWindowId === wid) {
      this.pointerGrab = null;
    }
    if (this.keyboardGrab?.grabWindowId === wid) {
      this.keyboardGrab = null;
    }
    if (this.activeWindowId === wid) {
      this.activeWindowId = null;
    }
    if (this.inputFocusWindowId === wid) {
      this.inputFocusWindowId = null;
    }
    if (this.lastHoverWindowId === wid) {
      this.lastHoverWindowId = null;
    }
    const win = this.windows.get(wid);
    if (!win) return;
    for (const childId of [...win.children]) {
      this.destroyWindowInternal(childId);
    }
    const parent = this.windows.get(win.parentId);
    if (parent) {
      parent.children = parent.children.filter((id) => id !== wid);
    }
    this.windows.delete(wid);
  }

  private handleClientConnect(clientId: number) {
    this.addLog(`New X11 client connected: #${clientId}`, 'info');
    const client: X11ClientConnection = {
      id: clientId,
      resourceIdBase: clientId << 21,
      resourceIdMask: 0x001fffff,
      sequenceNumber: 0,
      handshakeDone: false,
      byteOrder: 'little',
      buffer: new Uint8Array(0),
    };
    this.clients.set(clientId, client);
  }

  private handleClientDisconnect(clientId: number) {
    this.addLog(`X11 client #${clientId} disconnected`, 'info');
    if (this.pointerGrab?.clientId === clientId) {
      this.pointerGrab = null;
    }
    if (this.keyboardGrab?.clientId === clientId) {
      this.keyboardGrab = null;
    }
    // Remove client windows
    const toRemove: XID[] = [];
    for (const [id, win] of this.windows.entries()) {
      if (win.clientId === clientId) {
        toRemove.push(id);
      }
    }
    for (const id of toRemove) {
      this.windows.delete(id);
    }
    for (const win of this.windows.values()) {
      win.xi2EventMasks?.delete(clientId);
      win.clientEventMasks?.delete(clientId);
    }
    if (this.activeWindowId && toRemove.includes(this.activeWindowId)) {
      this.activeWindowId = null;
    }
    if (this.inputFocusWindowId && toRemove.includes(this.inputFocusWindowId)) {
      this.inputFocusWindowId = null;
    }
    if (this.lastHoverWindowId && toRemove.includes(this.lastHoverWindowId)) {
      this.lastHoverWindowId = null;
    }
    this.clients.delete(clientId);
    this.xiRawMotionClients.delete(clientId);
    this.xkbEventClients.delete(clientId);
    // Trigger reactivity only when windows were actually removed
    if (toRemove.length > 0) {
      this.windows = new Map(this.windows);
    }
  }

  private handleClientData(clientId: number, chunk: Uint8Array) {
    let client = this.clients.get(clientId);
    if (!client) {
      this.handleClientConnect(clientId);
      client = this.clients.get(clientId)!;
    }

    // Append chunk to client buffer (zero-copy fast path when empty)
    if (client.buffer.length === 0) {
      client.buffer = chunk;
    } else {
      const merged = new Uint8Array(client.buffer.length + chunk.length);
      merged.set(client.buffer, 0);
      merged.set(chunk, client.buffer.length);
      client.buffer = merged;
    }

    // 1. Process Connection Setup Handshake if not done yet
    if (!client.handshakeDone) {
      if (client.buffer.length < 12) return;
      const reader = new BinaryReader(client.buffer, 0, true);
      const byteOrder = reader.readCard8();
      client.byteOrder = byteOrder === 0x42 ? 'big' : 'little';
      reader.setLittleEndian(client.byteOrder === 'little');

      reader.skip(1); // unused
      const major = reader.readCard16();
      const minor = reader.readCard16();
      const authNameLen = reader.readCard16();
      const authDataLen = reader.readCard16();
      const padAuthName = (authNameLen + 3) & ~3;
      const padAuthData = (authDataLen + 3) & ~3;
      const totalSetupReqLen = 12 + padAuthName + padAuthData;

      if (client.buffer.length < totalSetupReqLen) {
        return; // wait for more bytes
      }

      this.addLog(`Handshake request from client #${clientId}: X${major}.${minor} (${client.byteOrder}-endian)`, 'x11');

      // Consume setup request
      client.buffer = client.buffer.subarray(totalSetupReqLen);
      client.handshakeDone = true;

      // Send Setup Reply
      const setupReply = buildConnectionSetupReply(
        clientId,
        this.rootWindowId,
        this.defaultColormapId,
        this.rootVisualId,
        this.screenWidth,
        this.screenHeight
      );
      this.sendToClient(clientId, setupReply);
      this.addLog(`Sent Setup Reply to client #${clientId} (${setupReply.length} bytes)`, 'x11');
    }

    // 2. Process framed X11 requests
    const isLE = client.byteOrder === 'little';
    while (client.buffer.length >= 4) {
      const view = new DataView(client.buffer.buffer, client.buffer.byteOffset, client.buffer.byteLength);
      const opcode = view.getUint8(0);
      const dataByte = view.getUint8(1);
      const lengthWords = view.getUint16(2, isLE);

      if (lengthWords === 0) {
        // Extended length request (BIG-REQUESTS)
        if (client.buffer.length < 8) break;
        const extLength = view.getUint32(4, isLE);
        const reqBytes = extLength * 4;
        const MAX_X11_REQUEST_BYTES = 16 * 1024 * 1024;
        if (extLength < 2 || reqBytes > MAX_X11_REQUEST_BYTES) {
          this.addLog(`[X11] Invalid BIG-REQUESTS length: ${extLength}`, 'error');
          client.buffer = new Uint8Array(0);
          break;
        }
        if (client.buffer.length < reqBytes) break;
        const requestData = client.buffer.subarray(0, reqBytes);
        client.buffer = client.buffer.subarray(reqBytes);
        client.sequenceNumber = (client.sequenceNumber + 1) & 0xffff;
        try {
          // BIG-REQUESTS prepends a 4-byte extended length after the 4-byte header,
          // so payload body starts at byte 8. Pass subarray(4) so handlers reading
          // from offset 4 (BinaryReader & payload.subarray(8..)) work identically.
          this.dispatchRequest(client, opcode, dataByte, requestData.subarray(4));
        } catch (err) {
          console.error(`Error dispatching opcode ${opcode}:`, err);
          this.addLog(`Error dispatching opcode ${opcode}: ${err}`, 'error');
        }
        continue;
      }

      const reqBytes = lengthWords * 4;
      if (client.buffer.length < reqBytes) {
        break; // Wait for full packet
      }

      const requestData = client.buffer.subarray(0, reqBytes);
      client.buffer = client.buffer.subarray(reqBytes);
      client.sequenceNumber = (client.sequenceNumber + 1) & 0xffff;

      try {
        this.dispatchRequest(client, opcode, dataByte, requestData);
      } catch (err) {
        console.error(`Error dispatching opcode ${opcode}:`, err);
        this.addLog(`Error dispatching opcode ${opcode}: ${err}`, 'error');
      }
    }
  }

  private dispatchRequest(
    client: X11ClientConnection,
    opcode: number,
    dataByte: number,
    payload: Uint8Array
  ) {
    const isLE = client.byteOrder === 'little';
    const reader = new BinaryReader(payload, 4, isLE);
    const seq = client.sequenceNumber;

    const ctx: X11RequestContext = {
      client,
      opcode,
      dataByte,
      reader,
      seq,
      payload,
      isLE,
    };

    if (!this.opcodeRegistry.dispatch(this, ctx)) {
      this.addLog(`Unhandled opcode: ${opcode} from client #${client.id}`, 'warn');
    }
  }

  public applyGCValues(gc: X11GC, mask: number, reader: BinaryReader) {
    const values: number[] = [];
    for (let i = 0, bit = 1; i < 23; i++, bit <<= 1) {
      if (mask & bit) values.push(reader.readCard32());
    }
    this.applyGCValueList(gc, mask, values);
  }

  public applyGCValueList(gc: X11GC, mask: number, values: number[]) {
    let idx = 0;
    for (let i = 0, bit = 1; i < 23; i++, bit <<= 1) {
      if (!(mask & bit) || idx >= values.length) continue;
      const val = values[idx++];
      switch (bit) {
        case 0x0001: gc.function = val & 0xff; break;
        case 0x0002: gc.planeMask = val; break;
        case 0x0004: gc.foreground = val; break;
        case 0x0008: gc.background = val; break;
        case 0x0010: gc.lineWidth = val & 0xffff; break;
        case 0x0020: gc.lineStyle = val & 0xff; break;
        case 0x0040: gc.capStyle = val & 0xff; break;
        case 0x0080: gc.joinStyle = val & 0xff; break;
        case 0x0100: gc.fillStyle = val & 0xff; break;
        case 0x0200: gc.fillRule = val & 0xff; break;
        case 0x0400: gc.tile = val; break;
        case 0x0800: gc.stipple = val; break;
        case 0x1000: gc.tileStippleXOrigin = val & 0xffff; break;
        case 0x2000: gc.tileStippleYOrigin = val & 0xffff; break;
        case 0x4000: gc.font = val; break;
        case 0x8000: gc.subwindowMode = val & 0xff; break;
        case 0x10000: gc.graphicsExposures = (val & 0xff) !== 0; break;
        case 0x20000: gc.clipXOrigin = val & 0xffff; break;
        case 0x40000: gc.clipYOrigin = val & 0xffff; break;
        case 0x80000:
          gc.clipMask = val;
          gc.clipRects = undefined;
          break;
        case 0x100000: gc.dashOffset = val & 0xffff; break;
        case 0x200000: gc.dashes = val & 0xff; break;
        case 0x400000: gc.arcMode = val & 0xff; break;
      }
    }
  }

  public getTopLevelWindow(win: X11Window): X11Window {
    let cur = win;
    while (!cur.isTopLevel && cur.parentId !== 0 && cur.parentId !== this.rootWindowId) {
      const p = this.windows.get(cur.parentId);
      if (!p) break;
      cur = p;
    }
    return cur;
  }

  public getDrawableOffset(did: XID): { x: number; y: number } {
    const win = this.windows.get(did);
    if (!win) return { x: 0, y: 0 };
    let cur = win;
    let ox = 0;
    let oy = 0;
    while (!cur.isTopLevel && cur.parentId !== 0 && cur.parentId !== this.rootWindowId) {
      ox += cur.x;
      oy += cur.y;
      const p = this.windows.get(cur.parentId);
      if (!p) break;
      cur = p;
    }
    return { x: ox, y: oy };
  }

  private isDrawableViewable(did: XID): boolean {
    let cur = this.windows.get(did);
    if (!cur) return true; // Pixmap or non-window drawable
    while (cur && cur.id !== this.rootWindowId) {
      if (!cur.mapped) return false;
      if (cur.isTopLevel || cur.parentId === 0 || cur.parentId === this.rootWindowId) break;
      cur = this.windows.get(cur.parentId);
    }
    return true;
  }

  private getOccludingSiblings(win: X11Window): Array<{ x: number; y: number; w: number; h: number }> | null {
    let rects: Array<{ x: number; y: number; w: number; h: number }> | null = null;
    let cur: X11Window | undefined = win;
    while (cur && !cur.isTopLevel && cur.parentId !== 0 && cur.parentId !== this.rootWindowId) {
      const parent = this.windows.get(cur.parentId);
      if (!parent) break;
      const idx = parent.children.indexOf(cur.id);
      if (idx !== -1 && idx + 1 < parent.children.length) {
        const pOff = this.getDrawableOffset(parent.id);
        for (let i = idx + 1; i < parent.children.length; i++) {
          const sib = this.windows.get(parent.children[i]);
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

  public needsDrawableClip(
    did: XID,
    gc?: X11GC,
    x?: number,
    y?: number,
    w?: number,
    h?: number
  ): boolean {
    if (gc?.clipRects !== undefined) return true;
    const win = this.windows.get(did);
    if (!win) return false;
    if (!this.isDrawableViewable(did)) return true;
    if (!win.isTopLevel) {
      if (x === undefined || y === undefined || w === undefined || h === undefined) {
        return true;
      }
      if (x < 0 || y < 0 || x + w > win.width || y + h > win.height) {
        return true;
      }
      if (this.getOccludingSiblings(win)) return true;
    }
    if (!gc || gc.subwindowMode === 0) {
      for (const cid of win.children) {
        const c = this.windows.get(cid);
        if (c && c.mapped && c.windowClass !== 2) return true;
      }
    }
    return false;
  }

  public withDrawableClip(
    ctx: CanvasRenderingContext2D,
    did: XID,
    gc: X11GC | undefined,
    fn: () => void
  ): void {
    // Explicit empty clip-rectangle list clips everything out
    if (gc?.clipRects !== undefined && gc.clipRects.length === 0) {
      return;
    }
    if (!this.isDrawableViewable(did)) {
      return;
    }
    if (typeof Path2D === 'undefined' || !ctx.save || !ctx.clip || !ctx.restore) {
      fn();
      return;
    }

    const win = this.windows.get(did);
    const hasGcClip = gc?.clipRects !== undefined && gc.clipRects.length > 0;
    const clipChildren = Boolean(win && (!gc || gc.subwindowMode === 0));
    let mappedChildren: X11Window[] | null = null;
    if (win && clipChildren && win.children.length > 0) {
      for (const cid of win.children) {
        const c = this.windows.get(cid);
        if (c && c.mapped && c.windowClass !== 2 && c.width > 0 && c.height > 0) {
          if (!mappedChildren) mappedChildren = [];
          mappedChildren.push(c);
        }
      }
    }
    const occludingSiblings = win && !win.isTopLevel ? this.getOccludingSiblings(win) : null;

    const needsBoundsClip = Boolean(win && !win.isTopLevel);
    if (!hasGcClip && !mappedChildren && !occludingSiblings && !needsBoundsClip) {
      fn();
      return;
    }

    const off = win ? this.getDrawableOffset(did) : { x: 0, y: 0 };
    ctx.save();
    try {
      if (win && (needsBoundsClip || mappedChildren || occludingSiblings)) {
        const bounds = new Path2D();
        bounds.rect(off.x, off.y, win.width, win.height);
        ctx.clip(bounds);
      }

      if (win && mappedChildren) {
        const wx0 = off.x;
        const wy0 = off.y;
        const wx1 = off.x + win.width;
        const wy1 = off.y + win.height;
        for (const c of mappedChildren) {
          const cx0 = Math.max(wx0, wx0 + c.x);
          const cy0 = Math.max(wy0, wy0 + c.y);
          const cx1 = Math.min(wx1, wx0 + c.x + c.width);
          const cy1 = Math.min(wy1, wy0 + c.y + c.height);
          if (cx1 > cx0 && cy1 > cy0) {
            // Exact set subtraction: winRect \ childRect (handles overlapping siblings cleanly)
            const sub = new Path2D();
            sub.rect(wx0, wy0, win.width, win.height);
            sub.rect(cx0, cy0, cx1 - cx0, cy1 - cy0);
            ctx.clip(sub, 'evenodd');
          }
        }
      }

      if (win && occludingSiblings) {
        const wx0 = off.x;
        const wy0 = off.y;
        const wx1 = off.x + win.width;
        const wy1 = off.y + win.height;
        for (const s of occludingSiblings) {
          const sx0 = Math.max(wx0, s.x);
          const sy0 = Math.max(wy0, s.y);
          const sx1 = Math.min(wx1, s.x + s.w);
          const sy1 = Math.min(wy1, s.y + s.h);
          if (sx1 > sx0 && sy1 > sy0) {
            const sub = new Path2D();
            sub.rect(wx0, wy0, win.width, win.height);
            sub.rect(sx0, sy0, sx1 - sx0, sy1 - sy0);
            ctx.clip(sub, 'evenodd');
          }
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

  public getDrawableCanvas(did: XID): HTMLCanvasElement | null {
    const win = this.windows.get(did);
    if (win) {
      const top = this.getTopLevelWindow(win);
      return top.canvas;
    }
    const pix = this.pixmaps.get(did);
    if (pix) return pix.canvas;
    return null;
  }

  public getDrawableCtx(did: XID): CanvasRenderingContext2D | null {
    const win = this.windows.get(did);
    if (win) {
      const top = this.getTopLevelWindow(win);
      return top.ctx;
    }
    const pix = this.pixmaps.get(did);
    if (pix) return pix.ctx;
    return null;
  }

  // --- Browser DOM Event Handlers -> 32-byte X11 Wire Events ---

  public handlePointerMotion(windowId: XID, e: MouseEvent) {
    this.updateRootPointer(e.clientX, e.clientY, e.buttons);
    const rootX = Math.round(this.rootPointerX);
    const rootY = Math.round(this.rootPointerY);

    let state = this.lockedModifiers & (0x02 | 0x10);
    if (e.buttons & 1) state |= 0x100; // Button1
    if (e.buttons & 4) state |= 0x200; // Button2
    if (e.buttons & 2) state |= 0x400; // Button3
    if (e.shiftKey) state |= 0x01;
    if (e.ctrlKey) state |= 0x04;
    if (e.altKey) state |= 0x08;
    if (e.metaKey) state |= 0x40;

    const time = performance.now() >>> 0;
    const targetWin = this.findWindowAtRoot(rootX, rootY);

    if (this.pointerGrab) {
      const grab = this.pointerGrab;
      const grabWin = this.windows.get(grab.grabWindowId);
      const grabClient = this.clients.get(grab.clientId);
      if (grabWin && grabClient) {
        const motionMask =
          EVENT_MASKS.PointerMotion |
          EVENT_MASKS.PointerMotionHint |
          EVENT_MASKS.Button1Motion |
          EVENT_MASKS.Button2Motion |
          EVENT_MASKS.Button3Motion |
          EVENT_MASKS.Button4Motion |
          EVENT_MASKS.Button5Motion |
          EVENT_MASKS.ButtonMotion;

        const isOwnerWindow = targetWin && targetWin.clientId === grab.clientId;
        let deliveredNormally = false;
        if (grab.ownerEvents && isOwnerWindow) {
          let checkWin: X11Window | null = targetWin;
          while (checkWin && checkWin.id !== 0 && checkWin.id !== this.rootWindowId) {
            if (
              (grab.isXI2 && this.hasXI2EventMask(checkWin, XI2_EVENTS.Motion, 2)) ||
              (!grab.isXI2 && (checkWin.eventMask & motionMask) !== 0)
            ) {
              deliveredNormally = true;
              break;
            }
            if (checkWin.isTopLevel) break;
            checkWin = this.windows.get(checkWin.parentId) || null;
          }
        }

        if (!deliveredNormally) {
          const grabOrigin = this.getWindowRootOrigin(grabWin);
          const winRelX = rootX - grabOrigin.x;
          const winRelY = rootY - grabOrigin.y;
          if (grab.isXI2) {
            const xiMask = grab.xiEventMask ?? 0;
            if ((xiMask & (1 << XI2_EVENTS.Motion)) !== 0 || xiMask === 0) {
              this.sendToClient(
                grabClient.id,
                serializeXIDeviceEvent(
                  XI2_EVENTS.Motion,
                  2,
                  grabClient.sequenceNumber,
                  time,
                  0,
                  this.rootWindowId,
                  grabWin.id,
                  0,
                  rootX,
                  rootY,
                  winRelX,
                  winRelY,
                  state,
                  grabClient.byteOrder !== 'big'
                )
              );
              return;
            }
          } else if ((grab.eventMask & motionMask) !== 0 || grab.eventMask === 0) {
            const packet = serializeMotionNotify(
              grabClient.sequenceNumber,
              time,
              this.rootWindowId,
              grabWin.id,
              0,
              rootX,
              rootY,
              winRelX,
              winRelY,
              state
            );
            this.sendToClient(grabClient.id, packet);
            return;
          }
        }
      } else {
        this.pointerGrab = null;
      }
    }

    // Crossing events (EnterNotify / LeaveNotify + XI_Enter / XI_Leave)
    if (this.lastHoverWindowId !== targetWin.id) {
      if (this.lastHoverWindowId) {
        const prevWin = this.windows.get(this.lastHoverWindowId);
        if (prevWin) {
          this.sendCrossingEvent(prevWin, false, time, rootX, rootY, state);
        }
      }

      this.lastHoverWindowId = targetWin.id;
      this.sendCrossingEvent(targetWin, true, time, rootX, rootY, state);
    }

    // MotionNotify / XI_Motion propagation
    const coreMotionMask = EVENT_MASKS.PointerMotion | EVENT_MASKS.PointerMotionHint;
    let cur: X11Window | null = targetWin;
    while (cur && cur.id !== 0 && cur.id !== this.rootWindowId) {
      const xiClients = this.getXI2ClientsForEvent(cur, XI2_EVENTS.Motion, 2);
      const hasCore = ((cur.allEventMasks | cur.eventMask) & coreMotionMask) !== 0;
      if (xiClients.length > 0 || hasCore) {
        const curOrigin = this.getWindowRootOrigin(cur);
        const winRelX = rootX - curOrigin.x;
        const winRelY = rootY - curOrigin.y;
        const sentXI2 = new Set<number>();
        for (const cid of xiClients) {
          const client = this.clients.get(cid);
          if (client) {
            this.sendToClient(
              cid,
              serializeXIDeviceEvent(
                XI2_EVENTS.Motion,
                2,
                client.sequenceNumber,
                time,
                0,
                this.rootWindowId,
                cur.id,
                0,
                rootX,
                rootY,
                winRelX,
                winRelY,
                state,
                client.byteOrder !== 'big'
              )
            );
            sentXI2.add(cid);
          }
        }
        if (hasCore) {
          this.sendEventToMask(
            cur,
            coreMotionMask,
            (seq) =>
              serializeMotionNotify(
                seq,
                time,
                this.rootWindowId,
                cur!.id,
                0,
                rootX,
                rootY,
                winRelX,
                winRelY,
                state
              ),
            sentXI2
          );
        }
        break;
      }
      if (cur.isTopLevel) break;
      cur = this.windows.get(cur.parentId) || null;
    }
  }

  public handleButtonEvent(windowId: XID, e: MouseEvent, isPress: boolean) {
    let button = 1;
    if (e.button === 1) button = 2; // Middle
    else if (e.button === 2) button = 3; // Right
    this.dispatchPointerButton(windowId, button, e, isPress);
  }

  public handleWheelEvent(windowId: XID, e: WheelEvent) {
    e.preventDefault();
    const now = Date.now();
    if (now - this._lastWheelAt > 300) {
      this._wheelAccumX = 0;
      this._wheelAccumY = 0;
    }
    this._lastWheelAt = now;

    const scale = e.deltaMode === 1 ? 34 : e.deltaMode === 2 ? 400 : 1;
    const dx = e.deltaX * scale;
    const dy = e.deltaY * scale;

    if (dy !== 0) {
      if ((dy > 0 && this._wheelAccumY < 0) || (dy < 0 && this._wheelAccumY > 0)) {
        this._wheelAccumY = 0;
      }
      this._wheelAccumY += dy;
      if (Math.abs(this._wheelAccumY) >= 50) {
        const steps = Math.max(1, Math.min(5, Math.round(Math.abs(this._wheelAccumY) / 100)));
        const btn = this._wheelAccumY < 0 ? 4 : 5;
        this._wheelAccumY = 0;
        for (let i = 0; i < steps; i++) {
          this.dispatchPointerButton(windowId, btn, e, true);
          this.dispatchPointerButton(windowId, btn, e, false);
        }
      }
    }

    if (dx !== 0) {
      if ((dx > 0 && this._wheelAccumX < 0) || (dx < 0 && this._wheelAccumX > 0)) {
        this._wheelAccumX = 0;
      }
      this._wheelAccumX += dx;
      if (Math.abs(this._wheelAccumX) >= 50) {
        const steps = Math.max(1, Math.min(5, Math.round(Math.abs(this._wheelAccumX) / 100)));
        const btn = this._wheelAccumX < 0 ? 6 : 7;
        this._wheelAccumX = 0;
        for (let i = 0; i < steps; i++) {
          this.dispatchPointerButton(windowId, btn, e, true);
          this.dispatchPointerButton(windowId, btn, e, false);
        }
      }
    }
  }

  private dispatchPointerButton(windowId: XID, button: number, e: MouseEvent, isPress: boolean) {
    this.updateRootPointer(e.clientX, e.clientY, e.buttons);
    const rootX = Math.round(this.rootPointerX);
    const rootY = Math.round(this.rootPointerY);

    const targetWin = this.findWindowAtRoot(rootX, rootY);
    if (isPress && button <= 3 && targetWin.id !== this.rootWindowId) {
      const topWin = this.getTopLevelWindow(targetWin);
      if (!topWin.overrideRedirect) {
        this.focusWindow(topWin.id);
      }
    }

    let state = this.lockedModifiers & (0x02 | 0x10);
    if (e.shiftKey) state |= 0x01;
    if (e.ctrlKey) state |= 0x04;
    if (e.altKey) state |= 0x08;
    if (e.metaKey) state |= 0x40;

    if (isPress || button >= 4) {
      if ((e.buttons & 1) && button !== 1) state |= 0x100;
      if ((e.buttons & 4) && button !== 2) state |= 0x200;
      if ((e.buttons & 2) && button !== 3) state |= 0x400;
    } else {
      if (button === 1) state |= 0x100;
      else if (button === 2) state |= 0x200;
      else if (button === 3) state |= 0x400;
    }

    const mask = isPress ? EVENT_MASKS.ButtonPress : EVENT_MASKS.ButtonRelease;
    const xiEvtype = isPress ? XI2_EVENTS.ButtonPress : XI2_EVENTS.ButtonRelease;
    const time = performance.now() >>> 0;

    if (this.pointerGrab) {
      const grab = this.pointerGrab;
      const grabWin = this.windows.get(grab.grabWindowId);
      const grabClient = this.clients.get(grab.clientId);
      if (grabWin && grabClient) {
        const isOwnerWindow = targetWin && targetWin.clientId === grab.clientId;
        let deliveredNormally = false;
        if (grab.ownerEvents && isOwnerWindow) {
          let checkWin: X11Window | null = targetWin;
          while (checkWin && checkWin.id !== 0 && checkWin.id !== this.rootWindowId) {
            if (
              (grab.isXI2 && this.hasXI2EventMask(checkWin, xiEvtype, 2)) ||
              (!grab.isXI2 && (checkWin.eventMask & mask) !== 0)
            ) {
              deliveredNormally = true;
              break;
            }
            if (checkWin.isTopLevel) break;
            checkWin = this.windows.get(checkWin.parentId) || null;
          }
        }

        if (!deliveredNormally) {
          const grabOrigin = this.getWindowRootOrigin(grabWin);
          const winRelX = rootX - grabOrigin.x;
          const winRelY = rootY - grabOrigin.y;
          if (grab.isXI2) {
            const xiMask = grab.xiEventMask ?? 0;
            if ((xiMask & (1 << xiEvtype)) !== 0 || xiMask === 0) {
              this.sendToClient(
                grabClient.id,
                serializeXIDeviceEvent(
                  xiEvtype,
                  2,
                  grabClient.sequenceNumber,
                  time,
                  button,
                  this.rootWindowId,
                  grabWin.id,
                  0,
                  rootX,
                  rootY,
                  winRelX,
                  winRelY,
                  state,
                  grabClient.byteOrder !== 'big'
                )
              );
              this.addLog(`Grabbed XI_Button${isPress ? 'Press' : 'Release'} #${button} -> 0x${grabWin.id.toString(16)} at (${winRelX},${winRelY})`, 'x11');
              return;
            }
          } else {
            const wantsEvent = (grab.eventMask & mask) !== 0 || (grab.eventMask === 0);
            if (wantsEvent) {
              const packet = serializeButtonEvent(
                isPress,
                button,
                grabClient.sequenceNumber,
                time,
                this.rootWindowId,
                grabWin.id,
                0,
                rootX,
                rootY,
                winRelX,
                winRelY,
                state
              );
              this.sendToClient(grabClient.id, packet);
              this.addLog(`Grabbed Button${isPress ? 'Press' : 'Release'} #${button} -> 0x${grabWin.id.toString(16)} at (${winRelX},${winRelY})`, 'x11');
              return;
            }
          }
        }
      } else {
        this.pointerGrab = null;
      }
    }

    // Propagate up to an ancestor that has ButtonPress/Release or XI2 button masked
    let eventWin: X11Window | null = null;
    let cur: X11Window | null = targetWin;
    while (cur && cur.id !== 0 && cur.id !== this.rootWindowId) {
      if (this.hasXI2EventMask(cur, xiEvtype, 2) || ((cur.allEventMasks | cur.eventMask) & mask) !== 0) {
        eventWin = cur;
        break;
      }
      if (cur.isTopLevel) break;
      cur = this.windows.get(cur.parentId) || null;
    }

    if (!eventWin && targetWin.id !== this.rootWindowId) {
      eventWin = targetWin;
    }

    if (eventWin) {
      const eventOrigin = this.getWindowRootOrigin(eventWin);
      const winRelX = rootX - eventOrigin.x;
      const winRelY = rootY - eventOrigin.y;

      let childId = 0;
      if (eventWin.id !== targetWin.id) {
        let c: X11Window | null = targetWin;
        while (c && c.parentId !== eventWin.id && c.parentId !== 0) {
          c = this.windows.get(c.parentId) || null;
        }
        if (c && c.parentId === eventWin.id) {
          childId = c.id;
        }
      }

      const xiClients = this.getXI2ClientsForEvent(eventWin, xiEvtype, 2);
      const sentXI2 = new Set<number>();
      for (const cid of xiClients) {
        const client = this.clients.get(cid);
        if (client) {
          this.sendToClient(
            cid,
            serializeXIDeviceEvent(
              xiEvtype,
              2,
              client.sequenceNumber,
              time,
              button,
              this.rootWindowId,
              eventWin.id,
              childId,
              rootX,
              rootY,
              winRelX,
              winRelY,
              state,
              client.byteOrder !== 'big'
            )
          );
          sentXI2.add(cid);
        }
      }

      const hasCore = ((eventWin.allEventMasks | eventWin.eventMask) & mask) !== 0;
      if (hasCore) {
        this.sendEventToMask(
          eventWin,
          mask,
          (seq) =>
            serializeButtonEvent(
              isPress,
              button,
              seq,
              time,
              this.rootWindowId,
              eventWin!.id,
              childId,
              rootX,
              rootY,
              winRelX,
              winRelY,
              state
            ),
          sentXI2
        );
      } else if (sentXI2.size === 0) {
        const client = this.clients.get(eventWin.clientId);
        if (client) {
          this.sendToClient(
            client.id,
            serializeButtonEvent(
              isPress,
              button,
              client.sequenceNumber,
              time,
              this.rootWindowId,
              eventWin.id,
              childId,
              rootX,
              rootY,
              winRelX,
              winRelY,
              state
            )
          );
        }
      }
      this.addLog(`${sentXI2.size > 0 ? 'XI_' : ''}Button${isPress ? 'Press' : 'Release'} #${button} -> 0x${eventWin.id.toString(16)} at (${winRelX},${winRelY})`, 'x11');
    }
  }

  public getKeyboardModifierState(): number {
    let mask = this.lockedModifiers & (0x02 | 0x10);
    for (const kc of this.pressedKeycodes) {
      const modBit = MODIFIER_KEYCODES.get(kc);
      if (modBit && modBit !== 0x02 && modBit !== 0x10) {
        mask |= modBit;
      }
    }
    return mask;
  }

  public initKeyboardLayout() {
    if (typeof localStorage === 'undefined') return;
    const saved = localStorage.getItem('x_svelte_kbd_layout');
    if (saved) {
      applyKeyboardLayout(saved);
      this.keyboardLayout = getKeyboardLayout();
    }
  }

  public setKeyboardLayout(layoutId: string) {
    const changed = applyKeyboardLayout(layoutId);
    this.keyboardLayout = getKeyboardLayout();
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('x_svelte_kbd_layout', this.keyboardLayout);
    }
    if (changed) {
      this.broadcastMappingNotify(8, 248);
      this.addLog(`Keyboard layout switched to ${this.keyboardLayout}`, 'info');
    }
  }

  public sendKeycodeTap(keycode: number) {
    const winId = this.keyboardGrab?.grabWindowId || this.inputFocusWindowId || this.activeWindowId || 0;
    if (!winId || !keycode) return;
    const state = this.getKeyboardModifierState() | (this.pointerButtons & 0x1f00);
    this.dispatchKeyPacket(winId, keycode, true, state, 'ime-tap');
    this.dispatchKeyPacket(winId, keycode, false, state, 'ime-tap');
  }

  public handleTextInput(text: string) {
    if (!text) return;
    const winId = this.keyboardGrab?.grabWindowId || this.inputFocusWindowId || this.activeWindowId || 0;
    if (!winId) return;
    for (const ch of Array.from(text)) {
      const resolved = resolveUnicodeChar(ch);
      if (!resolved.code) continue;
      if (resolved.mappingChanged) {
        this.broadcastMappingNotify(resolved.code, 1);
      }
      let state = (this.lockedModifiers & 0x10) | (this.pointerButtons & 0x1f00);
      if (resolved.shiftOverride) state |= 0x01;
      this.dispatchKeyPacket(winId, resolved.code, true, state, ch);
      this.dispatchKeyPacket(winId, resolved.code, false, state, ch);
    }
  }

  private broadcastMappingNotify(firstKeycode: number, count = 1) {
    const now = (typeof performance !== 'undefined' ? performance.now() : Date.now()) >>> 0;
    for (const client of this.clients.values()) {
      const isLE = client.byteOrder !== 'big';
      const w = new BinaryWriter(32, isLE);
      w.writeCard8(34); // MappingNotify
      w.writeCard8(0);
      w.writeCard16(client.sequenceNumber);
      w.writeCard8(1); // request = Keyboard
      w.writeCard8(firstKeycode & 0xff);
      w.writeCard8(count & 0xff);
      for (let i = 0; i < 25; i++) w.writeCard8(0);
      this.sendToClient(client.id, w.toUint8Array());

      if (this.xkbEventClients.has(client.id)) {
        this.sendToClient(
          client.id,
          serializeXkbMapNotify(client.sequenceNumber, now, firstKeycode, count, isLE)
        );
      }
    }
  }

  private dispatchKeyPacket(windowId: XID, keycode: number, isPress: boolean, state: number, label = '') {
    let targetWin: X11Window | null =
      (this.inputFocusWindowId ? this.windows.get(this.inputFocusWindowId) : null) ||
      (this.activeWindowId ? this.windows.get(this.activeWindowId) : null) ||
      this.windows.get(windowId) ||
      null;

    if (!targetWin) {
      for (const w of this.windows.values()) {
        if (w.isTopLevel && w.mapped && !w.overrideRedirect) {
          targetWin = w;
        }
      }
    }
    if (!targetWin) return;

    const time = (typeof performance !== 'undefined' ? performance.now() : Date.now()) >>> 0;
    const rootX = Math.round(this.rootPointerX);
    const rootY = Math.round(this.rootPointerY);

    const xiEvtype = isPress ? XI2_EVENTS.KeyPress : XI2_EVENTS.KeyRelease;

    if (this.keyboardGrab) {
      const grab = this.keyboardGrab;
      const grabWin = this.windows.get(grab.grabWindowId);
      const grabClient = this.clients.get(grab.clientId);
      if (grabWin && grabClient) {
        const isOwnerWindow = targetWin && targetWin.clientId === grab.clientId;
        if (!grab.ownerEvents || !isOwnerWindow) {
          const grabOrigin = this.getWindowRootOrigin(grabWin);
          const winRelX = rootX - grabOrigin.x;
          const winRelY = rootY - grabOrigin.y;
          if (grab.isXI2) {
            const xiMask = grab.xiEventMask ?? 0;
            if ((xiMask & (1 << xiEvtype)) !== 0 || xiMask === 0) {
              this.sendToClient(
                grabClient.id,
                serializeXIDeviceEvent(
                  xiEvtype,
                  3,
                  grabClient.sequenceNumber,
                  time,
                  keycode,
                  this.rootWindowId,
                  grabWin.id,
                  0,
                  rootX,
                  rootY,
                  winRelX,
                  winRelY,
                  state,
                  grabClient.byteOrder !== 'big'
                )
              );
              this.addLog(`Grabbed XI_Key${isPress ? 'Press' : 'Release'} keycode=${keycode} ('${label}') -> 0x${grabWin.id.toString(16)}`, 'x11');
              return;
            }
          } else {
            const packet = serializeKeyEvent(
              isPress,
              keycode,
              grabClient.sequenceNumber,
              time,
              this.rootWindowId,
              grabWin.id,
              0,
              rootX,
              rootY,
              winRelX,
              winRelY,
              state
            );
            this.sendToClient(grabClient.id, packet);
            this.addLog(`Grabbed Key${isPress ? 'Press' : 'Release'} keycode=${keycode} ('${label}') -> 0x${grabWin.id.toString(16)}`, 'x11');
            return;
          }
        }
      } else {
        this.keyboardGrab = null;
      }
    }

    const mask = isPress ? EVENT_MASKS.KeyPress : EVENT_MASKS.KeyRelease;
    const selectsCore = (w: X11Window) => ((w.allEventMasks | w.eventMask) & mask) !== 0;
    const selectsMask = (w: X11Window) => selectsCore(w) || this.hasXI2EventMask(w, xiEvtype, 3);
    const top = this.getTopLevelWindow(targetWin);

    let eventWin: X11Window | null = null;
    if (selectsMask(targetWin)) {
      eventWin = targetWin;
    }

    if (!eventWin) {
      const underPointer = this.findDeepestChildAt(top, this.rootPointerX, this.rootPointerY);
      let cur: X11Window | null = underPointer;
      while (cur && cur.id !== 0 && cur.id !== this.rootWindowId) {
        if (selectsMask(cur)) {
          eventWin = cur;
          break;
        }
        if (cur.id === top.id) break;
        cur = this.windows.get(cur.parentId) || null;
      }
    }

    if (!eventWin) {
      const findDescendant = (w: X11Window): X11Window | null => {
        if (selectsMask(w)) return w;
        for (const cid of w.children) {
          const child = this.windows.get(cid);
          if (child && child.mapped) {
            const found = findDescendant(child);
            if (found) return found;
          }
        }
        return null;
      };
      eventWin = findDescendant(top);
    }

    if (!eventWin && selectsMask(top)) {
      eventWin = top;
    }

    // Do not send unsolicited KeyRelease to windows that never selected KeyRelease
    if (!eventWin) {
      if (!isPress) return;
      eventWin = targetWin;
    }

    const eventOrigin = this.getWindowRootOrigin(eventWin);
    const winRelX = rootX - eventOrigin.x;
    const winRelY = rootY - eventOrigin.y;

    const xiClients = this.getXI2ClientsForEvent(eventWin, xiEvtype, 3);
    const sentXI2 = new Set<number>();
    for (const cid of xiClients) {
      const client = this.clients.get(cid);
      if (client) {
        this.sendToClient(
          cid,
          serializeXIDeviceEvent(
            xiEvtype,
            3,
            client.sequenceNumber,
            time,
            keycode,
            this.rootWindowId,
            eventWin.id,
            0,
            rootX,
            rootY,
            winRelX,
            winRelY,
            state,
            client.byteOrder !== 'big'
          )
        );
        sentXI2.add(cid);
      }
    }

    if (selectsCore(eventWin)) {
      this.sendEventToMask(
        eventWin,
        mask,
        (seq) =>
          serializeKeyEvent(
            isPress,
            keycode,
            seq,
            time,
            this.rootWindowId,
            eventWin!.id,
            0,
            rootX,
            rootY,
            winRelX,
            winRelY,
            state
          ),
        sentXI2
      );
    } else if (sentXI2.size === 0) {
      const client = this.clients.get(eventWin.clientId);
      if (client) {
        this.sendToClient(
          client.id,
          serializeKeyEvent(
            isPress,
            keycode,
            client.sequenceNumber,
            time,
            this.rootWindowId,
            eventWin.id,
            0,
            rootX,
            rootY,
            winRelX,
            winRelY,
            state
          )
        );
      }
    }
    this.addLog(`${sentXI2.size > 0 ? 'XI_' : ''}Key${isPress ? 'Press' : 'Release'} keycode=${keycode} ('${label}') -> 0x${eventWin.id.toString(16)}`, 'x11');
  }

  public releaseAllKeys() {
    if (this.pressedKeycodes.size === 0) return;
    const winId = this.keyboardGrab?.grabWindowId || this.inputFocusWindowId || this.activeWindowId || 0;
    const held = Array.from(this.pressedKeycodes);
    for (const kc of held) {
      const preState = this.getKeyboardModifierState() | (this.pointerButtons & 0x1f00);
      this.pressedKeycodes.delete(kc);
      this.dispatchKeyPacket(winId, kc, false, preState, 'blur-release');
    }
    this.activeDomCodeToKeycode.clear();
  }

  public handleKeyEvent(windowId: XID, e: KeyboardEvent, isPress: boolean) {
    let keycode = 0;
    let shiftOverride: boolean | undefined;

    if (isPress) {
      const resolved = resolveDomKeyEvent(e);
      keycode = resolved.code;
      shiftOverride = resolved.shiftOverride;
      if (keycode && resolved.mappingChanged) {
        this.broadcastMappingNotify(keycode, 1);
      }
      if (keycode && e.code) {
        this.activeDomCodeToKeycode.set(e.code, keycode);
      }
    } else {
      if (e.code && this.activeDomCodeToKeycode.has(e.code)) {
        keycode = this.activeDomCodeToKeycode.get(e.code)!;
        this.activeDomCodeToKeycode.delete(e.code);
      } else {
        keycode = domEventToKeycode(e);
      }
    }
    if (!keycode) return;

    const isModKey = MODIFIER_KEYCODES.has(keycode);
    const isLockKey = keycode === 66 || keycode === 77;

    // Sync CapsLock/NumLock state on non-lock keys before building the pre-event mask
    if (!isLockKey && typeof e.getModifierState === 'function') {
      if (e.getModifierState('CapsLock')) this.lockedModifiers |= 0x02;
      else this.lockedModifiers &= ~0x02;
      if (e.getModifierState('NumLock')) this.lockedModifiers |= 0x10;
      else this.lockedModifiers &= ~0x10;
    }

    // X11 protocol requires event.state to reflect modifier bits BEFORE this key transition
    let state = this.getKeyboardModifierState() | (this.pointerButtons & 0x1f00);

    if (!isModKey) {
      // Fallback to DOM flags in case a modifier was pressed before page focus
      if (e.shiftKey) state |= 0x01;
      if (e.ctrlKey) state |= 0x04;
      if (e.altKey) state |= 0x08;
      if (e.metaKey) state |= 0x40;

      if (shiftOverride !== undefined) {
        const def = KEYCODE_MAP.get(keycode);
        const isAlpha = Boolean(def && def.keysym >= 0x61 && def.keysym <= 0x7a);
        if (isAlpha) {
          const effShift = Boolean(state & 0x01) !== Boolean(state & 0x02);
          if (effShift !== shiftOverride) {
            if (shiftOverride) state |= 0x01;
            else state &= ~0x01;
          }
        } else {
          if (shiftOverride) state |= 0x01;
          else state &= ~0x01;
        }
      }
    }

    // Update tracked key/lock state AFTER computing pre-event state
    if (isPress) {
      this.pressedKeycodes.add(keycode);
      if (isLockKey) {
        const bit = keycode === 66 ? 0x02 : 0x10;
        if (typeof e.getModifierState === 'function') {
          const lockName = keycode === 66 ? 'CapsLock' : 'NumLock';
          if (e.getModifierState(lockName)) this.lockedModifiers |= bit;
          else this.lockedModifiers &= ~bit;
        } else {
          this.lockedModifiers ^= bit;
        }
      }
    } else {
      this.pressedKeycodes.delete(keycode);
    }

    this.dispatchKeyPacket(windowId, keycode, isPress, state, e.key || '');
  }

  private getMappedTransients(windowId: XID): X11Window[] {
    const result: X11Window[] = [];
    const visited = new Set<XID>([windowId]);
    const visit = (parentId: XID) => {
      const direct: X11Window[] = [];
      for (const w of this.windows.values()) {
        if (w.isTopLevel && w.mapped && !w.overrideRedirect && w.transientFor === parentId && !visited.has(w.id)) {
          direct.push(w);
        }
      }
      direct.sort((a, b) => (a.zIndex || 0) - (b.zIndex || 0));
      for (const child of direct) {
        visited.add(child.id);
        result.push(child);
        visit(child.id);
      }
    };
    visit(windowId);
    return result;
  }

  public raiseWindowStack(windowId: XID): X11Window | null {
    const win = this.windows.get(windowId);
    if (!win || win.overrideRedirect) return null;
    const transients = this.getMappedTransients(windowId);
    win.zIndex = ++this.nextZIndex;
    for (const child of transients) {
      child.zIndex = ++this.nextZIndex;
    }
    return transients.length > 0 ? transients[transients.length - 1] : win;
  }

  public focusWindow(windowId: XID) {
    const requestedWin = this.windows.get(windowId);
    if (!requestedWin || requestedWin.overrideRedirect) return;

    // Keep mapped transient children (e.g. modal "Save changes?" dialogs) stacked above
    // their parent and redirect focus to the topmost transient so dialogs cannot be buried.
    const transients = this.getMappedTransients(windowId);
    const newWin = transients.length > 0 ? transients[transients.length - 1] : requestedWin;
    const targetId = newWin.id;

    const oldWinId = this.activeWindowId;
    if (oldWinId === targetId && this.inputFocusWindowId !== null) {
      if (transients.length > 0) {
        this.raiseWindowStack(windowId);
        this.windows = new Map(this.windows);
      } else if ((newWin.zIndex || 0) < this.nextZIndex) {
        newWin.zIndex = ++this.nextZIndex;
        this.windows = new Map(this.windows);
      }
      return;
    }

    const oldWin = oldWinId ? this.windows.get(oldWinId) : null;

    this.activeWindowId = targetId;
    this.inputFocusWindowId = targetId;
    this.raiseWindowStack(windowId);
    this.windows = new Map(this.windows);

    // Update _NET_ACTIVE_WINDOW on root
    const netActiveWindowAtom = this.atoms.getId('_NET_ACTIVE_WINDOW');
    const rootWin = this.windows.get(this.rootWindowId);
    if (netActiveWindowAtom && rootWin) {
      const actBuf = new Uint8Array(4);
      new DataView(actBuf.buffer).setUint32(0, targetId, true);
      rootWin.properties.set(netActiveWindowAtom, {
        type: 33, // WINDOW
        format: 32,
        data: actBuf,
      });
      this.notifyPropertyChange(rootWin, netActiveWindowAtom, 0);
    }

    const wantsFocus = (w: X11Window) =>
      ((w.allEventMasks | w.eventMask) & EVENT_MASKS.FocusChange) !== 0 ||
      this.hasXI2EventMask(w, XI2_EVENTS.FocusIn, 3) ||
      this.hasXI2EventMask(w, XI2_EVENTS.FocusOut, 3);
    const findFocusTarget = (root: X11Window): X11Window | null => {
      if (wantsFocus(root)) return root;
      for (const cid of root.children) {
        const child = this.windows.get(cid);
        if (child && child.mapped) {
          const found = findFocusTarget(child);
          if (found) return found;
        }
      }
      return null;
    };

    if (oldWin && oldWin.id !== targetId) {
      const oldFocusTarget = findFocusTarget(oldWin);
      if (oldFocusTarget) {
        this.sendFocusEvent(oldFocusTarget, false);
      }
    }

    const newFocusTarget = findFocusTarget(newWin);
    if (newFocusTarget) {
      this.inputFocusWindowId = newFocusTarget.id;
      this.sendFocusEvent(newFocusTarget, true);
    }

    // WM_TAKE_FOCUS protocol
    const topWin = this.getTopLevelWindow(newWin);
    if (topWin && topWin.supportsWmTakeFocus) {
      const client = this.clients.get(topWin.clientId);
      const wmProtocolsAtom = this.atoms.getId('WM_PROTOCOLS');
      const wmTakeFocusAtom = this.atoms.getId('WM_TAKE_FOCUS');
      if (client && wmProtocolsAtom && wmTakeFocusAtom) {
        const time = performance.now() >>> 0;
        this.sendToClient(
          client.id,
          serializeClientMessage(client.sequenceNumber, topWin.id, wmProtocolsAtom, [
            wmTakeFocusAtom,
            time,
            0,
            0,
            0,
          ])
        );
        this.addLog(`Sent WM_TAKE_FOCUS to 0x${topWin.id.toString(16)}`, 'x11');
      }
    }
  }

  public sendDeleteWindow(windowId: XID) {
    const win = this.windows.get(windowId);
    if (!win) return;

    // Keep any mapped transient dialog (e.g. "Save changes?") visible above this window.
    if (this.getMappedTransients(windowId).length > 0) {
      this.focusWindow(windowId);
    }

    const client = this.clients.get(win.clientId);
    const wmProtocolsAtom = this.atoms.getId('WM_PROTOCOLS');
    const wmDeleteAtom = this.atoms.getId('WM_DELETE_WINDOW');

    if (client && wmProtocolsAtom && wmDeleteAtom && win.supportsWmDelete) {
      this.addLog(`Sending WM_DELETE_WINDOW to 0x${windowId.toString(16)}`, 'info');
      const time = performance.now() >>> 0;
      const packet = serializeClientMessage(client.sequenceNumber, windowId, wmProtocolsAtom, [
        wmDeleteAtom,
        time,
        0,
        0,
        0,
      ]);
      this.sendToClient(client.id, packet);
    } else {
      // Direct unmap or destroy
      this.addLog(`Unmapping window 0x${windowId.toString(16)} (no WM_DELETE_WINDOW)`, 'info');
      win.mapped = false;
      this.windows = new Map(this.windows);
    }
  }

  public moveWindow(windowId: XID, newX: number, newY: number) {
    const win = this.windows.get(windowId);
    if (!win) return;

    win.x = newX;
    win.y = newY;
    this.windows = new Map(this.windows);
    this.notifyGeomChange();

    const rootY = win.y;
    const client = this.clients.get(win.clientId);
    if (client) {
      this.sendToClient(
        client.id,
        serializeConfigureNotify(
          client.sequenceNumber,
          win.id,
          win.id,
          0,
          win.x,
          rootY,
          win.width,
          win.height,
          win.borderWidth,
          win.overrideRedirect || false,
          true
        )
      );
    }
    this.sendEventToMask(win, EVENT_MASKS.StructureNotify, (seq) =>
      serializeConfigureNotify(
        seq,
        win.id,
        win.id,
        0,
        win.x,
        rootY,
        win.width,
        win.height,
        win.borderWidth,
        win.overrideRedirect || false,
        true
      )
    );
    const parent = this.windows.get(win.parentId);
    if (parent) {
      this.sendEventToMask(parent, EVENT_MASKS.SubstructureNotify, (seq) =>
        serializeConfigureNotify(
          seq,
          parent.id,
          win.id,
          0,
          win.x,
          rootY,
          win.width,
          win.height,
          win.borderWidth,
          win.overrideRedirect || false,
          true
        )
      );
    }

    // Send Expose to win and mapped children so application repaints after move
    this.sendEventToMask(win, EVENT_MASKS.Exposure, (seq) =>
      serializeExpose(seq, win.id, 0, 0, win.width, win.height)
    );
    for (const childId of win.children) {
      const child = this.windows.get(childId);
      if (child && child.mapped && (child.eventMask & EVENT_MASKS.Exposure)) {
        const childClient = this.clients.get(child.clientId) || client;
        if (childClient) {
          this.sendToClient(
            childClient.id,
            serializeExpose(childClient.sequenceNumber, child.id, 0, 0, child.width, child.height)
          );
        }
      }
    }
  }

  public resizeWindow(windowId: XID, newWidth: number, newHeight: number, newX?: number, newY?: number) {
    const win = this.windows.get(windowId);
    if (!win) return;

    if (newX !== undefined) win.x = newX;
    if (newY !== undefined) win.y = newY;
    const oldW = win.width;
    const oldH = win.height;
    win.width = Math.max(newWidth, 60);
    win.height = Math.max(newHeight, 40);

    // Resize backing canvas in-place without replacing the DOM element
    if (win.canvas && (win.canvas.width !== win.width || win.canvas.height !== win.height)) {
      win.canvas.width = win.width;
      win.canvas.height = win.height;
      win.canvas.style.width = `${win.width}px`;
      win.canvas.style.height = `${win.height}px`;
      if (win.shaped || win.overrideRedirect) {
        win.ctx.clearRect(0, 0, win.width, win.height);
      } else {
        win.ctx.fillStyle = pixelToHex(win.backgroundPixel ?? 0xffffff);
        win.ctx.fillRect(0, 0, win.width, win.height);
      }
    }

    // If top-level window has a single child window that fills the entire window (Athena/Xt shells e.g. xclock, xeyes),
    // resize the filling child window to match the parent geometry
    for (const childId of win.children) {
      const child = this.windows.get(childId);
      if (child) {
        if (child.x === 0 && child.y === 0 && child.width === oldW && child.height === oldH && win.children.length === 1) {
          child.width = win.width;
          child.height = win.height;
          if (child.canvas && (child.canvas.width !== win.width || child.canvas.height !== win.height)) {
            child.canvas.width = win.width;
            child.canvas.height = win.height;
            child.canvas.style.width = `${win.width}px`;
            child.canvas.style.height = `${win.height}px`;
            if (child.shaped || child.overrideRedirect) {
              child.ctx.clearRect(0, 0, win.width, win.height);
            } else {
              child.ctx.fillStyle = pixelToHex(child.backgroundPixel ?? 0xffffff);
              child.ctx.fillRect(0, 0, win.width, win.height);
            }
          }
        }
      }
    }

    this.windows = new Map(this.windows);
    this.notifyGeomChange();

    const rootY = win.y;
    const client = this.clients.get(win.clientId);
    if (client) {
      this.sendToClient(
        client.id,
        serializeConfigureNotify(client.sequenceNumber, win.id, win.id, 0, win.x, rootY, win.width, win.height, win.borderWidth, win.overrideRedirect || false, true)
      );
    }
    this.sendEventToMask(win, EVENT_MASKS.StructureNotify, (seq) =>
      serializeConfigureNotify(seq, win.id, win.id, 0, win.x, rootY, win.width, win.height, win.borderWidth, win.overrideRedirect || false, true)
    );

    // Send ConfigureNotify to child windows
    for (const childId of win.children) {
      const child = this.windows.get(childId);
      if (child && (child.eventMask & EVENT_MASKS.StructureNotify)) {
        this.sendEventToMask(child, EVENT_MASKS.StructureNotify, (seq) =>
          serializeConfigureNotify(seq, child.id, child.id, 0, child.x, child.y, child.width, child.height, child.borderWidth, child.overrideRedirect || false, false)
        );
      }
    }

    // AFTER ConfigureNotify has informed shell/child of the new geometry, send Expose events
    this.sendEventToMask(win, EVENT_MASKS.Exposure, (seq) =>
      serializeExpose(seq, win.id, 0, 0, win.width, win.height)
    );
    for (const childId of win.children) {
      const child = this.windows.get(childId);
      if (child && child.mapped && (child.eventMask & EVENT_MASKS.Exposure)) {
        const childClient = this.clients.get(child.clientId) || client;
        if (childClient) {
          this.sendToClient(
            childClient.id,
            serializeExpose(childClient.sequenceNumber, child.id, 0, 0, child.width, child.height)
          );
        }
      }
    }
  }

  public setHostClipboardText(text: string) {
    if (typeof text !== 'string') return;
    this.hostClipboardText = text;
    this.clipboardText = text;
    if (text === '') {
      this.clipboardImageBytes = null;
      this.clipboardImageUrl = null;
    }
    const clipAtom = this.atoms.getId('CLIPBOARD') || this.atoms.intern('CLIPBOARD', false);
    const primaryAtom = 1; // XA_PRIMARY
    const now = Date.now();
    this.selections.set(clipAtom, { owner: this.clipboardWindowId, time: now });
    this.selections.set(primaryAtom, { owner: this.clipboardWindowId, time: now });
    this.addLog(`Clipboard synced from host (${text.length} chars)`, 'info');
  }

  public setHostClipboardImage(pngBytes: Uint8Array) {
    if (!pngBytes || pngBytes.length === 0) return;
    this.clipboardImageBytes = pngBytes;
    this.clipboardImageUrl = `data:image/png;base64,${this.bytesToBase64(pngBytes)}`;
    const clipAtom = this.atoms.getId('CLIPBOARD') || this.atoms.intern('CLIPBOARD', false);
    this.selections.set(clipAtom, { owner: this.clipboardWindowId, time: Date.now() });
    this.addLog(`Clipboard PNG synced from host (${pngBytes.length} bytes)`, 'info');
  }

  public onAppCopiedText(text: string) {
    if (!text || text === this.clipboardText) return;
    this.clipboardText = text;
    this.hostClipboardText = text;
    this.addLog(`Clipboard copied from app: "${text.slice(0, 30)}${text.length > 30 ? '...' : ''}"`, 'info');
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).catch(() => {
        // Can fail if browser tab does not have document focus
      });
    }
  }

  public onAppCopiedImage(pngBytes: Uint8Array) {
    if (!pngBytes || pngBytes.length === 0) return;
    this.clipboardImageBytes = pngBytes;
    this.clipboardImageUrl = `data:image/png;base64,${this.bytesToBase64(pngBytes)}`;
    this.addLog(`Clipboard PNG copied from app (${pngBytes.length} bytes)`, 'info');
    if (typeof navigator !== 'undefined' && navigator.clipboard?.write && typeof ClipboardItem !== 'undefined') {
      const copy = new Uint8Array(pngBytes.length);
      copy.set(pngBytes);
      const blob = new Blob([copy.buffer], { type: 'image/png' });
      navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]).catch(() => {});
    }
  }

  public handleClipboardPropertyChange(clientId: number, propertyAtom: number, typeAtom: number, data: Uint8Array) {
    const typeName = this.atoms.getName(typeAtom);
    const clipWin = this.windows.get(this.clipboardWindowId);
    const sender = this.clients.get(clientId);

    const deleteAndNotify = () => {
      if (clipWin) clipWin.properties.delete(propertyAtom);
      if (sender) {
        this.sendToClient(
          sender.id,
          serializePropertyNotify(sender.sequenceNumber, this.clipboardWindowId, propertyAtom, Date.now() & 0xffffffff, 1)
        );
      }
    };

    if (typeName === 'INCR') {
      this.clipboardIncr.set(propertyAtom, { chunks: [], typeAtom: 0, totalBytes: 0 });
      deleteAndNotify();
      return;
    }

    const activeIncr = this.clipboardIncr.get(propertyAtom);
    if (activeIncr) {
      const MAX_INCR_BYTES = 16 * 1024 * 1024;
      if (data.length > 0) {
        if (activeIncr.totalBytes + data.length <= MAX_INCR_BYTES) {
          activeIncr.chunks.push(new Uint8Array(data));
          activeIncr.totalBytes += data.length;
          if (!activeIncr.typeAtom) activeIncr.typeAtom = typeAtom;
        }
        deleteAndNotify();
        return;
      }
      // 0-length chunk signals completion of INCR transfer
      this.clipboardIncr.delete(propertyAtom);
      const merged = new Uint8Array(activeIncr.totalBytes);
      let off = 0;
      for (const c of activeIncr.chunks) {
        merged.set(c, off);
        off += c.length;
      }
      const finalTypeName = this.atoms.getName(activeIncr.typeAtom);
      if (finalTypeName === 'image/png') {
        this.onAppCopiedImage(merged);
      } else {
        this.onAppCopiedText(new TextDecoder('utf-8').decode(merged));
      }
      return;
    }

    if (typeName === 'image/png') {
      this.onAppCopiedImage(data);
    } else {
      this.onAppCopiedText(new TextDecoder('utf-8').decode(data));
    }
  }

  public handleHostClipboardConversion(
    client: X11ClientConnection,
    isLE: boolean,
    seq: number,
    time: number,
    requestor: number,
    selection: number,
    target: number,
    property: number
  ) {
    const targetsAtom = this.atoms.getId('TARGETS') || this.atoms.intern('TARGETS', false);
    const utf8Atom = this.atoms.getId('UTF8_STRING') || this.atoms.intern('UTF8_STRING', false);
    const stringAtom = 31; // XA_STRING
    const textAtom = this.atoms.getId('TEXT') || this.atoms.intern('TEXT', false);
    const imagePngAtom = this.atoms.getId('image/png') || this.atoms.intern('image/png', false);
    const atomType = 4; // XA_ATOM

    const reqWin = this.windows.get(requestor);
    let targetProperty = property;
    if (targetProperty === 0) {
      targetProperty = target;
    }

    if (target === targetsAtom) {
      const supported = [targetsAtom, utf8Atom, stringAtom, textAtom];
      if (this.clipboardImageBytes) supported.push(imagePngAtom);
      const buf = new Uint8Array(supported.length * 4);
      const dv = new DataView(buf.buffer);
      for (let i = 0; i < supported.length; i++) {
        dv.setUint32(i * 4, supported[i], isLE);
      }
      if (reqWin) {
        reqWin.properties.set(targetProperty, {
          type: atomType,
          format: 32,
          data: buf,
        });
      }
    } else if (target === imagePngAtom && this.clipboardImageBytes) {
      if (reqWin) {
        reqWin.properties.set(targetProperty, {
          type: imagePngAtom,
          format: 8,
          data: this.clipboardImageBytes,
        });
      }
    } else if (target === utf8Atom || target === stringAtom || target === textAtom) {
      const encoded = new TextEncoder().encode(this.hostClipboardText || '');
      if (reqWin) {
        reqWin.properties.set(targetProperty, {
          type: target,
          format: 8,
          data: encoded,
        });
      }
    } else {
      targetProperty = 0; // None
    }

    const writer = new BinaryWriter(32, isLE);
    writer.writeCard8(31); // SelectionNotify
    writer.writeCard8(0);
    writer.writeCard16(seq);
    writer.writeCard32(time);
    writer.writeCard32(requestor);
    writer.writeCard32(selection);
    writer.writeCard32(target);
    writer.writeCard32(targetProperty);
    for (let i = 0; i < 8; i++) writer.writeCard8(0);
    this.sendToClient(client.id, writer.toUint8Array());
  }
}

export function resolveColorName(rawName: string): { r: number; g: number; b: number } {
  const name = rawName.trim().toLowerCase();

  if (name.startsWith('rgb:')) {
    const parts = name.substring(4).split('/');
    if (parts.length === 3) {
      const parsePart = (p: string) => {
        const val = parseInt(p, 16);
        if (p.length === 1) return (val << 4) | val;
        if (p.length === 2) return val;
        if (p.length === 3) return val >> 4;
        return (val >> 8) & 0xff;
      };
      return { r: parsePart(parts[0]), g: parsePart(parts[1]), b: parsePart(parts[2]) };
    }
  }

  if (name.startsWith('#')) {
    const hex = name.substring(1);
    if (hex.length === 3) {
      const r = parseInt(hex[0] + hex[0], 16);
      const g = parseInt(hex[1] + hex[1], 16);
      const b = parseInt(hex[2] + hex[2], 16);
      return { r, g, b };
    }
    if (hex.length === 6) {
      const r = parseInt(hex.substring(0, 2), 16);
      const g = parseInt(hex.substring(2, 4), 16);
      const b = parseInt(hex.substring(4, 6), 16);
      return { r, g, b };
    }
  }

  const grayMatch = name.match(/^gray([0-9]+)$/) || name.match(/^grey([0-9]+)$/);
  if (grayMatch) {
    const pct = parseInt(grayMatch[1], 10);
    const v = Math.round((pct / 100) * 255);
    return { r: v, g: v, b: v };
  }

  const X11_COLORS: Record<string, [number, number, number]> = {
    black: [0, 0, 0],
    white: [255, 255, 255],
    red: [255, 0, 0],
    green: [0, 255, 0],
    blue: [0, 0, 255],
    yellow: [255, 255, 0],
    cyan: [0, 255, 255],
    magenta: [255, 0, 255],
    gray: [128, 128, 128],
    grey: [128, 128, 128],
    lightgray: [211, 211, 211],
    lightgrey: [211, 211, 211],
    darkgray: [169, 169, 169],
    darkgrey: [169, 169, 169],
    dimgray: [105, 105, 105],
    dimgrey: [105, 105, 105],
    orange: [255, 165, 0],
    navy: [0, 0, 128],
    maroon: [128, 0, 0],
    purple: [128, 0, 128],
    brown: [165, 42, 42],
    pink: [255, 192, 203],
    cadetblue: [95, 158, 160],
    steelblue: [70, 130, 180],
    beige: [245, 245, 220],
    wheat: [245, 222, 179],
    bisque: [255, 228, 196],
  };

  const clean = name.replace(/[\s\-_]+/g, '');
  if (X11_COLORS[clean]) {
    const [r, g, b] = X11_COLORS[clean];
    return { r, g, b };
  }

  return { r: 0, g: 0, b: 0 };
}

// Global server singleton instance
export const serverState = new X11Server();
if (typeof window !== 'undefined') {
  (window as any).__x11Server = serverState;
}
