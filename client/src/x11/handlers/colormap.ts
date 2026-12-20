import { BinaryWriter } from '../buffer';
import { resolveColorName } from '../colors';
import type { ColormapRequest } from '../requests';
import type { TypedHandlerMap } from './types';

export const colormapHandlerMap: TypedHandlerMap<ColormapRequest> = {
  CreateCursor() {},
  CreateGlyphCursor() {},
  FreeCursor() {},
  RecolorCursor() {},

  AllocColor(server, req, { client, seq, isLE }) {
    const pixel = (((req.red >> 8) & 0xff) << 16) | (((req.green >> 8) & 0xff) << 8) | ((req.blue >> 8) & 0xff);
    const w = new BinaryWriter(32, isLE);
    w.writeCard8(1);
    w.writeCard8(0);
    w.writeCard16(seq);
    w.writeCard32(0);
    w.writeCard16(req.red);
    w.writeCard16(req.green);
    w.writeCard16(req.blue);
    w.writeCard16(0);
    w.writeCard32(pixel);
    for (let i = 0; i < 12; i++) w.writeCard8(0);
    server.sendToClient(client.id, w.toUint8Array());
  },

  AllocNamedColor(server, req, { client, seq, isLE }) {
    const { r, g, b } = resolveColorName(req.name);
    const r16 = (r << 8) | r;
    const g16 = (g << 8) | g;
    const b16 = (b << 8) | b;
    const pixel = (r << 16) | (g << 8) | b;

    const w = new BinaryWriter(32, isLE);
    w.writeCard8(1);
    w.writeCard8(0);
    w.writeCard16(seq);
    w.writeCard32(0);
    w.writeCard32(pixel);
    w.writeCard16(r16);
    w.writeCard16(g16);
    w.writeCard16(b16);
    w.writeCard16(r16);
    w.writeCard16(g16);
    w.writeCard16(b16);
    for (let i = 0; i < 8; i++) w.writeCard8(0);
    server.sendToClient(client.id, w.toUint8Array());
  },

  QueryColors(server, req, { client, seq, isLE }) {
    const w = new BinaryWriter(32 + req.pixels.length * 8, isLE);
    w.writeCard8(1);
    w.writeCard8(0);
    w.writeCard16(seq);
    w.writeCard32(req.pixels.length * 2);
    w.writeCard16(req.pixels.length);
    for (let i = 0; i < 22; i++) w.writeCard8(0);
    for (const px of req.pixels) {
      w.writeCard16(((px >> 16) & 0xff) * 257);
      w.writeCard16(((px >> 8) & 0xff) * 257);
      w.writeCard16((px & 0xff) * 257);
      w.writeCard16(0);
    }
    server.sendToClient(client.id, w.toUint8Array());
  },

  LookupColor(server, req, { client, seq, isLE }) {
    const { r, g, b } = resolveColorName(req.name);
    const r16 = (r << 8) | r;
    const g16 = (g << 8) | g;
    const b16 = (b << 8) | b;

    const w = new BinaryWriter(32, isLE);
    w.writeCard8(1);
    w.writeCard8(0);
    w.writeCard16(seq);
    w.writeCard32(0);
    w.writeCard16(r16);
    w.writeCard16(g16);
    w.writeCard16(b16);
    w.writeCard16(r16);
    w.writeCard16(g16);
    w.writeCard16(b16);
    for (let i = 0; i < 12; i++) w.writeCard8(0);
    server.sendToClient(client.id, w.toUint8Array());
  },

  CopyColormapAndFree(server, req) {
    const existing = server.colormaps.get(req.srcCmap);
    if (existing) {
      server.colormaps.set(req.mid, { id: req.mid, entries: new Map(existing.entries) });
    }
  },

  AllocColorCells(server, req, { client, seq, isLE }) {
    const extraWords = req.colors + req.planes;
    const w = new BinaryWriter(32 + extraWords * 4, isLE);
    w.writeCard8(1);
    w.writeCard8(0);
    w.writeCard16(seq);
    w.writeCard32(extraWords);
    w.writeCard16(req.colors);
    w.writeCard16(req.planes);
    for (let i = 0; i < 20; i++) w.writeCard8(0);
    for (let i = 0; i < req.colors; i++) w.writeCard32(i);
    for (let i = 0; i < req.planes; i++) w.writeCard32(1 << i);
    server.sendToClient(client.id, w.toUint8Array());
  },

  AllocColorPlanes(server, req, { client, seq, isLE }) {
    const w = new BinaryWriter(32 + req.colors * 4, isLE);
    w.writeCard8(1);
    w.writeCard8(0);
    w.writeCard16(seq);
    w.writeCard32(req.colors);
    w.writeCard16(req.colors);
    w.writeCard16(0);
    w.writeCard32(0x00ff0000);
    w.writeCard32(0x0000ff00);
    w.writeCard32(0x000000ff);
    for (let i = 0; i < 8; i++) w.writeCard8(0);
    for (let i = 0; i < req.colors; i++) w.writeCard32(i);
    server.sendToClient(client.id, w.toUint8Array());
  },

  FreeColors() {},
  StoreColors() {},
  StoreNamedColor() {},
  CreateColormap() {},
  FreeColormap() {},
  InstallColormap() {},
  UninstallColormap() {},

  ListInstalledColormaps(server, _req, { client, seq, isLE }) {
    const w = new BinaryWriter(36, isLE);
    w.writeCard8(1);
    w.writeCard8(0);
    w.writeCard16(seq);
    w.writeCard32(1);
    w.writeCard16(1);
    for (let i = 0; i < 22; i++) w.writeCard8(0);
    w.writeCard32(server.defaultColormapId);
    server.sendToClient(client.id, w.toUint8Array());
  },
};
