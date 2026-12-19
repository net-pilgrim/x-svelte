import type { OPCODES } from '../protocol';
import type { BinaryReader } from '../buffer';
import type { X11ClientConnection, X11Window, X11GC, X11Pixmap, X11Colormap, X11Property, X11Font, XID, PointerGrab, KeyboardGrab } from '../types';
import type { AtomTable } from '../atoms';

export type X11Opcode = typeof OPCODES[keyof typeof OPCODES];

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
  sendFocusEvent?(win: X11Window, isIn: boolean): void;
  addLog(msg: string, type: 'info' | 'warn' | 'error' | 'x11'): void;
  getDrawableCtx(did: number): CanvasRenderingContext2D | null;
  getDrawableCanvas(did: number): HTMLCanvasElement | null;
  getDrawableOffset(did: number): { x: number; y: number };
  getWindowRootOrigin(win: X11Window): { x: number; y: number };
  getTopLevelWindow(win: X11Window): X11Window;
  moveWindow(windowId: number, newX: number, newY: number): void;
  resizeWindow(windowId: number, newWidth: number, newHeight: number, newX?: number, newY?: number): void;
  applyGCValues(gc: X11GC, mask: number, reader: BinaryReader): void;
}

export interface IOpcodeHandler<T extends X11Opcode = X11Opcode> {
  readonly opcode: T;
  readonly name: string;
  execute(server: IX11ServerContext, ctx: X11RequestContext): void;
}

export function createHandler<T extends X11Opcode>(
  opcode: T,
  name: string,
  execute: (server: IX11ServerContext, ctx: X11RequestContext) => void
): IOpcodeHandler<T> {
  return { opcode, name, execute };
}

// Discriminated Union of all polymorphic opcode handlers
export type DiscriminatedOpcodeHandler =
  // Window Lifecycle & Hierarchy
  | IOpcodeHandler<typeof OPCODES.CreateWindow>
  | IOpcodeHandler<typeof OPCODES.ChangeWindowAttributes>
  | IOpcodeHandler<typeof OPCODES.GetWindowAttributes>
  | IOpcodeHandler<typeof OPCODES.DestroyWindow>
  | IOpcodeHandler<typeof OPCODES.DestroySubwindows>
  | IOpcodeHandler<typeof OPCODES.ReparentWindow>
  | IOpcodeHandler<typeof OPCODES.MapWindow>
  | IOpcodeHandler<typeof OPCODES.MapSubwindows>
  | IOpcodeHandler<typeof OPCODES.UnmapWindow>
  | IOpcodeHandler<typeof OPCODES.UnmapSubwindows>
  | IOpcodeHandler<typeof OPCODES.ConfigureWindow>
  | IOpcodeHandler<typeof OPCODES.CirculateWindow>
  | IOpcodeHandler<typeof OPCODES.GetGeometry>
  | IOpcodeHandler<typeof OPCODES.QueryTree>
  // Properties, Atoms & Selections
  | IOpcodeHandler<typeof OPCODES.InternAtom>
  | IOpcodeHandler<typeof OPCODES.GetAtomName>
  | IOpcodeHandler<typeof OPCODES.ChangeProperty>
  | IOpcodeHandler<typeof OPCODES.DeleteProperty>
  | IOpcodeHandler<typeof OPCODES.GetProperty>
  | IOpcodeHandler<typeof OPCODES.ListProperties>
  | IOpcodeHandler<typeof OPCODES.RotateProperties>
  | IOpcodeHandler<typeof OPCODES.SetSelectionOwner>
  | IOpcodeHandler<typeof OPCODES.GetSelectionOwner>
  | IOpcodeHandler<typeof OPCODES.ConvertSelection>
  // Input, Pointer, Keyboard & Focus
  | IOpcodeHandler<typeof OPCODES.SendEvent>
  | IOpcodeHandler<typeof OPCODES.GrabPointer>
  | IOpcodeHandler<typeof OPCODES.UngrabPointer>
  | IOpcodeHandler<typeof OPCODES.GrabKeyboard>
  | IOpcodeHandler<typeof OPCODES.UngrabKeyboard>
  | IOpcodeHandler<typeof OPCODES.GrabButton>
  | IOpcodeHandler<typeof OPCODES.UngrabButton>
  | IOpcodeHandler<typeof OPCODES.GrabKey>
  | IOpcodeHandler<typeof OPCODES.UngrabKey>
  | IOpcodeHandler<typeof OPCODES.ChangeActivePointerGrab>
  | IOpcodeHandler<typeof OPCODES.AllowEvents>
  | IOpcodeHandler<typeof OPCODES.GrabServer>
  | IOpcodeHandler<typeof OPCODES.UngrabServer>
  | IOpcodeHandler<typeof OPCODES.WarpPointer>
  | IOpcodeHandler<typeof OPCODES.QueryPointer>
  | IOpcodeHandler<typeof OPCODES.GetMotionEvents>
  | IOpcodeHandler<typeof OPCODES.TranslateCoordinates>
  | IOpcodeHandler<typeof OPCODES.GetInputFocus>
  | IOpcodeHandler<typeof OPCODES.SetInputFocus>
  | IOpcodeHandler<typeof OPCODES.QueryKeymap>
  | IOpcodeHandler<typeof OPCODES.ChangeKeyboardMapping>
  | IOpcodeHandler<typeof OPCODES.GetKeyboardMapping>
  | IOpcodeHandler<typeof OPCODES.GetModifierMapping>
  | IOpcodeHandler<typeof OPCODES.ChangeKeyboardControl>
  | IOpcodeHandler<typeof OPCODES.Bell>
  | IOpcodeHandler<typeof OPCODES.ChangePointerControl>
  | IOpcodeHandler<typeof OPCODES.GetKeyboardControl>
  | IOpcodeHandler<typeof OPCODES.GetPointerControl>
  | IOpcodeHandler<typeof OPCODES.SetPointerMapping>
  | IOpcodeHandler<typeof OPCODES.GetPointerMapping>
  | IOpcodeHandler<typeof OPCODES.SetModifierMapping>
  // Fonts & Text
  | IOpcodeHandler<typeof OPCODES.OpenFont>
  | IOpcodeHandler<typeof OPCODES.CloseFont>
  | IOpcodeHandler<typeof OPCODES.QueryFont>
  | IOpcodeHandler<typeof OPCODES.QueryTextExtents>
  | IOpcodeHandler<typeof OPCODES.ListFonts>
  | IOpcodeHandler<typeof OPCODES.ListFontsWithInfo>
  | IOpcodeHandler<typeof OPCODES.SetFontPath>
  | IOpcodeHandler<typeof OPCODES.GetFontPath>
  | IOpcodeHandler<typeof OPCODES.ImageText8>
  | IOpcodeHandler<typeof OPCODES.ImageText16>
  | IOpcodeHandler<typeof OPCODES.PolyText8>
  | IOpcodeHandler<typeof OPCODES.PolyText16>
  // Graphics Context, Pixmaps & Drawing
  | IOpcodeHandler<typeof OPCODES.CreatePixmap>
  | IOpcodeHandler<typeof OPCODES.FreePixmap>
  | IOpcodeHandler<typeof OPCODES.CreateGC>
  | IOpcodeHandler<typeof OPCODES.ChangeGC>
  | IOpcodeHandler<typeof OPCODES.FreeGC>
  | IOpcodeHandler<typeof OPCODES.CopyGC>
  | IOpcodeHandler<typeof OPCODES.SetDashes>
  | IOpcodeHandler<typeof OPCODES.SetClipRectangles>
  | IOpcodeHandler<typeof OPCODES.ClearArea>
  | IOpcodeHandler<typeof OPCODES.CopyArea>
  | IOpcodeHandler<typeof OPCODES.CopyPlane>
  | IOpcodeHandler<typeof OPCODES.PolyPoint>
  | IOpcodeHandler<typeof OPCODES.PolyLine>
  | IOpcodeHandler<typeof OPCODES.PolySegment>
  | IOpcodeHandler<typeof OPCODES.PolyRectangle>
  | IOpcodeHandler<typeof OPCODES.PolyArc>
  | IOpcodeHandler<typeof OPCODES.FillPoly>
  | IOpcodeHandler<typeof OPCODES.PolyFillRectangle>
  | IOpcodeHandler<typeof OPCODES.PolyFillArc>
  | IOpcodeHandler<typeof OPCODES.PutImage>
  | IOpcodeHandler<typeof OPCODES.GetImage>
  // Colormap, Colors & Cursors
  | IOpcodeHandler<typeof OPCODES.CreateCursor>
  | IOpcodeHandler<typeof OPCODES.CreateGlyphCursor>
  | IOpcodeHandler<typeof OPCODES.FreeCursor>
  | IOpcodeHandler<typeof OPCODES.RecolorCursor>
  | IOpcodeHandler<typeof OPCODES.AllocColor>
  | IOpcodeHandler<typeof OPCODES.AllocNamedColor>
  | IOpcodeHandler<typeof OPCODES.QueryColors>
  | IOpcodeHandler<typeof OPCODES.LookupColor>
  | IOpcodeHandler<typeof OPCODES.CopyColormapAndFree>
  | IOpcodeHandler<typeof OPCODES.AllocColorCells>
  | IOpcodeHandler<typeof OPCODES.AllocColorPlanes>
  | IOpcodeHandler<typeof OPCODES.FreeColors>
  | IOpcodeHandler<typeof OPCODES.StoreColors>
  | IOpcodeHandler<typeof OPCODES.StoreNamedColor>
  | IOpcodeHandler<typeof OPCODES.CreateColormap>
  | IOpcodeHandler<typeof OPCODES.FreeColormap>
  | IOpcodeHandler<typeof OPCODES.InstallColormap>
  | IOpcodeHandler<typeof OPCODES.UninstallColormap>
  | IOpcodeHandler<typeof OPCODES.ListInstalledColormaps>
  // Extensions
  | IOpcodeHandler<typeof OPCODES.QueryBestSize>
  | IOpcodeHandler<typeof OPCODES.ListExtensions>
  | IOpcodeHandler<typeof OPCODES.QueryExtension>
  | IOpcodeHandler<typeof OPCODES.RandR>
  | IOpcodeHandler<typeof OPCODES.GenericEventExtension>
  | IOpcodeHandler<typeof OPCODES.XInput>
  | IOpcodeHandler<typeof OPCODES.BigRequests>
  | IOpcodeHandler<typeof OPCODES.Sync>
  | IOpcodeHandler<typeof OPCODES.XKB>
  | IOpcodeHandler<typeof OPCODES.XFixes>
  | IOpcodeHandler<typeof OPCODES.GLX>
  // System & Server Control
  | IOpcodeHandler<typeof OPCODES.ChangeHosts>
  | IOpcodeHandler<typeof OPCODES.ListHosts>
  | IOpcodeHandler<typeof OPCODES.SetAccessControl>
  | IOpcodeHandler<typeof OPCODES.SetCloseDownMode>
  | IOpcodeHandler<typeof OPCODES.KillClient>
  | IOpcodeHandler<typeof OPCODES.SetScreenSaver>
  | IOpcodeHandler<typeof OPCODES.GetScreenSaver>
  | IOpcodeHandler<typeof OPCODES.ForceScreenSaver>
  | IOpcodeHandler<typeof OPCODES.ChangeSaveSet>
  | IOpcodeHandler<typeof OPCODES.NoOperation>;
