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

export type SVGNode =
  | {
      id: number;
      type: 'rect';
      x: number;
      y: number;
      width: number;
      height: number;
      fill?: string;
      stroke?: string;
      strokeWidth?: number;
      rx?: number;
      ry?: number;
      key?: string;
    }
  | {
      id: number;
      type: 'ellipse';
      cx: number;
      cy: number;
      rx: number;
      ry: number;
      fill?: string;
      stroke?: string;
      strokeWidth?: number;
      key?: string;
    }
  | {
      id: number;
      type: 'path';
      d: string;
      fill?: string;
      stroke?: string;
      strokeWidth?: number;
      key?: string;
    }
  | {
      id: number;
      type: 'segment';
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      stroke: string;
      strokeWidth: number;
      key?: string;
    }
  | {
      id: number;
      type: 'polyline';
      points: string;
      fill?: string;
      stroke: string;
      strokeWidth: number;
      key?: string;
    }
  | {
      id: number;
      type: 'text';
      x: number;
      y: number;
      text: string;
      fill: string;
      fontSize: string;
      fontFamily: string;
      key?: string;
      bgBox?: { x: number; y: number; width: number; height: number; fill: string };
    }
  | {
      id: number;
      type: 'image';
      x: number;
      y: number;
      width: number;
      height: number;
      href: string;
      key?: string;
    };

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
  properties: Map<number, X11Property>;
  title: string;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  isTopLevel: boolean;
  overrideRedirect?: boolean;
  shaped?: boolean;
  shapeMask?: number;
  minimized?: boolean;
  maximized?: boolean;
  prevBounds?: { x: number; y: number; width: number; height: number };
  supportsWmDelete?: boolean;
  supportsWmTakeFocus?: boolean;
  zIndex?: number;
  svgNodes: SVGNode[];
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
}

export interface KeyboardGrab {
  clientId: number;
  grabWindowId: XID;
  ownerEvents: boolean;
  pointerMode: number;
  keyboardMode: number;
  time: number;
}
