import { OPCODES } from '../protocol';
import { BinaryWriter } from '../buffer';
import { renderImageText8, renderPolyText8 } from '../render';
import { svgImageText8, svgPolyText8 } from '../svg';
import { createHandler } from './types';

export const handleOpenFont = createHandler(
  OPCODES.OpenFont,
  'OpenFont',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const _fid = reader.readCard32();
        const nameLen = reader.readCard16();
        reader.skip(2);
        const _name = reader.readString(nameLen);
  }
);
export const handleCloseFont = createHandler(OPCODES.CloseFont, 'CloseFont', () => {});
export const handleQueryFont = createHandler(
  OPCODES.QueryFont,
  'QueryFont',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const _fid = reader.readCard32();
        // Return standard fixed 8x13 font metrics
        const w = new BinaryWriter(60, isLE);
        w.writeCard8(1);
        w.writeCard8(0);
        w.writeCard16(seq);
        w.writeCard32(7); // Extra words: (60 - 32) / 4 = 7

        // Min bounds (12 bytes)
        w.writeInt16(0); // left-side-bearing
        w.writeInt16(8); // right-side-bearing
        w.writeInt16(8); // character-width
        w.writeInt16(11); // ascent
        w.writeInt16(2); // descent
        w.writeCard16(0); // attributes

        w.writeCard32(0); // Unused

        // Max bounds (12 bytes)
        w.writeInt16(0);
        w.writeInt16(8);
        w.writeInt16(8);
        w.writeInt16(11);
        w.writeInt16(2);
        w.writeCard16(0);

        w.writeCard32(0); // Unused

        w.writeCard16(32); // min-char-or-byte2
        w.writeCard16(126); // max-char-or-byte2
        w.writeCard16(32); // default-char
        w.writeCard16(0); // number of font properties
        w.writeCard8(0); // draw-direction
        w.writeCard8(0); // min-byte1
        w.writeCard8(0); // max-byte1
        w.writeCard8(1); // all-chars-exist
        w.writeInt16(11); // font-ascent
        w.writeInt16(2); // font-descent
        w.writeCard32(0); // number of char infos

        server.sendToClient(client.id, w.toUint8Array());
  }
);
export const handleQueryTextExtents = createHandler(
  OPCODES.QueryTextExtents,
  'QueryTextExtents',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const _fid = reader.readCard32();
        const textLen = (payload.length - 8) / 2;
        const fontAscent = 11;
        const fontDescent = 2;
        const totalWidth = textLen * 8;

        const w = new BinaryWriter(32, isLE);
        w.writeCard8(1);
        w.writeCard8(0); // Draw direction
        w.writeCard16(seq);
        w.writeCard32(0);
        w.writeInt16(fontAscent);
        w.writeInt16(fontDescent);
        w.writeInt16(fontAscent);
        w.writeInt16(fontDescent);
        w.writeInt32(totalWidth);
        w.writeInt32(0); // Left bearing
        w.writeInt32(totalWidth); // Right bearing
        for (let i = 0; i < 4; i++) w.writeCard8(0);
        server.sendToClient(client.id, w.toUint8Array());
  }
);
export const handleListFonts = createHandler(
  OPCODES.ListFonts,
  'ListFonts',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const _maxNames = reader.readCard16();
        const patternLen = reader.readCard16();
        const pattern = reader.readString(patternLen);
        const standardNames = [
          'fixed',
          'variable',
          'cursor',
          '6x13',
          '7x13',
          '7x13bold',
          '7x14',
          '8x13',
          '8x13bold',
          '9x15',
          '9x15bold',
          '10x20',
          '12x24',
          '-misc-fixed-medium-r-normal--14-130-75-75-c-70-iso8859-1',
          '-misc-fixed-medium-r-normal--14-130-75-75-c-70-iso10646-1',
          '-misc-fixed-medium-r-semicondensed--13-120-75-75-c-60-iso8859-1',
          '-misc-fixed-bold-r-normal--13-120-75-75-c-80-iso8859-1',
          '-adobe-helvetica-bold-r-normal--12-120-75-75-p-70-iso8859-1',
          '-adobe-helvetica-medium-r-normal--12-120-75-75-p-67-iso8859-1',
          '-adobe-courier-medium-r-normal--12-120-75-75-m-70-iso8859-1',
        ];
        const names = [...standardNames];
        if (pattern && !pattern.includes('*') && !pattern.includes('?') && !names.includes(pattern)) {
          names.unshift(pattern);
        }
        let namesByteLen = 0;
        for (const n of names) namesByteLen += 1 + n.length;
        const padLen = (4 - (namesByteLen % 4)) % 4;
        const extraWords = (namesByteLen + padLen) / 4;

        const w = new BinaryWriter(32 + namesByteLen + padLen, isLE);
        w.writeCard8(1);
        w.writeCard8(0);
        w.writeCard16(seq);
        w.writeCard32(extraWords);
        w.writeCard16(names.length);
        for (let i = 0; i < 22; i++) w.writeCard8(0);
        for (const n of names) {
          w.writeCard8(n.length);
          w.writeString(n);
        }
        for (let i = 0; i < padLen; i++) w.writeCard8(0);
        server.sendToClient(client.id, w.toUint8Array());
  }
);
export const handleListFontsWithInfo = createHandler(
  OPCODES.ListFontsWithInfo,
  'ListFontsWithInfo',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const _maxNames = reader.readCard16();
        const patternLen = reader.readCard16();
        const pattern = reader.readString(patternLen);

        const fontName = pattern && !pattern.includes('*') && !pattern.includes('?')
          ? pattern
          : '-misc-fixed-medium-r-normal--14-130-75-75-c-70-iso8859-1';
        const nameLen = fontName.length;
        const padLen = (4 - (nameLen % 4)) % 4;
        const bodyLen = 60 + nameLen + padLen;
        const extraWords = (bodyLen - 32) / 4;

        // 1. Send matching font with info
        const w1 = new BinaryWriter(bodyLen, isLE);
        w1.writeCard8(1); // Reply
        w1.writeCard8(nameLen); // name_len
        w1.writeCard16(seq);
        w1.writeCard32(extraWords);

        // Min bounds (12 bytes)
        w1.writeInt16(0); w1.writeInt16(8); w1.writeInt16(8);
        w1.writeInt16(11); w1.writeInt16(2); w1.writeCard16(0);
        w1.writeCard32(0); // Unused

        // Max bounds (12 bytes)
        w1.writeInt16(0); w1.writeInt16(8); w1.writeInt16(8);
        w1.writeInt16(11); w1.writeInt16(2); w1.writeCard16(0);
        w1.writeCard32(0); // Unused

        w1.writeCard16(32); // min-char
        w1.writeCard16(126); // max-char
        w1.writeCard16(32); // default-char
        w1.writeCard16(0); // num font properties
        w1.writeCard8(0); // draw-direction
        w1.writeCard8(0); // min-byte1
        w1.writeCard8(0); // max-byte1
        w1.writeCard8(1); // all-chars-exist
        w1.writeInt16(11); // font-ascent
        w1.writeInt16(2); // font-descent
        w1.writeCard32(0); // replies-hint
        w1.writeString(fontName);
        for (let i = 0; i < padLen; i++) w1.writeCard8(0);
        server.sendToClient(client.id, w1.toUint8Array());

        // 2. Send sequence terminator (name_len = 0)
        const wTerm = new BinaryWriter(60, isLE);
        wTerm.writeCard8(1); // Reply
        wTerm.writeCard8(0); // name_len = 0 (end of sequence)
        wTerm.writeCard16(seq);
        wTerm.writeCard32(7);
        for (let i = 0; i < 52; i++) wTerm.writeCard8(0);
        server.sendToClient(client.id, wTerm.toUint8Array());
  }
);
export const handleSetFontPath = createHandler(OPCODES.SetFontPath, 'SetFontPath', () => {});
export const handleGetFontPath = createHandler(
  OPCODES.GetFontPath,
  'GetFontPath',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const w = new BinaryWriter(32, isLE);
        w.writeCard8(1); // Reply
        w.writeCard8(0);
        w.writeCard16(seq);
        w.writeCard32(0); // Extra length = 0
        w.writeCard16(0); // nStrings = 0
        for (let i = 0; i < 22; i++) w.writeCard8(0);
        server.sendToClient(client.id, w.toUint8Array());
  }
);
export const handleImageText8 = createHandler(
  OPCODES.ImageText8,
  'ImageText8',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const stringLen = dataByte;
        const did = reader.readCard32();
        const gcid = reader.readCard32();
        const x = reader.readInt16();
        const y = reader.readInt16();
        const text = reader.readString(stringLen);

        const ctx = server.getDrawableCtx(did);
        const gc = server.graphicsContexts.get(gcid);
        const offset = server.getDrawableOffset(did);
        if (ctx && gc) {
          renderImageText8(ctx, gc, offset.x + x, offset.y + y, text);

          const targetWin = server.windows.get(did);
          const topWin = targetWin ? server.getTopLevelWindow(targetWin) : null;
          if (topWin) {
            svgImageText8(topWin, gc, offset.x, offset.y, x, y, text);
          }
        }
  }
);
export const handleImageText16 = createHandler(
  OPCODES.ImageText16,
  'ImageText16',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const charLen = dataByte;
        const did = reader.readCard32();
        const gcid = reader.readCard32();
        const x = reader.readInt16();
        const y = reader.readInt16();
        let text = '';
        for (let i = 0; i < charLen; i++) {
          const b1 = reader.readCard8();
          const b2 = reader.readCard8();
          text += String.fromCharCode((b1 << 8) | b2);
        }

        const ctx = server.getDrawableCtx(did);
        const gc = server.graphicsContexts.get(gcid);
        const offset = server.getDrawableOffset(did);
        if (ctx && gc) {
          renderImageText8(ctx, gc, offset.x + x, offset.y + y, text);

          const targetWin = server.windows.get(did);
          const topWin = targetWin ? server.getTopLevelWindow(targetWin) : null;
          if (topWin) {
            svgImageText8(topWin, gc, offset.x, offset.y, x, y, text);
          }
        }
  }
);
export const handlePolyText8 = createHandler(
  OPCODES.PolyText8,
  'PolyText8',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const did = reader.readCard32();
        const gcid = reader.readCard32();
        const x = reader.readInt16();
        const y = reader.readInt16();

        const ctx = server.getDrawableCtx(did);
        const gc = server.graphicsContexts.get(gcid);
        const offset = server.getDrawableOffset(did);
        if (ctx && gc) {
          const items = [];
          while (reader.remaining() > 0) {
            const len = reader.readCard8();
            if (len === 0) break;
            if (len === 255) {
              // Font change: next 4 bytes are font ID
              reader.skip(4);
              continue;
            }
            const delta = reader.readInt8();
            const text = reader.readString(len);
            items.push({ delta, text });
          }
          renderPolyText8(ctx, gc, offset.x + x, offset.y + y, items);

          const targetWin = server.windows.get(did);
          const topWin = targetWin ? server.getTopLevelWindow(targetWin) : null;
          if (topWin) {
            svgPolyText8(topWin, gc, offset.x, offset.y, x, y, items);
          }
        }
  }
);
export const handlePolyText16 = createHandler(
  OPCODES.PolyText16,
  'PolyText16',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const did = reader.readCard32();
        const gcid = reader.readCard32();
        const x = reader.readInt16();
        const y = reader.readInt16();

        const ctx = server.getDrawableCtx(did);
        const gc = server.graphicsContexts.get(gcid);
        const offset = server.getDrawableOffset(did);
        if (ctx && gc) {
          const items = [];
          while (reader.remaining() > 0) {
            const len = reader.readCard8();
            if (len === 0) break;
            if (len === 255) {
              // Font change
              reader.skip(4);
              continue;
            }
            const delta = reader.readInt8();
            let text = '';
            for (let i = 0; i < len; i++) {
              const b1 = reader.readCard8();
              const b2 = reader.readCard8();
              text += String.fromCharCode((b1 << 8) | b2);
            }
            items.push({ delta, text });
          }
          renderPolyText8(ctx, gc, offset.x + x, offset.y + y, items);

          const targetWin = server.windows.get(did);
          const topWin = targetWin ? server.getTopLevelWindow(targetWin) : null;
          if (topWin) {
            svgPolyText8(topWin, gc, offset.x, offset.y, x, y, items);
          }
        }
  }
);

export const fontHandlers = [
  handleOpenFont,
  handleCloseFont,
  handleQueryFont,
  handleQueryTextExtents,
  handleListFonts,
  handleListFontsWithInfo,
  handleSetFontPath,
  handleGetFontPath,
  handleImageText8,
  handleImageText16,
  handlePolyText8,
  handlePolyText16,
];
