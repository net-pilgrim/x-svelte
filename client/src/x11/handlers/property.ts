import { BinaryWriter } from '../buffer';
import type { PropertyRequest } from '../requests';
import type { X11Property } from '../types';
import type { TypedHandlerMap } from './types';

export const propertyHandlerMap: TypedHandlerMap<PropertyRequest> = {
  InternAtom(server, req, { client, seq, isLE }) {
    const atomId = server.atoms.intern(req.name, req.onlyIfExists);
    const w = new BinaryWriter(32, isLE);
    w.writeCard8(1);
    w.writeCard8(0);
    w.writeCard16(seq);
    w.writeCard32(0);
    w.writeCard32(atomId);
    for (let i = 0; i < 20; i++) w.writeCard8(0);
    server.sendToClient(client.id, w.toUint8Array());
  },

  GetAtomName(server, req, { client, seq, isLE }) {
    const name = server.atoms.getName(req.atomId) || '';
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
  },

  ChangeProperty(server, req, { client, isLE }) {
    const win = server.windows.get(req.wid);
    if (!win) return;

    let finalData = req.data;
    if (req.mode === 1 /* Prepend */) {
      const existing = win.properties.get(req.propertyAtom);
      if (existing && existing.type === req.typeAtom && existing.format === req.format) {
        const combined = new Uint8Array(req.data.length + existing.data.length);
        combined.set(req.data);
        combined.set(existing.data, req.data.length);
        finalData = combined;
      }
    } else if (req.mode === 2 /* Append */) {
      const existing = win.properties.get(req.propertyAtom);
      if (existing && existing.type === req.typeAtom && existing.format === req.format) {
        const combined = new Uint8Array(existing.data.length + req.data.length);
        combined.set(existing.data);
        combined.set(req.data, existing.data.length);
        finalData = combined;
      }
    }

    const prop: X11Property = { type: req.typeAtom, format: req.format, data: finalData };
    win.properties.set(req.propertyAtom, prop);
    server.notifyPropertyChange(win, req.propertyAtom, 0);

    if (req.wid === server.clipboardWindowId) {
      if (server.handleClipboardPropertyChange) {
        server.handleClipboardPropertyChange(client.id, req.propertyAtom, req.typeAtom, finalData);
      } else {
        server.onAppCopiedText(new TextDecoder('utf-8').decode(finalData));
      }
    }

    const propName = server.atoms.getName(req.propertyAtom);
    if (propName === 'WM_NAME' || propName === '_NET_WM_NAME') {
      const title = new TextDecoder('utf-8').decode(finalData);
      win.title = title;
      server.windows = new Map(server.windows);
      server.addLog(`Updated Window Title: "${title}" (0x${req.wid.toString(16)})`, 'x11');
    }

    if (propName === 'WM_PROTOCOLS' && req.format === 32) {
      const wmDeleteAtom = server.atoms.getId('WM_DELETE_WINDOW');
      const wmTakeFocusAtom = server.atoms.getId('WM_TAKE_FOCUS');
      const dv = new DataView(finalData.buffer, finalData.byteOffset, finalData.byteLength);
      for (let i = 0; i < finalData.byteLength; i += 4) {
        const atomVal = dv.getUint32(i, isLE);
        if (wmDeleteAtom && atomVal === wmDeleteAtom) win.supportsWmDelete = true;
        if (wmTakeFocusAtom && atomVal === wmTakeFocusAtom) win.supportsWmTakeFocus = true;
      }
    }

    if (propName === 'WM_TRANSIENT_FOR' && req.format === 32 && finalData.byteLength >= 4) {
      const dv = new DataView(finalData.buffer, finalData.byteOffset, finalData.byteLength);
      const parentWid = dv.getUint32(0, isLE);
      win.transientFor = parentWid && parentWid !== req.wid ? parentWid : undefined;
    }
  },

  DeleteProperty(server, req) {
    const win = server.windows.get(req.wid);
    if (!win) return;
    if (!win.properties.delete(req.propertyAtom)) return;
    server.notifyPropertyChange(win, req.propertyAtom, 1);
    const propName = server.atoms.getName(req.propertyAtom);
    if (propName === 'WM_NAME' || propName === '_NET_WM_NAME') {
      win.title = '';
      server.windows = new Map(server.windows);
    }
    if (propName === 'WM_TRANSIENT_FOR') {
      win.transientFor = undefined;
    }
  },

  GetProperty(server, req, { client, seq, isLE }) {
    const win = server.windows.get(req.wid);
    const prop = win?.properties.get(req.propertyAtom);

    if (!prop) {
      const w = new BinaryWriter(32, isLE);
      w.writeCard8(1);
      w.writeCard8(0);
      w.writeCard16(seq);
      w.writeCard32(0);
      w.writeCard32(0);
      w.writeCard32(0);
      w.writeCard32(0);
      for (let i = 0; i < 12; i++) w.writeCard8(0);
      server.sendToClient(client.id, w.toUint8Array());
      return;
    }

    const startByte = req.longOffset * 4;
    const maxBytes = req.longLength * 4;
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

    if (req.deleteProp && bytesAfter === 0 && win) {
      win.properties.delete(req.propertyAtom);
      server.notifyPropertyChange(win, req.propertyAtom, 1);
    }
  },

  ListProperties(server, req, { client, seq, isLE }) {
    const win = server.windows.get(req.wid);
    const atoms = win ? Array.from(win.properties.keys()) : [];
    const w = new BinaryWriter(32 + atoms.length * 4, isLE);
    w.writeCard8(1);
    w.writeCard8(0);
    w.writeCard16(seq);
    w.writeCard32(atoms.length);
    w.writeCard16(atoms.length);
    for (let i = 0; i < 22; i++) w.writeCard8(0);
    for (const atom of atoms) w.writeCard32(atom);
    server.sendToClient(client.id, w.toUint8Array());
  },

  RotateProperties() {},

  SetSelectionOwner(server, req, { isLE }) {
    if (req.owner === 0) {
      server.selections.delete(req.selection);
      return;
    }
    server.selections.set(req.selection, { owner: req.owner, time: req.time });

    if (req.owner !== server.clipboardWindowId) {
      const clipAtom = server.atoms.getId('CLIPBOARD');
      if (req.selection === clipAtom || req.selection === 1 /* PRIMARY */) {
        const ownerWin = server.windows.get(req.owner);
        const ownerClient = ownerWin ? server.clients.get(ownerWin.clientId) : undefined;
        if (ownerWin && ownerClient) {
          const utf8Atom = server.atoms.getId('UTF8_STRING') || 31;
          const xSvelteClipProp = server.atoms.intern('X_SVELTE_CLIPBOARD', false);
          const writer = new BinaryWriter(32, isLE);
          writer.writeCard8(30); // SelectionRequest
          writer.writeCard8(0);
          writer.writeCard16(ownerClient.sequenceNumber);
          writer.writeCard32(req.time || Date.now());
          writer.writeCard32(ownerWin.id);
          writer.writeCard32(server.clipboardWindowId);
          writer.writeCard32(req.selection);
          writer.writeCard32(utf8Atom);
          writer.writeCard32(xSvelteClipProp);
          for (let i = 0; i < 4; i++) writer.writeCard8(0);
          server.sendToClient(ownerClient.id, writer.toUint8Array());
        }
      }
    }
  },

  GetSelectionOwner(server, req, { client, seq, isLE }) {
    const sel = server.selections.get(req.selection);
    const w = new BinaryWriter(32, isLE);
    w.writeCard8(1);
    w.writeCard8(0);
    w.writeCard16(seq);
    w.writeCard32(0);
    w.writeCard32(sel ? sel.owner : 0);
    for (let i = 0; i < 20; i++) w.writeCard8(0);
    server.sendToClient(client.id, w.toUint8Array());
  },

  ConvertSelection(server, req, { client, seq, isLE }) {
    const sel = server.selections.get(req.selection);
    if (sel && sel.owner !== 0) {
      if (sel.owner === server.clipboardWindowId) {
        server.handleHostClipboardConversion(client, isLE, seq, req.time, req.requestor, req.selection, req.target, req.property);
        return;
      }
      const ownerWin = server.windows.get(sel.owner);
      const ownerClient = ownerWin ? server.clients.get(ownerWin.clientId) : undefined;
      if (ownerWin && ownerClient) {
        const writer = new BinaryWriter(32, isLE);
        writer.writeCard8(30); // SelectionRequest
        writer.writeCard8(0);
        writer.writeCard16(ownerClient.sequenceNumber);
        writer.writeCard32(req.time);
        writer.writeCard32(ownerWin.id);
        writer.writeCard32(req.requestor);
        writer.writeCard32(req.selection);
        writer.writeCard32(req.target);
        writer.writeCard32(req.property);
        for (let i = 0; i < 4; i++) writer.writeCard8(0);
        server.sendToClient(ownerClient.id, writer.toUint8Array());
        return;
      }
    }

    const writer = new BinaryWriter(32, isLE);
    writer.writeCard8(31); // SelectionNotify
    writer.writeCard8(0);
    writer.writeCard16(seq);
    writer.writeCard32(req.time);
    writer.writeCard32(req.requestor);
    writer.writeCard32(req.selection);
    writer.writeCard32(req.target);
    writer.writeCard32(0); // None
    for (let i = 0; i < 8; i++) writer.writeCard8(0);
    server.sendToClient(client.id, writer.toUint8Array());
  },
};
