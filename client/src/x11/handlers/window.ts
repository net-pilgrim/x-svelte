import {
  OPCODES,
  EVENT_MASKS,
  serializeConfigureNotify,
  serializeExpose,
  serializeMapNotify,
  serializeUnmapNotify,
  serializeReparentNotify,
  buildReplyPacket,
} from '../protocol';
import { BinaryWriter } from '../buffer';
import { pixelToHex } from '../render';
import { svgClearArea } from '../svg';
import type { X11Window } from '../types';
import { TITLEBAR_HEIGHT } from '../constants';
import { createHandler } from './types';

export const handleCreateWindow = createHandler(
  OPCODES.CreateWindow,
  'CreateWindow',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const depth = dataByte;
        const wid = reader.readCard32();
        const parentId = reader.readCard32();
        const x = reader.readInt16();
        const y = reader.readInt16();
        const width = reader.readCard16();
        const height = reader.readCard16();
        const borderWidth = reader.readCard16();
        const windowClass = reader.readCard16();
        const visual = reader.readCard32();
        const valueMask = reader.readCard32();

        let eventMask = 0;
        let backgroundPixel = 0x00ffffff; // default white
        let overrideRedirect = false;
        let bit = 1;
        // Parse attributes according to valueMask
        for (let i = 0; i < 15; i++) {
          if (valueMask & bit) {
            const val = reader.readCard32();
            if (bit === 0x0002) {
              // CWBackPixel
              backgroundPixel = val;
            } else if (bit === 0x0200) {
              // CWOverrideRedirect = 1 << 9
              overrideRedirect = (val & 1) !== 0;
            } else if (bit === 0x0800) {
              // CWEventMask = 1 << 11
              eventMask = val;
            }
          }
          bit <<= 1;
        }

        const isTopLevel = parentId === server.rootWindowId;
        const finalW = Math.max(width, 1);
        const finalH = Math.max(height, 1);
        const canvas = document.createElement('canvas');
        canvas.width = finalW;
        canvas.height = finalH;
        const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
        if (!overrideRedirect) {
          ctx.fillStyle = pixelToHex(backgroundPixel);
          ctx.fillRect(0, 0, finalW, finalH);
        }

        const initialX = isTopLevel && !overrideRedirect
          ? (x > 0 || y > 0 ? Math.max(x, 0) : 60 + (server.windows.size * 30) % 300)
          : x;
        const initialY = isTopLevel && !overrideRedirect
          ? (x > 0 || y > 0 ? Math.max(y, TITLEBAR_HEIGHT) : 60 + (server.windows.size * 30) % 200)
          : y;

        const win: X11Window = {
          id: wid,
          clientId: client.id,
          parentId,
          children: [],
          x: initialX,
          y: initialY,
          width: finalW,
          height: finalH,
          depth,
          borderWidth,
          windowClass,
          backgroundPixel,
          mapped: false,
          eventMask,
          allEventMasks: eventMask,
          clientEventMasks: new Map([[client.id, eventMask]]),
          properties: new Map(),
          title: `X11 Window 0x${wid.toString(16)}`,
          canvas,
          ctx,
          isTopLevel,
          overrideRedirect,
          shaped: false,
          zIndex: overrideRedirect ? 9999 : ++server.nextZIndex,
          svgNodes: [],
        };

        if (isTopLevel) {
          const extentsAtom = server.atoms.getId('_NET_FRAME_EXTENTS');
          const cardinalAtom = server.atoms.getId('CARDINAL') || 6;
          if (extentsAtom) {
            const extBuf = new Uint8Array(16);
            const extDv = new DataView(extBuf.buffer);
            extDv.setUint32(0, 0, true); // left
            extDv.setUint32(4, 0, true); // right
            extDv.setUint32(8, overrideRedirect ? 0 : TITLEBAR_HEIGHT, true); // top
            extDv.setUint32(12, 0, true); // bottom
            win.properties.set(extentsAtom, {
              type: cardinalAtom,
              format: 32,
              data: extBuf,
            });
          }
        }

        server.windows.set(wid, win);
        const parent = server.windows.get(parentId);
        if (parent) {
          parent.children.push(wid);
        }

        server.windows = new Map(server.windows);
        server.addLog(`CreateWindow 0x${wid.toString(16)} (${win.width}x${win.height}) parent=0x${parentId.toString(16)} top=${isTopLevel}`, 'x11');
  }
);

export const handleChangeWindowAttributes = createHandler(
  OPCODES.ChangeWindowAttributes,
  'ChangeWindowAttributes',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const wid = reader.readCard32();
        const valueMask = reader.readCard32();
        const win = server.windows.get(wid);
        let bit = 1;
        for (let i = 0; i < 15; i++) {
          if (valueMask & bit) {
            const val = reader.readCard32();
            if (win) {
              if (bit === 0x0002) {
                // CWBackPixel
                win.backgroundPixel = val;
              } else if (bit === 0x0200) {
                // CWOverrideRedirect = 1 << 9
                win.overrideRedirect = (val & 1) !== 0;
              } else if (bit === 0x0800) {
                // EventMask
                if (!win.clientEventMasks) {
                  win.clientEventMasks = new Map();
                }
                win.clientEventMasks.set(client.id, val);
                if (client.id === win.clientId) {
                  win.eventMask = val;
                }
                let combined = 0;
                for (const m of win.clientEventMasks.values()) {
                  combined |= m;
                }
                win.allEventMasks = combined;
              }
            }
          }
          bit <<= 1;
        }
  }
);

export const handleGetWindowAttributes = createHandler(
  OPCODES.GetWindowAttributes,
  'GetWindowAttributes',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const wid = reader.readCard32();
        const win = server.windows.get(wid);
        const w = new BinaryWriter(44, isLE);
        w.writeCard8(1); // Reply
        w.writeCard8(win?.mapped ? 2 : 0); // Backing store Always=2
        w.writeCard16(seq);
        w.writeCard32(3); // Additional 4-byte words: (44-32)/4 = 3
        w.writeCard32(server.rootVisualId); // Visual
        w.writeCard16(1); // Class InputOutput
        w.writeCard8(0); // Bit gravity
        w.writeCard8(0); // Win gravity
        w.writeCard32(0xffffffff); // Backing planes
        w.writeCard32(0); // Backing pixel
        w.writeCard8(1); // Save under
        w.writeCard8(1); // Map is installed
        w.writeCard8(win?.mapped ? 2 : 0); // Map state (2 = IsViewable)
        w.writeCard8(win?.overrideRedirect ? 1 : 0); // Override redirect
        w.writeCard32(server.defaultColormapId); // Colormap
        w.writeCard32(win?.allEventMasks || 0); // All event masks
        w.writeCard32(win?.clientEventMasks?.get(client.id) ?? win?.eventMask ?? 0); // Your event mask
        w.writeCard16(0); // Do not propagate
        w.writeCard16(0); // Unused
        server.sendToClient(client.id, w.toUint8Array());
  }
);

export const handleDestroyWindow = createHandler(
  OPCODES.DestroyWindow,
  'DestroyWindow',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const wid = reader.readCard32();
        server.destroyWindowInternal(wid);
        server.windows = new Map(server.windows);
        server.addLog(`DestroyWindow 0x${wid.toString(16)}`, 'x11');
  }
);

export const handleDestroySubwindows = createHandler(
  OPCODES.DestroySubwindows,
  'DestroySubwindows',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const wid = reader.readCard32();
        const win = server.windows.get(wid);
        if (win) {
          for (const childId of [...win.children]) {
            server.destroyWindowInternal(childId);
          }
          win.children = [];
          server.windows = new Map(server.windows);
          server.addLog(`DestroySubwindows 0x${wid.toString(16)}`, 'x11');
        }
  }
);

export const handleReparentWindow = createHandler(
  OPCODES.ReparentWindow,
  'ReparentWindow',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const wid = reader.readCard32();
        const parentId = reader.readCard32();
        const x = reader.readInt16();
        const y = reader.readInt16();

        const win = server.windows.get(wid);
        const oldParent = win ? server.windows.get(win.parentId) : null;
        const newParent = server.windows.get(parentId);

        if (win && newParent) {
          if (oldParent) {
            oldParent.children = oldParent.children.filter((id) => id !== wid);
          }
          if (!newParent.children.includes(wid)) {
            newParent.children.push(wid);
          }
          win.parentId = parentId;
          win.x = x;
          win.y = y;
          win.isTopLevel = parentId === server.rootWindowId;

          server.windows = new Map(server.windows);

          if (win.eventMask & EVENT_MASKS.StructureNotify) {
            server.sendToClient(
              client.id,
              serializeReparentNotify(seq, wid, wid, parentId, x, y, false)
            );
          }
          if (newParent.eventMask & EVENT_MASKS.SubstructureNotify) {
            server.sendToClient(
              client.id,
              serializeReparentNotify(seq, newParent.id, wid, parentId, x, y, false)
            );
          }
          server.addLog(`ReparentWindow 0x${wid.toString(16)} -> parent 0x${parentId.toString(16)} (+${x},+${y}) top=${win.isTopLevel}`, 'x11');
        }
  }
);

export const handleMapWindow = createHandler(
  OPCODES.MapWindow,
  'MapWindow',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const wid = reader.readCard32();
        const win = server.windows.get(wid);
        if (win) {
          win.mapped = true;
          server.windows = new Map(server.windows);
          server.addLog(`MapWindow 0x${wid.toString(16)} "${win.title}"`, 'x11');

          // Send synthetic ConfigureNotify for top-level windows so the client knows its root coordinates
          if (win.isTopLevel && !win.overrideRedirect) {
            if (win.y < TITLEBAR_HEIGHT) {
              win.y = TITLEBAR_HEIGHT;
            }
            const rootY = win.y;
            server.sendToClient(
              client.id,
              serializeConfigureNotify(client.sequenceNumber, wid, wid, 0, win.x, rootY, win.width, win.height, win.borderWidth, win.overrideRedirect || false, true)
            );
            server.sendEventToMask(win, EVENT_MASKS.StructureNotify, (s) =>
              serializeConfigureNotify(s, wid, wid, 0, win.x, rootY, win.width, win.height, win.borderWidth, win.overrideRedirect || false, true)
            );
            const parent = server.windows.get(win.parentId);
            if (parent) {
              server.sendEventToMask(parent, EVENT_MASKS.SubstructureNotify, (s) =>
                serializeConfigureNotify(s, parent.id, wid, 0, win.x, rootY, win.width, win.height, win.borderWidth, win.overrideRedirect || false, true)
              );
            }
            server.focusWindow(wid);
          }

          if (win.isTopLevel) {
            const extentsAtom = server.atoms.getId('_NET_FRAME_EXTENTS');
            const cardinalAtom = server.atoms.getId('CARDINAL') || 6;
            if (extentsAtom) {
              const extBuf = new Uint8Array(16);
              const extDv = new DataView(extBuf.buffer);
              extDv.setUint32(0, 0, true); // left
              extDv.setUint32(4, 0, true); // right
              extDv.setUint32(8, win.overrideRedirect ? 0 : TITLEBAR_HEIGHT, true); // top
              extDv.setUint32(12, 0, true); // bottom
              win.properties.set(extentsAtom, {
                type: cardinalAtom,
                format: 32,
                data: extBuf,
              });
              server.notifyPropertyChange(win, extentsAtom, 0);
            }

            if (!win.overrideRedirect) {
              const wmStateAtom = server.atoms.intern('WM_STATE');
              const stateBuf = new Uint8Array(8);
              const stateDv = new DataView(stateBuf.buffer);
              stateDv.setUint32(0, 1, true); // NormalState = 1
              stateDv.setUint32(4, 0, true); // Icon window = 0
              win.properties.set(wmStateAtom, {
                type: wmStateAtom,
                format: 32,
                data: stateBuf,
              });
              server.notifyPropertyChange(win, wmStateAtom, 0);
            }
          }

          // Send MapNotify if requested
          server.sendEventToMask(win, EVENT_MASKS.StructureNotify, (s) =>
            serializeMapNotify(s, wid, wid, false)
          );

          // Send Expose event so application paints
          server.sendEventToMask(win, EVENT_MASKS.Exposure, (s) =>
            serializeExpose(s, wid, 0, 0, win.width, win.height)
          );
        }
  }
);

export const handleMapSubwindows = createHandler(
  OPCODES.MapSubwindows,
  'MapSubwindows',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const wid = reader.readCard32();
        const win = server.windows.get(wid);
        if (win) {
          for (const childId of win.children) {
            const child = server.windows.get(childId);
            if (child) {
              child.mapped = true;
              if (child.eventMask & EVENT_MASKS.StructureNotify) {
                server.sendToClient(client.id, serializeMapNotify(seq, child.id, child.id, false));
              }
              if (child.eventMask & EVENT_MASKS.Exposure) {
                server.sendToClient(client.id, serializeExpose(seq, child.id, 0, 0, child.width, child.height));
              }
            }
          }
          server.windows = new Map(server.windows);
          server.addLog(`MapSubwindows on 0x${wid.toString(16)} (${win.children.length} subwindows)`, 'x11');
        }
  }
);

export const handleUnmapWindow = createHandler(
  OPCODES.UnmapWindow,
  'UnmapWindow',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const wid = reader.readCard32();
        const win = server.windows.get(wid);
        if (win) {
          win.mapped = false;
          if (server.activeWindowId === wid) {
            server.activeWindowId = null;
          }
          if (server.inputFocusWindowId === wid) {
            server.inputFocusWindowId = null;
          }
          if (server.lastHoverWindowId === wid) {
            server.lastHoverWindowId = null;
          }
          server.windows = new Map(server.windows);
          server.sendEventToMask(win, EVENT_MASKS.StructureNotify, (s) =>
            serializeUnmapNotify(s, wid, wid, false)
          );
          server.addLog(`UnmapWindow 0x${wid.toString(16)}`, 'x11');
        }
  }
);

export const handleUnmapSubwindows = createHandler(
  OPCODES.UnmapSubwindows,
  'UnmapSubwindows',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const wid = reader.readCard32();
        const win = server.windows.get(wid);
        if (win) {
          for (const childId of win.children) {
            const child = server.windows.get(childId);
            if (child && child.mapped) {
              child.mapped = false;
              if (server.activeWindowId === child.id) {
                server.activeWindowId = null;
              }
              if (server.inputFocusWindowId === child.id) {
                server.inputFocusWindowId = null;
              }
              if (child.eventMask & EVENT_MASKS.StructureNotify) {
                server.sendToClient(client.id, serializeUnmapNotify(seq, child.id, child.id, false));
              }
            }
          }
          server.windows = new Map(server.windows);
          server.addLog(`UnmapSubwindows 0x${wid.toString(16)}`, 'x11');
        }
  }
);

export const handleConfigureWindow = createHandler(
  OPCODES.ConfigureWindow,
  'ConfigureWindow',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const wid = reader.readCard32();
        const valueMask = reader.readCard16();
        reader.skip(2); // Unused

        const win = server.windows.get(wid);
        if (win) {
          let bit = 1;
          let newW = win.width;
          let newH = win.height;
          let reqX: number | undefined;
          let reqY: number | undefined;
          for (let i = 0; i < 7; i++) {
            if (valueMask & bit) {
              const rawVal = reader.readCard32();
              const val = rawVal >= 0x80000000 ? rawVal - 0x100000000 : rawVal;
              if (bit === 1) reqX = val;
              else if (bit === 2) reqY = val;
              else if (bit === 4) newW = Math.max(rawVal, 1);
              else if (bit === 8) newH = Math.max(rawVal, 1);
              else if (bit === 16) win.borderWidth = rawVal;
            }
            bit <<= 1;
          }

          if (win.overrideRedirect) {
            if (reqX !== undefined) win.x = reqX;
            if (reqY !== undefined) win.y = reqY;
          } else if (!win.mapped) {
            // Top-level unmapped window: only apply requested (x, y) if a non-zero position was specified.
            // Many toolkits (Tk, Xt) pass (0,0) when only resizing or when position is unspecified.
            if (reqX !== undefined || reqY !== undefined) {
              const specifiedX = reqX ?? win.x;
              const specifiedY = reqY ?? win.y;
              if (specifiedX > 0 || specifiedY > 0) {
                win.x = Math.max(specifiedX, 0);
                win.y = Math.max(specifiedY, TITLEBAR_HEIGHT);
              }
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
            win.svgNodes = [];
            win.width = newW;
            win.height = newH;
            server.windows = new Map(server.windows);
            server.notifyGeomChange?.();

            const rootY = win.y;
            server.sendToClient(
              client.id,
              serializeConfigureNotify(client.sequenceNumber, wid, wid, 0, win.x, rootY, win.width, win.height, win.borderWidth, win.overrideRedirect || false, true)
            );
            server.sendEventToMask(win, EVENT_MASKS.StructureNotify, (s) =>
              serializeConfigureNotify(s, wid, wid, 0, win.x, rootY, win.width, win.height, win.borderWidth, win.overrideRedirect || false, true)
            );
            const parent = server.windows.get(win.parentId);
            if (parent) {
              server.sendEventToMask(parent, EVENT_MASKS.SubstructureNotify, (s) =>
                serializeConfigureNotify(s, parent.id, wid, 0, win.x, rootY, win.width, win.height, win.borderWidth, win.overrideRedirect || false, true)
              );
            }
            server.sendEventToMask(win, EVENT_MASKS.Exposure, (s) =>
              serializeExpose(s, wid, 0, 0, win.width, win.height)
            );

            // Also send Expose to mapped child windows that select Exposure
            for (const childId of win.children) {
              const child = server.windows.get(childId);
              if (child && child.mapped && (child.eventMask & EVENT_MASKS.Exposure)) {
                const childClient = server.clients.get(child.clientId) || client;
                server.sendToClient(
                  childClient.id,
                  serializeExpose(childClient.sequenceNumber, child.id, 0, 0, child.width, child.height)
                );
              }
            }
          } else {
            const topWin = server.getTopLevelWindow(win);
            const offset = server.getDrawableOffset(win.id);
            if (topWin.canvas) {
              if (win.shaped || win.overrideRedirect) {
                topWin.ctx.clearRect(offset.x, offset.y, Math.max(win.width, newW), Math.max(win.height, newH));
              } else {
                topWin.ctx.fillStyle = pixelToHex(win.backgroundPixel ?? topWin.backgroundPixel ?? 0xffffff);
                topWin.ctx.fillRect(offset.x, offset.y, Math.max(win.width, newW), Math.max(win.height, newH));
              }
            }
            svgClearArea(topWin, offset.x, offset.y, Math.max(win.width, newW), Math.max(win.height, newH), win.backgroundPixel ?? 0xffffff);
            win.width = newW;
            win.height = newH;
            server.windows = new Map(server.windows);

            server.sendEventToMask(win, EVENT_MASKS.StructureNotify, (s) =>
              serializeConfigureNotify(s, wid, wid, 0, win.x, win.y, win.width, win.height, win.borderWidth, win.overrideRedirect || false, false)
            );
            server.sendEventToMask(win, EVENT_MASKS.Exposure, (s) =>
              serializeExpose(s, wid, 0, 0, win.width, win.height)
            );
          }
        }
  }
);

export const handleCirculateWindow = createHandler(OPCODES.CirculateWindow, 'CirculateWindow', () => {});

export const handleGetGeometry = createHandler(
  OPCODES.GetGeometry,
  'GetGeometry',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const did = reader.readCard32();
        const win = server.windows.get(did);
        const pixmap = server.pixmaps.get(did);

        const w = new BinaryWriter(32, isLE);
        w.writeCard8(1); // Reply
        w.writeCard8(pixmap ? pixmap.depth : 24); // Depth
        w.writeCard16(seq);
        w.writeCard32(0); // Extra length
        w.writeCard32(server.rootWindowId); // Root
        const geomY = win ? win.y : 0;
        w.writeInt16(win ? win.x : 0);
        w.writeInt16(geomY);
        w.writeCard16(win ? win.width : (pixmap ? pixmap.width : 100));
        w.writeCard16(win ? win.height : (pixmap ? pixmap.height : 100));
        w.writeCard16(win ? win.borderWidth : 0);
        for (let i = 0; i < 10; i++) w.writeCard8(0);
        server.sendToClient(client.id, w.toUint8Array());
  }
);

export const handleQueryTree = createHandler(
  OPCODES.QueryTree,
  'QueryTree',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const wid = reader.readCard32();
        const win = server.windows.get(wid);
        const children = win ? win.children : [];

        const extraWords = children.length;
        const w = new BinaryWriter(32 + children.length * 4, isLE);
        w.writeCard8(1);
        w.writeCard8(0);
        w.writeCard16(seq);
        w.writeCard32(extraWords);
        w.writeCard32(server.rootWindowId);
        w.writeCard32(win ? win.parentId : 0);
        w.writeCard16(children.length);
        for (let i = 0; i < 14; i++) w.writeCard8(0);
        for (const childId of children) {
          w.writeCard32(childId);
        }
        server.sendToClient(client.id, w.toUint8Array());
  }
);

export const windowHandlers = [
  handleCreateWindow,
  handleChangeWindowAttributes,
  handleGetWindowAttributes,
  handleDestroyWindow,
  handleDestroySubwindows,
  handleReparentWindow,
  handleMapWindow,
  handleMapSubwindows,
  handleUnmapWindow,
  handleUnmapSubwindows,
  handleConfigureWindow,
  handleCirculateWindow,
  handleGetGeometry,
  handleQueryTree,
];
