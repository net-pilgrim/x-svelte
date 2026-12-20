export type XID = number;

export interface X11Property {
  type: number;
  format: number; // 8, 16, or 32
  data: Uint8Array;
}

export interface X11Colormap {
  id: XID;
  entries: Map<number, { red: number; green: number; blue: number }>;
}

export interface X11GC {
  id: XID;
  function: number; // 3 = GXcopy
  planeMask: number;
  foreground: number;
  background: number;
  lineWidth: number;
  lineStyle: number;
  capStyle: number;
  joinStyle: number;
  fillStyle: number;
  fillRule: number;
  tile: XID;
  stipple: XID;
  tileStippleXOrigin: number;
  tileStippleYOrigin: number;
  font: XID;
  subwindowMode: number;
  graphicsExposures: boolean;
  clipXOrigin: number;
  clipYOrigin: number;
  clipMask: XID;
  clipRects?: Array<{ x: number; y: number; w: number; h: number }>;
  dashOffset: number;
  dashes: number;
  arcMode: number;
}

export interface X11Pixmap {
  id: XID;
  width: number;
  height: number;
  depth: number;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
}

export interface X11Font {
  id: XID;
  name: string;
  cssFont: string;
  sizePx: number;
  charWidth: number;
  ascent: number;
  descent: number;
  bold: boolean;
  italic: boolean;
  monospace: boolean;
}

export interface X11Window {
  id: XID;
  clientId: number;
  parentId: XID;
  children: XID[];
  x: number;
  y: number;
  width: number;
  height: number;
  depth?: number;
  borderWidth: number;
  windowClass: number; // 1 = InputOutput, 2 = InputOnly
  backgroundPixel?: number;
  mapped: boolean;
  eventMask: number;
  allEventMasks: number;
  clientEventMasks: Map<number, number>;
  xi2EventMasks?: Map<number, Map<number, number>>; // clientId -> (deviceId -> 32-bit XI2 evtype bitmask)
  properties: Map<number, X11Property>;
  title: string;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  isTopLevel: boolean;
  overrideRedirect?: boolean;
  shaped?: boolean;
  shapeMask?: number;
  shapeMaskCanvas?: HTMLCanvasElement;
  minimized?: boolean;
  maximized?: boolean;
  prevBounds?: { x: number; y: number; width: number; height: number };
  supportsWmDelete?: boolean;
  supportsWmTakeFocus?: boolean;
  transientFor?: XID;
  zIndex?: number;
}

export interface X11ClientConnection {
  id: number;
  resourceIdBase: number;
  resourceIdMask: number;
  sequenceNumber: number;
  lastSeq?: number;
  handshakeDone: boolean;
  byteOrder: 'little' | 'big';
  isLE?: boolean;
  buffer: Uint8Array;
}

export interface PointerGrab {
  clientId: number;
  grabWindowId: XID;
  ownerEvents: boolean;
  eventMask: number;
  pointerMode: number;
  keyboardMode: number;
  time: number;
  isXI2?: boolean;
  xiEventMask?: number;
}

export interface KeyboardGrab {
  clientId: number;
  grabWindowId: XID;
  ownerEvents: boolean;
  pointerMode: number;
  keyboardMode: number;
  time: number;
  isXI2?: boolean;
  xiEventMask?: number;
}
