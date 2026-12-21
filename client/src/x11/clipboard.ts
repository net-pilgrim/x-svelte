import type { AtomTable } from './atoms';
import { BinaryWriter } from './buffer';
import { serializePropertyNotify } from './protocol';
import { bytesToBase64 } from './snapshot';
import type { X11ClientConnection, X11Window, XID } from './types';

const MAX_INCR_BYTES = 16 * 1024 * 1024;

export interface IClipboardHost {
  readonly clipboardWindowId: number;
  atoms: AtomTable;
  windows: Map<XID, X11Window>;
  clients: Map<number, X11ClientConnection>;
  selections: Map<number, { owner: number; time: number }>;
  clipboardText: string;
  hostClipboardText: string;
  clipboardImageBytes: Uint8Array | null;
  clipboardImageUrl: string | null;
  sendToClient(clientId: number, data: Uint8Array): void;
  addLog(msg: string, type?: 'info' | 'warn' | 'error' | 'x11'): void;
}

export class X11ClipboardManager {
  private incr = new Map<number, { chunks: Uint8Array[]; typeAtom: number; totalBytes: number }>();

  public reset() {
    this.incr.clear();
  }

  public setHostClipboardText(host: IClipboardHost, text: string) {
    if (typeof text !== 'string') return;
    host.hostClipboardText = text;
    host.clipboardText = text;
    if (text === '') {
      host.clipboardImageBytes = null;
      host.clipboardImageUrl = null;
    }
    const clipAtom = host.atoms.getId('CLIPBOARD') || host.atoms.intern('CLIPBOARD', false);
    const primaryAtom = 1; // XA_PRIMARY
    const now = Date.now();
    host.selections.set(clipAtom, { owner: host.clipboardWindowId, time: now });
    host.selections.set(primaryAtom, { owner: host.clipboardWindowId, time: now });
    host.addLog(`Clipboard synced from host (${text.length} chars)`, 'info');
  }

  public setHostClipboardImage(host: IClipboardHost, pngBytes: Uint8Array) {
    if (!pngBytes || pngBytes.length === 0) return;
    host.clipboardImageBytes = pngBytes;
    host.clipboardImageUrl = `data:image/png;base64,${bytesToBase64(pngBytes)}`;
    const clipAtom = host.atoms.getId('CLIPBOARD') || host.atoms.intern('CLIPBOARD', false);
    host.selections.set(clipAtom, { owner: host.clipboardWindowId, time: Date.now() });
    host.addLog(`Clipboard PNG synced from host (${pngBytes.length} bytes)`, 'info');
  }

  public onAppCopiedText(host: IClipboardHost, text: string) {
    if (!text || text === host.clipboardText) return;
    host.clipboardText = text;
    host.hostClipboardText = text;
    host.addLog(`Clipboard copied from app: "${text.slice(0, 30)}${text.length > 30 ? '...' : ''}"`, 'info');
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).catch(() => {});
    }
  }

  public onAppCopiedImage(host: IClipboardHost, pngBytes: Uint8Array) {
    if (!pngBytes || pngBytes.length === 0) return;
    host.clipboardImageBytes = pngBytes;
    host.clipboardImageUrl = `data:image/png;base64,${bytesToBase64(pngBytes)}`;
    host.addLog(`Clipboard PNG copied from app (${pngBytes.length} bytes)`, 'info');
    if (typeof navigator !== 'undefined' && navigator.clipboard?.write && typeof ClipboardItem !== 'undefined') {
      const copy = new Uint8Array(pngBytes.length);
      copy.set(pngBytes);
      const blob = new Blob([copy.buffer], { type: 'image/png' });
      navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]).catch(() => {});
    }
  }

  public handlePropertyChange(
    host: IClipboardHost,
    clientId: number,
    propertyAtom: number,
    typeAtom: number,
    data: Uint8Array
  ) {
    const typeName = host.atoms.getName(typeAtom);
    const clipWin = host.windows.get(host.clipboardWindowId);
    const sender = host.clients.get(clientId);

    const deleteAndNotify = () => {
      if (clipWin) clipWin.properties.delete(propertyAtom);
      if (sender) {
        host.sendToClient(
          sender.id,
          serializePropertyNotify(sender.sequenceNumber, host.clipboardWindowId, propertyAtom, Date.now() & 0xffffffff, 1)
        );
      }
    };

    if (typeName === 'INCR') {
      this.incr.set(propertyAtom, { chunks: [], typeAtom: 0, totalBytes: 0 });
      deleteAndNotify();
      return;
    }

    const activeIncr = this.incr.get(propertyAtom);
    if (activeIncr) {
      if (data.length > 0) {
        if (activeIncr.totalBytes + data.length <= MAX_INCR_BYTES) {
          activeIncr.chunks.push(new Uint8Array(data));
          activeIncr.totalBytes += data.length;
          if (!activeIncr.typeAtom) activeIncr.typeAtom = typeAtom;
        }
        deleteAndNotify();
        return;
      }
      this.incr.delete(propertyAtom);
      const merged = new Uint8Array(activeIncr.totalBytes);
      let off = 0;
      for (const c of activeIncr.chunks) {
        merged.set(c, off);
        off += c.length;
      }
      if (host.atoms.getName(activeIncr.typeAtom) === 'image/png') {
        this.onAppCopiedImage(host, merged);
      } else {
        this.onAppCopiedText(host, new TextDecoder('utf-8').decode(merged));
      }
      return;
    }

    if (typeName === 'image/png') {
      this.onAppCopiedImage(host, data);
    } else {
      this.onAppCopiedText(host, new TextDecoder('utf-8').decode(data));
    }
  }

  public handleHostConversion(
    host: IClipboardHost,
    client: X11ClientConnection,
    isLE: boolean,
    seq: number,
    time: number,
    requestor: number,
    selection: number,
    target: number,
    property: number
  ) {
    const targetsAtom = host.atoms.getId('TARGETS') || host.atoms.intern('TARGETS', false);
    const utf8Atom = host.atoms.getId('UTF8_STRING') || host.atoms.intern('UTF8_STRING', false);
    const stringAtom = 31; // XA_STRING
    const textAtom = host.atoms.getId('TEXT') || host.atoms.intern('TEXT', false);
    const imagePngAtom = host.atoms.getId('image/png') || host.atoms.intern('image/png', false);
    const atomType = 4; // XA_ATOM

    const reqWin = host.windows.get(requestor);
    let targetProperty = property || target;

    if (target === targetsAtom) {
      const supported = [targetsAtom, utf8Atom, stringAtom, textAtom];
      if (host.clipboardImageBytes) supported.push(imagePngAtom);
      const buf = new Uint8Array(supported.length * 4);
      const dv = new DataView(buf.buffer);
      for (let i = 0; i < supported.length; i++) {
        dv.setUint32(i * 4, supported[i], isLE);
      }
      if (reqWin) {
        reqWin.properties.set(targetProperty, { type: atomType, format: 32, data: buf });
      }
    } else if (target === imagePngAtom && host.clipboardImageBytes) {
      if (reqWin) {
        reqWin.properties.set(targetProperty, { type: imagePngAtom, format: 8, data: host.clipboardImageBytes });
      }
    } else if (target === utf8Atom || target === stringAtom || target === textAtom) {
      const encoded = new TextEncoder().encode(host.hostClipboardText || '');
      if (reqWin) {
        reqWin.properties.set(targetProperty, { type: target, format: 8, data: encoded });
      }
    } else {
      targetProperty = 0; // None
    }

    const writer = new BinaryWriter(32, isLE);
    writer.writeCard8(31); // SelectionNotify
    writer.writeCard8(0);
    writer.writeCard16(seq);
    writer.writeCard32(time);
    writer.writeCard32(requestor);
    writer.writeCard32(selection);
    writer.writeCard32(target);
    writer.writeCard32(targetProperty);
    for (let i = 0; i < 8; i++) writer.writeCard8(0);
    host.sendToClient(client.id, writer.toUint8Array());
  }
}
