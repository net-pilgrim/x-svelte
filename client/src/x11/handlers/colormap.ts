import { OPCODES } from '../protocol';
import { BinaryWriter } from '../buffer';
import { resolveColorName } from '../colors';
import { createHandler } from './types';

export const handleCreateCursor = createHandler(OPCODES.CreateCursor, 'CreateCursor', () => {});

export const handleCreateGlyphCursor = createHandler(OPCODES.CreateGlyphCursor, 'CreateGlyphCursor', () => {});

export const handleFreeCursor = createHandler(OPCODES.FreeCursor, 'FreeCursor', () => {});

export const handleRecolorCursor = createHandler(OPCODES.RecolorCursor, 'RecolorCursor', () => {});

export const handleAllocColor = createHandler(
  OPCODES.AllocColor,
  'AllocColor',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const _cmid = reader.readCard32();
        const red = reader.readCard16();
        const green = reader.readCard16();
        const blue = reader.readCard16();
        reader.skip(2);

        const r8 = (red >> 8) & 0xff;
        const g8 = (green >> 8) & 0xff;
        const b8 = (blue >> 8) & 0xff;
        const pixel = (r8 << 16) | (g8 << 8) | b8;

        const w = new BinaryWriter(32, isLE);
        w.writeCard8(1);
        w.writeCard8(0);
        w.writeCard16(seq);
        w.writeCard32(0);
        w.writeCard16(red);
        w.writeCard16(green);
        w.writeCard16(blue);
        w.writeCard16(0); // Unused
        w.writeCard32(pixel);
        for (let i = 0; i < 12; i++) w.writeCard8(0);
        server.sendToClient(client.id, w.toUint8Array());
  }
);

export const handleAllocNamedColor = createHandler(
  OPCODES.AllocNamedColor,
  'AllocNamedColor',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const _cmid = reader.readCard32();
        const nlen = reader.readCard16();
        reader.skip(2);
        const nameBytes = reader.readBytes(nlen);
        const rawName = new TextDecoder('latin1').decode(nameBytes);
        const padLen = (4 - (nlen % 4)) % 4;
        reader.skip(padLen);

        const { r, g, b } = resolveColorName(rawName);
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
  }
);

export const handleQueryColors = createHandler(
  OPCODES.QueryColors,
  'QueryColors',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const _cmid = reader.readCard32();
        const pixels: number[] = [];
        while (reader.remaining() >= 4) {
          pixels.push(reader.readCard32());
        }

        const extraWords = (pixels.length * 8) / 4;
        const w = new BinaryWriter(32 + pixels.length * 8, isLE);
        w.writeCard8(1);
        w.writeCard8(0);
        w.writeCard16(seq);
        w.writeCard32(extraWords);
        w.writeCard16(pixels.length);
        for (let i = 0; i < 22; i++) w.writeCard8(0);

        for (const px of pixels) {
          const r = ((px >> 16) & 0xff) * 257;
          const g = ((px >> 8) & 0xff) * 257;
          const b = (px & 0xff) * 257;
          w.writeCard16(r);
          w.writeCard16(g);
          w.writeCard16(b);
          w.writeCard16(0); // Pad
        }
        server.sendToClient(client.id, w.toUint8Array());
  }
);

export const handleLookupColor = createHandler(
  OPCODES.LookupColor,
  'LookupColor',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const _cmid = reader.readCard32();
        const nameLen = reader.readCard16();
        reader.skip(2);
        const nameBytes = reader.readBytes(nameLen);
        const rawName = new TextDecoder('latin1').decode(nameBytes);
        const padLen = (4 - (nameLen % 4)) % 4;
        reader.skip(padLen);

        const { r, g, b } = resolveColorName(rawName);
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
  }
);

export const handleCopyColormapAndFree = createHandler(
  OPCODES.CopyColormapAndFree,
  'CopyColormapAndFree',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const mid = reader.readCard32();
        const srcCmap = reader.readCard32();
        const existing = server.colormaps.get(srcCmap);
        if (existing) {
          server.colormaps.set(mid, { id: mid, entries: new Map(existing.entries) });
        }
  }
);

export const handleAllocColorCells = createHandler(
  OPCODES.AllocColorCells,
  'AllocColorCells',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const _contiguous = dataByte !== 0;
        const _cmap = reader.readCard32();
        const colors = reader.readCard16();
        const planes = reader.readCard16();

        const extraWords = colors + planes;
        const w = new BinaryWriter(32 + extraWords * 4, isLE);
        w.writeCard8(1); // Reply
        w.writeCard8(0);
        w.writeCard16(seq);
        w.writeCard32(extraWords);
        w.writeCard16(colors);
        w.writeCard16(planes);
        for (let i = 0; i < 20; i++) w.writeCard8(0);
        for (let i = 0; i < colors; i++) {
          w.writeCard32(i);
        }
        for (let i = 0; i < planes; i++) {
          w.writeCard32(1 << i);
        }
        server.sendToClient(client.id, w.toUint8Array());
  }
);

export const handleAllocColorPlanes = createHandler(
  OPCODES.AllocColorPlanes,
  'AllocColorPlanes',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const _contiguous = dataByte !== 0;
        const _cmap = reader.readCard32();
        const colors = reader.readCard16();
        const _reds = reader.readCard16();
        const _greens = reader.readCard16();
        const _blues = reader.readCard16();

        const extraWords = colors;
        const w = new BinaryWriter(32 + extraWords * 4, isLE);
        w.writeCard8(1); // Reply
        w.writeCard8(0);
        w.writeCard16(seq);
        w.writeCard32(extraWords);
        w.writeCard16(colors);
        w.writeCard16(0);
        w.writeCard32(0x00ff0000); // redMask
        w.writeCard32(0x0000ff00); // greenMask
        w.writeCard32(0x000000ff); // blueMask
        for (let i = 0; i < 8; i++) w.writeCard8(0);
        for (let i = 0; i < colors; i++) {
          w.writeCard32(i);
        }
        server.sendToClient(client.id, w.toUint8Array());
  }
);

export const handleFreeColors = createHandler(OPCODES.FreeColors, 'FreeColors', () => {});

export const handleStoreColors = createHandler(OPCODES.StoreColors, 'StoreColors', () => {});

export const handleStoreNamedColor = createHandler(OPCODES.StoreNamedColor, 'StoreNamedColor', () => {});

export const handleCreateColormap = createHandler(OPCODES.CreateColormap, 'CreateColormap', () => {});

export const handleFreeColormap = createHandler(OPCODES.FreeColormap, 'FreeColormap', () => {});

export const handleInstallColormap = createHandler(OPCODES.InstallColormap, 'InstallColormap', () => {});

export const handleUninstallColormap = createHandler(OPCODES.UninstallColormap, 'UninstallColormap', () => {});

export const handleListInstalledColormaps = createHandler(
  OPCODES.ListInstalledColormaps,
  'ListInstalledColormaps',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
        const w = new BinaryWriter(36, isLE);
        w.writeCard8(1); // Reply
        w.writeCard8(0);
        w.writeCard16(seq);
        w.writeCard32(1); // 1 extra 32-bit word
        w.writeCard16(1); // 1 colormap
        for (let i = 0; i < 22; i++) w.writeCard8(0);
        w.writeCard32(server.defaultColormapId);
        server.sendToClient(client.id, w.toUint8Array());
  }
);

export const colormapHandlers = [
  handleCreateCursor,
  handleCreateGlyphCursor,
  handleFreeCursor,
  handleRecolorCursor,
  handleAllocColor,
  handleAllocNamedColor,
  handleQueryColors,
  handleLookupColor,
  handleCopyColormapAndFree,
  handleAllocColorCells,
  handleAllocColorPlanes,
  handleFreeColors,
  handleStoreColors,
  handleStoreNamedColor,
  handleCreateColormap,
  handleFreeColormap,
  handleInstallColormap,
  handleUninstallColormap,
  handleListInstalledColormaps,
];
