// Minimal XKB v1 keymap generator for Wayland wl_keyboard.keymap using the active X11 layout.

import { KEYCODE_MAP, getKeyboardLayout } from '../x11/keysyms';

const SPECIAL_KEYSYM_NAMES: Record<number, string> = {
  0x0020: 'space',
  0xff08: 'BackSpace',
  0xff09: 'Tab',
  0xff0d: 'Return',
  0xff13: 'Pause',
  0xff14: 'Scroll_Lock',
  0xff1b: 'Escape',
  0xffff: 'Delete',
  0xff50: 'Home',
  0xff51: 'Left',
  0xff52: 'Up',
  0xff53: 'Right',
  0xff54: 'Down',
  0xff55: 'Page_Up',
  0xff56: 'Page_Down',
  0xff57: 'End',
  0xff61: 'Print',
  0xff63: 'Insert',
  0xff67: 'Menu',
  0xff7f: 'Num_Lock',
  0xff8d: 'KP_Enter',
  0xffaa: 'KP_Multiply',
  0xffab: 'KP_Add',
  0xffad: 'KP_Subtract',
  0xffae: 'KP_Decimal',
  0xffaf: 'KP_Divide',
  0xffb0: 'KP_0',
  0xffb1: 'KP_1',
  0xffb2: 'KP_2',
  0xffb3: 'KP_3',
  0xffb4: 'KP_4',
  0xffb5: 'KP_5',
  0xffb6: 'KP_6',
  0xffb7: 'KP_7',
  0xffb8: 'KP_8',
  0xffb9: 'KP_9',
  0xffe1: 'Shift_L',
  0xffe2: 'Shift_R',
  0xffe3: 'Control_L',
  0xffe4: 'Control_R',
  0xffe5: 'Caps_Lock',
  0xffe9: 'Alt_L',
  0xffea: 'Alt_R',
  0xffeb: 'Super_L',
  0xffec: 'Super_R',
  0xffbe: 'F1',
  0xffbf: 'F2',
  0xffc0: 'F3',
  0xffc1: 'F4',
  0xffc2: 'F5',
  0xffc3: 'F6',
  0xffc4: 'F7',
  0xffc5: 'F8',
  0xffc6: 'F9',
  0xffc7: 'F10',
  0xffc8: 'F11',
  0xffc9: 'F12',
};

function keysymToXkbName(ks: number): string {
  if (!ks) return 'NoSymbol';
  if (SPECIAL_KEYSYM_NAMES[ks]) return SPECIAL_KEYSYM_NAMES[ks];
  // Printable ASCII letters & digits map directly; everything else uses Uxxxx/0xHEX form
  if ((ks >= 0x30 && ks <= 0x39) || (ks >= 0x41 && ks <= 0x5a) || (ks >= 0x61 && ks <= 0x7a)) {
    return String.fromCharCode(ks);
  }
  if (ks >= 0x20 && ks <= 0x7e) {
    return `U${ks.toString(16).toUpperCase().padStart(4, '0')}`;
  }
  if ((ks & 0x01000000) !== 0) {
    const cp = ks & 0x00ffffff;
    return `U${cp.toString(16).toUpperCase().padStart(4, '0')}`;
  }
  return `0x${ks.toString(16)}`;
}

// Build a compact, self-contained XKB v1 keymap compatible with libxkbcommon / GTK / Qt / Wine.
export function buildXkbKeymap(layoutName = getKeyboardLayout()): string {
  const codes = Array.from(KEYCODE_MAP.keys())
    .filter((c) => c >= 8 && c <= 255)
    .sort((a, b) => a - b);

  const keycodeLines = codes.map((c) => `    <K${c}> = ${c};`);
  const symbolLines: string[] = [];

  for (const c of codes) {
    const def = KEYCODE_MAP.get(c);
    if (!def) continue;
    const unshifted = def.keysym;
    const shifted = def.shiftedKeysym || unshifted;
    const s0 = keysymToXkbName(unshifted);
    const s1 = keysymToXkbName(shifted);
    if (s0 === 'NoSymbol' && s1 === 'NoSymbol') continue;
    if (s0 === s1) {
      symbolLines.push(`    key <K${c}> { [ ${s0} ] };`);
    } else {
      symbolLines.push(`    key <K${c}> { [ ${s0}, ${s1} ] };`);
    }
  }

  return [
    'xkb_keymap {',
    '  xkb_keycodes "evdev" {',
    '    minimum = 8;',
    '    maximum = 255;',
    ...keycodeLines,
    '  };',
    '  xkb_types "complete" {',
    '    virtual_modifiers Alt,Super;',
    '    type "ONE_LEVEL" { modifiers= none; level_name[Level1]= "Any"; };',
    '    type "TWO_LEVEL" { modifiers= Shift; map[Shift]= Level2; level_name[Level1]= "Base"; level_name[Level2]= "Shift"; };',
    '    type "ALPHABETIC" { modifiers= Shift+Lock; map[Shift]= Level2; map[Lock]= Level2; level_name[Level1]= "Base"; level_name[Level2]= "Caps"; };',
    '  };',
    '  xkb_compatibility "complete" {',
    '    interpret Any+AnyOf(all) { action= SetMods(modifiers=modMapMods,clearLocks); };',
    '    interpret Caps_Lock { action= LockMods(modifiers=Lock); };',
    '  };',
    `  xkb_symbols "xs_${layoutName.replace(/[^a-zA-Z0-9_]/g, '_')}" {`,
    ...symbolLines,
    '    modifier_map Shift { Shift_L, Shift_R };',
    '    modifier_map Lock { Caps_Lock };',
    '    modifier_map Control { Control_L, Control_R };',
    '    modifier_map Mod1 { Alt_L, Alt_R };',
    '    modifier_map Mod4 { Super_L, Super_R };',
    '  };',
    '};',
    '',
  ].join('\n');
}

export function domModsToXkbMask(e: { shiftKey: boolean; ctrlKey: boolean; altKey: boolean; metaKey: boolean }): number {
  let mask = 0;
  if (e.shiftKey) mask |= 1; // Shift
  if (e.ctrlKey) mask |= 4; // Control
  if (e.altKey) mask |= 8; // Mod1
  if (e.metaKey) mask |= 64; // Mod4
  return mask;
}
