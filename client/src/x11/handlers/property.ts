import { OPCODES, EVENT_MASKS } from '../protocol';
import { BinaryWriter } from '../buffer';
import type { X11Property } from '../types';
import { createHandler } from './types';

export const handleInternAtom = createHandler(
  OPCODES.InternAtom,
  'InternAtom',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const onlyIfExists = dataByte !== 0;
        const nameLen = reader.readCard16();
        reader.skip(2); // Unused
        const name = reader.readString(nameLen);
        const atomId = server.atoms.intern(name, onlyIfExists);

        const w = new BinaryWriter(32, isLE);
        w.writeCard8(1);
        w.writeCard8(0);
        w.writeCard16(seq);
        w.writeCard32(0);
        w.writeCard32(atomId);
        for (let i = 0; i < 20; i++) w.writeCard8(0);
        server.sendToClient(client.id, w.toUint8Array());
  }
);

export const handleGetAtomName = createHandler(
  OPCODES.GetAtomName,
  'GetAtomName',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const atomId = reader.readCard32();
        const name = server.atoms.getName(atomId) || '';
        const nameLen = name.length;
        const padLen = (4 - (nameLen % 4)) % 4;
        const extraWords = (nameLen + padLen) / 4;

        const w = new BinaryWriter(32 + nameLen + padLen, isLE);
        w.writeCard8(1);
        w.writeCard8(0);
        w.writeCard16(seq);
        w.writeCard32(extraWords);
        w.writeCard16(nameLen);
        for (let i = 0; i < 22; i++) w.writeCard8(0);
        w.writeString(name);
        for (let i = 0; i < padLen; i++) w.writeCard8(0);
        server.sendToClient(client.id, w.toUint8Array());
  }
);

export const handleChangeProperty = createHandler(
  OPCODES.ChangeProperty,
  'ChangeProperty',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const mode = dataByte; // 0 Replace, 1 Prepend, 2 Append
        const wid = reader.readCard32();
        const propertyAtom = reader.readCard32();
        const typeAtom = reader.readCard32();
        const format = reader.readCard8();
        reader.skip(3); // Unused
        const length = reader.readCard32();

        const byteLen = length * (format / 8);
        const propData = reader.readBytes(byteLen);

        const win = server.windows.get(wid);
        if (win) {
          let finalData = propData;
          if (mode === 1 /* Prepend */) {
            const existing = win.properties.get(propertyAtom);
            if (existing && existing.type === typeAtom && existing.format === format) {
              const combined = new Uint8Array(propData.length + existing.data.length);
              combined.set(propData);
              combined.set(existing.data, propData.length);
              finalData = combined;
            }
          } else if (mode === 2 /* Append */) {
            const existing = win.properties.get(propertyAtom);
            if (existing && existing.type === typeAtom && existing.format === format) {
              const combined = new Uint8Array(existing.data.length + propData.length);
              combined.set(existing.data);
              combined.set(propData, existing.data.length);
              finalData = combined;
            }
          }

          const prop: X11Property = {
            type: typeAtom,
            format,
            data: finalData,
          };
          win.properties.set(propertyAtom, prop);
          server.notifyPropertyChange(win, propertyAtom, 0);

          // Check if virtual clipboard window received data copied from an app (supports text, PNG, and INCR)
          if (wid === server.clipboardWindowId) {
            if (server.handleClipboardPropertyChange) {
              server.handleClipboardPropertyChange(client.id, propertyAtom, typeAtom, finalData);
            } else {
              const text = new TextDecoder('utf-8').decode(finalData);
              server.onAppCopiedText(text);
            }
          }

          // Check if WM_NAME or _NET_WM_NAME
          const propName = server.atoms.getName(propertyAtom);
          if (propName === 'WM_NAME' || propName === '_NET_WM_NAME') {
            const title = new TextDecoder('utf-8').decode(finalData);
            win.title = title;
            server.windows = new Map(server.windows);
            server.addLog(`Updated Window Title: "${title}" (0x${wid.toString(16)})`, 'x11');
          }

          // Check WM_PROTOCOLS for WM_DELETE_WINDOW and WM_TAKE_FOCUS
          if (propName === 'WM_PROTOCOLS') {
            const wmDeleteAtom = server.atoms.getId('WM_DELETE_WINDOW');
            const wmTakeFocusAtom = server.atoms.getId('WM_TAKE_FOCUS');
            if (format === 32) {
              const dv = new DataView(finalData.buffer, finalData.byteOffset, finalData.byteLength);
              for (let i = 0; i < finalData.byteLength; i += 4) {
                const atomVal = dv.getUint32(i, isLE);
                if (wmDeleteAtom && atomVal === wmDeleteAtom) {
                  win.supportsWmDelete = true;
                }
                if (wmTakeFocusAtom && atomVal === wmTakeFocusAtom) {
                  win.supportsWmTakeFocus = true;
                }
              }
            }
          }
        }
  }
);

export const handleDeleteProperty = createHandler(
  OPCODES.DeleteProperty,
  'DeleteProperty',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const wid = reader.readCard32();
        const propertyAtom = reader.readCard32();
        const win = server.windows.get(wid);
        if (win) {
          const existed = win.properties.delete(propertyAtom);
          if (existed) {
            server.notifyPropertyChange(win, propertyAtom, 1);
            const propName = server.atoms.getName(propertyAtom);
            if (propName === 'WM_NAME' || propName === '_NET_WM_NAME') {
              win.title = '';
              server.windows = new Map(server.windows);
            }
          }
        }
  }
);

export const handleGetProperty = createHandler(
  OPCODES.GetProperty,
  'GetProperty',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const _delete = dataByte !== 0;
        const wid = reader.readCard32();
        const propertyAtom = reader.readCard32();
        const _typeAtom = reader.readCard32();
        const longOffset = reader.readCard32();
        const longLength = reader.readCard32();

        const win = server.windows.get(wid);
        const prop = win?.properties.get(propertyAtom);

        if (!prop) {
          // Property not found reply
          const w = new BinaryWriter(32, isLE);
          w.writeCard8(1);
          w.writeCard8(0); // format 0
          w.writeCard16(seq);
          w.writeCard32(0); // Extra length
          w.writeCard32(0); // Type None
          w.writeCard32(0); // Bytes after
          w.writeCard32(0); // Value len
          for (let i = 0; i < 12; i++) w.writeCard8(0);
          server.sendToClient(client.id, w.toUint8Array());
          return;
        }

        const startByte = longOffset * 4;
        const maxBytes = longLength * 4;
        const slice = prop.data.subarray(startByte, startByte + maxBytes);
        const padLen = (4 - (slice.length % 4)) % 4;
        const extraWords = (slice.length + padLen) / 4;
        const valueUnits = slice.length / (prop.format / 8);
        const bytesAfter = Math.max(0, prop.data.length - (startByte + slice.length));

        const w = new BinaryWriter(32 + slice.length + padLen, isLE);
        w.writeCard8(1);
        w.writeCard8(prop.format);
        w.writeCard16(seq);
        w.writeCard32(extraWords);
        w.writeCard32(prop.type);
        w.writeCard32(bytesAfter);
        w.writeCard32(valueUnits);
        for (let i = 0; i < 12; i++) w.writeCard8(0);
        w.writeBytes(slice);
        for (let i = 0; i < padLen; i++) w.writeCard8(0);
        server.sendToClient(client.id, w.toUint8Array());

        if (_delete && bytesAfter === 0 && win) {
          win.properties.delete(propertyAtom);
          server.notifyPropertyChange(win, propertyAtom, 1);
        }
  }
);

export const handleListProperties = createHandler(
  OPCODES.ListProperties,
  'ListProperties',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const wid = reader.readCard32();
        const win = server.windows.get(wid);
        const atoms = win ? Array.from(win.properties.keys()) : [];
        const nAtoms = atoms.length;

        const w = new BinaryWriter(32 + nAtoms * 4, isLE);
        w.writeCard8(1); // Reply
        w.writeCard8(0); // Pad
        w.writeCard16(seq);
        w.writeCard32(nAtoms); // extra words
        w.writeCard16(nAtoms);
        for (let i = 0; i < 22; i++) w.writeCard8(0);
        for (const atom of atoms) {
          w.writeCard32(atom);
        }
        server.sendToClient(client.id, w.toUint8Array());
  }
);

export const handleRotateProperties = createHandler(OPCODES.RotateProperties, 'RotateProperties', () => {});

export const handleSetSelectionOwner = createHandler(
  OPCODES.SetSelectionOwner,
  'SetSelectionOwner',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const owner = reader.readCard32();
        const selection = reader.readCard32();
        const time = reader.readCard32();
        if (owner === 0) {
          server.selections.delete(selection);
        } else {
          server.selections.set(selection, { owner, time });

          // If an X11 app claims clipboard ownership, request the content to sync to host clipboard
          if (owner !== server.clipboardWindowId) {
            const clipAtom = server.atoms.getId('CLIPBOARD');
            if (selection === clipAtom || selection === 1 /* PRIMARY */) {
              const ownerWin = server.windows.get(owner);
              if (ownerWin) {
                const ownerClient = server.clients.get(ownerWin.clientId);
                if (ownerClient) {
                  const utf8Atom = server.atoms.getId('UTF8_STRING') || 31;
                  const xSvelteClipProp = server.atoms.intern('X_SVELTE_CLIPBOARD', false);
                  const writer = new BinaryWriter(32, isLE);
                  writer.writeCard8(30); // SelectionRequest
                  writer.writeCard8(0);
                  writer.writeCard16(ownerClient.sequenceNumber);
                  writer.writeCard32(time || Date.now());
                  writer.writeCard32(ownerWin.id);
                  writer.writeCard32(server.clipboardWindowId);
                  writer.writeCard32(selection);
                  writer.writeCard32(utf8Atom);
                  writer.writeCard32(xSvelteClipProp);
                  for (let i = 0; i < 4; i++) writer.writeCard8(0);
                  server.sendToClient(ownerClient.id, writer.toUint8Array());
                }
              }
            }
          }
        }
  }
);
export const handleGetSelectionOwner = createHandler(
  OPCODES.GetSelectionOwner,
  'GetSelectionOwner',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const selection = reader.readCard32();
        const sel = server.selections.get(selection);
        const owner = sel ? sel.owner : 0;
        const w = new BinaryWriter(32, isLE);
        w.writeCard8(1); // Reply
        w.writeCard8(0);
        w.writeCard16(seq);
        w.writeCard32(0); // Extra length = 0
        w.writeCard32(owner);
        for (let i = 0; i < 20; i++) w.writeCard8(0);
        server.sendToClient(client.id, w.toUint8Array());
  }
);
export const handleConvertSelection = createHandler(
  OPCODES.ConvertSelection,
  'ConvertSelection',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const requestor = reader.readCard32();
        const selection = reader.readCard32();
        const target = reader.readCard32();
        const property = reader.readCard32();
        const time = reader.readCard32();

        const sel = server.selections.get(selection);
        if (sel && sel.owner !== 0) {
          if (sel.owner === server.clipboardWindowId) {
            server.handleHostClipboardConversion(client, isLE, seq, time, requestor, selection, target, property);
            return;
          }
          const ownerWin = server.windows.get(sel.owner);
          if (ownerWin) {
            const ownerClient = server.clients.get(ownerWin.clientId);
            if (ownerClient) {
              const writer = new BinaryWriter(32, isLE);
              writer.writeCard8(30); // SelectionRequest
              writer.writeCard8(0);
              writer.writeCard16(ownerClient.sequenceNumber);
              writer.writeCard32(time);
              writer.writeCard32(ownerWin.id);
              writer.writeCard32(requestor);
              writer.writeCard32(selection);
              writer.writeCard32(target);
              writer.writeCard32(property);
              for (let i = 0; i < 4; i++) writer.writeCard8(0);
              server.sendToClient(ownerClient.id, writer.toUint8Array());
              return;
            }
          }
        }

        // Fallback: Notify requestor that selection conversion failed (property = None)
        const writer = new BinaryWriter(32, isLE);
        writer.writeCard8(31); // SelectionNotify
        writer.writeCard8(0);
        writer.writeCard16(seq);
        writer.writeCard32(time);
        writer.writeCard32(requestor);
        writer.writeCard32(selection);
        writer.writeCard32(target);
        writer.writeCard32(0); // None
        for (let i = 0; i < 8; i++) writer.writeCard8(0);
        server.sendToClient(client.id, writer.toUint8Array());
  }
);

export const propertyHandlers = [
  handleInternAtom,
  handleGetAtomName,
  handleChangeProperty,
  handleDeleteProperty,
  handleGetProperty,
  handleListProperties,
  handleRotateProperties,
  handleSetSelectionOwner,
  handleGetSelectionOwner,
  handleConvertSelection,
];
