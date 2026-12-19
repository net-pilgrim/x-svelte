// Standard X11 KeySyms and DOM Key to KeyCode mapping

export const KEYSYMS = {
  BackSpace: 0xff08,
  Tab: 0xff09,
  Linefeed: 0xff0a,
  Clear: 0xff0b,
  Return: 0xff0d,
  Pause: 0xff13,
  Scroll_Lock: 0xff14,
  Sys_Req: 0xff15,
  Escape: 0xff1b,
  Delete: 0xffff,
  Home: 0xff50,
  Left: 0xff51,
  Up: 0xff52,
  Right: 0xff53,
  Down: 0xff54,
  Page_Up: 0xff55,
  Page_Down: 0xff56,
  End: 0xff57,
  Select: 0xff60,
  Print: 0xff61,
  Execute: 0xff62,
  Insert: 0xff63,
  Undo: 0xff65,
  Redo: 0xff66,
  Menu: 0xff67,
  Find: 0xff68,
  Cancel: 0xff69,
  Help: 0xff6a,
  Break: 0xff6b,
  Num_Lock: 0xff7f,
  KP_Enter: 0xff8d,
  KP_Home: 0xff95,
  KP_Left: 0xff96,
  KP_Up: 0xff97,
  KP_Right: 0xff98,
  KP_Down: 0xff99,
  KP_Prior: 0xff9a,
  KP_Next: 0xff9b,
  KP_End: 0xff9c,
  KP_Begin: 0xff9d,
  KP_Insert: 0xff9e,
  KP_Delete: 0xff9f,
  KP_Multiply: 0xffaa,
  KP_Add: 0xffab,
  KP_Subtract: 0xffad,
  KP_Decimal: 0xffae,
  KP_Divide: 0xffaf,
  KP_0: 0xffb0,
  KP_1: 0xffb1,
  KP_2: 0xffb2,
  KP_3: 0xffb3,
  KP_4: 0xffb4,
  KP_5: 0xffb5,
  KP_6: 0xffb6,
  KP_7: 0xffb7,
  KP_8: 0xffb8,
  KP_9: 0xffb9,
  Shift_L: 0xffe1,
  Shift_R: 0xffe2,
  Control_L: 0xffe3,
  Control_R: 0xffe4,
  Caps_Lock: 0xffe5,
  Shift_Lock: 0xffe6,
  Meta_L: 0xffe7,
  Meta_R: 0xffe8,
  Alt_L: 0xffe9,
  Alt_R: 0xffea,
  Super_L: 0xffeb,
  Super_R: 0xffec,
  F1: 0xffbe,
  F2: 0xffbf,
  F3: 0xffc0,
  F4: 0xffc1,
  F5: 0xffc2,
  F6: 0xffc3,
  F7: 0xffc4,
  F8: 0xffc5,
  F9: 0xffc6,
  F10: 0xffc7,
  F11: 0xffc8,
  F12: 0xffc9,
  space: 0x0020,
};

// Map of common key names to X11 keycodes (8..255)
export interface KeyDef {
  code: number;
  keysym: number;
  shiftedKeysym?: number;
  isKeypad?: boolean;
}

export const KEY_DEFINITIONS: Record<string, KeyDef> = {
  Escape: { code: 9, keysym: KEYSYMS.Escape },
  Digit1: { code: 10, keysym: 0x0031, shiftedKeysym: 0x0021 }, // '1', '!'
  Digit2: { code: 11, keysym: 0x0032, shiftedKeysym: 0x0040 }, // '2', '@'
  Digit3: { code: 12, keysym: 0x0033, shiftedKeysym: 0x0023 }, // '3', '#'
  Digit4: { code: 13, keysym: 0x0034, shiftedKeysym: 0x0024 }, // '4', '$'
  Digit5: { code: 14, keysym: 0x0035, shiftedKeysym: 0x0025 }, // '5', '%'
  Digit6: { code: 15, keysym: 0x0036, shiftedKeysym: 0x005e }, // '6', '^'
  Digit7: { code: 16, keysym: 0x0037, shiftedKeysym: 0x0026 }, // '7', '&'
  Digit8: { code: 17, keysym: 0x0038, shiftedKeysym: 0x002a }, // '8', '*'
  Digit9: { code: 18, keysym: 0x0039, shiftedKeysym: 0x0028 }, // '9', '('
  Digit0: { code: 19, keysym: 0x0030, shiftedKeysym: 0x0029 }, // '0', ')'
  Minus: { code: 20, keysym: 0x002d, shiftedKeysym: 0x005f }, // '-', '_'
  Equal: { code: 21, keysym: 0x003d, shiftedKeysym: 0x002b }, // '=', '+'
  Backspace: { code: 22, keysym: KEYSYMS.BackSpace },
  Tab: { code: 23, keysym: KEYSYMS.Tab },
  KeyQ: { code: 24, keysym: 0x0071, shiftedKeysym: 0x0051 }, // 'q', 'Q'
  KeyW: { code: 25, keysym: 0x0077, shiftedKeysym: 0x0057 }, // 'w', 'W'
  KeyE: { code: 26, keysym: 0x0065, shiftedKeysym: 0x0045 }, // 'e', 'E'
  KeyR: { code: 27, keysym: 0x0072, shiftedKeysym: 0x0052 }, // 'r', 'R'
  KeyT: { code: 28, keysym: 0x0074, shiftedKeysym: 0x0054 }, // 't', 'T'
  KeyY: { code: 29, keysym: 0x0079, shiftedKeysym: 0x0059 }, // 'y', 'Y'
  KeyU: { code: 30, keysym: 0x0075, shiftedKeysym: 0x0055 }, // 'u', 'U'
  KeyI: { code: 31, keysym: 0x0069, shiftedKeysym: 0x0049 }, // 'i', 'I'
  KeyO: { code: 32, keysym: 0x006f, shiftedKeysym: 0x004f }, // 'o', 'O'
  KeyP: { code: 33, keysym: 0x0070, shiftedKeysym: 0x0050 }, // 'p', 'P'
  BracketLeft: { code: 34, keysym: 0x005b, shiftedKeysym: 0x007b }, // '[', '{'
  BracketRight: { code: 35, keysym: 0x005d, shiftedKeysym: 0x007d }, // ']', '}'
  Enter: { code: 36, keysym: KEYSYMS.Return },
  ControlLeft: { code: 37, keysym: KEYSYMS.Control_L },
  KeyA: { code: 38, keysym: 0x0061, shiftedKeysym: 0x0041 }, // 'a', 'A'
  KeyS: { code: 39, keysym: 0x0073, shiftedKeysym: 0x0053 }, // 's', 'S'
  KeyD: { code: 40, keysym: 0x0064, shiftedKeysym: 0x0044 }, // 'd', 'D'
  KeyF: { code: 41, keysym: 0x0066, shiftedKeysym: 0x0046 }, // 'f', 'F'
  KeyG: { code: 42, keysym: 0x0067, shiftedKeysym: 0x0047 }, // 'g', 'G'
  KeyH: { code: 43, keysym: 0x0068, shiftedKeysym: 0x0048 }, // 'h', 'H'
  KeyJ: { code: 44, keysym: 0x006a, shiftedKeysym: 0x004a }, // 'j', 'J'
  KeyK: { code: 45, keysym: 0x006b, shiftedKeysym: 0x004b }, // 'k', 'K'
  KeyL: { code: 46, keysym: 0x006c, shiftedKeysym: 0x004c }, // 'l', 'L'
  Semicolon: { code: 47, keysym: 0x003b, shiftedKeysym: 0x003a }, // ';', ':'
  Quote: { code: 48, keysym: 0x0027, shiftedKeysym: 0x0022 }, // '\'', '"'
  Backquote: { code: 49, keysym: 0x0060, shiftedKeysym: 0x007e }, // '`', '~'
  ShiftLeft: { code: 50, keysym: KEYSYMS.Shift_L },
  Backslash: { code: 51, keysym: 0x005c, shiftedKeysym: 0x007c }, // '\\', '|'
  KeyZ: { code: 52, keysym: 0x007a, shiftedKeysym: 0x005a }, // 'z', 'Z'
  KeyX: { code: 53, keysym: 0x0078, shiftedKeysym: 0x0058 }, // 'x', 'X'
  KeyC: { code: 54, keysym: 0x0063, shiftedKeysym: 0x0043 }, // 'c', 'C'
  KeyV: { code: 55, keysym: 0x0076, shiftedKeysym: 0x0056 }, // 'v', 'V'
  KeyB: { code: 56, keysym: 0x0062, shiftedKeysym: 0x0042 }, // 'b', 'B'
  KeyN: { code: 57, keysym: 0x006e, shiftedKeysym: 0x004e }, // 'n', 'N'
  KeyM: { code: 58, keysym: 0x006d, shiftedKeysym: 0x004d }, // 'm', 'M'
  Comma: { code: 59, keysym: 0x002c, shiftedKeysym: 0x003c }, // ',', '<'
  Period: { code: 60, keysym: 0x002e, shiftedKeysym: 0x003e }, // '.', '>'
  Slash: { code: 61, keysym: 0x002f, shiftedKeysym: 0x003f }, // '/', '?'
  ShiftRight: { code: 62, keysym: KEYSYMS.Shift_R },
  NumpadMultiply: { code: 63, keysym: KEYSYMS.KP_Multiply, isKeypad: true },
  AltLeft: { code: 64, keysym: KEYSYMS.Alt_L },
  Space: { code: 65, keysym: KEYSYMS.space },
  CapsLock: { code: 66, keysym: KEYSYMS.Caps_Lock },
  F1: { code: 67, keysym: KEYSYMS.F1 },
  F2: { code: 68, keysym: KEYSYMS.F2 },
  F3: { code: 69, keysym: KEYSYMS.F3 },
  F4: { code: 70, keysym: KEYSYMS.F4 },
  F5: { code: 71, keysym: KEYSYMS.F5 },
  F6: { code: 72, keysym: KEYSYMS.F6 },
  F7: { code: 73, keysym: KEYSYMS.F7 },
  F8: { code: 74, keysym: KEYSYMS.F8 },
  F9: { code: 75, keysym: KEYSYMS.F9 },
  F10: { code: 76, keysym: KEYSYMS.F10 },
  NumLock: { code: 77, keysym: KEYSYMS.Num_Lock },
  ScrollLock: { code: 78, keysym: KEYSYMS.Scroll_Lock },
  Numpad7: { code: 79, keysym: KEYSYMS.KP_Home, shiftedKeysym: KEYSYMS.KP_7, isKeypad: true },
  Numpad8: { code: 80, keysym: KEYSYMS.KP_Up, shiftedKeysym: KEYSYMS.KP_8, isKeypad: true },
  Numpad9: { code: 81, keysym: KEYSYMS.KP_Prior, shiftedKeysym: KEYSYMS.KP_9, isKeypad: true },
  NumpadSubtract: { code: 82, keysym: KEYSYMS.KP_Subtract, isKeypad: true },
  Numpad4: { code: 83, keysym: KEYSYMS.KP_Left, shiftedKeysym: KEYSYMS.KP_4, isKeypad: true },
  Numpad5: { code: 84, keysym: KEYSYMS.KP_Begin, shiftedKeysym: KEYSYMS.KP_5, isKeypad: true },
  Numpad6: { code: 85, keysym: KEYSYMS.KP_Right, shiftedKeysym: KEYSYMS.KP_6, isKeypad: true },
  NumpadAdd: { code: 86, keysym: KEYSYMS.KP_Add, isKeypad: true },
  Numpad1: { code: 87, keysym: KEYSYMS.KP_End, shiftedKeysym: KEYSYMS.KP_1, isKeypad: true },
  Numpad2: { code: 88, keysym: KEYSYMS.KP_Down, shiftedKeysym: KEYSYMS.KP_2, isKeypad: true },
  Numpad3: { code: 89, keysym: KEYSYMS.KP_Next, shiftedKeysym: KEYSYMS.KP_3, isKeypad: true },
  Numpad0: { code: 90, keysym: KEYSYMS.KP_Insert, shiftedKeysym: KEYSYMS.KP_0, isKeypad: true },
  NumpadDecimal: { code: 91, keysym: KEYSYMS.KP_Delete, shiftedKeysym: KEYSYMS.KP_Decimal, isKeypad: true },
  IntlBackslash: { code: 94, keysym: 0x003c, shiftedKeysym: 0x003e }, // '<', '>'
  F11: { code: 95, keysym: KEYSYMS.F11 },
  F12: { code: 96, keysym: KEYSYMS.F12 },
  NumpadEnter: { code: 104, keysym: KEYSYMS.KP_Enter, isKeypad: true },
  ControlRight: { code: 105, keysym: KEYSYMS.Control_R },
  NumpadDivide: { code: 106, keysym: KEYSYMS.KP_Divide, isKeypad: true },
  PrintScreen: { code: 107, keysym: KEYSYMS.Print },
  AltRight: { code: 108, keysym: KEYSYMS.Alt_R },
  Home: { code: 110, keysym: KEYSYMS.Home },
  Up: { code: 111, keysym: KEYSYMS.Up },
  ArrowUp: { code: 111, keysym: KEYSYMS.Up },
  PageUp: { code: 112, keysym: KEYSYMS.Page_Up },
  Left: { code: 113, keysym: KEYSYMS.Left },
  ArrowLeft: { code: 113, keysym: KEYSYMS.Left },
  Right: { code: 114, keysym: KEYSYMS.Right },
  ArrowRight: { code: 114, keysym: KEYSYMS.Right },
  End: { code: 115, keysym: KEYSYMS.End },
  Down: { code: 116, keysym: KEYSYMS.Down },
  ArrowDown: { code: 116, keysym: KEYSYMS.Down },
  PageDown: { code: 117, keysym: KEYSYMS.Page_Down },
  Insert: { code: 118, keysym: KEYSYMS.Insert },
  Delete: { code: 119, keysym: KEYSYMS.Delete },
  Pause: { code: 127, keysym: KEYSYMS.Pause },
  MetaLeft: { code: 133, keysym: KEYSYMS.Super_L },
  MetaRight: { code: 134, keysym: KEYSYMS.Super_R },
  ContextMenu: { code: 135, keysym: KEYSYMS.Menu },
};

// Single source of truth for X11 modifier map (GetModifierMapping, XkbGetMap, modifier state)
export const MODIFIER_MAP_ROWS: ReadonlyArray<readonly [number, number]> = [
  [50, 62],   // Shift: Shift_L, Shift_R
  [66, 0],    // Lock: Caps_Lock
  [37, 105],  // Control: Control_L, Control_R
  [64, 108],  // Mod1: Alt_L, Alt_R
  [77, 0],    // Mod2: Num_Lock
  [0, 0],     // Mod3
  [133, 134], // Mod4: Super_L, Super_R
  [0, 0],     // Mod5
];

export const MODIFIER_KEYCODES: ReadonlyMap<number, number> = (() => {
  const m = new Map<number, number>();
  MODIFIER_MAP_ROWS.forEach((row, modIdx) => {
    const bit = 1 << modIdx;
    for (const kc of row) {
      if (kc !== 0) m.set(kc, bit);
    }
  });
  return m;
})();

// Build quick lookup table by keycode (8..255)
export const KEYCODE_MAP = new Map<number, KeyDef>();
const CHAR_TO_KEYDEF = new Map<string, { code: number; shifted: boolean }>();

export interface KeyboardLayoutOption {
  id: string;
  label: string;
  shortLabel: string;
}

export const KEYBOARD_LAYOUTS: ReadonlyArray<KeyboardLayoutOption> = [
  { id: 'auto', label: 'Auto (Host OS)', shortLabel: 'AUTO' },
  { id: 'us', label: 'English (US)', shortLabel: 'US' },
  { id: 'gb', label: 'English (UK)', shortLabel: 'UK' },
  { id: 'de', label: 'German (QWERTZ)', shortLabel: 'DE' },
  { id: 'fr', label: 'French (AZERTY)', shortLabel: 'FR' },
  { id: 'es', label: 'Spanish (QWERTY)', shortLabel: 'ES' },
  { id: 'il', label: 'Hebrew (SI-1452)', shortLabel: 'HE' },
  { id: 'ru', label: 'Russian (ЙЦУКЕН)', shortLabel: 'RU' },
];

// Physical DOM code -> [unshiftedChar, shiftedChar] overrides over US base
const LAYOUT_OVERRIDES: Record<string, Record<string, [string, string]>> = {
  gb: {
    Digit2: ['2', '"'], Digit3: ['3', '£'], Quote: ["'", '@'],
    Backslash: ['#', '~'], Backquote: ['`', '¬'], IntlBackslash: ['\\', '|'],
  },
  de: {
    Backquote: ['^', '°'], Digit2: ['2', '"'], Digit3: ['3', '§'], Digit6: ['6', '&'],
    Digit7: ['7', '/'], Digit8: ['8', '('], Digit9: ['9', ')'], Digit0: ['0', '='],
    Minus: ['ß', '?'], Equal: ['´', '`'], KeyY: ['z', 'Z'], KeyZ: ['y', 'Y'],
    BracketLeft: ['ü', 'Ü'], BracketRight: ['+', '*'], Semicolon: ['ö', 'Ö'],
    Quote: ['ä', 'Ä'], Backslash: ['#', "'"], Comma: [',', ';'], Period: ['.', ':'],
    Slash: ['-', '_'],
  },
  fr: {
    Backquote: ['²', '²'], Digit1: ['&', '1'], Digit2: ['é', '2'], Digit3: ['"', '3'],
    Digit4: ["'", '4'], Digit5: ['(', '5'], Digit6: ['-', '6'], Digit7: ['è', '7'],
    Digit8: ['_', '8'], Digit9: ['ç', '9'], Digit0: ['à', '0'], Minus: [')', '°'],
    KeyQ: ['a', 'A'], KeyW: ['z', 'Z'], KeyA: ['q', 'Q'], KeyZ: ['w', 'W'],
    Semicolon: ['m', 'M'], Quote: ['ù', '%'], Backslash: ['*', 'µ'],
    BracketLeft: ['^', '¨'], BracketRight: ['$', '£'],
    KeyM: [',', '?'], Comma: [';', '.'], Period: [':', '/'], Slash: ['!', '§'],
  },
  es: {
    Backquote: ['º', 'ª'], Digit2: ['2', '"'], Digit3: ['3', '·'], Digit6: ['6', '&'],
    Digit7: ['7', '/'], Digit8: ['8', '('], Digit9: ['9', ')'], Digit0: ['0', '='],
    Minus: ["'", '?'], Equal: ['¡', '¿'], BracketLeft: ['`', '^'], BracketRight: ['+', '*'],
    Semicolon: ['ñ', 'Ñ'], Quote: ['´', '¨'], Backslash: ['ç', 'Ç'],
    Comma: [',', ';'], Period: ['.', ':'], Slash: ['-', '_'],
  },
  il: {
    KeyQ: ['/', 'Q'], KeyW: ["'", 'W'], KeyE: ['ק', 'E'], KeyR: ['ר', 'R'], KeyT: ['א', 'T'],
    KeyY: ['ט', 'Y'], KeyU: ['ו', 'U'], KeyI: ['ן', 'I'], KeyO: ['ם', 'O'], KeyP: ['פ', 'P'],
    KeyA: ['ש', 'A'], KeyS: ['ד', 'S'], KeyD: ['ג', 'D'], KeyF: ['כ', 'F'], KeyG: ['ע', 'G'],
    KeyH: ['י', 'H'], KeyJ: ['ח', 'J'], KeyK: ['ל', 'K'], KeyL: ['ך', 'L'], Semicolon: ['ף', ':'],
    Quote: [',', '"'], KeyZ: ['ז', 'Z'], KeyX: ['ס', 'X'], KeyC: ['ב', 'C'], KeyV: ['ה', 'V'],
    KeyB: ['נ', 'B'], KeyN: ['מ', 'N'], KeyM: ['צ', 'M'], Comma: ['ת', '>'], Period: ['ץ', '<'],
    Slash: ['.', '?'],
  },
  ru: {
    Backquote: ['ё', 'Ё'], Digit2: ['2', '"'], Digit3: ['3', '№'], Digit4: ['4', ';'],
    Digit6: ['6', ':'], Digit7: ['7', '?'],
    KeyQ: ['й', 'Й'], KeyW: ['ц', 'Ц'], KeyE: ['у', 'У'], KeyR: ['к', 'К'], KeyT: ['е', 'Е'],
    KeyY: ['н', 'Н'], KeyU: ['г', 'Г'], KeyI: ['ш', 'Ш'], KeyO: ['щ', 'Щ'], KeyP: ['з', 'З'],
    BracketLeft: ['х', 'Х'], BracketRight: ['ъ', 'Ъ'],
    KeyA: ['ф', 'Ф'], KeyS: ['ы', 'Ы'], KeyD: ['в', 'В'], KeyF: ['а', 'А'], KeyG: ['п', 'П'],
    KeyH: ['р', 'Р'], KeyJ: ['о', 'О'], KeyK: ['л', 'Л'], KeyL: ['д', 'Д'], Semicolon: ['ж', 'Ж'],
    Quote: ['э', 'Э'],
    KeyZ: ['я', 'Я'], KeyX: ['ч', 'Ч'], KeyC: ['с', 'С'], KeyV: ['м', 'М'], KeyB: ['и', 'И'],
    KeyN: ['т', 'Т'], KeyM: ['ь', 'Ь'], Comma: ['б', 'Б'], Period: ['ю', 'Ю'], Slash: ['.', ','],
  },
};

// Dynamic keycode slots (200..250) for non-ASCII Unicode characters on international layouts / IME
const DYNAMIC_KEYCODE_MIN = 200;
const DYNAMIC_KEYCODE_MAX = 250;
let nextDynamicKeycode = DYNAMIC_KEYCODE_MIN;
const dynamicKeysymToCode = new Map<number, number>();
let activeKeyboardLayout = 'auto';

export function unicodeToKeysym(cp: number): number {
  if (cp >= 0x20 && cp <= 0x7e) return cp;
  if (cp >= 0xa0 && cp <= 0xff) return cp;
  return 0x01000000 | cp;
}

function rebuildKeycodeMap(layoutId: string) {
  KEYCODE_MAP.clear();
  CHAR_TO_KEYDEF.clear();
  dynamicKeysymToCode.clear();
  nextDynamicKeycode = DYNAMIC_KEYCODE_MIN;

  const overrides = LAYOUT_OVERRIDES[layoutId];
  for (const [domCode, baseDef] of Object.entries(KEY_DEFINITIONS)) {
    let def: KeyDef = baseDef;
    if (overrides && overrides[domCode]) {
      const [unshifted, shifted] = overrides[domCode];
      def = {
        code: baseDef.code,
        keysym: unicodeToKeysym(unshifted.codePointAt(0)!),
        shiftedKeysym: unicodeToKeysym(shifted.codePointAt(0)!),
      };
    }
    KEYCODE_MAP.set(def.code, def);
    if (def.isKeypad) continue;
    const ch0 = def.keysym >= 0x20 && def.keysym <= 0xff
      ? String.fromCharCode(def.keysym)
      : (def.keysym >= 0x01000000 ? String.fromCodePoint(def.keysym & 0x00ffffff) : '');
    if (ch0 && !CHAR_TO_KEYDEF.has(ch0)) {
      CHAR_TO_KEYDEF.set(ch0, { code: def.code, shifted: false });
    }
    if (def.shiftedKeysym) {
      const ch1 = def.shiftedKeysym >= 0x20 && def.shiftedKeysym <= 0xff
        ? String.fromCharCode(def.shiftedKeysym)
        : (def.shiftedKeysym >= 0x01000000 ? String.fromCodePoint(def.shiftedKeysym & 0x00ffffff) : '');
      if (ch1 && !CHAR_TO_KEYDEF.has(ch1)) {
        CHAR_TO_KEYDEF.set(ch1, { code: def.code, shifted: true });
      }
    }
  }
}

rebuildKeycodeMap('auto');

export function getKeyboardLayout(): string {
  return activeKeyboardLayout;
}

export function setKeyboardLayout(layoutId: string): boolean {
  const valid = KEYBOARD_LAYOUTS.some((l) => l.id === layoutId);
  const next = valid ? layoutId : 'auto';
  if (next === activeKeyboardLayout) return false;
  activeKeyboardLayout = next;
  rebuildKeycodeMap(next);
  return true;
}

function bindDynamicKeysym(keysym: number): { code: number; mappingChanged: boolean } {
  const existing = dynamicKeysymToCode.get(keysym);
  if (existing !== undefined) {
    return { code: existing, mappingChanged: false };
  }
  const code = nextDynamicKeycode;
  nextDynamicKeycode = nextDynamicKeycode >= DYNAMIC_KEYCODE_MAX ? DYNAMIC_KEYCODE_MIN : nextDynamicKeycode + 1;
  const prev = KEYCODE_MAP.get(code);
  if (prev) dynamicKeysymToCode.delete(prev.keysym);
  KEYCODE_MAP.set(code, { code, keysym });
  dynamicKeysymToCode.set(keysym, code);
  return { code, mappingChanged: true };
}

export interface ResolvedDomKey {
  code: number;
  shiftOverride?: boolean;
  mappingChanged?: boolean;
}

export function resolveUnicodeChar(ch: string): ResolvedDomKey {
  if (ch === '\n' || ch === '\r') return { code: 36 }; // Return
  if (ch === '\t') return { code: 23 }; // Tab
  const match = CHAR_TO_KEYDEF.get(ch);
  if (match) {
    return { code: match.code, shiftOverride: match.shifted };
  }
  const cp = ch.codePointAt(0);
  if (cp === undefined || cp < 0x20) return { code: 0 };
  const bound = bindDynamicKeysym(unicodeToKeysym(cp));
  return { code: bound.code, shiftOverride: false, mappingChanged: bound.mappingChanged };
}

export function resolveDomKeyEvent(e: KeyboardEvent): ResolvedDomKey {
  // Keep physical numpad keys bound to KP_* keycodes
  if (e.code && e.code.startsWith('Numpad') && KEY_DEFINITIONS[e.code]) {
    return { code: KEY_DEFINITIONS[e.code].code };
  }

  // Explicit layout preset: use physical DOM keycode directly so the chosen X11 layout drives characters
  if (activeKeyboardLayout !== 'auto' && e.code && KEY_DEFINITIONS[e.code]) {
    return { code: KEY_DEFINITIONS[e.code].code };
  }

  // Auto mode: match typed characters by e.key first so host OS layouts (QWERTZ, AZERTY, Dvorak, etc.) work automatically
  if (e.key && e.key.length === 1) {
    const hasShortcutMod = Boolean(e.ctrlKey || e.altKey || e.metaKey);
    if (!hasShortcutMod) {
      const match = CHAR_TO_KEYDEF.get(e.key);
      if (match) {
        return { code: match.code, shiftOverride: match.shifted };
      }
      const cp = e.key.codePointAt(0)!;
      if (cp >= 0x80) {
        const bound = bindDynamicKeysym(unicodeToKeysym(cp));
        return { code: bound.code, shiftOverride: false, mappingChanged: bound.mappingChanged };
      }
    } else {
      const upper = e.key.toUpperCase();
      if (upper.length === 1 && upper >= 'A' && upper <= 'Z') {
        const letterDef = KEY_DEFINITIONS[`Key${upper}`];
        if (letterDef) return { code: letterDef.code };
      }
    }
  }

  if (e.code && KEY_DEFINITIONS[e.code]) {
    return { code: KEY_DEFINITIONS[e.code].code };
  }
  if (e.key && KEY_DEFINITIONS[e.key]) {
    return { code: KEY_DEFINITIONS[e.key].code };
  }

  if (e.code === 'ArrowUp' || e.key === 'ArrowUp' || e.key === 'Up') return { code: 111 };
  if (e.code === 'ArrowDown' || e.key === 'ArrowDown' || e.key === 'Down') return { code: 116 };
  if (e.code === 'ArrowLeft' || e.key === 'ArrowLeft' || e.key === 'Left') return { code: 113 };
  if (e.code === 'ArrowRight' || e.key === 'ArrowRight' || e.key === 'Right') return { code: 114 };

  return { code: 0 };
}

export function domEventToKeycode(e: KeyboardEvent): number {
  return resolveDomKeyEvent(e).code;
}
