import {
  createDefaultOpcodeRegistry,
  OpcodeRegistry,
  exportRenderState,
  importRenderState,
  type IX11ServerContext,
  type X11RequestContext,
  type SerializedRenderState,
} from './handlers';
import type { XID, X11Window, X11GC, X11Pixmap, X11Colormap, X11Property, X11Font, X11ClientConnection, PointerGrab, KeyboardGrab } from './types';
import { BinaryReader, BinaryWriter } from './buffer';
import {
  OPCODES,
  OpcodeCategory,
  getOpcodeCategory,
  EVENT_MASKS,
  buildConnectionSetupReply,
  buildErrorPacket,
  buildReplyPacket,
  serializeMotionNotify,
  serializeButtonEvent,
  serializeKeyEvent,
  serializeCrossingEvent,
  serializeFocusEvent,
  serializeExpose,
  serializeConfigureNotify,
  serializeMapNotify,
  serializeReparentNotify,
  serializeUnmapNotify,
  serializeClientMessage,
  serializeNoExposure,
  serializePropertyNotify,
  serializeRRScreenChangeNotify,
} from './protocol';
import { AtomTable } from './atoms';
import { DEFAULT_RESOURCE_MANAGER } from './resources';
import { KEYCODE_MAP, KEYSYMS, domEventToKeycode } from './keysyms';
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
  private _lastRawMotionAt = 0;
  private _rawMotionTimer: ReturnType<typeof setTimeout> | null = null;
  public readonly clipboardWindowId = 0x00fffffe;
  public clipboardText = $state<string>('');
  public clipboardImageUrl = $state<string | null>(null);
  public hostClipboardText = '';
  public clipboardImageBytes: Uint8Array | null = null;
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
  public workspaceRect: { left: number; top: number } | null = null;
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
  private pendingWsFrames: Uint8Array[] = [];
  private _checkpointTimer: ReturnType<typeof setInterval> | null = null;
  private _lastCheckpointAt = 0;
  private _ackTimer: ReturnType<typeof setTimeout> | null = null;
  private _lifecycleBound = false;
  private stateDirty = false;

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
    console.log(`[${type.toUpperCase()}] ${msg}`);
    const time = new Date().toLocaleTimeString();
    this.logEntries = [
      ...this.logEntries.slice(-100),
      { id: ++this.logIdCounter, time, msg, type }
    ];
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

  public connect(wsUrl?: string) {
    this.sessionSuperseded = false;
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }

    const proto = typeof window !== 'undefined' && window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const host = (typeof window !== 'undefined' && window.location.hostname) || 'localhost';
    const rawPort = typeof window !== 'undefined' ? window.location.port : '6080';
    const port = rawPort === '5173' ? '6080' : rawPort;
    const portPart = port ? `:${port}` : '';
    const url = wsUrl || `${proto}//${host}${portPart}/ws`;

    this.addLog(`Connecting to bridge WebSocket: ${url}`, 'info');

    this.ws = new WebSocket(url);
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
      }, 3000);
    }

    if (typeof window !== 'undefined' && !this._lifecycleBound) {
      this._lifecycleBound = true;
      window.addEventListener('pagehide', () => this.flushSession());
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') this.flushSession();
      });
    }

    this.ws.onopen = () => {
      this.connected = true;
      this.walSeq = 0n;
      this.lastAckedWalSeq = 0n;
      this.lastCheckpointedWalSeq = 0n;
      this.restoreLastAckedWalSeq = 0n;
      this.suppressOutbound = false;
      this.isRestoring = false;
      this.pendingWsFrames = [];
      this.addLog('Connected to X11 WebSocket bridge!', 'info');
    };

    this.ws.onclose = (event) => {
      this.connected = false;
      if (event.code === 4001 || event.code === 4003 || event.code === 1008) {
        this.sessionSuperseded = true;
        this.addLog(`Session closed (${event.code}: ${event.reason || 'superseded by another tab'}). Reconnect paused.`, 'warn');
        return;
      }
      this.addLog('Disconnected from X11 bridge. Reconnecting in 3s...', 'warn');
      setTimeout(() => this.connect(wsUrl), 3000);
    };

    this.ws.onerror = (err) => {
      this.addLog(`WebSocket error: ${err}`, 'error');
    };

    this.ws.onmessage = async (event) => {
      let data: Uint8Array;
      if (event.data instanceof ArrayBuffer) {
        data = new Uint8Array(event.data);
      } else if (event.data instanceof Blob) {
        data = new Uint8Array(await event.data.arrayBuffer());
      } else {
        return;
      }
      if (data.length < 5) return;
      this._rxWindow += data.length;
      this._rxTotal += data.length;

      if (this.isRestoring) {
        this.pendingWsFrames.push(data);
        return;
      }
      await this.processWsFrame(data);
    };
  }

  private dispatchCoreFrame(data: Uint8Array) {
    if (data.length < 5) return;
    const msgType = data[0];
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const clientId = view.getUint32(1, false);
    const payload = data.subarray(5);

    if (msgType === 1) {
      this.handleClientConnect(clientId);
    } else if (msgType === 2) {
      this.handleClientData(clientId, payload);
    } else if (msgType === 3) {
      this.handleClientDisconnect(clientId);
    }
  }

  private async processWsFrame(data: Uint8Array) {
    const msgType = data[0];
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);

    if (msgType === 1 || msgType === 2 || msgType === 3) {
      this.walSeq += 1n;
      this.dispatchCoreFrame(data);
      this.scheduleAck();
      if (this.walSeq - this.lastCheckpointedWalSeq >= 200n && Date.now() - this._lastCheckpointAt >= 2000) {
        this.sendCheckpoint();
      }
      return;
    }

    if (msgType === 6 && data.length >= 17) {
      // MsgRestore: [6][uint64 cpSeq][uint64 lastAckedWalSeq][checkpoint bytes]
      const cpSeq = view.getBigUint64(1, false);
      const ackSeq = view.getBigUint64(9, false);
      const cpBytes = data.subarray(17);

      this.isRestoring = true;
      this.walSeq = cpSeq;
      this.lastCheckpointedWalSeq = cpSeq;
      this.lastAckedWalSeq = ackSeq;
      this.restoreLastAckedWalSeq = ackSeq;

      try {
        await this.importSnapshotBytes(cpBytes);
      } catch (err) {
        this.addLog(`Checkpoint restore failed: ${err}`, 'error');
      } finally {
        this.isRestoring = false;
      }

      while (this.pendingWsFrames.length > 0 && !this.isRestoring) {
        const next = this.pendingWsFrames.shift()!;
        await this.processWsFrame(next);
      }
      return;
    }

    if (msgType === 7 && data.length >= 14) {
      // MsgWalFrame: [7][uint64 walSeq][inner frame]
      const seq = view.getBigUint64(1, false);
      const inner = data.subarray(9);
      this.walSeq = seq;
      this.suppressOutbound = seq <= this.restoreLastAckedWalSeq;
      this.dispatchCoreFrame(inner);
      return;
    }

    if (msgType === 8 && data.length >= 9) {
      // MsgRestoreDone: [8][uint64 currentWalSeq]
      const curSeq = view.getBigUint64(1, false);
      this.suppressOutbound = false;
      this.walSeq = curSeq;
      this.windows = new Map(this.windows);
      this.notifyGeomChange();
      this.sendWalAck();
      this.exposeAllMappedWindows();
      this.addLog(
        `Session restored (walSeq=${curSeq}, clients=${this.clients.size}, windows=${this.windows.size})`,
        'info'
      );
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
      zIndex: w.zIndex,
      canvasUrl:
        w.isTopLevel && w.width > 1 && w.height > 1 && w.canvas && typeof w.canvas.toDataURL === 'function'
          ? w.canvas.toDataURL('image/png')
          : undefined,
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
        zIndex: w.zIndex,
      });
      if (w.canvasUrl) {
        imageLoads.push(this.drawDataUrlToCanvas(ctx, w.canvasUrl));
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

  public sendEventToMask(win: X11Window, mask: number, buildPacket: (seq: number) => Uint8Array) {
    const sentClients = new Set<number>();
    if (win.clientEventMasks) {
      for (const [cid, cMask] of win.clientEventMasks.entries()) {
        if ((cMask & mask) !== 0) {
          const c = this.clients.get(cid);
          if (c) {
            this.sendToClient(cid, buildPacket(c.sequenceNumber));
            sentClients.add(cid);
          }
        }
      }
    }
    if (!sentClients.has(win.clientId) && (win.eventMask & mask) !== 0) {
      const c = this.clients.get(win.clientId);
      if (c) {
        this.sendToClient(c.id, buildPacket(c.sequenceNumber));
      }
    }
  }

  public notifyPropertyChange(win: X11Window, atom: number, state: number) {
    const now = Date.now() & 0xffffffff;
    this.sendEventToMask(win, EVENT_MASKS.PropertyChange, (seq) =>
      serializePropertyNotify(seq, win.id, atom, now, state)
    );
  }

  public destroyWindowInternal(wid: number) {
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
    // Trigger reactivity
    this.windows = new Map(this.windows);
  }

  private handleClientData(clientId: number, chunk: Uint8Array) {
    let client = this.clients.get(clientId);
    if (!client) {
      this.handleClientConnect(clientId);
      client = this.clients.get(clientId)!;
    }

    // Append chunk to client buffer
    const merged = new Uint8Array(client.buffer.length + chunk.length);
    merged.set(client.buffer, 0);
    merged.set(chunk, client.buffer.length);
    client.buffer = merged;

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
          this.dispatchRequest(client, opcode, dataByte, requestData);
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

    const handler = this.opcodeRegistry.get(opcode);
    if (handler) {
      handler.execute(this, ctx);
    } else {
      this.addLog(`Unhandled opcode: ${opcode} from client #${client.id}`, 'warn');
    }
  }

  public applyGCValues(gc: X11GC, mask: number, reader: BinaryReader) {
    let bit = 1;
    for (let i = 0; i < 23; i++) {
      if (mask & bit) {
        const val = reader.readCard32();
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
          case 0x80000: gc.clipMask = val; break;
          case 0x100000: gc.dashOffset = val & 0xffff; break;
          case 0x200000: gc.dashes = val & 0xff; break;
          case 0x400000: gc.arcMode = val & 0xff; break;
        }
      }
      bit <<= 1;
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

    let state = 0;
    if (e.buttons & 1) state |= 0x100; // Button1
    if (e.buttons & 4) state |= 0x200; // Button2
    if (e.buttons & 2) state |= 0x400; // Button3
    if (e.shiftKey) state |= 0x01;
    if (e.ctrlKey) state |= 0x04;
    if (e.altKey) state |= 0x08;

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
            if (checkWin.eventMask & motionMask) {
              deliveredNormally = true;
              break;
            }
            if (checkWin.isTopLevel) break;
            checkWin = this.windows.get(checkWin.parentId) || null;
          }
        }

        if (!deliveredNormally) {
          if ((grab.eventMask & motionMask) !== 0 || grab.eventMask === 0) {
            const grabOrigin = this.getWindowRootOrigin(grabWin);
            const winRelX = rootX - grabOrigin.x;
            const winRelY = rootY - grabOrigin.y;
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

    // Crossing events (EnterNotify / LeaveNotify)
    if (this.lastHoverWindowId !== targetWin.id) {
      if (this.lastHoverWindowId) {
        const prevWin = this.windows.get(this.lastHoverWindowId);
        if (prevWin && (prevWin.eventMask & EVENT_MASKS.LeaveWindow)) {
          const prevClient = this.clients.get(prevWin.clientId);
          if (prevClient) {
            const pOrigin = this.getWindowRootOrigin(prevWin);
            this.sendToClient(
              prevClient.id,
              serializeCrossingEvent(
                false,
                prevClient.sequenceNumber,
                time,
                this.rootWindowId,
                prevWin.id,
                0,
                rootX,
                rootY,
                rootX - pOrigin.x,
                rootY - pOrigin.y,
                state
              )
            );
          }
        }
      }

      this.lastHoverWindowId = targetWin.id;
      if (targetWin.eventMask & EVENT_MASKS.EnterWindow) {
        const targetClient = this.clients.get(targetWin.clientId);
        if (targetClient) {
          const tOrigin = this.getWindowRootOrigin(targetWin);
          this.sendToClient(
            targetClient.id,
            serializeCrossingEvent(
              true,
              targetClient.sequenceNumber,
              time,
              this.rootWindowId,
              targetWin.id,
              0,
              rootX,
              rootY,
              rootX - tOrigin.x,
              rootY - tOrigin.y,
              state
            )
          );
        }
      }
    }

    // MotionNotify propagation
    let cur: X11Window | null = targetWin;
    while (cur && cur.id !== 0 && cur.id !== this.rootWindowId) {
      if (cur.eventMask & (EVENT_MASKS.PointerMotion | EVENT_MASKS.PointerMotionHint)) {
        const client = this.clients.get(cur.clientId);
        if (client) {
          const curOrigin = this.getWindowRootOrigin(cur);
          const winRelX = rootX - curOrigin.x;
          const winRelY = rootY - curOrigin.y;
          const packet = serializeMotionNotify(
            client.sequenceNumber,
            time,
            this.rootWindowId,
            cur.id,
            0,
            rootX,
            rootY,
            winRelX,
            winRelY,
            state
          );
          this.sendToClient(client.id, packet);
        }
        break;
      }
      if (cur.isTopLevel) break;
      cur = this.windows.get(cur.parentId) || null;
    }
  }

  public handleButtonEvent(windowId: XID, e: MouseEvent, isPress: boolean) {
    this.updateRootPointer(e.clientX, e.clientY, e.buttons);
    const rootX = Math.round(this.rootPointerX);
    const rootY = Math.round(this.rootPointerY);

    const targetWin = this.findWindowAtRoot(rootX, rootY);
    if (isPress && targetWin.id !== this.rootWindowId) {
      const topWin = this.getTopLevelWindow(targetWin);
      if (!topWin.overrideRedirect) {
        this.focusWindow(topWin.id);
      }
    }

    let button = 1;
    if (e.button === 1) button = 2; // Middle
    else if (e.button === 2) button = 3; // Right

    let state = 0;
    if (e.shiftKey) state |= 0x01;
    if (e.ctrlKey) state |= 0x04;
    if (e.altKey) state |= 0x08;

    if (isPress) {
      if ((e.buttons & 1) && button !== 1) state |= 0x100;
      if ((e.buttons & 4) && button !== 2) state |= 0x200;
      if ((e.buttons & 2) && button !== 3) state |= 0x400;
    } else {
      if (button === 1) state |= 0x100;
      else if (button === 2) state |= 0x200;
      else if (button === 3) state |= 0x400;
    }

    const mask = isPress ? EVENT_MASKS.ButtonPress : EVENT_MASKS.ButtonRelease;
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
            if (checkWin.eventMask & mask) {
              deliveredNormally = true;
              break;
            }
            if (checkWin.isTopLevel) break;
            checkWin = this.windows.get(checkWin.parentId) || null;
          }
        }

        if (!deliveredNormally) {
          const wantsEvent = (grab.eventMask & mask) !== 0 || (grab.eventMask === 0);
          if (wantsEvent) {
            const grabOrigin = this.getWindowRootOrigin(grabWin);
            const winRelX = rootX - grabOrigin.x;
            const winRelY = rootY - grabOrigin.y;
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
      } else {
        this.pointerGrab = null;
      }
    }

    // Propagate up to an ancestor that has ButtonPress/Release masked
    let eventWin: X11Window | null = null;
    let cur: X11Window | null = targetWin;
    while (cur && cur.id !== 0 && cur.id !== this.rootWindowId) {
      if (cur.eventMask & mask) {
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
      const client = this.clients.get(eventWin.clientId);
      if (client) {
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

        const packet = serializeButtonEvent(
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
        );
        this.sendToClient(client.id, packet);
        this.addLog(`Button${isPress ? 'Press' : 'Release'} #${button} -> 0x${eventWin.id.toString(16)} at (${winRelX},${winRelY})`, 'x11');
      }
    }
  }

  public handleKeyEvent(windowId: XID, e: KeyboardEvent, isPress: boolean) {
    const keycode = domEventToKeycode(e);
    if (!keycode) return;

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

    if (this.keyboardGrab) {
      const grab = this.keyboardGrab;
      const grabWin = this.windows.get(grab.grabWindowId);
      const grabClient = this.clients.get(grab.clientId);
      if (grabWin && grabClient) {
        const isOwnerWindow = targetWin && targetWin.clientId === grab.clientId;
        if (!grab.ownerEvents || !isOwnerWindow) {
          let state = 0;
          if (e.shiftKey) state |= 0x01;
          if (e.ctrlKey) state |= 0x04;
          if (e.altKey) state |= 0x08;
          if (e.metaKey) state |= 0x40;
          const time = performance.now() >>> 0;
          const grabOrigin = this.getWindowRootOrigin(grabWin);
          const rootX = Math.round(this.rootPointerX);
          const rootY = Math.round(this.rootPointerY);
          const winRelX = rootX - grabOrigin.x;
          const winRelY = rootY - grabOrigin.y;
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
          this.addLog(`Grabbed Key${isPress ? 'Press' : 'Release'} keycode=${keycode} ('${e.key}') -> 0x${grabWin.id.toString(16)}`, 'x11');
          return;
        }
      } else {
        this.keyboardGrab = null;
      }
    }

    const mask = isPress ? EVENT_MASKS.KeyPress : EVENT_MASKS.KeyRelease;
    const top = this.getTopLevelWindow(targetWin);

    // 1. If targetWin itself selects mask, use it directly (e.g. focused child widget like VT100 in xterm)
    let eventWin: X11Window | null = null;
    if (targetWin.eventMask & mask) {
      eventWin = targetWin;
    }

    // 2. If pointer is currently over a descendant of top, check from that child upwards
    if (!eventWin) {
      const underPointer = this.findDeepestChildAt(top, this.rootPointerX, this.rootPointerY);
      let cur: X11Window | null = underPointer;
      while (cur && cur.id !== 0 && cur.id !== this.rootWindowId) {
        if (cur.eventMask & mask) {
          eventWin = cur;
          break;
        }
        if (cur.id === top.id) break;
        cur = this.windows.get(cur.parentId) || null;
      }
    }

    // 3. Look for any mapped descendant of top that selects the mask
    if (!eventWin) {
      eventWin = this.findChildWithMask(top, mask);
    }

    // 4. If top itself selects the mask
    if (!eventWin && (top.eventMask & mask)) {
      eventWin = top;
    }

    // 5. Fallback to targetWin
    if (!eventWin) {
      eventWin = targetWin;
    }

    let state = 0;
    if (e.shiftKey) state |= 0x01;
    if (e.ctrlKey) state |= 0x04;
    if (e.altKey) state |= 0x08;
    if (e.metaKey) state |= 0x40;

    const client = this.clients.get(eventWin.clientId);
    if (client) {
      const time = performance.now() >>> 0;
      const eventOrigin = this.getWindowRootOrigin(eventWin);
      const rootX = Math.round(this.rootPointerX);
      const rootY = Math.round(this.rootPointerY);
      const winRelX = rootX - eventOrigin.x;
      const winRelY = rootY - eventOrigin.y;

      const packet = serializeKeyEvent(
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
      );
      this.sendToClient(client.id, packet);
    }
    this.addLog(`Key${isPress ? 'Press' : 'Release'} keycode=${keycode} ('${e.key}') -> 0x${eventWin.id.toString(16)}`, 'x11');
  }

  public focusWindow(windowId: XID) {
    const newWin = this.windows.get(windowId);
    if (!newWin || newWin.overrideRedirect) return;

    const oldWinId = this.activeWindowId;
    const oldWin = oldWinId ? this.windows.get(oldWinId) : null;

    this.activeWindowId = windowId;
    this.inputFocusWindowId = windowId;
    newWin.zIndex = ++this.nextZIndex;
    this.windows = new Map(this.windows);

    // Update _NET_ACTIVE_WINDOW on root
    const netActiveWindowAtom = this.atoms.getId('_NET_ACTIVE_WINDOW');
    const rootWin = this.windows.get(this.rootWindowId);
    if (netActiveWindowAtom && rootWin) {
      const actBuf = new Uint8Array(4);
      new DataView(actBuf.buffer).setUint32(0, windowId, true);
      rootWin.properties.set(netActiveWindowAtom, {
        type: 33, // WINDOW
        format: 32,
        data: actBuf,
      });
      this.notifyPropertyChange(rootWin, netActiveWindowAtom, 0);
    }

    if (oldWin && oldWin.id !== windowId) {
      const oldFocusTarget = (oldWin.eventMask & EVENT_MASKS.FocusChange)
        ? oldWin
        : this.findChildWithMask(oldWin, EVENT_MASKS.FocusChange);
      if (oldFocusTarget) {
        const oldClient = this.clients.get(oldFocusTarget.clientId);
        if (oldClient) {
          this.sendToClient(oldClient.id, serializeFocusEvent(false, oldClient.sequenceNumber, oldFocusTarget.id));
        }
      }
    }

    const newFocusTarget = (newWin.eventMask & EVENT_MASKS.FocusChange)
      ? newWin
      : this.findChildWithMask(newWin, EVENT_MASKS.FocusChange);
    if (newFocusTarget) {
      this.inputFocusWindowId = newFocusTarget.id;
      const newClient = this.clients.get(newFocusTarget.clientId);
      if (newClient) {
        this.sendToClient(newClient.id, serializeFocusEvent(true, newClient.sequenceNumber, newFocusTarget.id));
      }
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
