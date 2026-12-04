import { createDefaultOpcodeRegistry, OpcodeRegistry, type IX11ServerContext, type X11RequestContext } from './handlers';
import type { XID, X11Window, X11GC, X11Pixmap, X11Colormap, X11Property, X11ClientConnection, PointerGrab, KeyboardGrab } from './types';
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
import {
  svgClearArea,
  svgPolyFillRectangle,
  svgPolyRectangle,
  svgPolySegment,
  svgPolyLine,
  svgPolyArc,
  svgPolyFillArc,
  svgPolyText8,
  svgImageText8,
} from './svg';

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
  public rendererMode = $state<'canvas' | 'svg'>('canvas');
  public pointerGrab = $state<PointerGrab | null>(null);
  public keyboardGrab = $state<KeyboardGrab | null>(null);

  public toggleRendererMode() {
    this.rendererMode = this.rendererMode === 'canvas' ? 'svg' : 'canvas';
    this.addLog(`Switched renderer mode to ${this.rendererMode.toUpperCase()}`, 'info');
  }

  // Internal resources
  public pixmaps = new Map<XID, X11Pixmap>();
  public graphicsContexts = new Map<XID, X11GC>();
  public colormaps = new Map<XID, X11Colormap>();
  public atoms = new AtomTable();
  public clients = new Map<number, X11ClientConnection>();
  public selections = new Map<number, { owner: number; time: number }>();
  public readonly clipboardWindowId = 0x00fffffe;
  public clipboardText = $state<string>('');
  public hostClipboardText = '';

  public screenWidth = typeof window !== 'undefined' ? (window.innerWidth || 1920) : 1920;
  public screenHeight = typeof window !== 'undefined' ? (window.innerHeight || 1080) : 1080;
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
    const widthMm = Math.round((this.screenWidth * 25.4) / 96);
    const heightMm = Math.round((this.screenHeight * 25.4) / 96);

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

  public notifyGeomChange() {
    this.geomSeq++;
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

  public updateRootPointer(clientX: number, clientY: number, buttons?: number) {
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
    rootProps.set(23, { // XA_RESOURCE_MANAGER
      type: 31, // XA_STRING
      format: 8,
      data: new TextEncoder().encode(DEFAULT_RESOURCE_MANAGER),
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
      svgNodes: [],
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
      svgNodes: [],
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
      svgNodes: [],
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

    const host = window.location.hostname || 'localhost';
    const port = window.location.port === '5173' ? '6080' : window.location.port || '6080';
    const url = wsUrl || `ws://${host}:${port}/ws`;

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

    this.ws.onopen = () => {
      this.connected = true;
      this.addLog('Connected to X11 WebSocket bridge!', 'info');
    };

    this.ws.onclose = (event) => {
      this.connected = false;
      if (event.code === 4001 || event.code === 1008) {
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

      const msgType = data[0];
      const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
      const clientId = view.getUint32(1, false); // Big endian client_id
      const payload = data.subarray(5);

      if (msgType === 1) {
        // MSG_CLIENT_CONNECT
        this.handleClientConnect(clientId);
      } else if (msgType === 2) {
        // MSG_CLIENT_DATA
        this.handleClientData(clientId, payload);
      } else if (msgType === 3) {
        // MSG_CLIENT_DISCONNECT
        this.handleClientDisconnect(clientId);
      }
    };
  }

  public sendToClient(clientId: number, data: Uint8Array) {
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
    win.svgNodes = [];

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
    const clipAtom = this.atoms.getId('CLIPBOARD') || this.atoms.intern('CLIPBOARD', false);
    const primaryAtom = 1; // XA_PRIMARY
    const now = Date.now();
    this.selections.set(clipAtom, { owner: this.clipboardWindowId, time: now });
    this.selections.set(primaryAtom, { owner: this.clipboardWindowId, time: now });
    this.addLog(`Clipboard synced from host (${text.length} chars)`, 'info');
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
    const atomType = 4; // XA_ATOM

    const reqWin = this.windows.get(requestor);
    let targetProperty = property;
    if (targetProperty === 0) {
      targetProperty = target;
    }

    if (target === targetsAtom) {
      const supported = [targetsAtom, utf8Atom, stringAtom, textAtom];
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
