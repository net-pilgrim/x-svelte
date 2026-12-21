import type { OPCODES } from '../protocol';
import type { BinaryReader } from '../buffer';
import type { RequestMeta } from '../requests';
import type { X11ClientConnection, X11Window, X11GC, X11Pixmap, X11Colormap, X11Property, X11Font, XID, PointerGrab, KeyboardGrab } from '../types';
import type { AtomTable } from '../atoms';

export type X11Opcode = typeof OPCODES[keyof typeof OPCODES];
export type { RequestMeta };

export interface X11RequestContext {
  client: X11ClientConnection;
  opcode: number;
  dataByte: number;
  reader: BinaryReader;
  seq: number;
  payload: Uint8Array;
  isLE: boolean;
}

export interface IX11ServerContext {
  readonly rootWindowId: number;
  readonly defaultColormapId: number;
  readonly rootVisualId: number;
  rootPointerX: number;
  rootPointerY: number;
  pointerButtons: number;
  activeWindowId: number | null;
  inputFocusWindowId: number | null;
  lastHoverWindowId: XID | null;
  nextZIndex: number;
  windows: Map<XID, X11Window>;
  pixmaps: Map<XID, X11Pixmap>;
  graphicsContexts: Map<XID, X11GC>;
  colormaps: Map<XID, X11Colormap>;
  fonts: Map<XID, X11Font>;
  atoms: AtomTable;
  clients: Map<number, X11ClientConnection>;
  selections: Map<number, { owner: number; time: number }>;
  xiRawMotionClients: Set<number>;
  xkbEventClients?: Set<number>;
  pointerGrab: PointerGrab | null;
  keyboardGrab: KeyboardGrab | null;
  pressedKeycodes?: Set<number>;
  lockedModifiers?: number;
  getKeyboardModifierState?(): number;
  readonly clipboardWindowId: number;
  clipboardText: string;
  hostClipboardText: string;

  screenWidth: number;
  screenHeight: number;
  dpr: number;
  configTimestamp: number;
  randrEventMasks: Map<number, number>;
  updateScreenDimensions(width: number, height: number): void;
  broadcastRRScreenChangeNotify(): void;
  notifyGeomChange?(): void;

  setHostClipboardText(text: string): void;
  setHostClipboardImage?(pngBytes: Uint8Array): void;
  onAppCopiedText(text: string): void;
  onAppCopiedImage?(pngBytes: Uint8Array): void;
  onBell?(percent?: number): void;
  handleClipboardPropertyChange?(clientId: number, propertyAtom: number, typeAtom: number, data: Uint8Array): void;
  handleHostClipboardConversion(
    client: X11ClientConnection,
    isLE: boolean,
    seq: number,
    time: number,
    requestor: number,
    selection: number,
    target: number,
    property: number
  ): void;

  sendToClient(clientId: number, data: Uint8Array): void;
  sendEventToMask(win: X11Window, mask: number, eventBuilder: (seq: number) => Uint8Array): void;
  notifyPropertyChange(win: X11Window, atom: number, state: number): void;
  applyShapeMask(win: X11Window | null | undefined): void;
  destroyWindowInternal(wid: number): void;
  focusWindow(windowId: XID): void;
  raiseWindowStack?(windowId: XID): void;
  sendFocusEvent?(win: X11Window, isIn: boolean): void;
  addLog(msg: string, type: 'info' | 'warn' | 'error' | 'x11'): void;
  getDrawableCtx(did: number): CanvasRenderingContext2D | null;
  getDrawableCanvas(did: number): HTMLCanvasElement | null;
  getDrawableOffset(did: number): { x: number; y: number };
  needsDrawableClip(did: number, gc?: X11GC, x?: number, y?: number, w?: number, h?: number): boolean;
  withDrawableClip(ctx: CanvasRenderingContext2D, did: number, gc: X11GC | undefined, fn: () => void): void;
  getWindowRootOrigin(win: X11Window): { x: number; y: number };
  getTopLevelWindow(win: X11Window): X11Window;
  moveWindow(windowId: number, newX: number, newY: number): void;
  resizeWindow(windowId: number, newWidth: number, newHeight: number, newX?: number, newY?: number): void;
  applyGCValues(gc: X11GC, mask: number, reader: BinaryReader): void;
  applyGCValueList(gc: X11GC, mask: number, values: number[]): void;
}

// Compile-time exhaustive polymorphic handler map over a discriminated union of decoded requests.
export type TypedHandlerMap<R extends { kind: string }> = {
  [K in R['kind']]: (
    server: IX11ServerContext,
    req: Extract<R, { kind: K }>,
    meta: RequestMeta
  ) => void;
};

export interface OpcodeAdapter {
  readonly opcode: number;
  readonly name: string;
  execute(server: IX11ServerContext, ctx: X11RequestContext): void;
}
