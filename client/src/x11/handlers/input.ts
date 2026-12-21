import { EVENT_MASKS, serializeFocusEvent } from '../protocol';
import { KEYCODE_MAP, MODIFIER_MAP_ROWS } from '../keysyms';
import { BinaryWriter } from '../buffer';
import type { InputRequest } from '../requests';
import type { X11Window } from '../types';
import type { IX11ServerContext, TypedHandlerMap } from './types';

function findMappedChildAt(server: IX11ServerContext, win: X11Window, rootX: number, rootY: number): number {
  for (let i = win.children.length - 1; i >= 0; i--) {
    const child = server.windows.get(win.children[i]);
    if (!child || !child.mapped) continue;
    const co = server.getWindowRootOrigin(child);
    const bw = child.borderWidth || 0;
    if (rootX >= co.x && rootX < co.x + child.width + bw * 2 && rootY >= co.y && rootY < co.y + child.height + bw * 2) {
      return child.id;
    }
  }
  return 0;
}

function emitFocusChange(server: IX11ServerContext, win: X11Window, isIn: boolean) {
  if (server.sendFocusEvent) {
    server.sendFocusEvent(win, isIn);
  } else if (win.eventMask & EVENT_MASKS.FocusChange) {
    const c = server.clients.get(win.clientId);
    if (c) server.sendToClient(c.id, serializeFocusEvent(isIn, c.sequenceNumber, win.id));
  }
}

export const inputHandlerMap: TypedHandlerMap<InputRequest> = {
  SendEvent(server, req, { client, isLE }) {
    let destId = req.destId;
    if (destId === 0 /* PointerWindow */) {
      destId = server.rootWindowId;
    } else if (destId === 1 /* InputFocus */) {
      destId = server.inputFocusWindowId || server.activeWindowId || server.rootWindowId;
    }

    if (destId === server.clipboardWindowId) {
      const eventCode = req.eventData[0] & 0x7f;
      if (eventCode === 31 /* SelectionNotify */) {
        const dv = new DataView(req.eventData.buffer, req.eventData.byteOffset, req.eventData.byteLength);
        const propAtom = dv.getUint32(20, isLE);
        if (propAtom !== 0) {
          const prop = server.windows.get(server.clipboardWindowId)?.properties.get(propAtom);
          if (prop && prop.data && prop.data.length > 0) {
            server.onAppCopiedText(new TextDecoder('utf-8').decode(prop.data));
          }
        }
      }
      return;
    }

    const targetWin = server.windows.get(destId);
    const syntheticEvent = new Uint8Array(req.eventData);
    syntheticEvent[0] |= 0x80;
    const targetClient = server.clients.get(targetWin?.clientId || client.id);
    if (targetClient) {
      const view = new DataView(syntheticEvent.buffer, syntheticEvent.byteOffset, syntheticEvent.byteLength);
      view.setUint16(2, targetClient.sequenceNumber, isLE);
      server.sendToClient(targetClient.id, syntheticEvent);
    }
  },

  GrabPointer(server, req, { client, seq, isLE }) {
    server.pointerGrab = {
      clientId: client.id,
      grabWindowId: req.grabWindowId,
      ownerEvents: req.ownerEvents,
      eventMask: req.eventMask,
      pointerMode: req.pointerMode,
      keyboardMode: req.keyboardMode,
      time: req.time === 0 ? (performance.now() >>> 0) : req.time,
    };
    server.addLog(`GrabPointer client=#${client.id} win=0x${req.grabWindowId.toString(16)} mask=0x${req.eventMask.toString(16)} owner=${req.ownerEvents}`, 'x11');

    const w = new BinaryWriter(32, isLE);
    w.writeCard8(1);
    w.writeCard8(0);
    w.writeCard16(seq);
    w.writeCard32(0);
    for (let i = 0; i < 24; i++) w.writeCard8(0);
    server.sendToClient(client.id, w.toUint8Array());
  },

  UngrabPointer(server, _req, { client }) {
    if (server.pointerGrab && server.pointerGrab.clientId === client.id) {
      server.pointerGrab = null;
      server.addLog(`UngrabPointer client=#${client.id}`, 'x11');
    }
  },

  GrabKeyboard(server, req, { client, seq, isLE }) {
    server.keyboardGrab = {
      clientId: client.id,
      grabWindowId: req.grabWindowId,
      ownerEvents: req.ownerEvents,
      pointerMode: req.pointerMode,
      keyboardMode: req.keyboardMode,
      time: req.time === 0 ? (performance.now() >>> 0) : req.time,
    };
    server.addLog(`GrabKeyboard client=#${client.id} win=0x${req.grabWindowId.toString(16)} owner=${req.ownerEvents}`, 'x11');

    const w = new BinaryWriter(32, isLE);
    w.writeCard8(1);
    w.writeCard8(0);
    w.writeCard16(seq);
    w.writeCard32(0);
    for (let i = 0; i < 24; i++) w.writeCard8(0);
    server.sendToClient(client.id, w.toUint8Array());
  },

  UngrabKeyboard(server, _req, { client }) {
    if (server.keyboardGrab && server.keyboardGrab.clientId === client.id) {
      server.keyboardGrab = null;
      server.addLog(`UngrabKeyboard client=#${client.id}`, 'x11');
    }
  },

  GrabButton() {},
  UngrabButton() {},
  GrabKey() {},
  UngrabKey() {},
  ChangeActivePointerGrab() {},
  AllowEvents() {},
  GrabServer() {},
  UngrabServer() {},

  WarpPointer(server, req) {
    if (req.dstWin === 0 || req.dstWin === server.rootWindowId) {
      server.rootPointerX = req.dstX;
      server.rootPointerY = req.dstY;
      return;
    }
    const win = server.windows.get(req.dstWin);
    if (win) {
      const origin = server.getWindowRootOrigin(win);
      server.rootPointerX = origin.x + req.dstX;
      server.rootPointerY = origin.y + req.dstY;
    }
  },

  QueryPointer(server, req, { client, seq, isLE }) {
    const win = server.windows.get(req.wid);
    const rx = Math.round(server.rootPointerX);
    const ry = Math.round(server.rootPointerY);
    let wx = rx;
    let wy = ry;
    let childId = 0;
    if (win) {
      const origin = server.getWindowRootOrigin(win);
      wx = rx - origin.x;
      wy = ry - origin.y;
      childId = findMappedChildAt(server, win, rx, ry);
    }

    const w = new BinaryWriter(32, isLE);
    w.writeCard8(1);
    w.writeCard8(1);
    w.writeCard16(seq);
    w.writeCard32(0);
    w.writeCard32(server.rootWindowId);
    w.writeCard32(childId);
    w.writeInt16(rx);
    w.writeInt16(ry);
    w.writeInt16(wx);
    w.writeInt16(wy);
    w.writeCard16(server.pointerButtons);
    for (let i = 0; i < 6; i++) w.writeCard8(0);
    server.sendToClient(client.id, w.toUint8Array());
  },

  GetMotionEvents(server, _req, { client, seq, isLE }) {
    const w = new BinaryWriter(32, isLE);
    w.writeCard8(1);
    w.writeCard8(0);
    w.writeCard16(seq);
    w.writeCard32(0);
    w.writeCard32(0);
    for (let i = 0; i < 20; i++) w.writeCard8(0);
    server.sendToClient(client.id, w.toUint8Array());
  },

  TranslateCoordinates(server, req, { client, seq, isLE }) {
    const srcWin = server.windows.get(req.srcWinId);
    const dstWin = server.windows.get(req.dstWinId);
    let rootX = req.srcX;
    let rootY = req.srcY;
    if (srcWin) {
      const srcOrigin = server.getWindowRootOrigin(srcWin);
      rootX = srcOrigin.x + req.srcX;
      rootY = srcOrigin.y + req.srcY;
    }
    let relX = rootX;
    let relY = rootY;
    let childId = 0;
    if (dstWin) {
      const dstOrigin = server.getWindowRootOrigin(dstWin);
      relX = rootX - dstOrigin.x;
      relY = rootY - dstOrigin.y;
      childId = findMappedChildAt(server, dstWin, rootX, rootY);
    }

    const w = new BinaryWriter(32, isLE);
    w.writeCard8(1);
    w.writeCard8(1);
    w.writeCard16(seq);
    w.writeCard32(0);
    w.writeCard32(childId);
    w.writeInt16(relX);
    w.writeInt16(relY);
    for (let i = 0; i < 16; i++) w.writeCard8(0);
    server.sendToClient(client.id, w.toUint8Array());
  },

  GetInputFocus(server, _req, { client, seq, isLE }) {
    const w = new BinaryWriter(32, isLE);
    w.writeCard8(1);
    w.writeCard8(1);
    w.writeCard16(seq);
    w.writeCard32(0);
    w.writeCard32(server.inputFocusWindowId || server.activeWindowId || server.rootWindowId);
    for (let i = 0; i < 20; i++) w.writeCard8(0);
    server.sendToClient(client.id, w.toUint8Array());
  },

  SetInputFocus(server, req) {
    if (req.wid === 0) {
      if (server.inputFocusWindowId) {
        const old = server.windows.get(server.inputFocusWindowId);
        if (old) emitFocusChange(server, old, false);
        server.inputFocusWindowId = null;
      }
      return;
    }
    if (req.wid === 1) {
      if (server.activeWindowId) server.focusWindow(server.activeWindowId);
      return;
    }
    const oldFocus = server.inputFocusWindowId ? server.windows.get(server.inputFocusWindowId) : null;
    server.inputFocusWindowId = req.wid;
    const newFocus = server.windows.get(req.wid);
    if (newFocus) {
      server.activeWindowId = server.getTopLevelWindow(newFocus).id;
    }
    if (oldFocus && oldFocus.id !== req.wid) emitFocusChange(server, oldFocus, false);
    if (newFocus) emitFocusChange(server, newFocus, true);
  },

  QueryKeymap(server, _req, { client, seq, isLE }) {
    const keyVec = new Uint8Array(32);
    if (server.pressedKeycodes) {
      for (const kc of server.pressedKeycodes) {
        if (kc >= 0 && kc < 256) keyVec[kc >> 3] |= 1 << (kc & 7);
      }
    }
    const w = new BinaryWriter(40, isLE);
    w.writeCard8(1);
    w.writeCard8(0);
    w.writeCard16(seq);
    w.writeCard32(2);
    w.writeBytes(keyVec);
    server.sendToClient(client.id, w.toUint8Array());
  },

  ChangeKeyboardMapping() {},

  GetKeyboardMapping(server, req, { client, seq, isLE }) {
    const keysymsPerKeycode = 2;
    const w = new BinaryWriter(32 + req.count * keysymsPerKeycode * 4, isLE);
    w.writeCard8(1);
    w.writeCard8(keysymsPerKeycode);
    w.writeCard16(seq);
    w.writeCard32(req.count * keysymsPerKeycode);
    for (let i = 0; i < 24; i++) w.writeCard8(0);

    for (let k = req.firstKeycode; k < req.firstKeycode + req.count; k++) {
      const def = KEYCODE_MAP.get(k);
      w.writeCard32(def ? def.keysym : 0);
      w.writeCard32(def ? (def.shiftedKeysym || def.keysym) : 0);
    }
    server.sendToClient(client.id, w.toUint8Array());
  },

  GetModifierMapping(server, _req, { client, seq, isLE }) {
    const keycodesPerMod = 2;
    const w = new BinaryWriter(32 + 8 * keycodesPerMod, isLE);
    w.writeCard8(1);
    w.writeCard8(keycodesPerMod);
    w.writeCard16(seq);
    w.writeCard32((8 * keycodesPerMod) / 4);
    for (let i = 0; i < 24; i++) w.writeCard8(0);
    for (const [kc0, kc1] of MODIFIER_MAP_ROWS) {
      w.writeCard8(kc0);
      w.writeCard8(kc1);
    }
    server.sendToClient(client.id, w.toUint8Array());
  },

  ChangeKeyboardControl() {},
  Bell(server) {
    server.onBell?.(0);
  },
  ChangePointerControl() {},

  GetKeyboardControl(server, _req, { client, seq, isLE }) {
    const w = new BinaryWriter(56, isLE);
    w.writeCard8(1);
    w.writeCard8(1);
    w.writeCard16(seq);
    w.writeCard32(5);
    w.writeCard32(0);
    w.writeCard8(0);
    w.writeCard8(50);
    w.writeCard16(400);
    w.writeCard16(100);
    w.writeCard16(0);
    for (let i = 0; i < 32; i++) w.writeCard8(0xff);
    server.sendToClient(client.id, w.toUint8Array());
  },

  GetPointerControl(server, _req, { client, seq, isLE }) {
    const w = new BinaryWriter(32, isLE);
    w.writeCard8(1);
    w.writeCard8(0);
    w.writeCard16(seq);
    w.writeCard32(0);
    w.writeCard16(2);
    w.writeCard16(1);
    w.writeCard16(4);
    for (let i = 0; i < 18; i++) w.writeCard8(0);
    server.sendToClient(client.id, w.toUint8Array());
  },

  SetPointerMapping(server, _req, { client, seq, isLE }) {
    const w = new BinaryWriter(32, isLE);
    w.writeCard8(1);
    w.writeCard8(0);
    w.writeCard16(seq);
    w.writeCard32(0);
    for (let i = 0; i < 24; i++) w.writeCard8(0);
    server.sendToClient(client.id, w.toUint8Array());
  },

  GetPointerMapping(server, _req, { client, seq, isLE }) {
    const w = new BinaryWriter(36, isLE);
    w.writeCard8(1);
    w.writeCard8(3);
    w.writeCard16(seq);
    w.writeCard32(1);
    for (let i = 0; i < 24; i++) w.writeCard8(0);
    w.writeCard8(1);
    w.writeCard8(2);
    w.writeCard8(3);
    w.writeCard8(0);
    server.sendToClient(client.id, w.toUint8Array());
  },

  SetModifierMapping(server, _req, { client, seq, isLE }) {
    const w = new BinaryWriter(32, isLE);
    w.writeCard8(1);
    w.writeCard8(0);
    w.writeCard16(seq);
    w.writeCard32(0);
    for (let i = 0; i < 24; i++) w.writeCard8(0);
    server.sendToClient(client.id, w.toUint8Array());
  },
};
