import { BinaryWriter } from './buffer';
import {
  EVENT_MASKS,
  XI2_EVENTS,
  serializeMotionNotify,
  serializeButtonEvent,
  serializeKeyEvent,
  serializeCrossingEvent,
  serializeFocusEvent,
  serializeXIDeviceEvent,
  serializeXICrossingEvent,
  serializeXkbMapNotify,
} from './protocol';
import {
  KEYCODE_MAP,
  MODIFIER_KEYCODES,
  domEventToKeycode,
  resolveDomKeyEvent,
  resolveUnicodeChar,
} from './keysyms';
import type { X11ClientConnection, X11Window, XID, PointerGrab, KeyboardGrab } from './types';

export interface IInputHost {
  readonly rootWindowId: number;
  windows: Map<XID, X11Window>;
  clients: Map<number, X11ClientConnection>;
  xkbEventClients: Set<number>;
  pointerGrab: PointerGrab | null;
  keyboardGrab: KeyboardGrab | null;
  activeWindowId: XID | null;
  inputFocusWindowId: XID | null;
  lastHoverWindowId: XID | null;
  rootPointerX: number;
  rootPointerY: number;
  pointerButtons: number;
  pressedKeycodes: Set<number>;
  lockedModifiers: number;
  activeDomCodeToKeycode: Map<string, number>;

  updateRootPointer(clientX: number, clientY: number, buttons?: number): void;
  getWindowRootOrigin(win: X11Window): { x: number; y: number };
  getTopLevelWindow(win: X11Window): X11Window;
  findWindowAtRoot(rootX: number, rootY: number): X11Window;
  findDeepestChildAt(win: X11Window, rootX: number, rootY: number): X11Window;
  focusWindow(windowId: XID): void;
  sendToClient(clientId: number, data: Uint8Array): void;
  sendEventToMask(
    win: X11Window,
    mask: number,
    buildPacket: (seq: number) => Uint8Array,
    excludeClients?: Set<number>
  ): void;
  addLog(msg: string, type?: 'info' | 'warn' | 'error' | 'x11'): void;
}

function nowU32(): number {
  return (typeof performance !== 'undefined' ? performance.now() : Date.now()) >>> 0;
}

export function getXI2ClientsForEvent(win: X11Window, evtype: number, deviceId: number): number[] {
  if (!win.xi2EventMasks || win.xi2EventMasks.size === 0) return [];
  const bit = 1 << evtype;
  const result: number[] = [];
  for (const [cid, devMap] of win.xi2EventMasks.entries()) {
    const combined = (devMap.get(0) ?? 0) | (devMap.get(1) ?? 0) | (devMap.get(deviceId) ?? 0);
    if ((combined & bit) !== 0) {
      result.push(cid);
    }
  }
  return result;
}

export function hasXI2EventMask(win: X11Window, evtype: number, deviceId: number): boolean {
  return getXI2ClientsForEvent(win, evtype, deviceId).length > 0;
}

function sendXIDeviceEventToClients(
  host: IInputHost,
  clientIds: number[],
  evtype: number,
  deviceId: number,
  time: number,
  detail: number,
  eventWinId: XID,
  childId: XID,
  rootX: number,
  rootY: number,
  winRelX: number,
  winRelY: number,
  state: number
): Set<number> {
  const sent = new Set<number>();
  for (const cid of clientIds) {
    const client = host.clients.get(cid);
    if (!client) continue;
    host.sendToClient(
      cid,
      serializeXIDeviceEvent(
        evtype,
        deviceId,
        client.sequenceNumber,
        time,
        detail,
        host.rootWindowId,
        eventWinId,
        childId,
        rootX,
        rootY,
        winRelX,
        winRelY,
        state,
        client.byteOrder !== 'big'
      )
    );
    sent.add(cid);
  }
  return sent;
}

export class X11InputDispatcher {
  private wheelAccumX = 0;
  private wheelAccumY = 0;
  private lastWheelAt = 0;

  public resetWheel() {
    this.wheelAccumX = 0;
    this.wheelAccumY = 0;
    this.lastWheelAt = 0;
  }

  public getKeyboardModifierState(host: IInputHost): number {
    let mask = host.lockedModifiers & (0x02 | 0x10);
    for (const kc of host.pressedKeycodes) {
      const modBit = MODIFIER_KEYCODES.get(kc);
      if (modBit && modBit !== 0x02 && modBit !== 0x10) {
        mask |= modBit;
      }
    }
    return mask;
  }

  public sendCrossingEvent(
    host: IInputHost,
    win: X11Window,
    isEnter: boolean,
    time: number,
    rootX: number,
    rootY: number,
    state: number
  ) {
    const xiEvtype = isEnter ? XI2_EVENTS.Enter : XI2_EVENTS.Leave;
    const coreMask = isEnter ? EVENT_MASKS.EnterWindow : EVENT_MASKS.LeaveWindow;
    const origin = host.getWindowRootOrigin(win);
    const winRelX = rootX - origin.x;
    const winRelY = rootY - origin.y;

    const xiClients = new Set<number>();
    for (const cid of getXI2ClientsForEvent(win, xiEvtype, 2)) {
      const c = host.clients.get(cid);
      if (c) {
        host.sendToClient(
          cid,
          serializeXICrossingEvent(
            xiEvtype,
            2,
            c.sequenceNumber,
            time,
            host.rootWindowId,
            win.id,
            0,
            rootX,
            rootY,
            winRelX,
            winRelY,
            state,
            0,
            3,
            host.inputFocusWindowId === win.id,
            c.byteOrder !== 'big'
          )
        );
        xiClients.add(cid);
      }
    }

    host.sendEventToMask(
      win,
      coreMask,
      (seq) =>
        serializeCrossingEvent(isEnter, seq, time, host.rootWindowId, win.id, 0, rootX, rootY, winRelX, winRelY, state),
      xiClients
    );
  }

  public sendFocusEvent(host: IInputHost, win: X11Window, isIn: boolean) {
    const xiEvtype = isIn ? XI2_EVENTS.FocusIn : XI2_EVENTS.FocusOut;
    const time = nowU32();
    const rootX = Math.round(host.rootPointerX);
    const rootY = Math.round(host.rootPointerY);
    const origin = host.getWindowRootOrigin(win);
    const state = this.getKeyboardModifierState(host) | (host.pointerButtons & 0x1f00);

    const xiClients = new Set<number>();
    for (const cid of getXI2ClientsForEvent(win, xiEvtype, 3)) {
      const c = host.clients.get(cid);
      if (c) {
        host.sendToClient(
          cid,
          serializeXICrossingEvent(
            xiEvtype,
            3,
            c.sequenceNumber,
            time,
            host.rootWindowId,
            win.id,
            0,
            rootX,
            rootY,
            rootX - origin.x,
            rootY - origin.y,
            state,
            0,
            3,
            isIn,
            c.byteOrder !== 'big'
          )
        );
        xiClients.add(cid);
      }
    }

    host.sendEventToMask(win, EVENT_MASKS.FocusChange, (seq) => serializeFocusEvent(isIn, seq, win.id), xiClients);
  }

  public handlePointerMotion(host: IInputHost, _windowId: XID, e: MouseEvent) {
    host.updateRootPointer(e.clientX, e.clientY, e.buttons);
    const rootX = Math.round(host.rootPointerX);
    const rootY = Math.round(host.rootPointerY);

    let state = host.lockedModifiers & (0x02 | 0x10);
    if (e.buttons & 1) state |= 0x100;
    if (e.buttons & 4) state |= 0x200;
    if (e.buttons & 2) state |= 0x400;
    if (e.shiftKey) state |= 0x01;
    if (e.ctrlKey) state |= 0x04;
    if (e.altKey) state |= 0x08;
    if (e.metaKey) state |= 0x40;

    const time = nowU32();
    const targetWin = host.findWindowAtRoot(rootX, rootY);

    if (host.pointerGrab) {
      const grab = host.pointerGrab;
      const grabWin = host.windows.get(grab.grabWindowId);
      const grabClient = host.clients.get(grab.clientId);
      if (grabWin && grabClient) {
        const motionMask =
          EVENT_MASKS.PointerMotion |
          EVENT_MASKS.PointerMotionHint |
          EVENT_MASKS.Button1Motion |
          EVENT_MASKS.Button2Motion |
          EVENT_MASKS.Button3Motion |
          EVENT_MASKS.Button4Motion |
          EVENT_MASKS.Button5Motion |
          EVENT_MASKS.ButtonMotion;

        let deliveredNormally = false;
        if (grab.ownerEvents && targetWin && targetWin.clientId === grab.clientId) {
          let checkWin: X11Window | null = targetWin;
          while (checkWin && checkWin.id !== 0 && checkWin.id !== host.rootWindowId) {
            if (
              (grab.isXI2 && hasXI2EventMask(checkWin, XI2_EVENTS.Motion, 2)) ||
              (!grab.isXI2 && (checkWin.eventMask & motionMask) !== 0)
            ) {
              deliveredNormally = true;
              break;
            }
            if (checkWin.isTopLevel) break;
            checkWin = host.windows.get(checkWin.parentId) || null;
          }
        }

        if (!deliveredNormally) {
          const grabOrigin = host.getWindowRootOrigin(grabWin);
          const winRelX = rootX - grabOrigin.x;
          const winRelY = rootY - grabOrigin.y;
          if (grab.isXI2) {
            const xiMask = grab.xiEventMask ?? 0;
            if ((xiMask & (1 << XI2_EVENTS.Motion)) !== 0 || xiMask === 0) {
              sendXIDeviceEventToClients(host, [grabClient.id], XI2_EVENTS.Motion, 2, time, 0, grabWin.id, 0, rootX, rootY, winRelX, winRelY, state);
              return;
            }
          } else if ((grab.eventMask & motionMask) !== 0 || grab.eventMask === 0) {
            host.sendToClient(
              grabClient.id,
              serializeMotionNotify(grabClient.sequenceNumber, time, host.rootWindowId, grabWin.id, 0, rootX, rootY, winRelX, winRelY, state)
            );
            return;
          }
        }
      } else {
        host.pointerGrab = null;
      }
    }

    if (host.lastHoverWindowId !== targetWin.id) {
      if (host.lastHoverWindowId) {
        const prevWin = host.windows.get(host.lastHoverWindowId);
        if (prevWin) this.sendCrossingEvent(host, prevWin, false, time, rootX, rootY, state);
      }
      host.lastHoverWindowId = targetWin.id;
      this.sendCrossingEvent(host, targetWin, true, time, rootX, rootY, state);
    }

    const coreMotionMask = EVENT_MASKS.PointerMotion | EVENT_MASKS.PointerMotionHint;
    let cur: X11Window | null = targetWin;
    while (cur && cur.id !== 0 && cur.id !== host.rootWindowId) {
      const xiClients = getXI2ClientsForEvent(cur, XI2_EVENTS.Motion, 2);
      const hasCore = ((cur.allEventMasks | cur.eventMask) & coreMotionMask) !== 0;
      if (xiClients.length > 0 || hasCore) {
        const curOrigin = host.getWindowRootOrigin(cur);
        const winRelX = rootX - curOrigin.x;
        const winRelY = rootY - curOrigin.y;
        const sentXI2 = sendXIDeviceEventToClients(host, xiClients, XI2_EVENTS.Motion, 2, time, 0, cur.id, 0, rootX, rootY, winRelX, winRelY, state);
        if (hasCore) {
          host.sendEventToMask(
            cur,
            coreMotionMask,
            (seq) => serializeMotionNotify(seq, time, host.rootWindowId, cur!.id, 0, rootX, rootY, winRelX, winRelY, state),
            sentXI2
          );
        }
        break;
      }
      if (cur.isTopLevel) break;
      cur = host.windows.get(cur.parentId) || null;
    }
  }

  public handleButtonEvent(host: IInputHost, windowId: XID, e: MouseEvent, isPress: boolean) {
    let button = 1;
    if (e.button === 1) button = 2;
    else if (e.button === 2) button = 3;
    this.dispatchPointerButton(host, windowId, button, e, isPress);
  }

  public handleWheelEvent(host: IInputHost, windowId: XID, e: WheelEvent) {
    if (typeof e.preventDefault === 'function') e.preventDefault();
    const now = Date.now();
    if (now - this.lastWheelAt > 300) {
      this.wheelAccumX = 0;
      this.wheelAccumY = 0;
    }
    this.lastWheelAt = now;

    const scale = e.deltaMode === 1 ? 34 : e.deltaMode === 2 ? 400 : 1;
    this.wheelAccumY = this.accumulateWheelAxis(host, windowId, e, this.wheelAccumY, e.deltaY * scale, 4, 5);
    this.wheelAccumX = this.accumulateWheelAxis(host, windowId, e, this.wheelAccumX, e.deltaX * scale, 6, 7);
  }

  private accumulateWheelAxis(
    host: IInputHost,
    windowId: XID,
    e: WheelEvent,
    accum: number,
    delta: number,
    negBtn: number,
    posBtn: number
  ): number {
    if (delta === 0) return accum;
    let next = (delta > 0 && accum < 0) || (delta < 0 && accum > 0) ? delta : accum + delta;
    if (Math.abs(next) < 50) return next;
    const steps = Math.max(1, Math.min(5, Math.round(Math.abs(next) / 100)));
    const btn = next < 0 ? negBtn : posBtn;
    for (let i = 0; i < steps; i++) {
      this.dispatchPointerButton(host, windowId, btn, e, true);
      this.dispatchPointerButton(host, windowId, btn, e, false);
    }
    return 0;
  }

  public dispatchPointerButton(host: IInputHost, _windowId: XID, button: number, e: MouseEvent, isPress: boolean) {
    host.updateRootPointer(e.clientX, e.clientY, e.buttons);
    const rootX = Math.round(host.rootPointerX);
    const rootY = Math.round(host.rootPointerY);

    const targetWin = host.findWindowAtRoot(rootX, rootY);
    if (isPress && button <= 3 && targetWin.id !== host.rootWindowId) {
      const topWin = host.getTopLevelWindow(targetWin);
      if (!topWin.overrideRedirect) {
        host.focusWindow(topWin.id);
      }
    }

    let state = host.lockedModifiers & (0x02 | 0x10);
    if (e.shiftKey) state |= 0x01;
    if (e.ctrlKey) state |= 0x04;
    if (e.altKey) state |= 0x08;
    if (e.metaKey) state |= 0x40;

    if (isPress || button >= 4) {
      if ((e.buttons & 1) && button !== 1) state |= 0x100;
      if ((e.buttons & 4) && button !== 2) state |= 0x200;
      if ((e.buttons & 2) && button !== 3) state |= 0x400;
    } else {
      if (button === 1) state |= 0x100;
      else if (button === 2) state |= 0x200;
      else if (button === 3) state |= 0x400;
    }

    const mask = isPress ? EVENT_MASKS.ButtonPress : EVENT_MASKS.ButtonRelease;
    const xiEvtype = isPress ? XI2_EVENTS.ButtonPress : XI2_EVENTS.ButtonRelease;
    const time = nowU32();

    if (host.pointerGrab) {
      const grab = host.pointerGrab;
      const grabWin = host.windows.get(grab.grabWindowId);
      const grabClient = host.clients.get(grab.clientId);
      if (grabWin && grabClient) {
        let deliveredNormally = false;
        if (grab.ownerEvents && targetWin && targetWin.clientId === grab.clientId) {
          let checkWin: X11Window | null = targetWin;
          while (checkWin && checkWin.id !== 0 && checkWin.id !== host.rootWindowId) {
            if (
              (grab.isXI2 && hasXI2EventMask(checkWin, xiEvtype, 2)) ||
              (!grab.isXI2 && (checkWin.eventMask & mask) !== 0)
            ) {
              deliveredNormally = true;
              break;
            }
            if (checkWin.isTopLevel) break;
            checkWin = host.windows.get(checkWin.parentId) || null;
          }
        }

        if (!deliveredNormally) {
          const grabOrigin = host.getWindowRootOrigin(grabWin);
          const winRelX = rootX - grabOrigin.x;
          const winRelY = rootY - grabOrigin.y;
          if (grab.isXI2) {
            const xiMask = grab.xiEventMask ?? 0;
            if ((xiMask & (1 << xiEvtype)) !== 0 || xiMask === 0) {
              sendXIDeviceEventToClients(host, [grabClient.id], xiEvtype, 2, time, button, grabWin.id, 0, rootX, rootY, winRelX, winRelY, state);
              host.addLog(`Grabbed XI_Button${isPress ? 'Press' : 'Release'} #${button} -> 0x${grabWin.id.toString(16)} at (${winRelX},${winRelY})`, 'x11');
              return;
            }
          } else if ((grab.eventMask & mask) !== 0 || grab.eventMask === 0) {
            host.sendToClient(
              grabClient.id,
              serializeButtonEvent(isPress, button, grabClient.sequenceNumber, time, host.rootWindowId, grabWin.id, 0, rootX, rootY, winRelX, winRelY, state)
            );
            host.addLog(`Grabbed Button${isPress ? 'Press' : 'Release'} #${button} -> 0x${grabWin.id.toString(16)} at (${winRelX},${winRelY})`, 'x11');
            return;
          }
        }
      } else {
        host.pointerGrab = null;
      }
    }

    let eventWin: X11Window | null = null;
    let cur: X11Window | null = targetWin;
    while (cur && cur.id !== 0 && cur.id !== host.rootWindowId) {
      if (hasXI2EventMask(cur, xiEvtype, 2) || ((cur.allEventMasks | cur.eventMask) & mask) !== 0) {
        eventWin = cur;
        break;
      }
      if (cur.isTopLevel) break;
      cur = host.windows.get(cur.parentId) || null;
    }
    if (!eventWin && targetWin.id !== host.rootWindowId) {
      eventWin = targetWin;
    }

    if (eventWin) {
      const eventOrigin = host.getWindowRootOrigin(eventWin);
      const winRelX = rootX - eventOrigin.x;
      const winRelY = rootY - eventOrigin.y;

      let childId = 0;
      if (eventWin.id !== targetWin.id) {
        let c: X11Window | null = targetWin;
        while (c && c.parentId !== eventWin.id && c.parentId !== 0) {
          c = host.windows.get(c.parentId) || null;
        }
        if (c && c.parentId === eventWin.id) childId = c.id;
      }

      const sentXI2 = sendXIDeviceEventToClients(
        host,
        getXI2ClientsForEvent(eventWin, xiEvtype, 2),
        xiEvtype,
        2,
        time,
        button,
        eventWin.id,
        childId,
        rootX,
        rootY,
        winRelX,
        winRelY,
        state
      );

      if (((eventWin.allEventMasks | eventWin.eventMask) & mask) !== 0) {
        host.sendEventToMask(
          eventWin,
          mask,
          (seq) => serializeButtonEvent(isPress, button, seq, time, host.rootWindowId, eventWin!.id, childId, rootX, rootY, winRelX, winRelY, state),
          sentXI2
        );
      } else if (sentXI2.size === 0) {
        const client = host.clients.get(eventWin.clientId);
        if (client) {
          host.sendToClient(
            client.id,
            serializeButtonEvent(isPress, button, client.sequenceNumber, time, host.rootWindowId, eventWin.id, childId, rootX, rootY, winRelX, winRelY, state)
          );
        }
      }
      host.addLog(`${sentXI2.size > 0 ? 'XI_' : ''}Button${isPress ? 'Press' : 'Release'} #${button} -> 0x${eventWin.id.toString(16)} at (${winRelX},${winRelY})`, 'x11');
    }
  }

  public broadcastMappingNotify(host: IInputHost, firstKeycode: number, count = 1) {
    const now = nowU32();
    for (const client of host.clients.values()) {
      const isLE = client.byteOrder !== 'big';
      const w = new BinaryWriter(32, isLE);
      w.writeCard8(34); // MappingNotify
      w.writeCard8(0);
      w.writeCard16(client.sequenceNumber);
      w.writeCard8(1); // request = Keyboard
      w.writeCard8(firstKeycode & 0xff);
      w.writeCard8(count & 0xff);
      for (let i = 0; i < 25; i++) w.writeCard8(0);
      host.sendToClient(client.id, w.toUint8Array());

      if (host.xkbEventClients.has(client.id)) {
        host.sendToClient(client.id, serializeXkbMapNotify(client.sequenceNumber, now, firstKeycode, count, isLE));
      }
    }
  }

  public sendKeycodeTap(host: IInputHost, keycode: number) {
    const winId = host.keyboardGrab?.grabWindowId || host.inputFocusWindowId || host.activeWindowId || 0;
    if (!winId || !keycode) return;
    const state = this.getKeyboardModifierState(host) | (host.pointerButtons & 0x1f00);
    this.dispatchKeyPacket(host, winId, keycode, true, state, 'ime-tap');
    this.dispatchKeyPacket(host, winId, keycode, false, state, 'ime-tap');
  }

  public handleTextInput(host: IInputHost, text: string) {
    if (!text) return;
    const winId = host.keyboardGrab?.grabWindowId || host.inputFocusWindowId || host.activeWindowId || 0;
    if (!winId) return;
    for (const ch of Array.from(text)) {
      const resolved = resolveUnicodeChar(ch);
      if (!resolved.code) continue;
      if (resolved.mappingChanged) {
        this.broadcastMappingNotify(host, resolved.code, 1);
      }
      let state = (host.lockedModifiers & 0x10) | (host.pointerButtons & 0x1f00);
      if (resolved.shiftOverride) state |= 0x01;
      this.dispatchKeyPacket(host, winId, resolved.code, true, state, ch);
      this.dispatchKeyPacket(host, winId, resolved.code, false, state, ch);
    }
  }

  public dispatchKeyPacket(
    host: IInputHost,
    windowId: XID,
    keycode: number,
    isPress: boolean,
    state: number,
    label = ''
  ) {
    let targetWin: X11Window | null =
      (host.inputFocusWindowId ? host.windows.get(host.inputFocusWindowId) : null) ||
      (host.activeWindowId ? host.windows.get(host.activeWindowId) : null) ||
      host.windows.get(windowId) ||
      null;

    if (!targetWin) {
      for (const w of host.windows.values()) {
        if (w.isTopLevel && w.mapped && !w.overrideRedirect) {
          targetWin = w;
        }
      }
    }
    if (!targetWin) return;

    const time = nowU32();
    const rootX = Math.round(host.rootPointerX);
    const rootY = Math.round(host.rootPointerY);
    const xiEvtype = isPress ? XI2_EVENTS.KeyPress : XI2_EVENTS.KeyRelease;

    if (host.keyboardGrab) {
      const grab = host.keyboardGrab;
      const grabWin = host.windows.get(grab.grabWindowId);
      const grabClient = host.clients.get(grab.clientId);
      if (grabWin && grabClient) {
        if (!grab.ownerEvents || targetWin.clientId !== grab.clientId) {
          const grabOrigin = host.getWindowRootOrigin(grabWin);
          const winRelX = rootX - grabOrigin.x;
          const winRelY = rootY - grabOrigin.y;
          if (grab.isXI2) {
            const xiMask = grab.xiEventMask ?? 0;
            if ((xiMask & (1 << xiEvtype)) !== 0 || xiMask === 0) {
              sendXIDeviceEventToClients(host, [grabClient.id], xiEvtype, 3, time, keycode, grabWin.id, 0, rootX, rootY, winRelX, winRelY, state);
              host.addLog(`Grabbed XI_Key${isPress ? 'Press' : 'Release'} keycode=${keycode} ('${label}') -> 0x${grabWin.id.toString(16)}`, 'x11');
              return;
            }
          } else {
            host.sendToClient(
              grabClient.id,
              serializeKeyEvent(isPress, keycode, grabClient.sequenceNumber, time, host.rootWindowId, grabWin.id, 0, rootX, rootY, winRelX, winRelY, state)
            );
            host.addLog(`Grabbed Key${isPress ? 'Press' : 'Release'} keycode=${keycode} ('${label}') -> 0x${grabWin.id.toString(16)}`, 'x11');
            return;
          }
        }
      } else {
        host.keyboardGrab = null;
      }
    }

    const mask = isPress ? EVENT_MASKS.KeyPress : EVENT_MASKS.KeyRelease;
    const selectsCore = (w: X11Window) => ((w.allEventMasks | w.eventMask) & mask) !== 0;
    const selectsMask = (w: X11Window) => selectsCore(w) || hasXI2EventMask(w, xiEvtype, 3);
    const top = host.getTopLevelWindow(targetWin);

    let eventWin: X11Window | null = selectsMask(targetWin) ? targetWin : null;
    if (!eventWin) {
      let cur: X11Window | null = host.findDeepestChildAt(top, host.rootPointerX, host.rootPointerY);
      while (cur && cur.id !== 0 && cur.id !== host.rootWindowId) {
        if (selectsMask(cur)) {
          eventWin = cur;
          break;
        }
        if (cur.id === top.id) break;
        cur = host.windows.get(cur.parentId) || null;
      }
    }
    if (!eventWin) {
      const findDescendant = (w: X11Window): X11Window | null => {
        if (selectsMask(w)) return w;
        for (const cid of w.children) {
          const child = host.windows.get(cid);
          if (child && child.mapped) {
            const found = findDescendant(child);
            if (found) return found;
          }
        }
        return null;
      };
      eventWin = findDescendant(top);
    }
    if (!eventWin && selectsMask(top)) eventWin = top;
    if (!eventWin) {
      if (!isPress) return;
      eventWin = targetWin;
    }

    const eventOrigin = host.getWindowRootOrigin(eventWin);
    const winRelX = rootX - eventOrigin.x;
    const winRelY = rootY - eventOrigin.y;

    const sentXI2 = sendXIDeviceEventToClients(
      host,
      getXI2ClientsForEvent(eventWin, xiEvtype, 3),
      xiEvtype,
      3,
      time,
      keycode,
      eventWin.id,
      0,
      rootX,
      rootY,
      winRelX,
      winRelY,
      state
    );

    if (selectsCore(eventWin)) {
      host.sendEventToMask(
        eventWin,
        mask,
        (seq) => serializeKeyEvent(isPress, keycode, seq, time, host.rootWindowId, eventWin!.id, 0, rootX, rootY, winRelX, winRelY, state),
        sentXI2
      );
    } else if (sentXI2.size === 0) {
      const client = host.clients.get(eventWin.clientId);
      if (client) {
        host.sendToClient(
          client.id,
          serializeKeyEvent(isPress, keycode, client.sequenceNumber, time, host.rootWindowId, eventWin.id, 0, rootX, rootY, winRelX, winRelY, state)
        );
      }
    }
    host.addLog(`${sentXI2.size > 0 ? 'XI_' : ''}Key${isPress ? 'Press' : 'Release'} keycode=${keycode} ('${label}') -> 0x${eventWin.id.toString(16)}`, 'x11');
  }

  public releaseAllKeys(host: IInputHost) {
    if (host.pressedKeycodes.size === 0) return;
    const winId = host.keyboardGrab?.grabWindowId || host.inputFocusWindowId || host.activeWindowId || 0;
    const held = Array.from(host.pressedKeycodes);
    for (const kc of held) {
      const preState = this.getKeyboardModifierState(host) | (host.pointerButtons & 0x1f00);
      host.pressedKeycodes.delete(kc);
      this.dispatchKeyPacket(host, winId, kc, false, preState, 'blur-release');
    }
    host.activeDomCodeToKeycode.clear();
  }

  public handleKeyEvent(host: IInputHost, windowId: XID, e: KeyboardEvent, isPress: boolean) {
    let keycode = 0;
    let shiftOverride: boolean | undefined;

    if (isPress) {
      const resolved = resolveDomKeyEvent(e);
      keycode = resolved.code;
      shiftOverride = resolved.shiftOverride;
      if (keycode && resolved.mappingChanged) {
        this.broadcastMappingNotify(host, keycode, 1);
      }
      if (keycode && e.code) {
        host.activeDomCodeToKeycode.set(e.code, keycode);
      }
    } else {
      if (e.code && host.activeDomCodeToKeycode.has(e.code)) {
        keycode = host.activeDomCodeToKeycode.get(e.code)!;
        host.activeDomCodeToKeycode.delete(e.code);
      } else {
        keycode = domEventToKeycode(e);
      }
    }
    if (!keycode) return;

    const isModKey = MODIFIER_KEYCODES.has(keycode);
    const isLockKey = keycode === 66 || keycode === 77;

    if (!isLockKey && typeof e.getModifierState === 'function') {
      if (e.getModifierState('CapsLock')) host.lockedModifiers |= 0x02;
      else host.lockedModifiers &= ~0x02;
      if (e.getModifierState('NumLock')) host.lockedModifiers |= 0x10;
      else host.lockedModifiers &= ~0x10;
    }

    let state = this.getKeyboardModifierState(host) | (host.pointerButtons & 0x1f00);

    if (!isModKey) {
      if (e.shiftKey) state |= 0x01;
      if (e.ctrlKey) state |= 0x04;
      if (e.altKey) state |= 0x08;
      if (e.metaKey) state |= 0x40;

      if (shiftOverride !== undefined) {
        const def = KEYCODE_MAP.get(keycode);
        const isAlpha = Boolean(def && def.keysym >= 0x61 && def.keysym <= 0x7a);
        if (isAlpha) {
          const effShift = Boolean(state & 0x01) !== Boolean(state & 0x02);
          if (effShift !== shiftOverride) {
            if (shiftOverride) state |= 0x01;
            else state &= ~0x01;
          }
        } else {
          if (shiftOverride) state |= 0x01;
          else state &= ~0x01;
        }
      }
    }

    if (isPress) {
      host.pressedKeycodes.add(keycode);
      if (isLockKey) {
        const bit = keycode === 66 ? 0x02 : 0x10;
        if (typeof e.getModifierState === 'function') {
          const lockName = keycode === 66 ? 'CapsLock' : 'NumLock';
          if (e.getModifierState(lockName)) host.lockedModifiers |= bit;
          else host.lockedModifiers &= ~bit;
        } else {
          host.lockedModifiers ^= bit;
        }
      }
    } else {
      host.pressedKeycodes.delete(keycode);
    }

    this.dispatchKeyPacket(host, windowId, keycode, isPress, state, e.key || '');
  }
}
