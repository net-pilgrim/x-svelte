import {
  EVENT_MASKS,
  serializeConfigureNotify,
  serializeExpose,
  serializeMapNotify,
  serializeUnmapNotify,
  serializeReparentNotify,
} from '../protocol';
import { BinaryWriter } from '../buffer';
import { pixelToHex } from '../render';
import type { WindowRequest } from '../requests';
import type { X11Window } from '../types';
import { TITLEBAR_HEIGHT } from '../constants';
import type { TypedHandlerMap } from './types';

export const windowHandlerMap: TypedHandlerMap<WindowRequest> = {
  CreateWindow(server, req, { client }) {
    const isTopLevel = req.parentId === server.rootWindowId;
    const finalW = Math.max(req.width, 1);
    const finalH = Math.max(req.height, 1);
    const canvas = document.createElement('canvas');
    canvas.width = finalW;
    canvas.height = finalH;
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    if (isTopLevel && !req.overrideRedirect) {
      ctx.fillStyle = pixelToHex(req.backgroundPixel ?? 0x00ffffff);
      ctx.fillRect(0, 0, finalW, finalH);
    }

    const initialX = isTopLevel && !req.overrideRedirect
      ? (req.x > 0 || req.y > 0 ? Math.max(req.x, 0) : 60 + (server.windows.size * 30) % 300)
      : req.x;
    const initialY = isTopLevel && !req.overrideRedirect
      ? (req.x > 0 || req.y > 0 ? Math.max(req.y, TITLEBAR_HEIGHT) : 60 + (server.windows.size * 30) % 200)
      : req.y;

    const win: X11Window = {
      id: req.wid,
      clientId: client.id,
      parentId: req.parentId,
      children: [],
      x: initialX,
      y: initialY,
      width: finalW,
      height: finalH,
      depth: req.depth,
      borderWidth: req.borderWidth,
      windowClass: req.windowClass,
      backgroundPixel: req.backgroundPixel,
      mapped: false,
      eventMask: req.eventMask,
      allEventMasks: req.eventMask,
      clientEventMasks: new Map([[client.id, req.eventMask]]),
      properties: new Map(),
      title: `X11 Window 0x${req.wid.toString(16)}`,
      canvas,
      ctx,
      isTopLevel,
      overrideRedirect: req.overrideRedirect,
      shaped: false,
      zIndex: req.overrideRedirect ? 9999 : ++server.nextZIndex,
    };

    if (isTopLevel) {
      const extentsAtom = server.atoms.getId('_NET_FRAME_EXTENTS');
      const cardinalAtom = server.atoms.getId('CARDINAL') || 6;
      if (extentsAtom) {
        const extBuf = new Uint8Array(16);
        const extDv = new DataView(extBuf.buffer);
        extDv.setUint32(0, 0, true);
        extDv.setUint32(4, 0, true);
        extDv.setUint32(8, req.overrideRedirect ? 0 : TITLEBAR_HEIGHT, true);
        extDv.setUint32(12, 0, true);
        win.properties.set(extentsAtom, { type: cardinalAtom, format: 32, data: extBuf });
      }
    }

    server.windows.set(req.wid, win);
    const parent = server.windows.get(req.parentId);
    if (parent) {
      parent.children.push(req.wid);
    }

    server.windows = new Map(server.windows);
    server.addLog(`CreateWindow 0x${req.wid.toString(16)} (${win.width}x${win.height}) parent=0x${req.parentId.toString(16)} top=${isTopLevel}`, 'x11');
  },

  ChangeWindowAttributes(server, req, { client }) {
    const win = server.windows.get(req.wid);
    if (!win) return;
    if (req.backgroundPixel !== undefined) {
      win.backgroundPixel = req.backgroundPixel;
    }
    if (req.overrideRedirect !== undefined) {
      win.overrideRedirect = req.overrideRedirect;
    }
    if (req.eventMask !== undefined) {
      if (!win.clientEventMasks) {
        win.clientEventMasks = new Map();
      }
      win.clientEventMasks.set(client.id, req.eventMask);
      if (client.id === win.clientId) {
        win.eventMask = req.eventMask;
      }
      let combined = 0;
      for (const m of win.clientEventMasks.values()) {
        combined |= m;
      }
      win.allEventMasks = combined;
    }
  },

  GetWindowAttributes(server, req, { client, seq, isLE }) {
    const win = server.windows.get(req.wid);
    const w = new BinaryWriter(44, isLE);
    w.writeCard8(1);
    w.writeCard8(win?.mapped ? 2 : 0);
    w.writeCard16(seq);
    w.writeCard32(3);
    w.writeCard32(server.rootVisualId);
    w.writeCard16(1);
    w.writeCard8(0);
    w.writeCard8(0);
    w.writeCard32(0xffffffff);
    w.writeCard32(0);
    w.writeCard8(1);
    w.writeCard8(1);
    w.writeCard8(win?.mapped ? 2 : 0);
    w.writeCard8(win?.overrideRedirect ? 1 : 0);
    w.writeCard32(server.defaultColormapId);
    w.writeCard32(win?.allEventMasks || 0);
    w.writeCard32(win?.clientEventMasks?.get(client.id) ?? win?.eventMask ?? 0);
    w.writeCard16(0);
    w.writeCard16(0);
    server.sendToClient(client.id, w.toUint8Array());
  },

  DestroyWindow(server, req) {
    const win = server.windows.get(req.wid);
    const parentToFocus = win?.transientFor;
    const wasActive = server.activeWindowId === req.wid;
    server.destroyWindowInternal(req.wid);
    server.windows = new Map(server.windows);
    if (wasActive && parentToFocus && server.windows.get(parentToFocus)?.mapped) {
      server.focusWindow(parentToFocus);
    }
    server.addLog(`DestroyWindow 0x${req.wid.toString(16)}`, 'x11');
  },

  DestroySubwindows(server, req) {
    const win = server.windows.get(req.wid);
    if (!win) return;
    for (const childId of [...win.children]) {
      server.destroyWindowInternal(childId);
    }
    win.children = [];
    server.windows = new Map(server.windows);
    server.addLog(`DestroySubwindows 0x${req.wid.toString(16)}`, 'x11');
  },

  ReparentWindow(server, req, { client, seq }) {
    const win = server.windows.get(req.wid);
    const oldParent = win ? server.windows.get(win.parentId) : null;
    const newParent = server.windows.get(req.parentId);
    if (!win || !newParent) return;

    if (oldParent) {
      oldParent.children = oldParent.children.filter((id) => id !== req.wid);
    }
    if (!newParent.children.includes(req.wid)) {
      newParent.children.push(req.wid);
    }
    win.parentId = req.parentId;
    win.x = req.x;
    win.y = req.y;
    win.isTopLevel = req.parentId === server.rootWindowId;

    server.windows = new Map(server.windows);

    if (win.eventMask & EVENT_MASKS.StructureNotify) {
      server.sendToClient(client.id, serializeReparentNotify(seq, req.wid, req.wid, req.parentId, req.x, req.y, false));
    }
    if (newParent.eventMask & EVENT_MASKS.SubstructureNotify) {
      server.sendToClient(client.id, serializeReparentNotify(seq, newParent.id, req.wid, req.parentId, req.x, req.y, false));
    }
    server.addLog(`ReparentWindow 0x${req.wid.toString(16)} -> parent 0x${req.parentId.toString(16)} (+${req.x},+${req.y}) top=${win.isTopLevel}`, 'x11');
  },

  MapWindow(server, req, { client }) {
    const win = server.windows.get(req.wid);
    if (!win) return;
    win.mapped = true;
    server.windows = new Map(server.windows);
    server.addLog(`MapWindow 0x${req.wid.toString(16)} "${win.title}"`, 'x11');

    if (win.isTopLevel && !win.overrideRedirect) {
      if (win.y < TITLEBAR_HEIGHT) {
        win.y = TITLEBAR_HEIGHT;
      }
      const maxW = Math.max(200, server.screenWidth);
      const maxH = Math.max(120, server.screenHeight - TITLEBAR_HEIGHT);
      let resized = false;
      if (win.width > maxW) {
        win.width = maxW;
        resized = true;
      }
      if (win.height > maxH) {
        win.height = maxH;
        resized = true;
      }
      if (resized && win.canvas) {
        win.canvas.width = win.width;
        win.canvas.height = win.height;
      }
      if (win.x + win.width > server.screenWidth) {
        win.x = Math.max(0, server.screenWidth - win.width);
      }
      if (win.x < 0) win.x = 0;
      const rootY = win.y;
      server.sendToClient(
        client.id,
        serializeConfigureNotify(client.sequenceNumber, req.wid, req.wid, 0, win.x, rootY, win.width, win.height, win.borderWidth, false, true)
      );
      server.sendEventToMask(win, EVENT_MASKS.StructureNotify, (s) =>
        serializeConfigureNotify(s, req.wid, req.wid, 0, win.x, rootY, win.width, win.height, win.borderWidth, false, true)
      );
      const parent = server.windows.get(win.parentId);
      if (parent) {
        server.sendEventToMask(parent, EVENT_MASKS.SubstructureNotify, (s) =>
          serializeConfigureNotify(s, parent.id, req.wid, 0, win.x, rootY, win.width, win.height, win.borderWidth, false, true)
        );
      }
      server.focusWindow(req.wid);
    }

    if (win.isTopLevel) {
      const extentsAtom = server.atoms.getId('_NET_FRAME_EXTENTS');
      const cardinalAtom = server.atoms.getId('CARDINAL') || 6;
      if (extentsAtom) {
        const extBuf = new Uint8Array(16);
        const extDv = new DataView(extBuf.buffer);
        extDv.setUint32(0, 0, true);
        extDv.setUint32(4, 0, true);
        extDv.setUint32(8, win.overrideRedirect ? 0 : TITLEBAR_HEIGHT, true);
        extDv.setUint32(12, 0, true);
        win.properties.set(extentsAtom, { type: cardinalAtom, format: 32, data: extBuf });
        server.notifyPropertyChange(win, extentsAtom, 0);
      }

      if (!win.overrideRedirect) {
        const wmStateAtom = server.atoms.intern('WM_STATE');
        const stateBuf = new Uint8Array(8);
        const stateDv = new DataView(stateBuf.buffer);
        stateDv.setUint32(0, 1, true);
        stateDv.setUint32(4, 0, true);
        win.properties.set(wmStateAtom, { type: wmStateAtom, format: 32, data: stateBuf });
        server.notifyPropertyChange(win, wmStateAtom, 0);
      }
    }

    server.sendEventToMask(win, EVENT_MASKS.StructureNotify, (s) => serializeMapNotify(s, req.wid, req.wid, false));
    server.sendEventToMask(win, EVENT_MASKS.Exposure, (s) => serializeExpose(s, req.wid, 0, 0, win.width, win.height));
  },

  MapSubwindows(server, req, { client, seq }) {
    const win = server.windows.get(req.wid);
    if (!win) return;
    for (const childId of win.children) {
      const child = server.windows.get(childId);
      if (!child) continue;
      child.mapped = true;
      if (child.eventMask & EVENT_MASKS.StructureNotify) {
        server.sendToClient(client.id, serializeMapNotify(seq, child.id, child.id, false));
      }
      if (child.eventMask & EVENT_MASKS.Exposure) {
        server.sendToClient(client.id, serializeExpose(seq, child.id, 0, 0, child.width, child.height));
      }
    }
    server.windows = new Map(server.windows);
    server.addLog(`MapSubwindows on 0x${req.wid.toString(16)} (${win.children.length} subwindows)`, 'x11');
  },

  UnmapWindow(server, req) {
    const win = server.windows.get(req.wid);
    if (!win) return;
    const wasActive = server.activeWindowId === req.wid;
    const parentToFocus = win.transientFor;
    win.mapped = false;
    if (wasActive) server.activeWindowId = null;
    if (server.inputFocusWindowId === req.wid) server.inputFocusWindowId = null;
    if (server.lastHoverWindowId === req.wid) server.lastHoverWindowId = null;
    server.windows = new Map(server.windows);
    server.sendEventToMask(win, EVENT_MASKS.StructureNotify, (s) => serializeUnmapNotify(s, req.wid, req.wid, false));
    if (wasActive && parentToFocus && server.windows.get(parentToFocus)?.mapped) {
      server.focusWindow(parentToFocus);
    }
    server.addLog(`UnmapWindow 0x${req.wid.toString(16)}`, 'x11');
  },

  UnmapSubwindows(server, req, { client, seq }) {
    const win = server.windows.get(req.wid);
    if (!win) return;
    for (const childId of win.children) {
      const child = server.windows.get(childId);
      if (!child || !child.mapped) continue;
      child.mapped = false;
      if (server.activeWindowId === child.id) server.activeWindowId = null;
      if (server.inputFocusWindowId === child.id) server.inputFocusWindowId = null;
      if (child.eventMask & EVENT_MASKS.StructureNotify) {
        server.sendToClient(client.id, serializeUnmapNotify(seq, child.id, child.id, false));
      }
    }
    server.windows = new Map(server.windows);
    server.addLog(`UnmapSubwindows 0x${req.wid.toString(16)}`, 'x11');
  },

  ConfigureWindow(server, req, { client }) {
    const win = server.windows.get(req.wid);
    if (!win) return;

    const newW = req.width ?? win.width;
    const newH = req.height ?? win.height;
    if (req.borderWidth !== undefined) win.borderWidth = req.borderWidth;

    if (req.stackMode !== undefined) {
      const parent = server.windows.get(win.parentId);
      if (parent) {
        const idx = parent.children.indexOf(req.wid);
        if (idx !== -1) {
          parent.children.splice(idx, 1);
          if (req.stackMode === 1 /* Below */) parent.children.unshift(req.wid);
          else parent.children.push(req.wid); // Above (0) default
        }
      }
      if (win.isTopLevel && req.stackMode === 0) {
        if (server.raiseWindowStack) {
          server.raiseWindowStack(req.wid);
        } else {
          win.zIndex = ++server.nextZIndex;
        }
      }
    }

    if (!win.isTopLevel || win.overrideRedirect) {
      if (req.x !== undefined) win.x = req.x;
      if (req.y !== undefined) win.y = req.y;
    } else if (!win.mapped && (req.x !== undefined || req.y !== undefined)) {
      const specifiedX = req.x ?? win.x;
      const specifiedY = req.y ?? win.y;
      if (specifiedX > 0 || specifiedY > 0) {
        win.x = Math.max(specifiedX, 0);
        win.y = Math.max(specifiedY, TITLEBAR_HEIGHT);
      }
    }

    if (win.isTopLevel) {
      if (win.canvas && (win.canvas.width !== newW || win.canvas.height !== newH)) {
        win.canvas.width = newW;
        win.canvas.height = newH;
        win.canvas.style.width = `${newW}px`;
        win.canvas.style.height = `${newH}px`;
        if (win.shaped || win.overrideRedirect) {
          win.ctx.clearRect(0, 0, newW, newH);
        } else {
          win.ctx.fillStyle = pixelToHex(win.backgroundPixel ?? 0xffffff);
          win.ctx.fillRect(0, 0, newW, newH);
        }
      }
      win.width = newW;
      win.height = newH;
      server.windows = new Map(server.windows);
      server.notifyGeomChange?.();

      const rootY = win.y;
      server.sendToClient(
        client.id,
        serializeConfigureNotify(client.sequenceNumber, req.wid, req.wid, 0, win.x, rootY, win.width, win.height, win.borderWidth, win.overrideRedirect || false, true)
      );
      server.sendEventToMask(win, EVENT_MASKS.StructureNotify, (s) =>
        serializeConfigureNotify(s, req.wid, req.wid, 0, win.x, rootY, win.width, win.height, win.borderWidth, win.overrideRedirect || false, true)
      );
      const parent = server.windows.get(win.parentId);
      if (parent) {
        server.sendEventToMask(parent, EVENT_MASKS.SubstructureNotify, (s) =>
          serializeConfigureNotify(s, parent.id, req.wid, 0, win.x, rootY, win.width, win.height, win.borderWidth, win.overrideRedirect || false, true)
        );
      }
      server.sendEventToMask(win, EVENT_MASKS.Exposure, (s) =>
        serializeExpose(s, req.wid, 0, 0, win.width, win.height)
      );

      for (const childId of win.children) {
        const child = server.windows.get(childId);
        if (child && child.mapped && (child.eventMask & EVENT_MASKS.Exposure)) {
          const childClient = server.clients.get(child.clientId) || client;
          server.sendToClient(childClient.id, serializeExpose(childClient.sequenceNumber, child.id, 0, 0, child.width, child.height));
        }
      }
      return;
    }

    const resized = win.width !== newW || win.height !== newH;
    if (resized) {
      const topWin = server.getTopLevelWindow(win);
      const offset = server.getDrawableOffset(win.id);
      const clearW = Math.max(win.width, newW);
      const clearH = Math.max(win.height, newH);
      win.width = newW;
      win.height = newH;
      if (win.mapped && topWin.canvas && (win.backgroundPixel !== undefined || win.shaped || win.overrideRedirect)) {
        server.withDrawableClip(topWin.ctx, win.id, undefined, () => {
          if (win.shaped || win.overrideRedirect) {
            topWin.ctx.clearRect(offset.x, offset.y, clearW, clearH);
          } else if (win.backgroundPixel !== undefined) {
            topWin.ctx.fillStyle = pixelToHex(win.backgroundPixel);
            topWin.ctx.fillRect(offset.x, offset.y, clearW, clearH);
          }
        });
      }
      server.windows = new Map(server.windows);
    } else {
      win.width = newW;
      win.height = newH;
    }

    server.sendEventToMask(win, EVENT_MASKS.StructureNotify, (s) =>
      serializeConfigureNotify(s, req.wid, req.wid, 0, win.x, win.y, win.width, win.height, win.borderWidth, win.overrideRedirect || false, false)
    );
    if (resized) {
      server.sendEventToMask(win, EVENT_MASKS.Exposure, (s) =>
        serializeExpose(s, req.wid, 0, 0, win.width, win.height)
      );
    }
  },

  CirculateWindow() {},

  GetGeometry(server, req, { client, seq, isLE }) {
    const win = server.windows.get(req.did);
    const pixmap = server.pixmaps.get(req.did);
    const w = new BinaryWriter(32, isLE);
    w.writeCard8(1);
    w.writeCard8(pixmap ? pixmap.depth : 24);
    w.writeCard16(seq);
    w.writeCard32(0);
    w.writeCard32(server.rootWindowId);
    w.writeInt16(win ? win.x : 0);
    w.writeInt16(win ? win.y : 0);
    w.writeCard16(win ? win.width : (pixmap ? pixmap.width : 100));
    w.writeCard16(win ? win.height : (pixmap ? pixmap.height : 100));
    w.writeCard16(win ? win.borderWidth : 0);
    for (let i = 0; i < 10; i++) w.writeCard8(0);
    server.sendToClient(client.id, w.toUint8Array());
  },

  QueryTree(server, req, { client, seq, isLE }) {
    const win = server.windows.get(req.wid);
    const children = win ? win.children : [];
    const w = new BinaryWriter(32 + children.length * 4, isLE);
    w.writeCard8(1);
    w.writeCard8(0);
    w.writeCard16(seq);
    w.writeCard32(children.length);
    w.writeCard32(server.rootWindowId);
    w.writeCard32(win ? win.parentId : 0);
    w.writeCard16(children.length);
    for (let i = 0; i < 14; i++) w.writeCard8(0);
    for (const childId of children) {
      w.writeCard32(childId);
    }
    server.sendToClient(client.id, w.toUint8Array());
  },
};
