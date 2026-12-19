export const PREDEFINED_ATOMS: Record<string, number> = {
  PRIMARY: 1,
  SECONDARY: 2,
  ARC: 3,
  ATOM: 4,
  BITMAP: 5,
  CARDINAL: 6,
  COLORMAP: 7,
  CURSOR: 8,
  CUT_BUFFER0: 9,
  CUT_BUFFER1: 10,
  CUT_BUFFER2: 11,
  CUT_BUFFER3: 12,
  CUT_BUFFER4: 13,
  CUT_BUFFER5: 14,
  CUT_BUFFER6: 15,
  CUT_BUFFER7: 16,
  DRAWABLE: 17,
  FONT: 18,
  INTEGER: 19,
  PIXMAP: 20,
  POINT: 21,
  RECTANGLE: 22,
  RESOURCE_MANAGER: 23,
  RGB_COLOR_MAP: 24,
  RGB_BEST_MAP: 25,
  RGB_BLUE_MAP: 26,
  RGB_DEFAULT_MAP: 27,
  RGB_GRAY_MAP: 28,
  RGB_GREEN_MAP: 29,
  RGB_RED_MAP: 30,
  STRING: 31,
  VISUALID: 32,
  WINDOW: 33,
  WM_COMMAND: 34,
  WM_HINTS: 35,
  WM_CLIENT_MACHINE: 36,
  WM_ICON_NAME: 37,
  WM_ICON_SIZE: 38,
  WM_NAME: 39,
  WM_NORMAL_HINTS: 40,
  WM_SIZE_HINTS: 41,
  WM_ZOOM_HINTS: 42,
  MIN_SPACE: 43,
  NORM_SPACE: 44,
  MAX_SPACE: 45,
  END_SPACE: 46,
  SUPERSCRIPT_X: 47,
  SUPERSCRIPT_Y: 48,
  SUBSCRIPT_X: 49,
  SUBSCRIPT_Y: 50,
  UNDERLINE_POSITION: 51,
  UNDERLINE_THICKNESS: 52,
  STRIKEOUT_ASCENT: 53,
  STRIKEOUT_DESCENT: 54,
  ITALIC_ANGLE: 55,
  X_HEIGHT: 56,
  QUAD_WIDTH: 57,
  WEIGHT: 58,
  POINT_SIZE: 59,
  RESOLUTION: 60,
  COPYRIGHT: 61,
  NOTICE: 62,
  FONT_NAME: 63,
  FAMILY_NAME: 64,
  FULL_NAME: 65,
  CAP_HEIGHT: 66,
  WM_CLASS: 67,
  WM_TRANSIENT_FOR: 68,
};

export class AtomTable {
  private atomsByName: Map<string, number> = new Map();
  private atomsById: Map<number, string> = new Map();
  private nextId = 100;

  constructor() {
    for (const [name, id] of Object.entries(PREDEFINED_ATOMS)) {
      this.atomsByName.set(name, id);
      this.atomsById.set(id, name);
    }

    // Pre-populate common ICCCM and EWMH atoms
    const common = [
      'WM_PROTOCOLS',
      'WM_DELETE_WINDOW',
      'WM_TAKE_FOCUS',
      'WM_STATE',
      '_NET_SUPPORTING_WM_CHECK',
      '_NET_SUPPORTED',
      '_NET_FRAME_EXTENTS',
      '_NET_ACTIVE_WINDOW',
      '_NET_NUMBER_OF_DESKTOPS',
      '_NET_CURRENT_DESKTOP',
      '_NET_CLIENT_LIST',
      '_NET_WM_NAME',
      '_NET_WM_PID',
      '_NET_WM_STATE',
      '_NET_WM_STATE_MAXIMIZED_VERT',
      '_NET_WM_STATE_MAXIMIZED_HORZ',
      '_NET_WM_STATE_FULLSCREEN',
      '_NET_WM_STATE_SKIP_TASKBAR',
      '_NET_WM_STATE_SKIP_PAGER',
      '_NET_WM_WINDOW_TYPE',
      '_NET_WM_WINDOW_TYPE_NORMAL',
      '_NET_WM_WINDOW_TYPE_DIALOG',
      '_NET_WM_WINDOW_TYPE_UTILITY',
      '_NET_WM_WINDOW_TYPE_TOOLBAR',
      '_NET_WM_WINDOW_TYPE_SPLASH',
      '_NET_WM_WINDOW_TYPE_POPUP_MENU',
      '_NET_WM_WINDOW_TYPE_TOOLTIP',
      '_NET_WM_WINDOW_TYPE_NOTIFICATION',
      '_NET_WM_WINDOW_TYPE_COMBO',
      '_NET_WM_WINDOW_TYPE_DND',
      '_NET_WM_WINDOW_TYPE_DOCK',
      '_NET_WM_WINDOW_TYPE_DESKTOP',
      'UTF8_STRING',
      'CLIPBOARD',
      'TARGETS',
      'MULTIPLE',
      'TIMESTAMP',
    ];

    for (const name of common) {
      this.intern(name, false);
    }
  }

  public intern(name: string, onlyIfExists = false): number {
    if (this.atomsByName.has(name)) {
      return this.atomsByName.get(name)!;
    }
    if (onlyIfExists) {
      return 0; // None
    }
    const id = this.nextId++;
    this.atomsByName.set(name, id);
    this.atomsById.set(id, name);
    return id;
  }

  public getName(id: number): string | undefined {
    return this.atomsById.get(id);
  }

  public getId(name: string): number | undefined {
    return this.atomsByName.get(name);
  }

  public exportState(): { nextId: number; custom: Array<[string, number]> } {
    const custom: Array<[string, number]> = [];
    for (const [name, id] of this.atomsByName.entries()) {
      if (id >= 100) custom.push([name, id]);
    }
    return { nextId: this.nextId, custom };
  }

  public importState(data: { nextId: number; custom: Array<[string, number]> }) {
    this.atomsByName.clear();
    this.atomsById.clear();
    for (const [name, id] of Object.entries(PREDEFINED_ATOMS)) {
      this.atomsByName.set(name, id);
      this.atomsById.set(id, name);
    }
    for (const [name, id] of data.custom || []) {
      this.atomsByName.set(name, id);
      this.atomsById.set(id, name);
    }
    this.nextId = data.nextId || 100;
  }
}
