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
  F11: { code: 95, keysym: KEYSYMS.F11 },
  F12: { code: 96, keysym: KEYSYMS.F12 },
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
  ControlRight: { code: 105, keysym: KEYSYMS.Control_R },
  AltRight: { code: 108, keysym: KEYSYMS.Alt_R },
  NumpadEnter: { code: 104, keysym: KEYSYMS.Return },
};

// Build quick lookup table by keycode (8..255)
export const KEYCODE_MAP = new Map<number, KeyDef>();
for (const def of Object.values(KEY_DEFINITIONS)) {
  KEYCODE_MAP.set(def.code, def);
}

export function domEventToKeycode(e: KeyboardEvent): number {
  if (e.code && KEY_DEFINITIONS[e.code]) {
    return KEY_DEFINITIONS[e.code].code;
  }
  if (e.key && KEY_DEFINITIONS[e.key]) {
    return KEY_DEFINITIONS[e.key].code;
  }
  // Fallbacks for Arrow keys
  if (e.code === 'ArrowUp' || e.key === 'ArrowUp' || e.key === 'Up') return 111;
  if (e.code === 'ArrowDown' || e.key === 'ArrowDown' || e.key === 'Down') return 116;
  if (e.code === 'ArrowLeft' || e.key === 'ArrowLeft' || e.key === 'Left') return 113;
  if (e.code === 'ArrowRight' || e.key === 'ArrowRight' || e.key === 'Right') return 114;

  // Fallback for character keys
  if (e.key && e.key.length === 1) {
    const char = e.key.toUpperCase();
    const keyName = `Key${char}`;
    if (KEY_DEFINITIONS[keyName]) {
      return KEY_DEFINITIONS[keyName].code;
    }
  }
  return 0;
}
