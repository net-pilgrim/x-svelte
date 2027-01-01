import { decompress as zstdDecompress } from 'fzstd';
import {
  createDefaultOpcodeRegistry,
  OpcodeRegistry,
  importRenderState,
  resetGLXState,
  resetExtensionState,
  type IX11ServerContext,
  type X11RequestContext,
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
  EVENT_MASKS,
  XI2_EVENTS,
  buildConnectionSetupReply,
  serializeExpose,
  serializeConfigureNotify,
  serializeClientMessage,
  serializePropertyNotify,
  serializeRRScreenChangeNotify,
} from './protocol';
import { pixelToHex } from './render';
import { AtomTable } from './atoms';
import { DEFAULT_RESOURCE_MANAGER } from './resources';
import {
  getKeyboardLayout,
  setKeyboardLayout as applyKeyboardLayout,
} from './keysyms';
import { resolveColorName } from './colors';
import {
  getTopLevelWindow,
  getDrawableOffset,
  getWindowRootOrigin,
  findDeepestChildAt,
  findWindowAtRoot,
  findChildWithMask,
  needsDrawableClip,
  withDrawableClip,
  getDrawableCanvas,
  getDrawableCtx,
} from './geometry';
import { exportSnapshotBytes, importSnapshotBytes } from './snapshot';
import { X11ClipboardManager } from './clipboard';
import { X11InputDispatcher, hasXI2EventMask } from './input-dispatch';

export { resolveColorName };

import {
  HostSessionStore,
  WS_SESSION_PROTOCOL_PREFIX,
  normalizeWsSessionUrl,
  listStoredHostSessions,
  clearStoredHostSession,
  type StoredHostSession,
  type StoredWindowProcess,
  type StorageLike,
} from './session-store';

export {
  HostSessionStore,
  normalizeWsSessionUrl,
  listStoredHostSessions,
  clearStoredHostSession,
  type StoredHostSession,
  type StoredWindowProcess,
  type StorageLike,
};

export interface IWaylandDelegate {
  isWaylandWindow(winId: number | null | undefined): boolean;
  focusWindow(winId: number | null): void;
  resizeWindow(winId: number, width: number, height: number): void;
  sendDeleteWindow(winId: number): void;
  handlePointerMotion(winId: number, e: MouseEvent): void;
  handleButtonEvent(winId: number, e: MouseEvent, isPress: boolean): void;
  handleWheelEvent(winId: number, e: WheelEvent): void;
  handleKeyEvent(winId: number, e: KeyboardEvent, isPress: boolean): void;
  releaseAllKeys(): void;
  updateScreenDimensions(): void;
  sendKeymapUpdate(layoutId?: string): void;
  setHostClipboardText(text: string): void;
}

export class X11Server implements IX11ServerContext {
  public waylandDelegate: IWaylandDelegate | null = null;
  private opcodeRegistry: OpcodeRegistry = createDefaultOpcodeRegistry();
  private sessionStore: HostSessionStore;
  private clipboard = new X11ClipboardManager();
  private input = new X11InputDispatcher();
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
  public readonly clipboardWindowId = 0x00fffffe;
  public clipboardText = $state<string>('');
  public clipboardImageUrl = $state<string | null>(null);
  public hostClipboardText = '';
  public clipboardImageBytes: Uint8Array | null = null;
  public pendingPrintJobs = $state<Array<{ id: string; title: string; url: string; bytes: number }>>([]);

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
    this.waylandDelegate?.updateScreenDimensions();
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
  public activeDomCodeToKeycode = new Map<string, number>();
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

  public recordTraffic(rxBytes: number, txBytes: number) {
    if (rxBytes > 0) {
      this._rxWindow += rxBytes;
      this._rxTotal += rxBytes;
    }
    if (txBytes > 0) {
      this._txWindow += txBytes;
      this._txTotal += txBytes;
    }
  }

  public notifyGeomChange() {
    this.geomSeq++;
    this.stateDirty = true;
  }

  public getWindowRootOrigin(win: X11Window): { x: number; y: number } {
    return getWindowRootOrigin(this, win);
  }

  public findDeepestChildAt(win: X11Window, rootX: number, rootY: number): X11Window {
    return findDeepestChildAt(this, win, rootX, rootY);
  }

  public findWindowAtRoot(rootX: number, rootY: number): X11Window {
    return findWindowAtRoot(this, rootX, rootY);
  }

  public findChildWithMask(win: X11Window, mask: number): X11Window | null {
    return findChildWithMask(this, win, mask);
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

  constructor(sessionStore: HostSessionStore = new HostSessionStore()) {
    this.sessionStore = sessionStore;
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

  public initRootWindow() {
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

  public initDefaultColormap() {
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
    const entry = this.sessionStore.loadOrCreate(normalizedUrl, this.apiBase);
    this._sessionKeyUrl = normalizedUrl;
    this._sessionId = entry.sessionId;
    this._launchedApps = entry.launchedApps.slice(0, 20);
    return entry;
  }

  private saveHostSession(entry: StoredHostSession) {
    this.sessionStore.save(entry);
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
    this.clipboard.reset();
    this.input.resetWheel();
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

  public exportSnapshotBytes(): Uint8Array {
    return exportSnapshotBytes(this);
  }

  public async importSnapshotBytes(bytes: Uint8Array): Promise<void> {
    await importSnapshotBytes(this, bytes);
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

  public sendFocusEvent(win: X11Window, isIn: boolean) {
    this.input.sendFocusEvent(this, win, isIn);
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
    return getTopLevelWindow(this, win);
  }

  public getDrawableOffset(did: XID): { x: number; y: number } {
    return getDrawableOffset(this, did);
  }

  public needsDrawableClip(did: XID, gc?: X11GC, x?: number, y?: number, w?: number, h?: number): boolean {
    return needsDrawableClip(this, did, gc, x, y, w, h);
  }

  public withDrawableClip(
    ctx: CanvasRenderingContext2D,
    did: XID,
    gc: X11GC | undefined,
    fn: () => void
  ): void {
    withDrawableClip(this, ctx, did, gc, fn);
  }

  public getDrawableCanvas(did: XID): HTMLCanvasElement | null {
    return getDrawableCanvas(this, did);
  }

  public getDrawableCtx(did: XID): CanvasRenderingContext2D | null {
    return getDrawableCtx(this, did);
  }

  // --- Browser DOM Event Handlers -> 32-byte X11 Wire Events ---

  public handlePointerMotion(windowId: XID, e: MouseEvent) {
    if (this.waylandDelegate?.isWaylandWindow(windowId)) {
      this.waylandDelegate.handlePointerMotion(windowId, e);
      return;
    }
    this.input.handlePointerMotion(this, windowId, e);
  }

  public handleButtonEvent(windowId: XID, e: MouseEvent, isPress: boolean) {
    if (this.waylandDelegate?.isWaylandWindow(windowId)) {
      this.waylandDelegate.handleButtonEvent(windowId, e, isPress);
      return;
    }
    this.input.handleButtonEvent(this, windowId, e, isPress);
  }

  public handleWheelEvent(windowId: XID, e: WheelEvent) {
    if (this.waylandDelegate?.isWaylandWindow(windowId)) {
      this.waylandDelegate.handleWheelEvent(windowId, e);
      return;
    }
    this.input.handleWheelEvent(this, windowId, e);
  }

  public getKeyboardModifierState(): number {
    return this.input.getKeyboardModifierState(this);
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
      this.input.broadcastMappingNotify(this, 8, 248);
      this.waylandDelegate?.sendKeymapUpdate(this.keyboardLayout);
      this.addLog(`Keyboard layout switched to ${this.keyboardLayout}`, 'info');
    }
  }

  public sendKeycodeTap(keycode: number) {
    this.input.sendKeycodeTap(this, keycode);
  }

  public handleTextInput(text: string) {
    this.input.handleTextInput(this, text);
  }

  public releaseAllKeys() {
    this.waylandDelegate?.releaseAllKeys();
    this.input.releaseAllKeys(this);
  }

  public handleKeyEvent(windowId: XID, e: KeyboardEvent, isPress: boolean) {
    if (this.waylandDelegate?.isWaylandWindow(windowId)) {
      this.waylandDelegate.handleKeyEvent(windowId, e, isPress);
      return;
    }
    this.input.handleKeyEvent(this, windowId, e, isPress);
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
    if (newWin.minimized) {
      newWin.minimized = false;
      this.notifyGeomChange();
    }
    if (oldWinId === targetId && this.inputFocusWindowId !== null) {
      if (transients.length > 0) {
        this.raiseWindowStack(windowId);
        this.windows = new Map(this.windows);
      } else if ((newWin.zIndex || 0) < this.nextZIndex) {
        newWin.zIndex = ++this.nextZIndex;
        this.windows = new Map(this.windows);
      }
      this.notifyGeomChange();
      return;
    }

    const oldWin = oldWinId ? this.windows.get(oldWinId) : null;

    this.activeWindowId = targetId;
    this.inputFocusWindowId = targetId;
    this.raiseWindowStack(windowId);
    this.windows = new Map(this.windows);

    if (this.waylandDelegate?.isWaylandWindow(targetId)) {
      if (oldWin && oldWin.id !== targetId && !this.waylandDelegate.isWaylandWindow(oldWin.id)) {
        this.sendFocusEvent(oldWin, false);
      }
      this.waylandDelegate.focusWindow(targetId);
      return;
    }
    this.waylandDelegate?.focusWindow(null);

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
      hasXI2EventMask(w, XI2_EVENTS.FocusIn, 3) ||
      hasXI2EventMask(w, XI2_EVENTS.FocusOut, 3);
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
    if (this.waylandDelegate?.isWaylandWindow(windowId)) {
      this.waylandDelegate.sendDeleteWindow(windowId);
      return;
    }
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
      // Direct unmap, and disconnect single-window clients that don't support WM_DELETE_WINDOW
      this.addLog(`Closing window 0x${windowId.toString(16)} (no WM_DELETE_WINDOW)`, 'info');
      win.mapped = false;
      const cid = win.clientId;
      const hasOtherMapped = Array.from(this.windows.values()).some(
        (w) => w.id !== windowId && w.clientId === cid && w.isTopLevel && w.mapped
      );
      if (cid > 0 && !hasOtherMapped && this.ws && this.ws.readyState === WebSocket.OPEN) {
        const pkt = new Uint8Array(5);
        pkt[0] = 3; // MsgDisconnect
        new DataView(pkt.buffer).setUint32(1, cid, false);
        this.ws.send(pkt);
      }
      this.windows = new Map(this.windows);
      this.notifyGeomChange();
    }
  }

  public moveWindow(windowId: XID, newX: number, newY: number) {
    const win = this.windows.get(windowId);
    if (!win) return;

    win.x = newX;
    win.y = newY;
    this.windows = new Map(this.windows);
    this.notifyGeomChange();
    if (this.waylandDelegate?.isWaylandWindow(windowId)) return;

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
    if (this.waylandDelegate?.isWaylandWindow(windowId)) {
      const win = this.windows.get(windowId);
      if (win) {
        if (newX !== undefined) win.x = newX;
        if (newY !== undefined) win.y = newY;
        win.width = Math.max(newWidth, 60);
        win.height = Math.max(newHeight, 40);
        this.windows = new Map(this.windows);
        this.notifyGeomChange();
      }
      this.waylandDelegate.resizeWindow(windowId, newWidth, newHeight);
      return;
    }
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
    this.clipboard.setHostClipboardText(this, text);
    this.waylandDelegate?.setHostClipboardText(text);
  }

  public setHostClipboardImage(pngBytes: Uint8Array) {
    this.clipboard.setHostClipboardImage(this, pngBytes);
  }

  public onAppCopiedText(text: string) {
    this.clipboard.onAppCopiedText(this, text);
  }

  public onAppCopiedImage(pngBytes: Uint8Array) {
    this.clipboard.onAppCopiedImage(this, pngBytes);
  }

  public handleClipboardPropertyChange(clientId: number, propertyAtom: number, typeAtom: number, data: Uint8Array) {
    this.clipboard.handlePropertyChange(this, clientId, propertyAtom, typeAtom, data);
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
    this.clipboard.handleHostConversion(this, client, isLE, seq, time, requestor, selection, target, property);
  }
}

// Global server singleton instance
export const serverState = new X11Server();
if (typeof window !== 'undefined') {
  (window as any).__x11Server = serverState;
}
