import { OPCODES } from '../protocol';
import type { DecodedX11Request } from '../requests';
import { OpcodeRegistry } from './registry';
import { windowHandlerMap } from './window';
import { propertyHandlerMap } from './property';
import { inputHandlerMap } from './input';
import { fontHandlerMap } from './font';
import { graphicsHandlerMap } from './graphics';
import { colormapHandlerMap } from './colormap';
import { extensionHandlerMap } from './extension';
import { glxHandlerMap } from './glx';
import { renderHandlerMap } from './render';
import { systemHandlerMap } from './system';
import type { TypedHandlerMap } from './types';

export * from './types';
export * from './registry';
export * from './window';
export * from './property';
export * from './input';
export * from './font';
export * from './graphics';
export * from './colormap';
export * from './extension';
export * from './glx';
export * from './render';
export * from './system';

// Compile-time exhaustive polymorphic handler table across all 130 X11 opcodes.
export const defaultTypedHandlers: TypedHandlerMap<DecodedX11Request> = {
  ...windowHandlerMap,
  ...graphicsHandlerMap,
  ...propertyHandlerMap,
  ...inputHandlerMap,
  ...fontHandlerMap,
  ...colormapHandlerMap,
  ...extensionHandlerMap,
  ...glxHandlerMap,
  ...renderHandlerMap,
  ...systemHandlerMap,
};

const OPCODE_BY_KIND: Record<DecodedX11Request['kind'], number> = {
  // Window
  CreateWindow: OPCODES.CreateWindow,
  ChangeWindowAttributes: OPCODES.ChangeWindowAttributes,
  GetWindowAttributes: OPCODES.GetWindowAttributes,
  DestroyWindow: OPCODES.DestroyWindow,
  DestroySubwindows: OPCODES.DestroySubwindows,
  ReparentWindow: OPCODES.ReparentWindow,
  MapWindow: OPCODES.MapWindow,
  MapSubwindows: OPCODES.MapSubwindows,
  UnmapWindow: OPCODES.UnmapWindow,
  UnmapSubwindows: OPCODES.UnmapSubwindows,
  ConfigureWindow: OPCODES.ConfigureWindow,
  CirculateWindow: OPCODES.CirculateWindow,
  GetGeometry: OPCODES.GetGeometry,
  QueryTree: OPCODES.QueryTree,
  // Graphics
  CreatePixmap: OPCODES.CreatePixmap,
  FreePixmap: OPCODES.FreePixmap,
  CreateGC: OPCODES.CreateGC,
  ChangeGC: OPCODES.ChangeGC,
  CopyGC: OPCODES.CopyGC,
  SetDashes: OPCODES.SetDashes,
  SetClipRectangles: OPCODES.SetClipRectangles,
  FreeGC: OPCODES.FreeGC,
  ClearArea: OPCODES.ClearArea,
  CopyArea: OPCODES.CopyArea,
  CopyPlane: OPCODES.CopyPlane,
  PolyPoint: OPCODES.PolyPoint,
  PolyLine: OPCODES.PolyLine,
  PolySegment: OPCODES.PolySegment,
  PolyRectangle: OPCODES.PolyRectangle,
  PolyArc: OPCODES.PolyArc,
  FillPoly: OPCODES.FillPoly,
  PolyFillRectangle: OPCODES.PolyFillRectangle,
  PolyFillArc: OPCODES.PolyFillArc,
  PutImage: OPCODES.PutImage,
  GetImage: OPCODES.GetImage,
  // Property, Atom & Selection
  InternAtom: OPCODES.InternAtom,
  GetAtomName: OPCODES.GetAtomName,
  ChangeProperty: OPCODES.ChangeProperty,
  DeleteProperty: OPCODES.DeleteProperty,
  GetProperty: OPCODES.GetProperty,
  ListProperties: OPCODES.ListProperties,
  RotateProperties: OPCODES.RotateProperties,
  SetSelectionOwner: OPCODES.SetSelectionOwner,
  GetSelectionOwner: OPCODES.GetSelectionOwner,
  ConvertSelection: OPCODES.ConvertSelection,
  // Input, Pointer, Keyboard & Focus
  SendEvent: OPCODES.SendEvent,
  GrabPointer: OPCODES.GrabPointer,
  UngrabPointer: OPCODES.UngrabPointer,
  GrabKeyboard: OPCODES.GrabKeyboard,
  UngrabKeyboard: OPCODES.UngrabKeyboard,
  GrabButton: OPCODES.GrabButton,
  UngrabButton: OPCODES.UngrabButton,
  GrabKey: OPCODES.GrabKey,
  UngrabKey: OPCODES.UngrabKey,
  ChangeActivePointerGrab: OPCODES.ChangeActivePointerGrab,
  AllowEvents: OPCODES.AllowEvents,
  GrabServer: OPCODES.GrabServer,
  UngrabServer: OPCODES.UngrabServer,
  WarpPointer: OPCODES.WarpPointer,
  QueryPointer: OPCODES.QueryPointer,
  GetMotionEvents: OPCODES.GetMotionEvents,
  TranslateCoordinates: OPCODES.TranslateCoordinates,
  GetInputFocus: OPCODES.GetInputFocus,
  SetInputFocus: OPCODES.SetInputFocus,
  QueryKeymap: OPCODES.QueryKeymap,
  ChangeKeyboardMapping: OPCODES.ChangeKeyboardMapping,
  GetKeyboardMapping: OPCODES.GetKeyboardMapping,
  GetModifierMapping: OPCODES.GetModifierMapping,
  ChangeKeyboardControl: OPCODES.ChangeKeyboardControl,
  Bell: OPCODES.Bell,
  ChangePointerControl: OPCODES.ChangePointerControl,
  GetKeyboardControl: OPCODES.GetKeyboardControl,
  GetPointerControl: OPCODES.GetPointerControl,
  SetPointerMapping: OPCODES.SetPointerMapping,
  GetPointerMapping: OPCODES.GetPointerMapping,
  SetModifierMapping: OPCODES.SetModifierMapping,
  // Fonts & Text
  OpenFont: OPCODES.OpenFont,
  CloseFont: OPCODES.CloseFont,
  QueryFont: OPCODES.QueryFont,
  QueryTextExtents: OPCODES.QueryTextExtents,
  ListFonts: OPCODES.ListFonts,
  ListFontsWithInfo: OPCODES.ListFontsWithInfo,
  SetFontPath: OPCODES.SetFontPath,
  GetFontPath: OPCODES.GetFontPath,
  ImageText8: OPCODES.ImageText8,
  ImageText16: OPCODES.ImageText16,
  PolyText8: OPCODES.PolyText8,
  PolyText16: OPCODES.PolyText16,
  // Colormap & Cursor
  CreateCursor: OPCODES.CreateCursor,
  CreateGlyphCursor: OPCODES.CreateGlyphCursor,
  FreeCursor: OPCODES.FreeCursor,
  RecolorCursor: OPCODES.RecolorCursor,
  AllocColor: OPCODES.AllocColor,
  AllocNamedColor: OPCODES.AllocNamedColor,
  QueryColors: OPCODES.QueryColors,
  LookupColor: OPCODES.LookupColor,
  CopyColormapAndFree: OPCODES.CopyColormapAndFree,
  AllocColorCells: OPCODES.AllocColorCells,
  AllocColorPlanes: OPCODES.AllocColorPlanes,
  FreeColors: OPCODES.FreeColors,
  StoreColors: OPCODES.StoreColors,
  StoreNamedColor: OPCODES.StoreNamedColor,
  CreateColormap: OPCODES.CreateColormap,
  FreeColormap: OPCODES.FreeColormap,
  InstallColormap: OPCODES.InstallColormap,
  UninstallColormap: OPCODES.UninstallColormap,
  ListInstalledColormaps: OPCODES.ListInstalledColormaps,
  // Extensions
  QueryBestSize: OPCODES.QueryBestSize,
  ListExtensions: OPCODES.ListExtensions,
  QueryExtension: OPCODES.QueryExtension,
  GenericEventExtension: OPCODES.GenericEventExtension,
  Shape: OPCODES.Shape,
  RandR: OPCODES.RandR,
  XInput: OPCODES.XInput,
  BigRequests: OPCODES.BigRequests,
  Sync: OPCODES.Sync,
  XKB: OPCODES.XKB,
  XFixes: OPCODES.XFixes,
  Render: OPCODES.Render,
  GLX: OPCODES.GLX,
  // System
  ChangeHosts: OPCODES.ChangeHosts,
  ListHosts: OPCODES.ListHosts,
  SetAccessControl: OPCODES.SetAccessControl,
  SetCloseDownMode: OPCODES.SetCloseDownMode,
  KillClient: OPCODES.KillClient,
  SetScreenSaver: OPCODES.SetScreenSaver,
  GetScreenSaver: OPCODES.GetScreenSaver,
  ForceScreenSaver: OPCODES.ForceScreenSaver,
  ChangeSaveSet: OPCODES.ChangeSaveSet,
  NoOperation: OPCODES.NoOperation,
};

export function createDefaultOpcodeRegistry(): OpcodeRegistry {
  return new OpcodeRegistry().registerTypedMap(OPCODE_BY_KIND, defaultTypedHandlers);
}
