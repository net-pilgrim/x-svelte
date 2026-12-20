import { BinaryWriter } from './buffer';

export const OPCODES = {
  CreateWindow: 1,
  ChangeWindowAttributes: 2,
  GetWindowAttributes: 3,
  DestroyWindow: 4,
  DestroySubwindows: 5,
  ChangeSaveSet: 6,
  ReparentWindow: 7,
  MapWindow: 8,
  MapSubwindows: 9,
  UnmapWindow: 10,
  UnmapSubwindows: 11,
  ConfigureWindow: 12,
  CirculateWindow: 13,
  GetGeometry: 14,
  QueryTree: 15,
  InternAtom: 16,
  GetAtomName: 17,
  ChangeProperty: 18,
  DeleteProperty: 19,
  GetProperty: 20,
  ListProperties: 21,
  SetSelectionOwner: 22,
  GetSelectionOwner: 23,
  ConvertSelection: 24,
  SendEvent: 25,
  GrabPointer: 26,
  UngrabPointer: 27,
  GrabButton: 28,
  UngrabButton: 29,
  ChangeActivePointerGrab: 30,
  GrabKeyboard: 31,
  UngrabKeyboard: 32,
  GrabKey: 33,
  UngrabKey: 34,
  AllowEvents: 35,
  GrabServer: 36,
  UngrabServer: 37,
  QueryPointer: 38,
  GetMotionEvents: 39,
  TranslateCoordinates: 40,
  WarpPointer: 41,
  SetInputFocus: 42,
  GetInputFocus: 43,
  QueryKeymap: 44,
  OpenFont: 45,
  CloseFont: 46,
  QueryFont: 47,
  QueryTextExtents: 48,
  ListFonts: 49,
  ListFontsWithInfo: 50,
  SetFontPath: 51,
  GetFontPath: 52,
  CreatePixmap: 53,
  FreePixmap: 54,
  CreateGC: 55,
  ChangeGC: 56,
  CopyGC: 57,
  SetDashes: 58,
  SetClipRectangles: 59,
  FreeGC: 60,
  ClearArea: 61,
  CopyArea: 62,
  CopyPlane: 63,
  PolyPoint: 64,
  PolyLine: 65,
  PolySegment: 66,
  PolyRectangle: 67,
  PolyArc: 68,
  FillPoly: 69,
  PolyFillRectangle: 70,
  PolyFillArc: 71,
  PutImage: 72,
  GetImage: 73,
  PolyText8: 74,
  PolyText16: 75,
  ImageText8: 76,
  ImageText16: 77,
  CreateColormap: 78,
  FreeColormap: 79,
  CopyColormapAndFree: 80,
  InstallColormap: 81,
  UninstallColormap: 82,
  ListInstalledColormaps: 83,
  AllocColor: 84,
  AllocNamedColor: 85,
  AllocColorCells: 86,
  AllocColorPlanes: 87,
  FreeColors: 88,
  StoreColors: 89,
  StoreNamedColor: 90,
  QueryColors: 91,
  LookupColor: 92,
  CreateCursor: 93,
  CreateGlyphCursor: 94,
  FreeCursor: 95,
  RecolorCursor: 96,
  QueryBestSize: 97,
  QueryExtension: 98,
  ListExtensions: 99,
  ChangeKeyboardMapping: 100,
  GetKeyboardMapping: 101,
  ChangeKeyboardControl: 102,
  GetKeyboardControl: 103,
  Bell: 104,
  ChangePointerControl: 105,
  GetPointerControl: 106,
  SetScreenSaver: 107,
  GetScreenSaver: 108,
  ChangeHosts: 109,
  ListHosts: 110,
  SetAccessControl: 111,
  SetCloseDownMode: 112,
  KillClient: 113,
  RotateProperties: 114,
  ForceScreenSaver: 115,
  SetPointerMapping: 116,
  GetPointerMapping: 117,
  SetModifierMapping: 118,
  GetModifierMapping: 119,
  NoOperation: 127,
  GenericEventExtension: 128,
  Shape: 129,
  RandR: 140,
  XInput: 131,
  BigRequests: 133,
  Sync: 134,
  XKB: 137,
  XFixes: 138,
  GLX: 143,
  Render: 139,
};

export const RENDER_OPCODES = {
  QueryVersion: 0,
  QueryPictFormats: 1,
  QueryPictIndexValues: 2,
  CreatePicture: 4,
  ChangePicture: 5,
  SetPictureClipRectangles: 6,
  FreePicture: 7,
  Composite: 8,
  Trapezoids: 10,
  Triangles: 11,
  CreateGlyphSet: 17,
  ReferenceGlyphSet: 18,
  FreeGlyphSet: 19,
  AddGlyphs: 20,
  FreeGlyphs: 22,
  CompositeGlyphs8: 23,
  CompositeGlyphs16: 24,
  CompositeGlyphs32: 25,
  FillRectangles: 26,
  CreateCursor: 27,
  SetPictureTransform: 28,
  QueryFilters: 29,
  SetPictureFilter: 30,
  CreateAnimCursor: 31,
  CreateSolidFill: 33,
  CreateLinearGradient: 34,
  CreateRadialGradient: 35,
  CreateConicalGradient: 36,
};

export enum OpcodeCategory {
  Window = 'Window',
  Property = 'Property',
  Input = 'Input',
  Font = 'Font',
  Graphics = 'Graphics',
  Colormap = 'Colormap',
  Extension = 'Extension',
  System = 'System',
  Unknown = 'Unknown',
}

export const OPCODE_CATEGORY_MAP: Record<number, OpcodeCategory> = {
  // Window Management
  [OPCODES.CreateWindow]: OpcodeCategory.Window,
  [OPCODES.ChangeWindowAttributes]: OpcodeCategory.Window,
  [OPCODES.GetWindowAttributes]: OpcodeCategory.Window,
  [OPCODES.DestroyWindow]: OpcodeCategory.Window,
  [OPCODES.DestroySubwindows]: OpcodeCategory.Window,
  [OPCODES.ReparentWindow]: OpcodeCategory.Window,
  [OPCODES.MapWindow]: OpcodeCategory.Window,
  [OPCODES.MapSubwindows]: OpcodeCategory.Window,
  [OPCODES.UnmapWindow]: OpcodeCategory.Window,
  [OPCODES.UnmapSubwindows]: OpcodeCategory.Window,
  [OPCODES.ConfigureWindow]: OpcodeCategory.Window,
  [OPCODES.CirculateWindow]: OpcodeCategory.Window,
  [OPCODES.GetGeometry]: OpcodeCategory.Window,
  [OPCODES.QueryTree]: OpcodeCategory.Window,

  // Property & Atom & Selection
  [OPCODES.InternAtom]: OpcodeCategory.Property,
  [OPCODES.GetAtomName]: OpcodeCategory.Property,
  [OPCODES.ChangeProperty]: OpcodeCategory.Property,
  [OPCODES.DeleteProperty]: OpcodeCategory.Property,
  [OPCODES.GetProperty]: OpcodeCategory.Property,
  [OPCODES.ListProperties]: OpcodeCategory.Property,
  [OPCODES.RotateProperties]: OpcodeCategory.Property,
  [OPCODES.SetSelectionOwner]: OpcodeCategory.Property,
  [OPCODES.GetSelectionOwner]: OpcodeCategory.Property,
  [OPCODES.ConvertSelection]: OpcodeCategory.Property,

  // Input & Focus
  [OPCODES.SendEvent]: OpcodeCategory.Input,
  [OPCODES.GrabPointer]: OpcodeCategory.Input,
  [OPCODES.UngrabPointer]: OpcodeCategory.Input,
  [OPCODES.GrabButton]: OpcodeCategory.Input,
  [OPCODES.UngrabButton]: OpcodeCategory.Input,
  [OPCODES.ChangeActivePointerGrab]: OpcodeCategory.Input,
  [OPCODES.GrabKeyboard]: OpcodeCategory.Input,
  [OPCODES.UngrabKeyboard]: OpcodeCategory.Input,
  [OPCODES.GrabKey]: OpcodeCategory.Input,
  [OPCODES.UngrabKey]: OpcodeCategory.Input,
  [OPCODES.AllowEvents]: OpcodeCategory.Input,
  [OPCODES.GrabServer]: OpcodeCategory.Input,
  [OPCODES.UngrabServer]: OpcodeCategory.Input,
  [OPCODES.QueryPointer]: OpcodeCategory.Input,
  [OPCODES.GetMotionEvents]: OpcodeCategory.Input,
  [OPCODES.TranslateCoordinates]: OpcodeCategory.Input,
  [OPCODES.WarpPointer]: OpcodeCategory.Input,
  [OPCODES.SetInputFocus]: OpcodeCategory.Input,
  [OPCODES.GetInputFocus]: OpcodeCategory.Input,
  [OPCODES.QueryKeymap]: OpcodeCategory.Input,
  [OPCODES.ChangeKeyboardMapping]: OpcodeCategory.Input,
  [OPCODES.GetKeyboardMapping]: OpcodeCategory.Input,
  [OPCODES.ChangeKeyboardControl]: OpcodeCategory.Input,
  [OPCODES.GetKeyboardControl]: OpcodeCategory.Input,
  [OPCODES.Bell]: OpcodeCategory.Input,
  [OPCODES.ChangePointerControl]: OpcodeCategory.Input,
  [OPCODES.GetPointerControl]: OpcodeCategory.Input,
  [OPCODES.SetPointerMapping]: OpcodeCategory.Input,
  [OPCODES.GetPointerMapping]: OpcodeCategory.Input,
  [OPCODES.SetModifierMapping]: OpcodeCategory.Input,
  [OPCODES.GetModifierMapping]: OpcodeCategory.Input,

  // Font & Text
  [OPCODES.OpenFont]: OpcodeCategory.Font,
  [OPCODES.CloseFont]: OpcodeCategory.Font,
  [OPCODES.QueryFont]: OpcodeCategory.Font,
  [OPCODES.QueryTextExtents]: OpcodeCategory.Font,
  [OPCODES.ListFonts]: OpcodeCategory.Font,
  [OPCODES.ListFontsWithInfo]: OpcodeCategory.Font,
  [OPCODES.SetFontPath]: OpcodeCategory.Font,
  [OPCODES.GetFontPath]: OpcodeCategory.Font,
  [OPCODES.PolyText8]: OpcodeCategory.Font,
  [OPCODES.PolyText16]: OpcodeCategory.Font,
  [OPCODES.ImageText8]: OpcodeCategory.Font,
  [OPCODES.ImageText16]: OpcodeCategory.Font,

  // Graphics & Drawing
  [OPCODES.CreatePixmap]: OpcodeCategory.Graphics,
  [OPCODES.FreePixmap]: OpcodeCategory.Graphics,
  [OPCODES.CreateGC]: OpcodeCategory.Graphics,
  [OPCODES.ChangeGC]: OpcodeCategory.Graphics,
  [OPCODES.CopyGC]: OpcodeCategory.Graphics,
  [OPCODES.SetDashes]: OpcodeCategory.Graphics,
  [OPCODES.SetClipRectangles]: OpcodeCategory.Graphics,
  [OPCODES.FreeGC]: OpcodeCategory.Graphics,
  [OPCODES.ClearArea]: OpcodeCategory.Graphics,
  [OPCODES.CopyArea]: OpcodeCategory.Graphics,
  [OPCODES.CopyPlane]: OpcodeCategory.Graphics,
  [OPCODES.PolyPoint]: OpcodeCategory.Graphics,
  [OPCODES.PolyLine]: OpcodeCategory.Graphics,
  [OPCODES.PolySegment]: OpcodeCategory.Graphics,
  [OPCODES.PolyRectangle]: OpcodeCategory.Graphics,
  [OPCODES.PolyArc]: OpcodeCategory.Graphics,
  [OPCODES.FillPoly]: OpcodeCategory.Graphics,
  [OPCODES.PolyFillRectangle]: OpcodeCategory.Graphics,
  [OPCODES.PolyFillArc]: OpcodeCategory.Graphics,
  [OPCODES.PutImage]: OpcodeCategory.Graphics,
  [OPCODES.GetImage]: OpcodeCategory.Graphics,

  // Colormap & Cursor
  [OPCODES.CreateColormap]: OpcodeCategory.Colormap,
  [OPCODES.FreeColormap]: OpcodeCategory.Colormap,
  [OPCODES.CopyColormapAndFree]: OpcodeCategory.Colormap,
  [OPCODES.InstallColormap]: OpcodeCategory.Colormap,
  [OPCODES.UninstallColormap]: OpcodeCategory.Colormap,
  [OPCODES.ListInstalledColormaps]: OpcodeCategory.Colormap,
  [OPCODES.AllocColor]: OpcodeCategory.Colormap,
  [OPCODES.AllocNamedColor]: OpcodeCategory.Colormap,
  [OPCODES.AllocColorCells]: OpcodeCategory.Colormap,
  [OPCODES.AllocColorPlanes]: OpcodeCategory.Colormap,
  [OPCODES.FreeColors]: OpcodeCategory.Colormap,
  [OPCODES.StoreColors]: OpcodeCategory.Colormap,
  [OPCODES.StoreNamedColor]: OpcodeCategory.Colormap,
  [OPCODES.QueryColors]: OpcodeCategory.Colormap,
  [OPCODES.LookupColor]: OpcodeCategory.Colormap,
  [OPCODES.CreateCursor]: OpcodeCategory.Colormap,
  [OPCODES.CreateGlyphCursor]: OpcodeCategory.Colormap,
  [OPCODES.FreeCursor]: OpcodeCategory.Colormap,
  [OPCODES.RecolorCursor]: OpcodeCategory.Colormap,

  // Extension
  [OPCODES.QueryBestSize]: OpcodeCategory.Extension,
  [OPCODES.QueryExtension]: OpcodeCategory.Extension,
  [OPCODES.ListExtensions]: OpcodeCategory.Extension,
  [OPCODES.RandR]: OpcodeCategory.Extension,

  // System
  [OPCODES.ChangeSaveSet]: OpcodeCategory.System,
  [OPCODES.SetScreenSaver]: OpcodeCategory.System,
  [OPCODES.GetScreenSaver]: OpcodeCategory.System,
  [OPCODES.ForceScreenSaver]: OpcodeCategory.System,
  [OPCODES.ChangeHosts]: OpcodeCategory.System,
  [OPCODES.ListHosts]: OpcodeCategory.System,
  [OPCODES.SetAccessControl]: OpcodeCategory.System,
  [OPCODES.SetCloseDownMode]: OpcodeCategory.System,
  [OPCODES.KillClient]: OpcodeCategory.System,
  [OPCODES.NoOperation]: OpcodeCategory.System,
  [OPCODES.GenericEventExtension]: OpcodeCategory.Extension,
  [OPCODES.Shape]: OpcodeCategory.Extension,
  [OPCODES.XInput]: OpcodeCategory.Extension,
  [OPCODES.BigRequests]: OpcodeCategory.Extension,
  [OPCODES.Sync]: OpcodeCategory.Extension,
  [OPCODES.XKB]: OpcodeCategory.Extension,
  [OPCODES.XFixes]: OpcodeCategory.Extension,
  [OPCODES.GLX]: OpcodeCategory.Extension,
  [OPCODES.Render]: OpcodeCategory.Extension,
};

export function getOpcodeCategory(opcode: number): OpcodeCategory {
  return OPCODE_CATEGORY_MAP[opcode] || OpcodeCategory.Unknown;
}

export const EVENTS = {
  KeyPress: 2,
  KeyRelease: 3,
  ButtonPress: 4,
  ButtonRelease: 5,
  MotionNotify: 6,
  EnterNotify: 7,
  LeaveNotify: 8,
  FocusIn: 9,
  FocusOut: 10,
  KeymapNotify: 11,
  Expose: 12,
  GraphicsExpose: 13,
  NoExpose: 14,
  VisibilityNotify: 15,
  CreateNotify: 16,
  DestroyNotify: 17,
  UnmapNotify: 18,
  MapNotify: 19,
  MapRequest: 20,
  ReparentNotify: 21,
  ConfigureNotify: 22,
  ConfigureRequest: 23,
  GravityNotify: 24,
  ResizeRequest: 25,
  CirculateNotify: 26,
  CirculateRequest: 27,
  PropertyNotify: 28,
  SelectionClear: 29,
  SelectionRequest: 30,
  SelectionNotify: 31,
  ColormapNotify: 32,
  ClientMessage: 33,
  MappingNotify: 34,
};

export const EVENT_MASKS = {
  KeyPress: 1 << 0,
  KeyRelease: 1 << 1,
  ButtonPress: 1 << 2,
  ButtonRelease: 1 << 3,
  EnterWindow: 1 << 4,
  LeaveWindow: 1 << 5,
  PointerMotion: 1 << 6,
  PointerMotionHint: 1 << 7,
  Button1Motion: 1 << 8,
  Button2Motion: 1 << 9,
  Button3Motion: 1 << 10,
  Button4Motion: 1 << 11,
  Button5Motion: 1 << 12,
  ButtonMotion: 1 << 13,
  KeymapState: 1 << 14,
  Exposure: 1 << 15,
  VisibilityChange: 1 << 16,
  StructureNotify: 1 << 17,
  ResizeRedirect: 1 << 18,
  SubstructureNotify: 1 << 19,
  SubstructureRedirect: 1 << 20,
  FocusChange: 1 << 21,
  PropertyChange: 1 << 22,
  ColormapChange: 1 << 23,
  OwnerGrabButton: 1 << 24,
};

export const ERRORS = {
  Success: 0,
  BadRequest: 1,
  BadValue: 2,
  BadWindow: 3,
  BadPixmap: 4,
  BadAtom: 5,
  BadCursor: 6,
  BadFont: 7,
  BadMatch: 8,
  BadDrawable: 9,
  BadAccess: 10,
  BadAlloc: 11,
  BadColor: 12,
  BadGC: 13,
  BadIDChoice: 14,
  BadName: 15,
  BadLength: 16,
  BadImplementation: 17,
};

export function buildConnectionSetupReply(
  clientId: number,
  rootWindowId: number,
  defaultColormapId: number,
  rootVisualId: number,
  screenWidth: number = 1920,
  screenHeight: number = 1080
): Uint8Array {
  const vendor = 'X-Svelte In-Browser X11 Display Server';
  const vendorLen = vendor.length;
  const vendorPad = (4 - (vendorLen % 4)) % 4;

  const numFormats = 2; // 1-bit and 24-bit
  const numScreens = 1;
  const numDepths = 1; // 24-bit depth
  const numVisuals = 1;

  // Calculate body size:
  // 32 bytes core parameters
  // + vendorLen + vendorPad
  // + numFormats * 8
  // + numScreens * (40 (screen header) + numDepths * (8 + numVisuals * 24))
  const formatListLen = numFormats * 8;
  const depthsLen = numDepths * (8 + numVisuals * 24);
  const screenLen = 40 + depthsLen;
  const bodyLen = 32 + (vendorLen + vendorPad) + formatListLen + (numScreens * screenLen);

  const additionalWords = bodyLen / 4;

  const w = new BinaryWriter(8 + bodyLen);

  // Header (8 bytes)
  w.writeCard8(1); // Success
  w.writeCard8(0); // Unused
  w.writeCard16(11); // Protocol Major
  w.writeCard16(0); // Protocol Minor
  w.writeCard16(additionalWords); // Additional length in 4-byte units

  // Fixed body fields (32 bytes)
  w.writeCard32(11000000); // Release number
  w.writeCard32(clientId << 21); // Resource ID base
  w.writeCard32(0x001fffff); // Resource ID mask
  w.writeCard32(256); // Motion buffer size
  w.writeCard16(vendorLen); // Vendor length
  w.writeCard16(65535); // Max request length
  w.writeCard8(numScreens); // Number of screens
  w.writeCard8(numFormats); // Number of formats
  w.writeCard8(0); // Image byte order (0 = LSBFirst)
  w.writeCard8(0); // Bitmap format bit order (0 = LeastSignificant)
  w.writeCard8(32); // Bitmap scanline unit
  w.writeCard8(32); // Bitmap scanline pad
  w.writeCard8(8); // Min keycode
  w.writeCard8(255); // Max keycode
  w.writeCard32(0); // Unused

  // Vendor string + pad
  w.writeString(vendor);
  for (let i = 0; i < vendorPad; i++) w.writeCard8(0);

  // FORMAT 0: 1-bit bitmap
  w.writeCard8(1); // Depth
  w.writeCard8(1); // Bits per pixel
  w.writeCard8(32); // Scanline pad
  w.writeBytes([0, 0, 0, 0, 0]); // 5 bytes pad

  // FORMAT 1: 24-bit TrueColor
  w.writeCard8(24); // Depth
  w.writeCard8(32); // Bits per pixel
  w.writeCard8(32); // Scanline pad
  w.writeBytes([0, 0, 0, 0, 0]); // 5 bytes pad

  // SCREEN 0
  w.writeCard32(rootWindowId); // Root window ID
  w.writeCard32(defaultColormapId); // Default colormap ID
  w.writeCard32(0x00ffffff); // White pixel
  w.writeCard32(0x00000000); // Black pixel
  w.writeCard32(0); // Current input masks
  w.writeCard16(screenWidth); // Width in pixels
  w.writeCard16(screenHeight); // Height in pixels
  w.writeCard16(Math.round(screenWidth * 0.264583)); // Width in mm
  w.writeCard16(Math.round(screenHeight * 0.264583)); // Height in mm
  w.writeCard16(1); // Min installed maps
  w.writeCard16(1); // Max installed maps
  w.writeCard32(rootVisualId); // Root visual ID
  w.writeCard8(2); // Backing stores (2 = Always)
  w.writeCard8(1); // Save unders (1 = True)
  w.writeCard8(24); // Root depth
  w.writeCard8(numDepths); // Number of depths

  // Depth 24
  w.writeCard8(24); // Depth
  w.writeCard8(0); // Unused
  w.writeCard16(numVisuals); // Number of visuals
  w.writeCard32(0); // Unused

  // VisualType (24 bytes)
  w.writeCard32(rootVisualId); // Visual ID
  w.writeCard8(4); // Class (4 = TrueColor)
  w.writeCard8(8); // Bits per RGB value
  w.writeCard16(256); // Colormap entries
  w.writeCard32(0x00ff0000); // Red mask
  w.writeCard32(0x0000ff00); // Green mask
  w.writeCard32(0x000000ff); // Blue mask
  w.writeCard32(0); // Unused

  return w.toUint8Array();
}

export function buildErrorPacket(
  errorCode: number,
  sequenceNumber: number,
  badValue: number,
  minorOpcode: number,
  majorOpcode: number
): Uint8Array {
  const w = new BinaryWriter(32);
  w.writeCard8(0); // Error reply
  w.writeCard8(errorCode);
  w.writeCard16(sequenceNumber);
  w.writeCard32(badValue);
  w.writeCard16(minorOpcode);
  w.writeCard8(majorOpcode);
  for (let i = 0; i < 21; i++) w.writeCard8(0);
  return w.toUint8Array();
}

export function buildReplyPacket(
  detail: number,
  sequenceNumber: number,
  extraWords: number,
  data24: Uint8Array,
  extraData?: Uint8Array
): Uint8Array {
  const total = 32 + (extraData ? extraData.length : 0);
  const w = new BinaryWriter(total);
  w.writeCard8(1); // Reply
  w.writeCard8(detail);
  w.writeCard16(sequenceNumber);
  w.writeCard32(extraWords);

  // Write 24 bytes of reply data
  for (let i = 0; i < 24; i++) {
    w.writeCard8(i < data24.length ? data24[i] : 0);
  }

  // Extra data if any
  if (extraData && extraData.length > 0) {
    w.writeBytes(extraData);
    w.padTo4();
  }

  return w.toUint8Array();
}

export function serializeMotionNotify(
  seq: number,
  time: number,
  rootId: number,
  eventWinId: number,
  childId: number,
  rootX: number,
  rootY: number,
  eventX: number,
  eventY: number,
  state: number
): Uint8Array {
  const w = new BinaryWriter(32);
  w.writeCard8(EVENTS.MotionNotify);
  w.writeCard8(0); // Detail
  w.writeCard16(seq);
  w.writeCard32(time >>> 0);
  w.writeCard32(rootId);
  w.writeCard32(eventWinId);
  w.writeCard32(childId);
  w.writeInt16(rootX);
  writeInt16(w, rootY);
  w.writeInt16(eventX);
  w.writeInt16(eventY);
  w.writeCard16(state);
  w.writeCard8(1); // Same screen
  w.writeCard8(0); // Pad
  return w.toUint8Array();
}

function writeInt16(w: BinaryWriter, val: number) {
  w.writeInt16(val);
}

export function serializeButtonEvent(
  isPress: boolean,
  button: number,
  seq: number,
  time: number,
  rootId: number,
  eventWinId: number,
  childId: number,
  rootX: number,
  rootY: number,
  eventX: number,
  eventY: number,
  state: number
): Uint8Array {
  const w = new BinaryWriter(32);
  w.writeCard8(isPress ? EVENTS.ButtonPress : EVENTS.ButtonRelease);
  w.writeCard8(button);
  w.writeCard16(seq);
  w.writeCard32(time >>> 0);
  w.writeCard32(rootId);
  w.writeCard32(eventWinId);
  w.writeCard32(childId);
  w.writeInt16(rootX);
  w.writeInt16(rootY);
  w.writeInt16(eventX);
  w.writeInt16(eventY);
  w.writeCard16(state);
  w.writeCard8(1); // Same screen
  w.writeCard8(0); // Pad
  return w.toUint8Array();
}

export function serializeKeyEvent(
  isPress: boolean,
  keycode: number,
  seq: number,
  time: number,
  rootId: number,
  eventWinId: number,
  childId: number,
  rootX: number,
  rootY: number,
  eventX: number,
  eventY: number,
  state: number
): Uint8Array {
  const w = new BinaryWriter(32);
  w.writeCard8(isPress ? EVENTS.KeyPress : EVENTS.KeyRelease);
  w.writeCard8(keycode);
  w.writeCard16(seq);
  w.writeCard32(time >>> 0);
  w.writeCard32(rootId);
  w.writeCard32(eventWinId);
  w.writeCard32(childId);
  w.writeInt16(rootX);
  w.writeInt16(rootY);
  w.writeInt16(eventX);
  w.writeInt16(eventY);
  w.writeCard16(state);
  w.writeCard8(1); // Same screen
  w.writeCard8(0); // Pad
  return w.toUint8Array();
}

export function serializeCrossingEvent(
  isEnter: boolean,
  seq: number,
  time: number,
  rootId: number,
  eventWinId: number,
  childId: number,
  rootX: number,
  rootY: number,
  eventX: number,
  eventY: number,
  state: number,
  mode: number = 0,
  detail: number = 0
): Uint8Array {
  const w = new BinaryWriter(32);
  w.writeCard8(isEnter ? EVENTS.EnterNotify : EVENTS.LeaveNotify);
  w.writeCard8(detail);
  w.writeCard16(seq);
  w.writeCard32(time >>> 0);
  w.writeCard32(rootId);
  w.writeCard32(eventWinId);
  w.writeCard32(childId);
  w.writeInt16(rootX);
  w.writeInt16(rootY);
  w.writeInt16(eventX);
  w.writeInt16(eventY);
  w.writeCard16(state);
  w.writeCard8(mode);
  w.writeCard8(1 | 2); // same-screen=1, focus=1
  return w.toUint8Array();
}

export function serializeFocusEvent(
  isFocusIn: boolean,
  seq: number,
  windowId: number,
  detail: number = 0,
  mode: number = 0
): Uint8Array {
  const w = new BinaryWriter(32);
  w.writeCard8(isFocusIn ? EVENTS.FocusIn : EVENTS.FocusOut);
  w.writeCard8(detail);
  w.writeCard16(seq);
  w.writeCard32(windowId);
  w.writeCard8(mode);
  for (let i = 0; i < 23; i++) w.writeCard8(0);
  return w.toUint8Array();
}

export function serializeExpose(
  seq: number,
  windowId: number,
  x: number,
  y: number,
  width: number,
  height: number,
  count: number = 0
): Uint8Array {
  const w = new BinaryWriter(32);
  w.writeCard8(EVENTS.Expose);
  w.writeCard8(0);
  w.writeCard16(seq);
  w.writeCard32(windowId);
  w.writeCard16(x);
  w.writeCard16(y);
  w.writeCard16(width);
  w.writeCard16(height);
  w.writeCard16(count);
  for (let i = 0; i < 14; i++) w.writeCard8(0);
  return w.toUint8Array();
}

export function serializeConfigureNotify(
  seq: number,
  eventWinId: number,
  windowId: number,
  aboveSibling: number,
  x: number,
  y: number,
  width: number,
  height: number,
  borderWidth: number,
  overrideRedirect: boolean,
  synthetic: boolean = false
): Uint8Array {
  const w = new BinaryWriter(32);
  w.writeCard8(synthetic ? (EVENTS.ConfigureNotify | 0x80) : EVENTS.ConfigureNotify);
  w.writeCard8(0);
  w.writeCard16(seq);
  w.writeCard32(eventWinId);
  w.writeCard32(windowId);
  w.writeCard32(aboveSibling);
  w.writeInt16(x);
  w.writeInt16(y);
  w.writeCard16(width);
  w.writeCard16(height);
  w.writeCard16(borderWidth);
  w.writeCard8(overrideRedirect ? 1 : 0);
  for (let i = 0; i < 5; i++) w.writeCard8(0);
  return w.toUint8Array();
}

export function serializeMapNotify(
  seq: number,
  eventWinId: number,
  windowId: number,
  overrideRedirect: boolean
): Uint8Array {
  const w = new BinaryWriter(32);
  w.writeCard8(EVENTS.MapNotify);
  w.writeCard8(0);
  w.writeCard16(seq);
  w.writeCard32(eventWinId);
  w.writeCard32(windowId);
  w.writeCard8(overrideRedirect ? 1 : 0);
  for (let i = 0; i < 19; i++) w.writeCard8(0);
  return w.toUint8Array();
}

export function serializeReparentNotify(
  seq: number,
  eventWinId: number,
  windowId: number,
  parentId: number,
  x: number,
  y: number,
  overrideRedirect: boolean
): Uint8Array {
  const w = new BinaryWriter(32);
  w.writeCard8(EVENTS.ReparentNotify);
  w.writeCard8(0);
  w.writeCard16(seq);
  w.writeCard32(eventWinId);
  w.writeCard32(windowId);
  w.writeCard32(parentId);
  w.writeInt16(x);
  w.writeInt16(y);
  w.writeCard8(overrideRedirect ? 1 : 0);
  for (let i = 0; i < 11; i++) w.writeCard8(0);
  return w.toUint8Array();
}

export function serializeUnmapNotify(
  seq: number,
  eventWinId: number,
  windowId: number,
  fromConfigure: boolean
): Uint8Array {
  const w = new BinaryWriter(32);
  w.writeCard8(EVENTS.UnmapNotify);
  w.writeCard8(0);
  w.writeCard16(seq);
  w.writeCard32(eventWinId);
  w.writeCard32(windowId);
  w.writeCard8(fromConfigure ? 1 : 0);
  for (let i = 0; i < 19; i++) w.writeCard8(0);
  return w.toUint8Array();
}

export function serializeClientMessage(
  seq: number,
  windowId: number,
  typeAtom: number,
  data32: number[]
): Uint8Array {
  const w = new BinaryWriter(32);
  w.writeCard8(EVENTS.ClientMessage | 0x80);
  w.writeCard8(32); // Format 32
  w.writeCard16(seq);
  w.writeCard32(windowId);
  w.writeCard32(typeAtom);
  for (let i = 0; i < 5; i++) {
    w.writeCard32(i < data32.length ? data32[i] : 0);
  }
  return w.toUint8Array();
}

export function serializeNoExposure(
  seq: number,
  drawable: number,
  minorOpcode: number,
  majorOpcode: number
): Uint8Array {
  const w = new BinaryWriter(32);
  w.writeCard8(EVENTS.NoExpose);
  w.writeCard8(0);
  w.writeCard16(seq);
  w.writeCard32(drawable);
  w.writeCard16(minorOpcode);
  w.writeCard8(majorOpcode);
  for (let i = 0; i < 21; i++) w.writeCard8(0);
  return w.toUint8Array();
}

export function serializePropertyNotify(
  seq: number,
  windowId: number,
  atom: number,
  time: number,
  state: number
): Uint8Array {
  const w = new BinaryWriter(32);
  w.writeCard8(EVENTS.PropertyNotify);
  w.writeCard8(0);
  w.writeCard16(seq);
  w.writeCard32(windowId);
  w.writeCard32(atom);
  w.writeCard32(time >>> 0);
  w.writeCard8(state);
  for (let i = 0; i < 15; i++) w.writeCard8(0);
  return w.toUint8Array();
}

export const RANDR_OPCODES = {
  QueryVersion: 0,
  SetScreenConfig: 2,
  SelectInput: 4,
  GetScreenInfo: 5,
  GetScreenResources: 8,
  GetOutputInfo: 9,
  ListOutputProperties: 10,
  GetOutputProperty: 15,
  GetCrtcInfo: 20,
  SetCrtcConfig: 21,
  GetCrtcGammaSize: 22,
  GetCrtcGamma: 23,
  GetScreenResourcesCurrent: 25,
  GetOutputPrimary: 31,
  GetProviders: 32,
  GetProviderInfo: 33,
  GetMonitors: 42,
} as const;

export const RANDR_EVENTS = {
  RRScreenChangeNotify: 0,
  RRNotify: 1,
} as const;

export function serializeRRScreenChangeNotify(
  seq: number,
  root: number,
  window: number,
  timestamp: number,
  configTimestamp: number,
  width: number,
  height: number,
  widthMm: number,
  heightMm: number,
  firstEvent: number = 65,
  isLE: boolean = true
): Uint8Array {
  const w = new BinaryWriter(32, isLE);
  w.writeCard8(firstEvent + RANDR_EVENTS.RRScreenChangeNotify); // 65
  w.writeCard8(1); // rotation = RR_Rotate_0
  w.writeCard16(seq);
  w.writeCard32(timestamp);
  w.writeCard32(configTimestamp);
  w.writeCard32(root);
  w.writeCard32(window);
  w.writeCard16(0); // sizeID = 0
  w.writeCard16(1); // subpixelOrder = SubPixelHorizontalRGB
  w.writeCard16(width);
  w.writeCard16(height);
  w.writeCard16(widthMm);
  w.writeCard16(heightMm);
  return w.toUint8Array();
}

export const XINPUT_OPCODES = {
  GetExtensionVersion: 1,
  ListInputDevices: 2,
  OpenDevice: 3,
  CloseDevice: 4,
  QueryPointer: 40,
  WarpPointer: 41,
  ChangeCursor: 42,
  ChangeHierarchy: 43,
  SetClientPointer: 44,
  GetClientPointer: 45,
  SelectEvents: 46,
  QueryVersion: 47,
  QueryDevice: 48,
  SetFocus: 49,
  GetFocus: 50,
  GrabDevice: 51,
  UngrabDevice: 52,
  AllowEvents: 53,
  PassiveGrabDevice: 54,
  PassiveUngrabDevice: 55,
  ListProperties: 56,
  ChangeProperty: 57,
  DeleteProperty: 58,
  GetProperty: 59,
  GetSelectedEvents: 60,
} as const;

export const XINPUT_DEVICE_USE = {
  MasterPointer: 1,
  MasterKeyboard: 2,
  SlavePointer: 3,
  SlaveKeyboard: 4,
  FloatingSlave: 5,
} as const;

export const XI2_EVENTS = {
  DeviceChanged: 1,
  KeyPress: 2,
  KeyRelease: 3,
  ButtonPress: 4,
  ButtonRelease: 5,
  Motion: 6,
  Enter: 7,
  Leave: 8,
  FocusIn: 9,
  FocusOut: 10,
  HierarchyChanged: 11,
  PropertyEvent: 12,
  RawKeyPress: 13,
  RawKeyRelease: 14,
  RawButtonPress: 15,
  RawButtonRelease: 16,
  RawMotion: 17,
} as const;

function coreStateToXI2ButtonByte(state: number): number {
  let mask = 0;
  if (state & 0x100) mask |= 1 << 1;
  if (state & 0x200) mask |= 1 << 2;
  if (state & 0x400) mask |= 1 << 3;
  if (state & 0x800) mask |= 1 << 4;
  if (state & 0x1000) mask |= 1 << 5;
  return mask;
}

export function serializeXIDeviceEvent(
  evtype: number,
  deviceId: number,
  seq: number,
  time: number,
  detail: number,
  rootId: number,
  eventWinId: number,
  childId: number,
  rootX: number,
  rootY: number,
  eventX: number,
  eventY: number,
  state: number,
  isLE = true
): Uint8Array {
  const w = new BinaryWriter(84, isLE);
  w.writeCard8(35); // GenericEvent
  w.writeCard8(OPCODES.XInput);
  w.writeCard16(seq);
  w.writeCard32(13); // (84 - 32) / 4 = 12 fixed + 1 button word
  w.writeCard16(evtype);
  w.writeCard16(deviceId);
  w.writeCard32(time);
  w.writeCard32(detail);
  w.writeCard32(rootId);
  w.writeCard32(eventWinId);
  w.writeCard32(childId);
  w.writeInt32(Math.round(rootX * 65536));
  w.writeInt32(Math.round(rootY * 65536));
  w.writeInt32(Math.round(eventX * 65536));
  w.writeInt32(Math.round(eventY * 65536));
  w.writeCard16(1); // buttons_len (1 * 4 bytes)
  w.writeCard16(0); // valuators_len
  w.writeCard16(deviceId); // sourceid
  w.writeCard16(0); // pad0
  w.writeCard32(0); // flags
  // ModifierInfo: base, latched, locked, effective
  w.writeCard32(state & 0xed);
  w.writeCard32(0);
  w.writeCard32(state & 0x12);
  w.writeCard32(state & 0xff);
  // GroupInfo: base, latched, locked, effective
  w.writeCard8(0);
  w.writeCard8(0);
  w.writeCard8(0);
  w.writeCard8(0);
  // Button mask (4 bytes, byte-indexed)
  w.writeCard8(coreStateToXI2ButtonByte(state));
  w.writeCard8(0);
  w.writeCard8(0);
  w.writeCard8(0);
  return w.toUint8Array();
}

export function serializeXICrossingEvent(
  evtype: number,
  deviceId: number,
  seq: number,
  time: number,
  rootId: number,
  eventWinId: number,
  childId: number,
  rootX: number,
  rootY: number,
  eventX: number,
  eventY: number,
  state: number,
  mode = 0,
  detail = 3,
  focus = false,
  isLE = true
): Uint8Array {
  const w = new BinaryWriter(76, isLE);
  w.writeCard8(35); // GenericEvent
  w.writeCard8(OPCODES.XInput);
  w.writeCard16(seq);
  w.writeCard32(11); // (76 - 32) / 4 = 10 fixed + 1 button word
  w.writeCard16(evtype);
  w.writeCard16(deviceId);
  w.writeCard32(time);
  w.writeCard16(deviceId); // sourceid
  w.writeCard8(mode);
  w.writeCard8(detail);
  w.writeCard32(rootId);
  w.writeCard32(eventWinId);
  w.writeCard32(childId);
  w.writeInt32(Math.round(rootX * 65536));
  w.writeInt32(Math.round(rootY * 65536));
  w.writeInt32(Math.round(eventX * 65536));
  w.writeInt32(Math.round(eventY * 65536));
  w.writeCard8(1); // same_screen
  w.writeCard8(focus ? 1 : 0);
  w.writeCard16(1); // buttons_len (1 * 4 bytes)
  // ModifierInfo
  w.writeCard32(state & 0xed);
  w.writeCard32(0);
  w.writeCard32(state & 0x12);
  w.writeCard32(state & 0xff);
  // GroupInfo
  w.writeCard8(0);
  w.writeCard8(0);
  w.writeCard8(0);
  w.writeCard8(0);
  // Button mask (4 bytes, byte-indexed)
  w.writeCard8(coreStateToXI2ButtonByte(state));
  w.writeCard8(0);
  w.writeCard8(0);
  w.writeCard8(0);
  return w.toUint8Array();
}

export const XKB_OPCODES = {
  UseExtension: 0,
  SelectEvents: 1,
  Bell: 3,
  GetState: 4,
  LatchLockState: 5,
  GetControls: 6,
  SetControls: 7,
  GetMap: 8,
  SetMap: 9,
  GetCompatMap: 10,
  SetCompatMap: 11,
  GetIndicatorState: 12,
  GetIndicatorMap: 13,
  SetIndicatorMap: 14,
  GetNamedIndicator: 15,
  SetNamedIndicator: 16,
  GetNames: 17,
  SetNames: 18,
  GetGeometry: 19,
  SetGeometry: 20,
  PerClientFlags: 21,
  ListComponents: 22,
  GetKbdByName: 23,
  GetDeviceInfo: 24,
  SetDeviceInfo: 25,
} as const;

export function serializeXkbMapNotify(
  seq: number,
  time: number,
  firstKeySym: number,
  nKeySyms: number,
  isLE = true
): Uint8Array {
  const w = new BinaryWriter(32, isLE);
  w.writeCard8(85); // XKEYBOARD firstEvent
  w.writeCard8(1); // XkbMapNotify
  w.writeCard16(seq);
  w.writeCard32(time);
  w.writeCard8(3); // deviceID = Master Keyboard
  w.writeCard8(0); // ptrBtnActions
  w.writeCard16(0x03); // changed = XkbKeyTypesMask | XkbKeySymsMask
  w.writeCard8(8); // minKeyCode
  w.writeCard8(255); // maxKeyCode
  w.writeCard8(0); // firstType
  w.writeCard8(4); // nTypes
  w.writeCard8(firstKeySym & 0xff);
  w.writeCard8(nKeySyms & 0xff);
  for (let i = 0; i < 14; i++) w.writeCard8(0);
  return w.toUint8Array();
}

export const GLX_OPCODES = {
  Render: 1,
  RenderLarge: 2,
  CreateContext: 3,
  DestroyContext: 4,
  MakeCurrent: 5,
  IsDirect: 6,
  QueryVersion: 7,
  WaitGL: 8,
  WaitX: 9,
  CopyContext: 10,
  SwapBuffers: 11,
  UseXFont: 12,
  CreateGLXPixmap: 13,
  GetVisualConfigs: 14,
  DestroyGLXPixmap: 15,
  VendorPrivate: 16,
  VendorPrivateWithReply: 17,
  QueryExtensionsString: 18,
  QueryServerString: 19,
  ClientInfo: 20,
  GetFBConfigs: 21,
  CreatePixmap: 22,
  DestroyPixmap: 23,
  CreateNewContext: 24,
  QueryContext: 25,
  MakeContextCurrent: 26,
  CreatePbuffer: 27,
  DestroyPbuffer: 28,
  GetDrawableAttributes: 29,
  ChangeDrawableAttributes: 30,
  CreateWindow: 31,
  DestroyWindow: 32,
  SetClientInfoARB: 33,
  CreateContextAttribsARB: 34,
  SetClientInfo2ARB: 35,
} as const;



