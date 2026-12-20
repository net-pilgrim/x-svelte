import { BinaryReader } from './buffer';
import { OPCODES } from './protocol';
import type { X11ClientConnection, XID } from './types';

export interface RequestMeta {
  client: X11ClientConnection;
  seq: number;
  isLE: boolean;
}

export interface X11Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface X11Point {
  x: number;
  y: number;
}

export interface X11Segment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface X11Arc {
  x: number;
  y: number;
  width: number;
  height: number;
  angle1: number;
  angle2: number;
}

// ============================================================================
// Window Request Discriminated Union (Opcodes 1..5, 7..15)
// ============================================================================

export type WindowRequest =
  | {
      kind: 'CreateWindow';
      depth: number;
      wid: XID;
      parentId: XID;
      x: number;
      y: number;
      width: number;
      height: number;
      borderWidth: number;
      windowClass: number;
      visual: XID;
      backgroundPixel?: number;
      overrideRedirect: boolean;
      eventMask: number;
    }
  | {
      kind: 'ChangeWindowAttributes';
      wid: XID;
      backgroundPixel?: number;
      overrideRedirect?: boolean;
      eventMask?: number;
    }
  | { kind: 'GetWindowAttributes'; wid: XID }
  | { kind: 'DestroyWindow'; wid: XID }
  | { kind: 'DestroySubwindows'; wid: XID }
  | { kind: 'ReparentWindow'; wid: XID; parentId: XID; x: number; y: number }
  | { kind: 'MapWindow'; wid: XID }
  | { kind: 'MapSubwindows'; wid: XID }
  | { kind: 'UnmapWindow'; wid: XID }
  | { kind: 'UnmapSubwindows'; wid: XID }
  | {
      kind: 'ConfigureWindow';
      wid: XID;
      x?: number;
      y?: number;
      width?: number;
      height?: number;
      borderWidth?: number;
      stackMode?: number;
    }
  | { kind: 'CirculateWindow'; direction: number; wid: XID }
  | { kind: 'GetGeometry'; did: XID }
  | { kind: 'QueryTree'; wid: XID };

// ============================================================================
// Graphics Request Discriminated Union (Opcodes 53..73)
// ============================================================================

export type GraphicsRequest =
  | { kind: 'CreatePixmap'; depth: number; pid: XID; drawableId: XID; width: number; height: number }
  | { kind: 'FreePixmap'; pid: XID }
  | { kind: 'CreateGC'; gcid: XID; drawableId: XID; valueMask: number; values: number[] }
  | { kind: 'ChangeGC'; gcid: XID; valueMask: number; values: number[] }
  | { kind: 'CopyGC'; srcId: XID; dstId: XID; mask: number }
  | { kind: 'SetDashes'; gcid: XID; dashOffset: number; dashes: Uint8Array }
  | { kind: 'SetClipRectangles'; ordering: number; gcid: XID; clipXOrigin: number; clipYOrigin: number; rects: X11Rect[] }
  | { kind: 'FreeGC'; gcid: XID }
  | { kind: 'ClearArea'; exposures: boolean; wid: XID; x: number; y: number; width: number; height: number }
  | { kind: 'CopyArea'; srcId: XID; dstId: XID; gcid: XID; srcX: number; srcY: number; dstX: number; dstY: number; width: number; height: number }
  | { kind: 'CopyPlane'; srcId: XID; dstId: XID; gcid: XID; srcX: number; srcY: number; dstX: number; dstY: number; width: number; height: number; bitPlane: number }
  | { kind: 'PolyPoint'; coordinateMode: number; did: XID; gcid: XID; points: X11Point[] }
  | { kind: 'PolyLine'; coordinateMode: number; did: XID; gcid: XID; points: X11Point[] }
  | { kind: 'PolySegment'; did: XID; gcid: XID; segments: X11Segment[] }
  | { kind: 'PolyRectangle'; did: XID; gcid: XID; rects: X11Rect[] }
  | { kind: 'PolyArc'; did: XID; gcid: XID; arcs: X11Arc[] }
  | { kind: 'FillPoly'; did: XID; gcid: XID; shape: number; coordinateMode: number; points: X11Point[] }
  | { kind: 'PolyFillRectangle'; did: XID; gcid: XID; rects: X11Rect[] }
  | { kind: 'PolyFillArc'; did: XID; gcid: XID; arcs: X11Arc[] }
  | { kind: 'PutImage'; format: number; did: XID; gcid: XID; width: number; height: number; dstX: number; dstY: number; leftPad: number; depth: number; data: Uint8Array }
  | { kind: 'GetImage'; format: number; did: XID; x: number; y: number; width: number; height: number; planeMask: number };

// ============================================================================
// Property, Atom & Selection Requests (Opcodes 16..24, 114)
// ============================================================================

export type PropertyRequest =
  | { kind: 'InternAtom'; onlyIfExists: boolean; name: string }
  | { kind: 'GetAtomName'; atomId: number }
  | { kind: 'ChangeProperty'; mode: number; wid: XID; propertyAtom: number; typeAtom: number; format: number; data: Uint8Array }
  | { kind: 'DeleteProperty'; wid: XID; propertyAtom: number }
  | { kind: 'GetProperty'; deleteProp: boolean; wid: XID; propertyAtom: number; typeAtom: number; longOffset: number; longLength: number }
  | { kind: 'ListProperties'; wid: XID }
  | { kind: 'RotateProperties' }
  | { kind: 'SetSelectionOwner'; owner: XID; selection: number; time: number }
  | { kind: 'GetSelectionOwner'; selection: number }
  | { kind: 'ConvertSelection'; requestor: XID; selection: number; target: number; property: number; time: number };

// ============================================================================
// Input, Pointer, Keyboard & Focus Requests (Opcodes 25..44, 100..106, 116..119)
// ============================================================================

export type InputRequest =
  | { kind: 'SendEvent'; propagate: boolean; destId: XID; eventMask: number; eventData: Uint8Array }
  | { kind: 'GrabPointer'; ownerEvents: boolean; grabWindowId: XID; eventMask: number; pointerMode: number; keyboardMode: number; confineTo: XID; cursor: XID; time: number }
  | { kind: 'UngrabPointer'; time: number }
  | { kind: 'GrabKeyboard'; ownerEvents: boolean; grabWindowId: XID; time: number; pointerMode: number; keyboardMode: number }
  | { kind: 'UngrabKeyboard'; time: number }
  | { kind: 'GrabButton' }
  | { kind: 'UngrabButton' }
  | { kind: 'GrabKey' }
  | { kind: 'UngrabKey' }
  | { kind: 'ChangeActivePointerGrab' }
  | { kind: 'AllowEvents' }
  | { kind: 'GrabServer' }
  | { kind: 'UngrabServer' }
  | { kind: 'WarpPointer'; srcWin: XID; dstWin: XID; srcX: number; srcY: number; srcW: number; srcH: number; dstX: number; dstY: number }
  | { kind: 'QueryPointer'; wid: XID }
  | { kind: 'GetMotionEvents'; wid: XID; start: number; stop: number }
  | { kind: 'TranslateCoordinates'; srcWinId: XID; dstWinId: XID; srcX: number; srcY: number }
  | { kind: 'GetInputFocus' }
  | { kind: 'SetInputFocus'; wid: XID }
  | { kind: 'QueryKeymap' }
  | { kind: 'ChangeKeyboardMapping' }
  | { kind: 'GetKeyboardMapping'; firstKeycode: number; count: number }
  | { kind: 'GetModifierMapping' }
  | { kind: 'ChangeKeyboardControl' }
  | { kind: 'Bell' }
  | { kind: 'ChangePointerControl' }
  | { kind: 'GetKeyboardControl' }
  | { kind: 'GetPointerControl' }
  | { kind: 'SetPointerMapping' }
  | { kind: 'GetPointerMapping' }
  | { kind: 'SetModifierMapping' };

// ============================================================================
// Font & Text Requests (Opcodes 45..52, 74..77)
// ============================================================================

export interface PolyTextItem {
  delta: number;
  text: string;
}

export type FontRequest =
  | { kind: 'OpenFont'; fid: XID; name: string }
  | { kind: 'CloseFont'; fid: XID }
  | { kind: 'QueryFont'; fid: XID }
  | { kind: 'QueryTextExtents'; fid: XID; text: string; charCount: number }
  | { kind: 'ListFonts'; maxNames: number; pattern: string }
  | { kind: 'ListFontsWithInfo'; maxNames: number; pattern: string }
  | { kind: 'SetFontPath' }
  | { kind: 'GetFontPath' }
  | { kind: 'ImageText8'; did: XID; gcid: XID; x: number; y: number; text: string }
  | { kind: 'ImageText16'; did: XID; gcid: XID; x: number; y: number; text: string }
  | { kind: 'PolyText8'; did: XID; gcid: XID; x: number; y: number; items: PolyTextItem[] }
  | { kind: 'PolyText16'; did: XID; gcid: XID; x: number; y: number; items: PolyTextItem[] };

// ============================================================================
// Colormap & Cursor Requests (Opcodes 78..96)
// ============================================================================

export type ColormapRequest =
  | { kind: 'CreateCursor' }
  | { kind: 'CreateGlyphCursor' }
  | { kind: 'FreeCursor' }
  | { kind: 'RecolorCursor' }
  | { kind: 'AllocColor'; cmap: XID; red: number; green: number; blue: number }
  | { kind: 'AllocNamedColor'; cmap: XID; name: string }
  | { kind: 'QueryColors'; cmap: XID; pixels: number[] }
  | { kind: 'LookupColor'; cmap: XID; name: string }
  | { kind: 'CopyColormapAndFree'; mid: XID; srcCmap: XID }
  | { kind: 'AllocColorCells'; contiguous: boolean; cmap: XID; colors: number; planes: number }
  | { kind: 'AllocColorPlanes'; contiguous: boolean; cmap: XID; colors: number; reds: number; greens: number; blues: number }
  | { kind: 'FreeColors' }
  | { kind: 'StoreColors' }
  | { kind: 'StoreNamedColor' }
  | { kind: 'CreateColormap' }
  | { kind: 'FreeColormap' }
  | { kind: 'InstallColormap' }
  | { kind: 'UninstallColormap' }
  | { kind: 'ListInstalledColormaps' };

// ============================================================================
// Extension & Core Query Requests (Opcodes 97..99, 128..143)
// ============================================================================

// shortcut: extension sub-opcodes (RandR/XI2/XKB/XFixes/Sync/Shape/GLX/Render) keep their minor-opcode reader inside each extension handler rather than defining 100+ sub-request DTOs
export interface ExtensionSubRequest<K extends string> {
  kind: K;
  minorOpcode: number;
  reader: BinaryReader;
  payload: Uint8Array;
}

export type ExtensionRequest =
  | { kind: 'QueryBestSize'; class: number; did: XID; width: number; height: number }
  | { kind: 'ListExtensions' }
  | { kind: 'QueryExtension'; name: string }
  | ExtensionSubRequest<'GenericEventExtension'>
  | ExtensionSubRequest<'Shape'>
  | ExtensionSubRequest<'RandR'>
  | ExtensionSubRequest<'XInput'>
  | ExtensionSubRequest<'BigRequests'>
  | ExtensionSubRequest<'Sync'>
  | ExtensionSubRequest<'XKB'>
  | ExtensionSubRequest<'XFixes'>
  | ExtensionSubRequest<'Render'>
  | ExtensionSubRequest<'GLX'>;

// ============================================================================
// System & Server Control Requests (Opcodes 6, 107..113, 115, 127)
// ============================================================================

export type SystemRequest =
  | { kind: 'ChangeHosts' }
  | { kind: 'ListHosts' }
  | { kind: 'SetAccessControl' }
  | { kind: 'SetCloseDownMode' }
  | { kind: 'KillClient' }
  | { kind: 'SetScreenSaver' }
  | { kind: 'GetScreenSaver' }
  | { kind: 'ForceScreenSaver' }
  | { kind: 'ChangeSaveSet' }
  | { kind: 'NoOperation' };

export type DecodedX11Request =
  | WindowRequest
  | GraphicsRequest
  | PropertyRequest
  | InputRequest
  | FontRequest
  | ColormapRequest
  | ExtensionRequest
  | SystemRequest;

// ============================================================================
// Pure X11 Wire Decoders (zero server/DOM coupling)
// ============================================================================

type DecoderFn = (dataByte: number, r: BinaryReader, payload: Uint8Array) => DecodedX11Request;

const latin1Decoder = new TextDecoder('latin1');

function readChar2bString(r: BinaryReader, count: number): string {
  let text = '';
  for (let i = 0; i < count && r.remaining() >= 2; i++) {
    const b1 = r.readCard8();
    const b2 = r.readCard8();
    text += String.fromCharCode((b1 << 8) | b2);
  }
  return text;
}

function readPolyTextItems(r: BinaryReader, is16: boolean): PolyTextItem[] {
  const items: PolyTextItem[] = [];
  while (r.remaining() > 0) {
    const len = r.readCard8();
    if (len === 0) break;
    if (len === 255) {
      r.skip(4);
      continue;
    }
    const delta = r.readInt8();
    const text = is16 ? readChar2bString(r, len) : r.readString(len);
    items.push({ delta, text });
  }
  return items;
}

function readMaskValues(r: BinaryReader, mask: number, maxBits: number): number[] {
  const vals: number[] = [];
  for (let i = 0, bit = 1; i < maxBits; i++, bit <<= 1) {
    if (mask & bit) vals.push(r.readCard32());
  }
  return vals;
}

function readPoints(r: BinaryReader): X11Point[] {
  const pts: X11Point[] = [];
  while (r.remaining() >= 4) {
    pts.push({ x: r.readInt16(), y: r.readInt16() });
  }
  return pts;
}

function readRects(r: BinaryReader): X11Rect[] {
  const rects: X11Rect[] = [];
  while (r.remaining() >= 8) {
    rects.push({ x: r.readInt16(), y: r.readInt16(), width: r.readCard16(), height: r.readCard16() });
  }
  return rects;
}

function readArcs(r: BinaryReader): X11Arc[] {
  const arcs: X11Arc[] = [];
  while (r.remaining() >= 12) {
    arcs.push({
      x: r.readInt16(),
      y: r.readInt16(),
      width: r.readCard16(),
      height: r.readCard16(),
      angle1: r.readInt16(),
      angle2: r.readInt16(),
    });
  }
  return arcs;
}

const DECODERS: Record<number, DecoderFn> = {
  [OPCODES.CreateWindow]: (depth, r) => {
    const wid = r.readCard32();
    const parentId = r.readCard32();
    const x = r.readInt16();
    const y = r.readInt16();
    const width = r.readCard16();
    const height = r.readCard16();
    const borderWidth = r.readCard16();
    const windowClass = r.readCard16();
    const visual = r.readCard32();
    const valueMask = r.readCard32();
    let backgroundPixel: number | undefined;
    let overrideRedirect = false;
    let eventMask = 0;
    for (let i = 0, bit = 1; i < 15; i++, bit <<= 1) {
      if (!(valueMask & bit)) continue;
      const val = r.readCard32();
      if (bit === 0x0002) backgroundPixel = val;
      else if (bit === 0x0200) overrideRedirect = (val & 1) !== 0;
      else if (bit === 0x0800) eventMask = val;
    }
    return { kind: 'CreateWindow', depth, wid, parentId, x, y, width, height, borderWidth, windowClass, visual, backgroundPixel, overrideRedirect, eventMask };
  },
  [OPCODES.ChangeWindowAttributes]: (_db, r) => {
    const wid = r.readCard32();
    const valueMask = r.readCard32();
    let backgroundPixel: number | undefined;
    let overrideRedirect: boolean | undefined;
    let eventMask: number | undefined;
    for (let i = 0, bit = 1; i < 15; i++, bit <<= 1) {
      if (!(valueMask & bit)) continue;
      const val = r.readCard32();
      if (bit === 0x0002) backgroundPixel = val;
      else if (bit === 0x0200) overrideRedirect = (val & 1) !== 0;
      else if (bit === 0x0800) eventMask = val;
    }
    return { kind: 'ChangeWindowAttributes', wid, backgroundPixel, overrideRedirect, eventMask };
  },
  [OPCODES.GetWindowAttributes]: (_db, r) => ({ kind: 'GetWindowAttributes', wid: r.readCard32() }),
  [OPCODES.DestroyWindow]: (_db, r) => ({ kind: 'DestroyWindow', wid: r.readCard32() }),
  [OPCODES.DestroySubwindows]: (_db, r) => ({ kind: 'DestroySubwindows', wid: r.readCard32() }),
  [OPCODES.ReparentWindow]: (_db, r) => ({
    kind: 'ReparentWindow',
    wid: r.readCard32(),
    parentId: r.readCard32(),
    x: r.readInt16(),
    y: r.readInt16(),
  }),
  [OPCODES.MapWindow]: (_db, r) => ({ kind: 'MapWindow', wid: r.readCard32() }),
  [OPCODES.MapSubwindows]: (_db, r) => ({ kind: 'MapSubwindows', wid: r.readCard32() }),
  [OPCODES.UnmapWindow]: (_db, r) => ({ kind: 'UnmapWindow', wid: r.readCard32() }),
  [OPCODES.UnmapSubwindows]: (_db, r) => ({ kind: 'UnmapSubwindows', wid: r.readCard32() }),
  [OPCODES.ConfigureWindow]: (_db, r) => {
    const wid = r.readCard32();
    const valueMask = r.readCard16();
    r.skip(2);
    let x: number | undefined;
    let y: number | undefined;
    let width: number | undefined;
    let height: number | undefined;
    let borderWidth: number | undefined;
    let stackMode: number | undefined;
    for (let i = 0, bit = 1; i < 7; i++, bit <<= 1) {
      if (!(valueMask & bit)) continue;
      const raw = r.readCard32();
      const signed = raw >= 0x80000000 ? raw - 0x100000000 : raw;
      if (bit === 1) x = signed;
      else if (bit === 2) y = signed;
      else if (bit === 4) width = Math.max(raw, 1);
      else if (bit === 8) height = Math.max(raw, 1);
      else if (bit === 16) borderWidth = raw;
      else if (bit === 64) stackMode = raw & 0xff;
    }
    return { kind: 'ConfigureWindow', wid, x, y, width, height, borderWidth, stackMode };
  },
  [OPCODES.CirculateWindow]: (direction, r) => ({ kind: 'CirculateWindow', direction, wid: r.readCard32() }),
  [OPCODES.GetGeometry]: (_db, r) => ({ kind: 'GetGeometry', did: r.readCard32() }),
  [OPCODES.QueryTree]: (_db, r) => ({ kind: 'QueryTree', wid: r.readCard32() }),

  [OPCODES.CreatePixmap]: (depth, r) => ({
    kind: 'CreatePixmap',
    depth,
    pid: r.readCard32(),
    drawableId: r.readCard32(),
    width: r.readCard16(),
    height: r.readCard16(),
  }),
  [OPCODES.FreePixmap]: (_db, r) => ({ kind: 'FreePixmap', pid: r.readCard32() }),
  [OPCODES.CreateGC]: (_db, r) => {
    const gcid = r.readCard32();
    const drawableId = r.readCard32();
    const valueMask = r.readCard32();
    return { kind: 'CreateGC', gcid, drawableId, valueMask, values: readMaskValues(r, valueMask, 23) };
  },
  [OPCODES.ChangeGC]: (_db, r) => {
    const gcid = r.readCard32();
    const valueMask = r.readCard32();
    return { kind: 'ChangeGC', gcid, valueMask, values: readMaskValues(r, valueMask, 23) };
  },
  [OPCODES.CopyGC]: (_db, r) => ({
    kind: 'CopyGC',
    srcId: r.readCard32(),
    dstId: r.readCard32(),
    mask: r.readCard32(),
  }),
  [OPCODES.SetDashes]: (_db, r) => {
    const gcid = r.readCard32();
    const dashOffset = r.readCard16();
    const nDashes = r.readCard16();
    const dashes = r.readBytes(nDashes);
    return { kind: 'SetDashes', gcid, dashOffset, dashes };
  },
  [OPCODES.SetClipRectangles]: (ordering, r) => ({
    kind: 'SetClipRectangles',
    ordering,
    gcid: r.readCard32(),
    clipXOrigin: r.readInt16(),
    clipYOrigin: r.readInt16(),
    rects: readRects(r),
  }),
  [OPCODES.FreeGC]: (_db, r) => ({ kind: 'FreeGC', gcid: r.readCard32() }),
  [OPCODES.ClearArea]: (db, r) => ({
    kind: 'ClearArea',
    exposures: db !== 0,
    wid: r.readCard32(),
    x: r.readInt16(),
    y: r.readInt16(),
    width: r.readCard16(),
    height: r.readCard16(),
  }),
  [OPCODES.CopyArea]: (_db, r) => ({
    kind: 'CopyArea',
    srcId: r.readCard32(),
    dstId: r.readCard32(),
    gcid: r.readCard32(),
    srcX: r.readInt16(),
    srcY: r.readInt16(),
    dstX: r.readInt16(),
    dstY: r.readInt16(),
    width: r.readCard16(),
    height: r.readCard16(),
  }),
  [OPCODES.CopyPlane]: (_db, r) => ({
    kind: 'CopyPlane',
    srcId: r.readCard32(),
    dstId: r.readCard32(),
    gcid: r.readCard32(),
    srcX: r.readInt16(),
    srcY: r.readInt16(),
    dstX: r.readInt16(),
    dstY: r.readInt16(),
    width: r.readCard16(),
    height: r.readCard16(),
    bitPlane: r.readCard32(),
  }),
  [OPCODES.PolyPoint]: (coordinateMode, r) => ({
    kind: 'PolyPoint',
    coordinateMode,
    did: r.readCard32(),
    gcid: r.readCard32(),
    points: readPoints(r),
  }),
  [OPCODES.PolyLine]: (coordinateMode, r) => ({
    kind: 'PolyLine',
    coordinateMode,
    did: r.readCard32(),
    gcid: r.readCard32(),
    points: readPoints(r),
  }),
  [OPCODES.PolySegment]: (_db, r) => {
    const did = r.readCard32();
    const gcid = r.readCard32();
    const segments: X11Segment[] = [];
    while (r.remaining() >= 8) {
      segments.push({ x1: r.readInt16(), y1: r.readInt16(), x2: r.readInt16(), y2: r.readInt16() });
    }
    return { kind: 'PolySegment', did, gcid, segments };
  },
  [OPCODES.PolyRectangle]: (_db, r) => ({
    kind: 'PolyRectangle',
    did: r.readCard32(),
    gcid: r.readCard32(),
    rects: readRects(r),
  }),
  [OPCODES.PolyArc]: (_db, r) => ({
    kind: 'PolyArc',
    did: r.readCard32(),
    gcid: r.readCard32(),
    arcs: readArcs(r),
  }),
  [OPCODES.FillPoly]: (_db, r) => {
    const did = r.readCard32();
    const gcid = r.readCard32();
    const shape = r.readCard8();
    const coordinateMode = r.readCard8();
    r.skip(2);
    return { kind: 'FillPoly', did, gcid, shape, coordinateMode, points: readPoints(r) };
  },
  [OPCODES.PolyFillRectangle]: (_db, r) => ({
    kind: 'PolyFillRectangle',
    did: r.readCard32(),
    gcid: r.readCard32(),
    rects: readRects(r),
  }),
  [OPCODES.PolyFillArc]: (_db, r) => ({
    kind: 'PolyFillArc',
    did: r.readCard32(),
    gcid: r.readCard32(),
    arcs: readArcs(r),
  }),
  [OPCODES.PutImage]: (format, r) => {
    const did = r.readCard32();
    const gcid = r.readCard32();
    const width = r.readCard16();
    const height = r.readCard16();
    const dstX = r.readInt16();
    const dstY = r.readInt16();
    const leftPad = r.readCard8();
    const depth = r.readCard8();
    r.skip(2);
    return { kind: 'PutImage', format, did, gcid, width, height, dstX, dstY, leftPad, depth, data: r.readBytes(r.remaining()) };
  },
  [OPCODES.GetImage]: (format, r) => ({
    kind: 'GetImage',
    format,
    did: r.readCard32(),
    x: r.readInt16(),
    y: r.readInt16(),
    width: r.readCard16(),
    height: r.readCard16(),
    planeMask: r.readCard32(),
  }),

  // Property, Atom & Selection
  [OPCODES.InternAtom]: (db, r) => {
    const nameLen = r.readCard16();
    r.skip(2);
    return { kind: 'InternAtom', onlyIfExists: db !== 0, name: r.readString(nameLen) };
  },
  [OPCODES.GetAtomName]: (_db, r) => ({ kind: 'GetAtomName', atomId: r.readCard32() }),
  [OPCODES.ChangeProperty]: (mode, r) => {
    const wid = r.readCard32();
    const propertyAtom = r.readCard32();
    const typeAtom = r.readCard32();
    const format = r.readCard8();
    r.skip(3);
    const length = r.readCard32();
    const data = r.readBytes(length * (format / 8));
    return { kind: 'ChangeProperty', mode, wid, propertyAtom, typeAtom, format, data };
  },
  [OPCODES.DeleteProperty]: (_db, r) => ({
    kind: 'DeleteProperty',
    wid: r.readCard32(),
    propertyAtom: r.readCard32(),
  }),
  [OPCODES.GetProperty]: (db, r) => ({
    kind: 'GetProperty',
    deleteProp: db !== 0,
    wid: r.readCard32(),
    propertyAtom: r.readCard32(),
    typeAtom: r.readCard32(),
    longOffset: r.readCard32(),
    longLength: r.readCard32(),
  }),
  [OPCODES.ListProperties]: (_db, r) => ({ kind: 'ListProperties', wid: r.readCard32() }),
  [OPCODES.RotateProperties]: () => ({ kind: 'RotateProperties' }),
  [OPCODES.SetSelectionOwner]: (_db, r) => ({
    kind: 'SetSelectionOwner',
    owner: r.readCard32(),
    selection: r.readCard32(),
    time: r.readCard32(),
  }),
  [OPCODES.GetSelectionOwner]: (_db, r) => ({ kind: 'GetSelectionOwner', selection: r.readCard32() }),
  [OPCODES.ConvertSelection]: (_db, r) => ({
    kind: 'ConvertSelection',
    requestor: r.readCard32(),
    selection: r.readCard32(),
    target: r.readCard32(),
    property: r.readCard32(),
    time: r.readCard32(),
  }),

  // Input, Pointer, Keyboard & Focus
  [OPCODES.SendEvent]: (db, r) => ({
    kind: 'SendEvent',
    propagate: db !== 0,
    destId: r.readCard32(),
    eventMask: r.readCard32(),
    eventData: r.readBytes(32),
  }),
  [OPCODES.GrabPointer]: (db, r) => ({
    kind: 'GrabPointer',
    ownerEvents: db !== 0,
    grabWindowId: r.readCard32(),
    eventMask: r.readCard16(),
    pointerMode: r.readCard8(),
    keyboardMode: r.readCard8(),
    confineTo: r.readCard32(),
    cursor: r.readCard32(),
    time: r.readCard32(),
  }),
  [OPCODES.UngrabPointer]: (_db, r) => ({ kind: 'UngrabPointer', time: r.readCard32() }),
  [OPCODES.GrabKeyboard]: (db, r) => ({
    kind: 'GrabKeyboard',
    ownerEvents: db !== 0,
    grabWindowId: r.readCard32(),
    time: r.readCard32(),
    pointerMode: r.readCard8(),
    keyboardMode: r.readCard8(),
  }),
  [OPCODES.UngrabKeyboard]: (_db, r) => ({ kind: 'UngrabKeyboard', time: r.readCard32() }),
  [OPCODES.GrabButton]: () => ({ kind: 'GrabButton' }),
  [OPCODES.UngrabButton]: () => ({ kind: 'UngrabButton' }),
  [OPCODES.GrabKey]: () => ({ kind: 'GrabKey' }),
  [OPCODES.UngrabKey]: () => ({ kind: 'UngrabKey' }),
  [OPCODES.ChangeActivePointerGrab]: () => ({ kind: 'ChangeActivePointerGrab' }),
  [OPCODES.AllowEvents]: () => ({ kind: 'AllowEvents' }),
  [OPCODES.GrabServer]: () => ({ kind: 'GrabServer' }),
  [OPCODES.UngrabServer]: () => ({ kind: 'UngrabServer' }),
  [OPCODES.WarpPointer]: (_db, r) => ({
    kind: 'WarpPointer',
    srcWin: r.readCard32(),
    dstWin: r.readCard32(),
    srcX: r.readInt16(),
    srcY: r.readInt16(),
    srcW: r.readCard16(),
    srcH: r.readCard16(),
    dstX: r.readInt16(),
    dstY: r.readInt16(),
  }),
  [OPCODES.QueryPointer]: (_db, r) => ({ kind: 'QueryPointer', wid: r.readCard32() }),
  [OPCODES.GetMotionEvents]: (_db, r) => ({
    kind: 'GetMotionEvents',
    wid: r.readCard32(),
    start: r.readCard32(),
    stop: r.readCard32(),
  }),
  [OPCODES.TranslateCoordinates]: (_db, r) => ({
    kind: 'TranslateCoordinates',
    srcWinId: r.readCard32(),
    dstWinId: r.readCard32(),
    srcX: r.readInt16(),
    srcY: r.readInt16(),
  }),
  [OPCODES.GetInputFocus]: () => ({ kind: 'GetInputFocus' }),
  [OPCODES.SetInputFocus]: (_db, r) => ({ kind: 'SetInputFocus', wid: r.readCard32() }),
  [OPCODES.QueryKeymap]: () => ({ kind: 'QueryKeymap' }),
  [OPCODES.ChangeKeyboardMapping]: () => ({ kind: 'ChangeKeyboardMapping' }),
  [OPCODES.GetKeyboardMapping]: (_db, r) => {
    const firstKeycode = r.readCard8();
    const count = r.readCard8();
    r.skip(2);
    return { kind: 'GetKeyboardMapping', firstKeycode, count };
  },
  [OPCODES.GetModifierMapping]: () => ({ kind: 'GetModifierMapping' }),
  [OPCODES.ChangeKeyboardControl]: () => ({ kind: 'ChangeKeyboardControl' }),
  [OPCODES.Bell]: () => ({ kind: 'Bell' }),
  [OPCODES.ChangePointerControl]: () => ({ kind: 'ChangePointerControl' }),
  [OPCODES.GetKeyboardControl]: () => ({ kind: 'GetKeyboardControl' }),
  [OPCODES.GetPointerControl]: () => ({ kind: 'GetPointerControl' }),
  [OPCODES.SetPointerMapping]: () => ({ kind: 'SetPointerMapping' }),
  [OPCODES.GetPointerMapping]: () => ({ kind: 'GetPointerMapping' }),
  [OPCODES.SetModifierMapping]: () => ({ kind: 'SetModifierMapping' }),

  // Fonts & Text
  [OPCODES.OpenFont]: (_db, r) => {
    const fid = r.readCard32();
    const nameLen = r.readCard16();
    r.skip(2);
    return { kind: 'OpenFont', fid, name: r.readString(nameLen) };
  },
  [OPCODES.CloseFont]: (_db, r) => ({ kind: 'CloseFont', fid: r.readCard32() }),
  [OPCODES.QueryFont]: (_db, r) => ({ kind: 'QueryFont', fid: r.readCard32() }),
  [OPCODES.QueryTextExtents]: (db, r, payload) => {
    const fid = r.readCard32();
    const oddLength = (db & 1) !== 0;
    const rawChars = Math.floor((payload.length - 8) / 2);
    const charCount = oddLength && rawChars > 0 ? rawChars - 1 : rawChars;
    return { kind: 'QueryTextExtents', fid, text: readChar2bString(r, charCount), charCount };
  },
  [OPCODES.ListFonts]: (_db, r) => {
    const maxNames = r.readCard16();
    const patternLen = r.readCard16();
    return { kind: 'ListFonts', maxNames, pattern: r.readString(patternLen) };
  },
  [OPCODES.ListFontsWithInfo]: (_db, r) => {
    const maxNames = r.readCard16();
    const patternLen = r.readCard16();
    return { kind: 'ListFontsWithInfo', maxNames, pattern: r.readString(patternLen) };
  },
  [OPCODES.SetFontPath]: () => ({ kind: 'SetFontPath' }),
  [OPCODES.GetFontPath]: () => ({ kind: 'GetFontPath' }),
  [OPCODES.ImageText8]: (len, r) => ({
    kind: 'ImageText8',
    did: r.readCard32(),
    gcid: r.readCard32(),
    x: r.readInt16(),
    y: r.readInt16(),
    text: r.readString(len),
  }),
  [OPCODES.ImageText16]: (charLen, r) => ({
    kind: 'ImageText16',
    did: r.readCard32(),
    gcid: r.readCard32(),
    x: r.readInt16(),
    y: r.readInt16(),
    text: readChar2bString(r, charLen),
  }),
  [OPCODES.PolyText8]: (_db, r) => ({
    kind: 'PolyText8',
    did: r.readCard32(),
    gcid: r.readCard32(),
    x: r.readInt16(),
    y: r.readInt16(),
    items: readPolyTextItems(r, false),
  }),
  [OPCODES.PolyText16]: (_db, r) => ({
    kind: 'PolyText16',
    did: r.readCard32(),
    gcid: r.readCard32(),
    x: r.readInt16(),
    y: r.readInt16(),
    items: readPolyTextItems(r, true),
  }),

  // Colormaps & Cursors
  [OPCODES.CreateCursor]: () => ({ kind: 'CreateCursor' }),
  [OPCODES.CreateGlyphCursor]: () => ({ kind: 'CreateGlyphCursor' }),
  [OPCODES.FreeCursor]: () => ({ kind: 'FreeCursor' }),
  [OPCODES.RecolorCursor]: () => ({ kind: 'RecolorCursor' }),
  [OPCODES.AllocColor]: (_db, r) => {
    const cmap = r.readCard32();
    const red = r.readCard16();
    const green = r.readCard16();
    const blue = r.readCard16();
    r.skip(2);
    return { kind: 'AllocColor', cmap, red, green, blue };
  },
  [OPCODES.AllocNamedColor]: (_db, r) => {
    const cmap = r.readCard32();
    const nlen = r.readCard16();
    r.skip(2);
    return { kind: 'AllocNamedColor', cmap, name: latin1Decoder.decode(r.readBytes(nlen)) };
  },
  [OPCODES.QueryColors]: (_db, r) => {
    const cmap = r.readCard32();
    const pixels: number[] = [];
    while (r.remaining() >= 4) pixels.push(r.readCard32());
    return { kind: 'QueryColors', cmap, pixels };
  },
  [OPCODES.LookupColor]: (_db, r) => {
    const cmap = r.readCard32();
    const nameLen = r.readCard16();
    r.skip(2);
    return { kind: 'LookupColor', cmap, name: latin1Decoder.decode(r.readBytes(nameLen)) };
  },
  [OPCODES.CopyColormapAndFree]: (_db, r) => ({
    kind: 'CopyColormapAndFree',
    mid: r.readCard32(),
    srcCmap: r.readCard32(),
  }),
  [OPCODES.AllocColorCells]: (db, r) => ({
    kind: 'AllocColorCells',
    contiguous: db !== 0,
    cmap: r.readCard32(),
    colors: r.readCard16(),
    planes: r.readCard16(),
  }),
  [OPCODES.AllocColorPlanes]: (db, r) => ({
    kind: 'AllocColorPlanes',
    contiguous: db !== 0,
    cmap: r.readCard32(),
    colors: r.readCard16(),
    reds: r.readCard16(),
    greens: r.readCard16(),
    blues: r.readCard16(),
  }),
  [OPCODES.FreeColors]: () => ({ kind: 'FreeColors' }),
  [OPCODES.StoreColors]: () => ({ kind: 'StoreColors' }),
  [OPCODES.StoreNamedColor]: () => ({ kind: 'StoreNamedColor' }),
  [OPCODES.CreateColormap]: () => ({ kind: 'CreateColormap' }),
  [OPCODES.FreeColormap]: () => ({ kind: 'FreeColormap' }),
  [OPCODES.InstallColormap]: () => ({ kind: 'InstallColormap' }),
  [OPCODES.UninstallColormap]: () => ({ kind: 'UninstallColormap' }),
  [OPCODES.ListInstalledColormaps]: () => ({ kind: 'ListInstalledColormaps' }),

  // Extensions & Core Queries
  [OPCODES.QueryBestSize]: (cls, r) => ({
    kind: 'QueryBestSize',
    class: cls,
    did: r.readCard32(),
    width: r.readCard16(),
    height: r.readCard16(),
  }),
  [OPCODES.ListExtensions]: () => ({ kind: 'ListExtensions' }),
  [OPCODES.QueryExtension]: (_db, r) => {
    const nameLen = r.readCard16();
    r.skip(2);
    return { kind: 'QueryExtension', name: r.readString(nameLen) };
  },
  [OPCODES.GenericEventExtension]: (minorOpcode, reader, payload) => ({ kind: 'GenericEventExtension', minorOpcode, reader, payload }),
  [OPCODES.Shape]: (minorOpcode, reader, payload) => ({ kind: 'Shape', minorOpcode, reader, payload }),
  [OPCODES.RandR]: (minorOpcode, reader, payload) => ({ kind: 'RandR', minorOpcode, reader, payload }),
  [OPCODES.XInput]: (minorOpcode, reader, payload) => ({ kind: 'XInput', minorOpcode, reader, payload }),
  [OPCODES.BigRequests]: (minorOpcode, reader, payload) => ({ kind: 'BigRequests', minorOpcode, reader, payload }),
  [OPCODES.Sync]: (minorOpcode, reader, payload) => ({ kind: 'Sync', minorOpcode, reader, payload }),
  [OPCODES.XKB]: (minorOpcode, reader, payload) => ({ kind: 'XKB', minorOpcode, reader, payload }),
  [OPCODES.XFixes]: (minorOpcode, reader, payload) => ({ kind: 'XFixes', minorOpcode, reader, payload }),
  [OPCODES.Render]: (minorOpcode, reader, payload) => ({ kind: 'Render', minorOpcode, reader, payload }),
  [OPCODES.GLX]: (minorOpcode, reader, payload) => ({ kind: 'GLX', minorOpcode, reader, payload }),

  // System & Server Control
  [OPCODES.ChangeHosts]: () => ({ kind: 'ChangeHosts' }),
  [OPCODES.ListHosts]: () => ({ kind: 'ListHosts' }),
  [OPCODES.SetAccessControl]: () => ({ kind: 'SetAccessControl' }),
  [OPCODES.SetCloseDownMode]: () => ({ kind: 'SetCloseDownMode' }),
  [OPCODES.KillClient]: () => ({ kind: 'KillClient' }),
  [OPCODES.SetScreenSaver]: () => ({ kind: 'SetScreenSaver' }),
  [OPCODES.GetScreenSaver]: () => ({ kind: 'GetScreenSaver' }),
  [OPCODES.ForceScreenSaver]: () => ({ kind: 'ForceScreenSaver' }),
  [OPCODES.ChangeSaveSet]: () => ({ kind: 'ChangeSaveSet' }),
  [OPCODES.NoOperation]: () => ({ kind: 'NoOperation' }),
};

export function decodeX11Request(
  opcode: number,
  dataByte: number,
  reader: BinaryReader,
  payload: Uint8Array = new Uint8Array(0)
): DecodedX11Request | null {
  const decoder = DECODERS[opcode];
  return decoder ? decoder(dataByte, reader, payload) : null;
}

export function decodeX11Frame(
  rawFrame: Uint8Array,
  isLE: boolean
): { opcode: number; dataByte: number; request: DecodedX11Request | null; payload: Uint8Array } {
  const view = new DataView(rawFrame.buffer, rawFrame.byteOffset, rawFrame.byteLength);
  const opcode = view.getUint8(0);
  const dataByte = view.getUint8(1);
  const lengthWords = view.getUint16(2, isLE);
  // BIG-REQUESTS (lengthWords === 0) inserts a 4-byte extended length; normalize view so body starts at offset 4.
  const payload = lengthWords === 0 ? rawFrame.subarray(4) : rawFrame;
  const reader = new BinaryReader(payload, 4, isLE);
  return { opcode, dataByte, request: decodeX11Request(opcode, dataByte, reader, payload), payload };
}

// ============================================================================
// WebSocket Bridge Wire Frame Discriminated Union (Types 1..11)
// ============================================================================

export const BRIDGE_MSG = {
  Connect: 1,
  Data: 2,
  Disconnect: 3,
  Ack: 4,
  Checkpoint: 5,
  Restore: 6,
  WalFrame: 7,
  RestoreDone: 8,
  Zstd: 9,
  PrintJob: 10,
  ImageBlit: 11,
} as const;

export type BridgeCoreFrame =
  | { kind: 'Connect'; clientId: number }
  | { kind: 'Data'; clientId: number; payload: Uint8Array }
  | { kind: 'Disconnect'; clientId: number }
  | {
      kind: 'ImageBlit';
      clientId: number;
      drawableId: number;
      gcId: number;
      dstX: number;
      dstY: number;
      width: number;
      height: number;
      codec: number;
      encoded: Uint8Array;
    };

export type BridgeFrame =
  | BridgeCoreFrame
  | { kind: 'Restore'; checkpointSeq: bigint; lastAckedWalSeq: bigint; snapshot: Uint8Array }
  | { kind: 'WalFrame'; walSeq: bigint; inner: BridgeCoreFrame }
  | { kind: 'RestoreDone'; currentWalSeq: bigint }
  | { kind: 'PrintJob'; rawJson: Uint8Array };

export function decodeCoreBridgeFrame(data: Uint8Array): BridgeCoreFrame | null {
  if (data.length < 5) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const clientId = view.getUint32(1, false);
  switch (data[0]) {
    case BRIDGE_MSG.Connect:
      return { kind: 'Connect', clientId };
    case BRIDGE_MSG.Data:
      return { kind: 'Data', clientId, payload: data.subarray(5) };
    case BRIDGE_MSG.Disconnect:
      return { kind: 'Disconnect', clientId };
    case BRIDGE_MSG.ImageBlit:
      if (data.length <= 22) return null;
      return {
        kind: 'ImageBlit',
        clientId,
        drawableId: view.getUint32(5, false),
        gcId: view.getUint32(9, false),
        dstX: view.getInt16(13, false),
        dstY: view.getInt16(15, false),
        width: view.getUint16(17, false),
        height: view.getUint16(19, false),
        codec: data[21],
        encoded: data.subarray(22),
      };
    default:
      return null;
  }
}

export function decodeBridgeFrame(data: Uint8Array): BridgeFrame | null {
  if (data.length < 2) return null;
  const core = decodeCoreBridgeFrame(data);
  if (core) return core;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  switch (data[0]) {
    case BRIDGE_MSG.Restore:
      if (data.length < 17) return null;
      return {
        kind: 'Restore',
        checkpointSeq: view.getBigUint64(1, false),
        lastAckedWalSeq: view.getBigUint64(9, false),
        snapshot: data.subarray(17),
      };
    case BRIDGE_MSG.WalFrame: {
      if (data.length < 14) return null;
      const inner = decodeCoreBridgeFrame(data.subarray(9));
      if (!inner) return null;
      return { kind: 'WalFrame', walSeq: view.getBigUint64(1, false), inner };
    }
    case BRIDGE_MSG.RestoreDone:
      if (data.length < 9) return null;
      return { kind: 'RestoreDone', currentWalSeq: view.getBigUint64(1, false) };
    case BRIDGE_MSG.PrintJob:
      return { kind: 'PrintJob', rawJson: data.subarray(1) };
    default:
      return null;
  }
}
