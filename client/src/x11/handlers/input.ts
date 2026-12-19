import {
  OPCODES,
  EVENTS,
  EVENT_MASKS,
  serializeMotionNotify,
  serializeButtonEvent,
  serializeKeyEvent,
  serializeCrossingEvent,
  serializeFocusEvent,
} from '../protocol';
import { KEYCODE_MAP, MODIFIER_MAP_ROWS } from '../keysyms';
import { BinaryWriter } from '../buffer';
import { createHandler } from './types';

export const handleSendEvent = createHandler(
  OPCODES.SendEvent,
  'SendEvent',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const _propagate = dataByte !== 0;
        let destId = reader.readCard32();
        const _eventMask = reader.readCard32();
        const eventData = reader.readBytes(32);
        if (destId === 0 /* PointerWindow */) {
          destId = server.rootWindowId;
        } else if (destId === 1 /* InputFocus */) {
          destId = server.inputFocusWindowId || server.activeWindowId || server.rootWindowId;
        }
        if (destId === server.clipboardWindowId) {
          const eventCode = eventData[0] & 0x7f;
          if (eventCode === 31 /* SelectionNotify */) {
            const dv = new DataView(eventData.buffer, eventData.byteOffset, eventData.byteLength);
            const propAtom = dv.getUint32(20, isLE);
            if (propAtom !== 0) {
              const clipWin = server.windows.get(server.clipboardWindowId);
              const prop = clipWin?.properties.get(propAtom);
              if (prop && prop.data && prop.data.length > 0) {
                const text = new TextDecoder('utf-8').decode(prop.data);
                server.onAppCopiedText(text);
              }
            }
          }
          return;
        }

        const targetWin = server.windows.get(destId);
        const syntheticEvent = new Uint8Array(eventData);
        syntheticEvent[0] |= 0x80;

        const targetClientId = targetWin?.clientId || client.id;
        const targetClient = server.clients.get(targetClientId);
        if (targetClient) {
          const view = new DataView(syntheticEvent.buffer, syntheticEvent.byteOffset, syntheticEvent.byteLength);
          view.setUint16(2, targetClient.sequenceNumber, isLE);
          server.sendToClient(targetClient.id, syntheticEvent);
        }
  }
);

export const handleGrabPointer = createHandler(
  OPCODES.GrabPointer,
  'GrabPointer',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const ownerEvents = dataByte !== 0;
        const grabWindowId = reader.readCard32();
        const eventMask = reader.readCard16();
        const pointerMode = reader.readCard8();
        const keyboardMode = reader.readCard8();
        const _confineTo = reader.readCard32();
        const _cursor = reader.readCard32();
        const time = reader.readCard32();

        server.pointerGrab = {
          clientId: client.id,
          grabWindowId,
          ownerEvents,
          eventMask,
          pointerMode,
          keyboardMode,
          time: time === 0 ? (performance.now() >>> 0) : time,
        };
        server.addLog(`GrabPointer client=#${client.id} win=0x${grabWindowId.toString(16)} mask=0x${eventMask.toString(16)} owner=${ownerEvents}`, 'x11');

        const w = new BinaryWriter(32, isLE);
        w.writeCard8(1); // Reply
        w.writeCard8(0); // Success = 0
        w.writeCard16(seq);
        w.writeCard32(0);
        for (let i = 0; i < 24; i++) w.writeCard8(0);
        server.sendToClient(client.id, w.toUint8Array());
  }
);

export const handleUngrabPointer = createHandler(
  OPCODES.UngrabPointer,
  'UngrabPointer',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const _time = reader.readCard32();
        if (server.pointerGrab && server.pointerGrab.clientId === client.id) {
          server.pointerGrab = null;
          server.addLog(`UngrabPointer client=#${client.id}`, 'x11');
        }
  }
);

export const handleGrabKeyboard = createHandler(
  OPCODES.GrabKeyboard,
  'GrabKeyboard',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const ownerEvents = dataByte !== 0;
        const grabWindowId = reader.readCard32();
        const time = reader.readCard32();
        const pointerMode = reader.readCard8();
        const keyboardMode = reader.readCard8();

        server.keyboardGrab = {
          clientId: client.id,
          grabWindowId,
          ownerEvents,
          pointerMode,
          keyboardMode,
          time: time === 0 ? (performance.now() >>> 0) : time,
        };
        server.addLog(`GrabKeyboard client=#${client.id} win=0x${grabWindowId.toString(16)} owner=${ownerEvents}`, 'x11');

        const w = new BinaryWriter(32, isLE);
        w.writeCard8(1); // Reply
        w.writeCard8(0); // Success = 0
        w.writeCard16(seq);
        w.writeCard32(0);
        for (let i = 0; i < 24; i++) w.writeCard8(0);
        server.sendToClient(client.id, w.toUint8Array());
  }
);

export const handleUngrabKeyboard = createHandler(
  OPCODES.UngrabKeyboard,
  'UngrabKeyboard',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const _time = reader.readCard32();
        if (server.keyboardGrab && server.keyboardGrab.clientId === client.id) {
          server.keyboardGrab = null;
          server.addLog(`UngrabKeyboard client=#${client.id}`, 'x11');
        }
  }
);

export const handleGrabButton = createHandler(OPCODES.GrabButton, 'GrabButton', () => {});

export const handleUngrabButton = createHandler(OPCODES.UngrabButton, 'UngrabButton', () => {});

export const handleGrabKey = createHandler(OPCODES.GrabKey, 'GrabKey', () => {});

export const handleUngrabKey = createHandler(OPCODES.UngrabKey, 'UngrabKey', () => {});

export const handleChangeActivePointerGrab = createHandler(OPCODES.ChangeActivePointerGrab, 'ChangeActivePointerGrab', () => {});

export const handleAllowEvents = createHandler(OPCODES.AllowEvents, 'AllowEvents', () => {});

export const handleGrabServer = createHandler(OPCODES.GrabServer, 'GrabServer', () => {});

export const handleUngrabServer = createHandler(OPCODES.UngrabServer, 'UngrabServer', () => {});

export const handleWarpPointer = createHandler(
  OPCODES.WarpPointer,
  'WarpPointer',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const _srcWin = reader.readCard32();
        const dstWin = reader.readCard32();
        const _srcX = reader.readInt16();
        const _srcY = reader.readInt16();
        const _srcW = reader.readCard16();
        const _srcH = reader.readCard16();
        const dstX = reader.readInt16();
        const dstY = reader.readInt16();
        if (dstWin === 0 || dstWin === server.rootWindowId) {
          server.rootPointerX = dstX;
          server.rootPointerY = dstY;
        } else {
          const win = server.windows.get(dstWin);
          if (win) {
            const origin = server.getWindowRootOrigin(win);
            server.rootPointerX = origin.x + dstX;
            server.rootPointerY = origin.y + dstY;
          }
        }
  }
);

export const handleQueryPointer = createHandler(
  OPCODES.QueryPointer,
  'QueryPointer',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const wid = reader.readCard32();
        const win = server.windows.get(wid);
        const w = new BinaryWriter(32, isLE);
        w.writeCard8(1);
        w.writeCard8(1); // Same screen
        w.writeCard16(seq);
        w.writeCard32(0);
        w.writeCard32(server.rootWindowId);
        const rx = Math.round(server.rootPointerX);
        const ry = Math.round(server.rootPointerY);
        let wx = rx;
        let wy = ry;
        let childId = 0;
        if (win) {
          const origin = server.getWindowRootOrigin(win);
          wx = rx - origin.x;
          wy = ry - origin.y;
          for (let i = win.children.length - 1; i >= 0; i--) {
            const cid = win.children[i];
            const child = server.windows.get(cid);
            if (child && child.mapped) {
              const co = server.getWindowRootOrigin(child);
              const bw = child.borderWidth || 0;
              if (
                rx >= co.x &&
                rx < co.x + child.width + bw * 2 &&
                ry >= co.y &&
                ry < co.y + child.height + bw * 2
              ) {
                childId = child.id;
                break;
              }
            }
          }
        }
        w.writeCard32(childId); // Child containing pointer
        w.writeInt16(rx); // Root X
        w.writeInt16(ry); // Root Y
        w.writeInt16(wx); // Win X
        w.writeInt16(wy); // Win Y
        w.writeCard16(server.pointerButtons); // Mask
        for (let i = 0; i < 6; i++) w.writeCard8(0);
        server.sendToClient(client.id, w.toUint8Array());
  }
);

export const handleGetMotionEvents = createHandler(
  OPCODES.GetMotionEvents,
  'GetMotionEvents',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const _wid = reader.readCard32();
        const _start = reader.readCard32();
        const _stop = reader.readCard32();
        const w = new BinaryWriter(32, isLE);
        w.writeCard8(1); // Reply
        w.writeCard8(0);
        w.writeCard16(seq);
        w.writeCard32(0); // Extra length = 0
        w.writeCard32(0); // nEvents = 0
        for (let i = 0; i < 20; i++) w.writeCard8(0);
        server.sendToClient(client.id, w.toUint8Array());
  }
);

export const handleTranslateCoordinates = createHandler(
  OPCODES.TranslateCoordinates,
  'TranslateCoordinates',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const srcWinId = reader.readCard32();
        const dstWinId = reader.readCard32();
        const srcX = reader.readInt16();
        const srcY = reader.readInt16();

        const srcWin = server.windows.get(srcWinId);
        const dstWin = server.windows.get(dstWinId);

        let rootX = srcX;
        let rootY = srcY;
        if (srcWin) {
          const srcOrigin = server.getWindowRootOrigin(srcWin);
          rootX = srcOrigin.x + srcX;
          rootY = srcOrigin.y + srcY;
        }

        let relX = rootX;
        let relY = rootY;
        let childId = 0;
        if (dstWin) {
          const dstOrigin = server.getWindowRootOrigin(dstWin);
          relX = rootX - dstOrigin.x;
          relY = rootY - dstOrigin.y;

          for (let i = dstWin.children.length - 1; i >= 0; i--) {
            const cid = dstWin.children[i];
            const child = server.windows.get(cid);
            if (child && child.mapped) {
              const co = server.getWindowRootOrigin(child);
              const bw = child.borderWidth || 0;
              if (
                rootX >= co.x &&
                rootX < co.x + child.width + bw * 2 &&
                rootY >= co.y &&
                rootY < co.y + child.height + bw * 2
              ) {
                childId = child.id;
                break;
              }
            }
          }
        }

        const w = new BinaryWriter(32, isLE);
        w.writeCard8(1);
        w.writeCard8(1); // Same screen
        w.writeCard16(seq);
        w.writeCard32(0);
        w.writeCard32(childId); // Child containing point
        w.writeInt16(relX);
        w.writeInt16(relY);
        for (let i = 0; i < 16; i++) w.writeCard8(0);
        server.sendToClient(client.id, w.toUint8Array());
  }
);

export const handleGetInputFocus = createHandler(
  OPCODES.GetInputFocus,
  'GetInputFocus',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const w = new BinaryWriter(32, isLE);
        w.writeCard8(1);
        w.writeCard8(1); // Revert to PointerRoot
        w.writeCard16(seq);
        w.writeCard32(0);
        w.writeCard32(server.inputFocusWindowId || server.activeWindowId || server.rootWindowId);
        for (let i = 0; i < 20; i++) w.writeCard8(0);
        server.sendToClient(client.id, w.toUint8Array());
  }
);

export const handleSetInputFocus = createHandler(
  OPCODES.SetInputFocus,
  'SetInputFocus',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const wid = reader.readCard32();
        if (wid === 0) {
          // None
          if (server.inputFocusWindowId) {
            const old = server.windows.get(server.inputFocusWindowId);
            if (old) {
              if (server.sendFocusEvent) server.sendFocusEvent(old, false);
              else if (old.eventMask & EVENT_MASKS.FocusChange) {
                const oldClient = server.clients.get(old.clientId);
                if (oldClient) {
                  server.sendToClient(oldClient.id, serializeFocusEvent(false, oldClient.sequenceNumber, old.id));
                }
              }
            }
            server.inputFocusWindowId = null;
          }
        } else if (wid === 1) {
          // PointerRoot
          if (server.activeWindowId) {
            server.focusWindow(server.activeWindowId);
          }
        } else {
          const oldFocus = server.inputFocusWindowId ? server.windows.get(server.inputFocusWindowId) : null;
          server.inputFocusWindowId = wid;
          const newFocus = server.windows.get(wid);
          if (newFocus) {
            const top = server.getTopLevelWindow(newFocus);
            server.activeWindowId = top.id;
          }
          if (oldFocus && oldFocus.id !== wid) {
            if (server.sendFocusEvent) server.sendFocusEvent(oldFocus, false);
            else if (oldFocus.eventMask & EVENT_MASKS.FocusChange) {
              const oldClient = server.clients.get(oldFocus.clientId);
              if (oldClient) {
                server.sendToClient(oldClient.id, serializeFocusEvent(false, oldClient.sequenceNumber, oldFocus.id));
              }
            }
          }
          if (newFocus) {
            if (server.sendFocusEvent) server.sendFocusEvent(newFocus, true);
            else if (newFocus.eventMask & EVENT_MASKS.FocusChange) {
              const newClient = server.clients.get(newFocus.clientId);
              if (newClient) {
                server.sendToClient(newClient.id, serializeFocusEvent(true, newClient.sequenceNumber, wid));
              }
            }
          }
        }
  }
);

export const handleQueryKeymap = createHandler(
  OPCODES.QueryKeymap,
  'QueryKeymap',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const keyVec = new Uint8Array(32);
        if (server.pressedKeycodes) {
          for (const kc of server.pressedKeycodes) {
            if (kc >= 0 && kc < 256) {
              keyVec[kc >> 3] |= 1 << (kc & 7);
            }
          }
        }
        const w = new BinaryWriter(40, isLE);
        w.writeCard8(1); // Reply
        w.writeCard8(0);
        w.writeCard16(seq);
        w.writeCard32(2); // Extra words = 2 (for 32-byte key vector)
        w.writeBytes(keyVec);
        server.sendToClient(client.id, w.toUint8Array());
  }
);

export const handleChangeKeyboardMapping = createHandler(OPCODES.ChangeKeyboardMapping, 'ChangeKeyboardMapping', () => {});

export const handleGetKeyboardMapping = createHandler(
  OPCODES.GetKeyboardMapping,
  'GetKeyboardMapping',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const firstKeycode = reader.readCard8();
        const count = reader.readCard8();
        reader.skip(2);

        const keysymsPerKeycode = 2; // unshifted, shifted
        const extraWords = (count * keysymsPerKeycode * 4) / 4;

        const w = new BinaryWriter(32 + count * keysymsPerKeycode * 4, isLE);
        w.writeCard8(1);
        w.writeCard8(keysymsPerKeycode);
        w.writeCard16(seq);
        w.writeCard32(extraWords);
        for (let i = 0; i < 24; i++) w.writeCard8(0);

        for (let k = firstKeycode; k < firstKeycode + count; k++) {
          const def = KEYCODE_MAP.get(k);
          if (def) {
            w.writeCard32(def.keysym);
            w.writeCard32(def.shiftedKeysym || def.keysym);
          } else {
            w.writeCard32(0); // NoSymbol
            w.writeCard32(0);
          }
        }
        server.sendToClient(client.id, w.toUint8Array());
  }
);
export const handleGetModifierMapping = createHandler(
  OPCODES.GetModifierMapping,
  'GetModifierMapping',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        // 8 modifiers * 2 keycodes each = 16 bytes (4 extra words)
        const keycodesPerMod = 2;
        const extraWords = (8 * keycodesPerMod) / 4;
        const w = new BinaryWriter(32 + 8 * keycodesPerMod, isLE);
        w.writeCard8(1);
        w.writeCard8(keycodesPerMod);
        w.writeCard16(seq);
        w.writeCard32(extraWords);
        for (let i = 0; i < 24; i++) w.writeCard8(0);

        for (const [kc0, kc1] of MODIFIER_MAP_ROWS) {
          w.writeCard8(kc0);
          w.writeCard8(kc1);
        }
        server.sendToClient(client.id, w.toUint8Array());
  }
);

export const handleChangeKeyboardControl = createHandler(OPCODES.ChangeKeyboardControl, 'ChangeKeyboardControl', () => {});

export const handleBell = createHandler(OPCODES.Bell, 'Bell', () => {});

export const handleChangePointerControl = createHandler(OPCODES.ChangePointerControl, 'ChangePointerControl', () => {});

export const handleGetKeyboardControl = createHandler(
  OPCODES.GetKeyboardControl,
  'GetKeyboardControl',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const w = new BinaryWriter(56, isLE);
        w.writeCard8(1); // Reply
        w.writeCard8(1); // Global auto-repeat on
        w.writeCard16(seq);
        w.writeCard32(5); // 5 extra 32-bit words
        w.writeCard32(0); // LED mask
        w.writeCard8(0);  // Key-click percent
        w.writeCard8(50); // Bell percent
        w.writeCard16(400); // Bell pitch
        w.writeCard16(100); // Bell duration
        w.writeCard16(0); // Unused
        // 32-byte auto-repeats bit vector
        for (let i = 0; i < 32; i++) w.writeCard8(0xff);
        server.sendToClient(client.id, w.toUint8Array());
  }
);

export const handleGetPointerControl = createHandler(
  OPCODES.GetPointerControl,
  'GetPointerControl',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const w = new BinaryWriter(32, isLE);
        w.writeCard8(1);
        w.writeCard8(0);
        w.writeCard16(seq);
        w.writeCard32(0);
        w.writeCard16(2); // Accel numerator
        w.writeCard16(1); // Accel denominator
        w.writeCard16(4); // Threshold
        for (let i = 0; i < 18; i++) w.writeCard8(0);
        server.sendToClient(client.id, w.toUint8Array());
  }
);

export const handleSetPointerMapping = createHandler(
  OPCODES.SetPointerMapping,
  'SetPointerMapping',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const w = new BinaryWriter(32, isLE);
        w.writeCard8(1);
        w.writeCard8(0); // Success = 0
        w.writeCard16(seq);
        w.writeCard32(0);
        for (let i = 0; i < 24; i++) w.writeCard8(0);
        server.sendToClient(client.id, w.toUint8Array());
  }
);

export const handleGetPointerMapping = createHandler(
  OPCODES.GetPointerMapping,
  'GetPointerMapping',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const w = new BinaryWriter(36, isLE);
        w.writeCard8(1);
        w.writeCard8(3); // 3 buttons
        w.writeCard16(seq);
        w.writeCard32(1); // 1 extra 32-bit word
        for (let i = 0; i < 24; i++) w.writeCard8(0);
        w.writeCard8(1);
        w.writeCard8(2);
        w.writeCard8(3);
        w.writeCard8(0); // Pad
        server.sendToClient(client.id, w.toUint8Array());
  }
);

export const handleSetModifierMapping = createHandler(
  OPCODES.SetModifierMapping,
  'SetModifierMapping',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const w = new BinaryWriter(32, isLE);
        w.writeCard8(1);
        w.writeCard8(0); // Success = 0
        w.writeCard16(seq);
        w.writeCard32(0);
        for (let i = 0; i < 24; i++) w.writeCard8(0);
        server.sendToClient(client.id, w.toUint8Array());
  }
);

export const inputHandlers = [
  handleSendEvent,
  handleGrabPointer,
  handleUngrabPointer,
  handleGrabKeyboard,
  handleUngrabKeyboard,
  handleGrabButton,
  handleUngrabButton,
  handleGrabKey,
  handleUngrabKey,
  handleChangeActivePointerGrab,
  handleAllowEvents,
  handleGrabServer,
  handleUngrabServer,
  handleWarpPointer,
  handleQueryPointer,
  handleGetMotionEvents,
  handleTranslateCoordinates,
  handleGetInputFocus,
  handleSetInputFocus,
  handleQueryKeymap,
  handleChangeKeyboardMapping,
  handleGetKeyboardMapping,
  handleGetModifierMapping,
  handleChangeKeyboardControl,
  handleBell,
  handleChangePointerControl,
  handleGetKeyboardControl,
  handleGetPointerControl,
  handleSetPointerMapping,
  handleGetPointerMapping,
  handleSetModifierMapping,
];
