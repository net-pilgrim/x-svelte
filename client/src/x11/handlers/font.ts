import { BinaryWriter } from '../buffer';
import { renderImageText8, renderPolyText8 } from '../render';
import type { FontRequest } from '../requests';
import type { X11Font } from '../types';
import type { TypedHandlerMap } from './types';

let _measureCtx: CanvasRenderingContext2D | null = null;
function getMeasureCtx(): CanvasRenderingContext2D | null {
  if (_measureCtx) return _measureCtx;
  if (typeof document !== 'undefined') {
    const c = document.createElement('canvas');
    _measureCtx = c.getContext?.('2d') || null;
  }
  return _measureCtx;
}

export function parseX11FontSpec(rawName: string, id = 0): X11Font {
  const name = (rawName || 'fixed').trim();
  const lower = name.toLowerCase();

  let sizePx = 13;
  let charWidth = 8;
  let bold = lower.includes('bold');
  let italic = lower.includes('italic') || lower.includes('oblique');
  let monospace = true;
  let family = '"DejaVu Sans Mono", "Courier New", monospace';

  const wxh = lower.match(/^(\d+)x(\d+)/);
  if (wxh) {
    charWidth = Math.max(4, parseInt(wxh[1], 10));
    sizePx = Math.max(8, parseInt(wxh[2], 10));
  } else if (lower.startsWith('-')) {
    const parts = lower.split('-');
    const xlfdFamily = parts[2] || '';
    const weight = parts[3] || '';
    const slant = parts[4] || '';
    const pxlsz = parseInt(parts[7] || '', 10);
    const ptsz = parseInt(parts[8] || '', 10);
    const spacing = parts[11] || '';

    if (weight === 'bold' || weight === 'demibold' || weight === 'black') bold = true;
    if (slant === 'i' || slant === 'o') italic = true;
    if (pxlsz > 0) sizePx = pxlsz;
    else if (ptsz > 0) sizePx = Math.max(8, Math.round(ptsz / 10));
    if (spacing === 'p') monospace = false;

    if (xlfdFamily.includes('helvetica') || xlfdFamily.includes('arial') || xlfdFamily.includes('sans')) {
      monospace = false;
      family = 'Helvetica, Arial, "DejaVu Sans", sans-serif';
    } else if (xlfdFamily.includes('times') || xlfdFamily.includes('serif') || xlfdFamily.includes('charter')) {
      monospace = false;
      family = '"Times New Roman", "DejaVu Serif", serif';
    } else if (xlfdFamily.includes('courier') || xlfdFamily.includes('fixed') || xlfdFamily.includes('mono')) {
      monospace = true;
      family = '"DejaVu Sans Mono", "Courier New", monospace';
    } else if (xlfdFamily.includes('symbol')) {
      family = '"DejaVu Sans", sans-serif';
    }
    charWidth = Math.max(5, Math.round(sizePx * (monospace ? 0.6 : 0.55)));
  } else if (lower === 'variable') {
    monospace = false;
    family = 'Helvetica, Arial, "DejaVu Sans", sans-serif';
    sizePx = 13;
    charWidth = 7;
  }

  const stylePrefix = `${italic ? 'italic ' : ''}${bold ? 'bold ' : ''}`;
  const cssFont = `${stylePrefix}${sizePx}px ${family}`;

  let ascent = Math.max(6, Math.round(sizePx * 0.82));
  let descent = Math.max(2, sizePx - ascent);

  const mCtx = getMeasureCtx();
  if (mCtx && typeof mCtx.measureText === 'function') {
    mCtx.font = cssFont;
    const m = mCtx.measureText('M');
    if (m.width > 0 && !wxh) charWidth = Math.max(4, Math.round(m.width));
    if (m.actualBoundingBoxAscent && m.actualBoundingBoxAscent > 0) ascent = Math.ceil(m.actualBoundingBoxAscent);
    if (m.actualBoundingBoxDescent && m.actualBoundingBoxDescent > 0) descent = Math.max(2, Math.ceil(m.actualBoundingBoxDescent));
  }

  return { id, name, cssFont, sizePx, charWidth, ascent, descent, bold, italic, monospace };
}

const DEFAULT_FONT = parseX11FontSpec('fixed', 0);
const STANDARD_FONT_NAMES = [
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

function getFontOrDefault(server: { fonts?: Map<number, X11Font> }, fid: number): X11Font {
  return server.fonts?.get(fid) || DEFAULT_FONT;
}

export const fontHandlerMap: TypedHandlerMap<FontRequest> = {
  OpenFont(server, req) {
    server.fonts?.set(req.fid, parseX11FontSpec(req.name, req.fid));
  },

  CloseFont(server, req) {
    server.fonts?.delete(req.fid);
  },

  QueryFont(server, req, { client, seq, isLE }) {
    const font = getFontOrDefault(server, req.fid);
    const minW = font.monospace ? font.charWidth : Math.max(3, Math.round(font.charWidth * 0.5));
    const maxW = font.charWidth;

    const w = new BinaryWriter(60, isLE);
    w.writeCard8(1);
    w.writeCard8(0);
    w.writeCard16(seq);
    w.writeCard32(7);
    w.writeInt16(0); w.writeInt16(minW); w.writeInt16(minW); w.writeInt16(font.ascent); w.writeInt16(font.descent); w.writeCard16(0);
    w.writeCard32(0);
    w.writeInt16(0); w.writeInt16(maxW); w.writeInt16(maxW); w.writeInt16(font.ascent); w.writeInt16(font.descent); w.writeCard16(0);
    w.writeCard32(0);
    w.writeCard16(32);
    w.writeCard16(126);
    w.writeCard16(32);
    w.writeCard16(0);
    w.writeCard8(0);
    w.writeCard8(0);
    w.writeCard8(0);
    w.writeCard8(1);
    w.writeInt16(font.ascent);
    w.writeInt16(font.descent);
    w.writeCard32(0);
    server.sendToClient(client.id, w.toUint8Array());
  },

  QueryTextExtents(server, req, { client, seq, isLE }) {
    const font = getFontOrDefault(server, req.fid);
    let totalWidth = req.charCount * font.charWidth;
    const mCtx = getMeasureCtx();
    if (mCtx && typeof mCtx.measureText === 'function' && req.text.length > 0) {
      mCtx.font = font.cssFont;
      const measured = Math.ceil(mCtx.measureText(req.text).width);
      totalWidth = font.monospace ? Math.max(totalWidth, measured) : measured;
    }

    const w = new BinaryWriter(32, isLE);
    w.writeCard8(1);
    w.writeCard8(0);
    w.writeCard16(seq);
    w.writeCard32(0);
    w.writeInt16(font.ascent);
    w.writeInt16(font.descent);
    w.writeInt16(font.ascent);
    w.writeInt16(font.descent);
    w.writeInt32(totalWidth);
    w.writeInt32(0);
    w.writeInt32(totalWidth);
    for (let i = 0; i < 4; i++) w.writeCard8(0);
    server.sendToClient(client.id, w.toUint8Array());
  },

  ListFonts(server, req, { client, seq, isLE }) {
    const names = [...STANDARD_FONT_NAMES];
    if (req.pattern && !req.pattern.includes('*') && !req.pattern.includes('?') && !names.includes(req.pattern)) {
      names.unshift(req.pattern);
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
  },

  ListFontsWithInfo(server, req, { client, seq, isLE }) {
    const fontName = req.pattern && !req.pattern.includes('*') && !req.pattern.includes('?')
      ? req.pattern
      : '-misc-fixed-medium-r-normal--14-130-75-75-c-70-iso8859-1';
    const nameLen = fontName.length;
    const padLen = (4 - (nameLen % 4)) % 4;
    const bodyLen = 60 + nameLen + padLen;

    const w1 = new BinaryWriter(bodyLen, isLE);
    w1.writeCard8(1);
    w1.writeCard8(nameLen);
    w1.writeCard16(seq);
    w1.writeCard32((bodyLen - 32) / 4);
    w1.writeInt16(0); w1.writeInt16(8); w1.writeInt16(8); w1.writeInt16(11); w1.writeInt16(2); w1.writeCard16(0);
    w1.writeCard32(0);
    w1.writeInt16(0); w1.writeInt16(8); w1.writeInt16(8); w1.writeInt16(11); w1.writeInt16(2); w1.writeCard16(0);
    w1.writeCard32(0);
    w1.writeCard16(32); w1.writeCard16(126); w1.writeCard16(32); w1.writeCard16(0);
    w1.writeCard8(0); w1.writeCard8(0); w1.writeCard8(0); w1.writeCard8(1);
    w1.writeInt16(11); w1.writeInt16(2); w1.writeCard32(0);
    w1.writeString(fontName);
    for (let i = 0; i < padLen; i++) w1.writeCard8(0);
    server.sendToClient(client.id, w1.toUint8Array());

    const wTerm = new BinaryWriter(60, isLE);
    wTerm.writeCard8(1);
    wTerm.writeCard8(0);
    wTerm.writeCard16(seq);
    wTerm.writeCard32(7);
    for (let i = 0; i < 52; i++) wTerm.writeCard8(0);
    server.sendToClient(client.id, wTerm.toUint8Array());
  },

  SetFontPath() {},

  GetFontPath(server, _req, { client, seq, isLE }) {
    const w = new BinaryWriter(32, isLE);
    w.writeCard8(1);
    w.writeCard8(0);
    w.writeCard16(seq);
    w.writeCard32(0);
    w.writeCard16(0);
    for (let i = 0; i < 22; i++) w.writeCard8(0);
    server.sendToClient(client.id, w.toUint8Array());
  },

  ImageText8(server, req) {
    const ctx = server.getDrawableCtx(req.did);
    const gc = server.graphicsContexts.get(req.gcid);
    if (!ctx || !gc) return;
    const offset = server.getDrawableOffset(req.did);
    renderImageText8(ctx, gc, offset.x + req.x, offset.y + req.y, req.text, server.fonts?.get(gc.font));
  },

  ImageText16(server, req) {
    const ctx = server.getDrawableCtx(req.did);
    const gc = server.graphicsContexts.get(req.gcid);
    if (!ctx || !gc) return;
    const offset = server.getDrawableOffset(req.did);
    renderImageText8(ctx, gc, offset.x + req.x, offset.y + req.y, req.text, server.fonts?.get(gc.font));
  },

  PolyText8(server, req) {
    const ctx = server.getDrawableCtx(req.did);
    const gc = server.graphicsContexts.get(req.gcid);
    if (!ctx || !gc) return;
    const offset = server.getDrawableOffset(req.did);
    renderPolyText8(ctx, gc, offset.x + req.x, offset.y + req.y, req.items, server.fonts?.get(gc.font));
  },

  PolyText16(server, req) {
    const ctx = server.getDrawableCtx(req.did);
    const gc = server.graphicsContexts.get(req.gcid);
    if (!ctx || !gc) return;
    const offset = server.getDrawableOffset(req.did);
    renderPolyText8(ctx, gc, offset.x + req.x, offset.y + req.y, req.items, server.fonts?.get(gc.font));
  },
};
