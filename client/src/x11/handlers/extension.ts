import { OPCODES, RANDR_OPCODES, XINPUT_OPCODES, XINPUT_DEVICE_USE, XKB_OPCODES, RENDER_OPCODES } from '../protocol';
import { BinaryWriter } from '../buffer';
import { createHandler } from './types';
import { KEYCODE_MAP } from '../keysyms';

export const handleQueryBestSize = createHandler(
  OPCODES.QueryBestSize,
  'QueryBestSize',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
    const _class = dataByte;
    const _did = reader.readCard32();
    const width = reader.readCard16();
    const height = reader.readCard16();

    const w = new BinaryWriter(32, isLE);
    w.writeCard8(1);
    w.writeCard8(0);
    w.writeCard16(seq);
    w.writeCard32(0);
    w.writeCard16(width);
    w.writeCard16(height);
    for (let i = 0; i < 20; i++) w.writeCard8(0);
    server.sendToClient(client.id, w.toUint8Array());
  }
);

const EXTENSIONS: Array<{ name: string; major: number; firstEvent: number; firstError: number }> = [
  { name: 'SHAPE', major: 129, firstEvent: 64, firstError: 0 },
  { name: 'RANDR', major: OPCODES.RandR, firstEvent: 65, firstError: 0 },
  { name: 'XInputExtension', major: OPCODES.XInput, firstEvent: 66, firstError: 0 },
  { name: 'XKEYBOARD', major: OPCODES.XKB, firstEvent: 85, firstError: 0 },
  { name: 'GLX', major: OPCODES.GLX, firstEvent: 0, firstError: 150 },
  { name: 'RENDER', major: OPCODES.Render, firstEvent: 0, firstError: 142 },
  { name: 'BIG-REQUESTS', major: OPCODES.BigRequests, firstEvent: 0, firstError: 0 },
  { name: 'XFIXES', major: OPCODES.XFixes, firstEvent: 90, firstError: 140 },
  { name: 'SYNC', major: OPCODES.Sync, firstEvent: 92, firstError: 134 },
];

export const handleListExtensions = createHandler(
  OPCODES.ListExtensions,
  'ListExtensions',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
    let rawBytes = 0;
    for (const ext of EXTENSIONS) rawBytes += 1 + ext.name.length;
    const pad = (4 - (rawBytes % 4)) % 4;
    const totalExtra = rawBytes + pad;

    const w = new BinaryWriter(32 + totalExtra, isLE);
    w.writeCard8(1);
    w.writeCard8(EXTENSIONS.length);
    w.writeCard16(seq);
    w.writeCard32(totalExtra / 4);
    for (let i = 0; i < 24; i++) w.writeCard8(0);
    for (const ext of EXTENSIONS) {
      w.writeCard8(ext.name.length);
      w.writeString(ext.name);
    }
    for (let i = 0; i < pad; i++) w.writeCard8(0);
    server.sendToClient(client.id, w.toUint8Array());
  }
);

export const handleQueryExtension = createHandler(
  OPCODES.QueryExtension,
  'QueryExtension',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
    const nameLen = reader.readCard16();
    reader.skip(2);
    const name = reader.readString(nameLen);

    const ext = EXTENSIONS.find((e) => e.name === name);
    const w = new BinaryWriter(32, isLE);
    w.writeCard8(1); // Reply
    w.writeCard8(0);
    w.writeCard16(seq);
    w.writeCard32(0); // Extra length = 0
    if (ext) {
      w.writeCard8(1); // present = 1
      w.writeCard8(ext.major);
      w.writeCard8(ext.firstEvent);
      w.writeCard8(ext.firstError);
      for (let i = 0; i < 20; i++) w.writeCard8(0);
      server.sendToClient(client.id, w.toUint8Array());
      server.addLog(`QueryExtension "${name}" -> present (major=${ext.major})`, 'x11');
      return;
    }

    w.writeCard8(0); // present = 0
    w.writeCard8(0);
    w.writeCard8(0);
    w.writeCard8(0);
    for (let i = 0; i < 20; i++) w.writeCard8(0);
    server.sendToClient(client.id, w.toUint8Array());
    server.addLog(`QueryExtension "${name}" -> not present`, 'x11');
  }
);

export const handleRandR = createHandler(
  OPCODES.RandR,
  'RandR',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
    const minorOpcode = dataByte;
    const now = Date.now() & 0xffffffff;
    const cfgTime = (server.configTimestamp || now) & 0xffffffff;
    const width = server.screenWidth || 1920;
    const height = server.screenHeight || 1080;
    const dpi = 96 * (server.dpr || 1);
    const widthMm = Math.round((width * 25.4) / dpi);
    const heightMm = Math.round((height * 25.4) / dpi);

    switch (minorOpcode) {
      case RANDR_OPCODES.QueryVersion: {
        const clientMajor = reader.readCard32();
        const clientMinor = reader.readCard32();
        const w = new BinaryWriter(32, isLE);
        w.writeCard8(1); // Reply
        w.writeCard8(0);
        w.writeCard16(seq);
        w.writeCard32(0); // Length = 0 extra words
        w.writeCard32(1); // Server major = 1
        w.writeCard32(4); // Server minor = 4
        for (let i = 0; i < 16; i++) w.writeCard8(0);
        server.sendToClient(client.id, w.toUint8Array());
        server.addLog(`RandR QueryVersion (client: ${clientMajor}.${clientMinor} -> 1.4)`, 'x11');
        return;
      }

      case RANDR_OPCODES.SelectInput: {
        const win = reader.readCard32();
        const enable = reader.readCard16();
        server.randrEventMasks.set(client.id, enable);
        server.addLog(`RandR SelectInput win=0x${win.toString(16)} mask=0x${enable.toString(16)}`, 'x11');
        return;
      }

      case RANDR_OPCODES.GetScreenInfo: {
        const win = reader.readCard32();
        // 1 size (8 bytes), 1 rate entry (2 bytes + 2 pad = 4 bytes) -> extra 12 bytes = 3 words
        const w = new BinaryWriter(32 + 12, isLE);
        w.writeCard8(1); // Reply
        w.writeCard8(1); // setOfRotations = RR_Rotate_0 (1)
        w.writeCard16(seq);
        w.writeCard32(3); // extra words = 3
        w.writeCard32(server.rootWindowId);
        w.writeCard32(now);
        w.writeCard32(cfgTime);
        w.writeCard16(1); // nSizes = 1
        w.writeCard16(0); // sizeID = 0
        w.writeCard16(1); // rotation = RR_Rotate_0
        w.writeCard16(60); // rate = 60Hz
        w.writeCard16(1); // nRateEnts = 1
        w.writeCard16(0); // pad
        // ScreenSize entry:
        w.writeCard16(width);
        w.writeCard16(height);
        w.writeCard16(widthMm);
        w.writeCard16(heightMm);
        // Rates:
        w.writeCard16(1); // nRates = 1
        w.writeCard16(60); // 60Hz
        server.sendToClient(client.id, w.toUint8Array());
        server.addLog(`RandR GetScreenInfo win=0x${win.toString(16)} -> ${width}x${height}`, 'x11');
        return;
      }

      case RANDR_OPCODES.GetScreenResources:
      case RANDR_OPCODES.GetScreenResourcesCurrent: {
        const win = reader.readCard32();
        const modeName = `${width}x${height}`;
        const nameBytes = new TextEncoder().encode(modeName);
        const namesLen = nameBytes.length;

        // Extra payload calculation:
        // crtcs: 1 * 4 = 4 bytes
        // outputs: 1 * 4 = 4 bytes
        // modes: 1 * 32 = 32 bytes
        // names: namesLen bytes
        // padding to 4 bytes
        const unpaddedExtra = 4 + 4 + 32 + namesLen;
        const pad = (4 - (unpaddedExtra % 4)) % 4;
        const extraBytes = unpaddedExtra + pad;
        const extraWords = extraBytes / 4;

        const w = new BinaryWriter(32 + extraBytes, isLE);
        w.writeCard8(1); // Reply
        w.writeCard8(0);
        w.writeCard16(seq);
        w.writeCard32(extraWords);
        w.writeCard32(now);
        w.writeCard32(cfgTime);
        w.writeCard16(1); // num_crtcs = 1
        w.writeCard16(1); // num_outputs = 1
        w.writeCard16(1); // num_modes = 1
        w.writeCard16(namesLen);
        for (let i = 0; i < 8; i++) w.writeCard8(0); // pad1

        // CRTC list:
        w.writeCard32(1); // CRTC ID = 1

        // Output list:
        w.writeCard32(1); // Output ID = 1

        // Mode info (32 bytes):
        w.writeCard32(1); // id = 1
        w.writeCard16(width);
        w.writeCard16(height);
        w.writeCard32(60000000); // dotClock = 60.000 MHz
        w.writeCard16(width + 40); // hSyncStart
        w.writeCard16(width + 80); // hSyncEnd
        w.writeCard16(width + 160); // hTotal
        w.writeCard16(0); // hSkew
        w.writeCard16(height + 10); // vSyncStart
        w.writeCard16(height + 15); // vSyncEnd
        w.writeCard16(height + 30); // vTotal
        w.writeCard16(namesLen);
        w.writeCard32(0x0000000a); // modeFlags: RR_HSyncPositive | RR_VSyncPositive

        // Mode names:
        w.writeBytes(nameBytes);
        for (let i = 0; i < pad; i++) w.writeCard8(0);

        server.sendToClient(client.id, w.toUint8Array());
        server.addLog(`RandR GetScreenResources(${minorOpcode === 25 ? 'Current' : ''}) -> ${modeName}`, 'x11');
        return;
      }

      case RANDR_OPCODES.GetOutputInfo: {
        const outputId = reader.readCard32();
        const configTimestamp = reader.readCard32();
        const nameBytes = new TextEncoder().encode('default');
        const nameLength = nameBytes.length; // 7

        // Fixed header is 36 bytes.
        // Extra payload after 32-byte X11 reply header:
        // 4 bytes (end of fixed header: nClones(2), nameLength(2))
        // + nCrtcs * 4 (4 bytes)
        // + nModes * 4 (4 bytes)
        // + nClones * 4 (0 bytes)
        // + nameLength (7 bytes)
        // + pad (1 byte)
        // Total extra bytes = 4 + 4 + 4 + 7 + 1 = 20 bytes = 5 words.
        const w = new BinaryWriter(32 + 20, isLE);
        w.writeCard8(1); // Reply
        w.writeCard8(0); // status = Success
        w.writeCard16(seq);
        w.writeCard32(5); // extra length = 5 words
        w.writeCard32(now); // timestamp
        w.writeCard32(1); // crtc = 1
        w.writeCard32(widthMm); // mmWidth
        w.writeCard32(heightMm); // mmHeight
        w.writeCard8(0); // connection = Connected (0)
        w.writeCard8(1); // subpixelOrder = SubPixelHorizontalRGB (1)
        w.writeCard16(1); // nCrtcs = 1
        w.writeCard16(1); // nModes = 1
        w.writeCard16(1); // nPreferred = 1
        w.writeCard16(0); // nClones = 0
        w.writeCard16(nameLength); // 7

        // crtcs list:
        w.writeCard32(1);
        // modes list:
        w.writeCard32(1);
        // name:
        w.writeBytes(nameBytes);
        w.writeCard8(0); // pad to 4 bytes

        server.sendToClient(client.id, w.toUint8Array());
        server.addLog(`RandR GetOutputInfo output=1 ("default")`, 'x11');
        return;
      }

      case RANDR_OPCODES.GetCrtcInfo: {
        const crtcId = reader.readCard32();
        const configTimestamp = reader.readCard32();

        // Fixed header is 32 bytes.
        // Extra payload:
        // nOutput * 4 = 4 bytes
        // nPossibleOutput * 4 = 4 bytes
        // Total extra bytes = 8 bytes = 2 words.
        const w = new BinaryWriter(32 + 8, isLE);
        w.writeCard8(1); // Reply
        w.writeCard8(0); // status = Success
        w.writeCard16(seq);
        w.writeCard32(2); // extra words = 2
        w.writeCard32(now);
        w.writeInt16(0); // x = 0
        w.writeInt16(0); // y = 0
        w.writeCard16(width);
        w.writeCard16(height);
        w.writeCard32(1); // mode = 1
        w.writeCard16(1); // rotation = RR_Rotate_0 (1)
        w.writeCard16(1); // rotations = RR_Rotate_0 (1)
        w.writeCard16(1); // nOutput = 1
        w.writeCard16(1); // nPossibleOutput = 1

        // outputs list:
        w.writeCard32(1);
        // possible outputs list:
        w.writeCard32(1);

        server.sendToClient(client.id, w.toUint8Array());
        server.addLog(`RandR GetCrtcInfo crtc=1 -> ${width}x${height}+0+0`, 'x11');
        return;
      }

      case RANDR_OPCODES.GetMonitors: {
        const win = reader.readCard32();
        const getActive = reader.remaining() > 0 ? reader.readCard8() : 1;

        // 1 monitor:
        // xRRMonitorInfo = 24 bytes
        // outputs = 1 * 4 = 4 bytes
        // Total extra = 28 bytes = 7 words.
        const w = new BinaryWriter(32 + 28, isLE);
        w.writeCard8(1); // Reply
        w.writeCard8(0);
        w.writeCard16(seq);
        w.writeCard32(7); // extra length = 7 words
        w.writeCard32(now);
        w.writeCard32(1); // nmonitors = 1
        w.writeCard32(1); // noutputs = 1
        w.writeCard32(0); // pad1
        w.writeCard32(0); // pad2
        w.writeCard32(0); // pad3

        // Monitor info (24 bytes):
        w.writeCard32(0); // name atom = 0
        w.writeCard8(1); // primary = 1 (true)
        w.writeCard8(1); // automatic = 1 (true)
        w.writeCard16(1); // noutput = 1
        w.writeInt16(0); // x = 0
        w.writeInt16(0); // y = 0
        w.writeCard16(width);
        w.writeCard16(height);
        w.writeCard32(widthMm);
        w.writeCard32(heightMm);

        // outputs:
        w.writeCard32(1); // output 1

        server.sendToClient(client.id, w.toUint8Array());
        server.addLog(`RandR GetMonitors -> 1 monitor (${width}x${height})`, 'x11');
        return;
      }

      case RANDR_OPCODES.GetOutputPrimary: {
        const win = reader.readCard32();
        const w = new BinaryWriter(32, isLE);
        w.writeCard8(1); // Reply
        w.writeCard8(0);
        w.writeCard16(seq);
        w.writeCard32(0); // 0 extra words
        w.writeCard32(1); // primary output = 1
        for (let i = 0; i < 20; i++) w.writeCard8(0);
        server.sendToClient(client.id, w.toUint8Array());
        return;
      }

      case RANDR_OPCODES.GetProviders: {
        const win = reader.readCard32();
        const w = new BinaryWriter(32, isLE);
        w.writeCard8(1); // Reply
        w.writeCard8(0);
        w.writeCard16(seq);
        w.writeCard32(0); // 0 extra words
        w.writeCard32(now);
        w.writeCard16(0); // nProviders = 0
        w.writeCard16(0); // pad1
        for (let i = 0; i < 16; i++) w.writeCard8(0); // pad2..pad5
        server.sendToClient(client.id, w.toUint8Array());
        server.addLog('RandR GetProviders -> 0 providers', 'x11');
        return;
      }

      case RANDR_OPCODES.GetProviderInfo: {
        const provider = reader.readCard32();
        const configTimestamp = reader.readCard32();
        const w = new BinaryWriter(32, isLE);
        w.writeCard8(1); // Reply
        w.writeCard8(0); // status = Success
        w.writeCard16(seq);
        w.writeCard32(0);
        w.writeCard32(now);
        for (let i = 0; i < 20; i++) w.writeCard8(0);
        server.sendToClient(client.id, w.toUint8Array());
        return;
      }

      case RANDR_OPCODES.GetCrtcGammaSize: {
        const crtc = reader.readCard32();
        const w = new BinaryWriter(32, isLE);
        w.writeCard8(1); // Reply
        w.writeCard8(0);
        w.writeCard16(seq);
        w.writeCard32(0);
        w.writeCard16(0); // gamma size = 0
        w.writeCard16(0); // pad
        for (let i = 0; i < 20; i++) w.writeCard8(0);
        server.sendToClient(client.id, w.toUint8Array());
        return;
      }

      case RANDR_OPCODES.GetCrtcGamma: {
        const crtc = reader.readCard32();
        const w = new BinaryWriter(32, isLE);
        w.writeCard8(1); // Reply
        w.writeCard8(0);
        w.writeCard16(seq);
        w.writeCard32(0);
        w.writeCard16(0); // size = 0
        w.writeCard16(0); // pad
        for (let i = 0; i < 20; i++) w.writeCard8(0);
        server.sendToClient(client.id, w.toUint8Array());
        return;
      }

      case RANDR_OPCODES.ListOutputProperties: {
        const output = reader.readCard32();
        const w = new BinaryWriter(32, isLE);
        w.writeCard8(1); // Reply
        w.writeCard8(0);
        w.writeCard16(seq);
        w.writeCard32(0);
        w.writeCard16(0); // nAtoms = 0
        w.writeCard16(0); // pad
        for (let i = 0; i < 20; i++) w.writeCard8(0);
        server.sendToClient(client.id, w.toUint8Array());
        return;
      }

      case RANDR_OPCODES.SetCrtcConfig: {
        const w = new BinaryWriter(32, isLE);
        w.writeCard8(1); // Reply
        w.writeCard8(0); // RRSetConfigSuccess
        w.writeCard16(seq);
        w.writeCard32(0);
        w.writeCard32(now);
        for (let i = 0; i < 20; i++) w.writeCard8(0);
        server.sendToClient(client.id, w.toUint8Array());
        return;
      }

      case RANDR_OPCODES.SetScreenConfig: {
        const w = new BinaryWriter(32, isLE);
        w.writeCard8(1); // Reply
        w.writeCard8(0); // RRSetConfigSuccess
        w.writeCard16(seq);
        w.writeCard32(0);
        w.writeCard32(now);
        w.writeCard32(cfgTime);
        w.writeCard32(server.rootWindowId);
        w.writeCard16(1); // subpixelOrder
        w.writeCard16(0); // pad
        for (let i = 0; i < 8; i++) w.writeCard8(0);
        server.sendToClient(client.id, w.toUint8Array());
        return;
      }

      case RANDR_OPCODES.GetOutputProperty: {
        const w = new BinaryWriter(32, isLE);
        w.writeCard8(1); // Reply
        w.writeCard8(0); // format = 0 (empty/None)
        w.writeCard16(seq);
        w.writeCard32(0); // length = 0
        w.writeCard32(0); // propertyType = None
        w.writeCard32(0); // bytesAfter = 0
        w.writeCard32(0); // nItems = 0
        w.writeCard32(0); // pad1
        w.writeCard32(0); // pad2
        w.writeCard32(0); // pad3
        server.sendToClient(client.id, w.toUint8Array());
        server.addLog('RandR GetOutputProperty -> empty', 'x11');
        return;
      }

      default: {
        server.addLog(`RandR minor opcode ${minorOpcode} -> default empty reply`, 'x11');
        const w = new BinaryWriter(32, isLE);
        w.writeCard8(1); // Reply
        w.writeCard8(0);
        w.writeCard16(seq);
        w.writeCard32(0);
        for (let i = 0; i < 24; i++) w.writeCard8(0);
        server.sendToClient(client.id, w.toUint8Array());
        return;
      }
    }
  }
);

export const handleShape = createHandler(
  129,
  'Shape',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
    const minorOpcode = dataByte;
    if (minorOpcode === 0) {
      // ShapeQueryVersion
      const w = new BinaryWriter(32, isLE);
      w.writeCard8(1); // Reply
      w.writeCard8(0);
      w.writeCard16(seq);
      w.writeCard32(0);
      w.writeCard16(1); // major = 1
      w.writeCard16(1); // minor = 1
      for (let i = 0; i < 20; i++) w.writeCard8(0);
      server.sendToClient(client.id, w.toUint8Array());
      server.addLog('SHAPE ShapeQueryVersion -> 1.1', 'x11');
      return;
    }
    if (minorOpcode === 1) {
      // ShapeRectangles
      const op = reader.readCard8();
      const destKind = reader.readCard8();
      reader.skip(2);
      const destWinId = reader.readCard32();
      const xOff = reader.readInt16();
      const yOff = reader.readInt16();
      if (destKind === 0) {
        const win = server.windows.get(destWinId);
        if (!win) return;
        const topWin = server.getTopLevelWindow(win);
        const offset = server.getDrawableOffset(win.id);
        if (!topWin.shapeMaskCanvas || topWin.shapeMaskCanvas.width !== topWin.width || topWin.shapeMaskCanvas.height !== topWin.height) {
          const maskCanvas = document.createElement('canvas');
          maskCanvas.width = Math.max(1, topWin.width);
          maskCanvas.height = Math.max(1, topWin.height);
          topWin.shapeMaskCanvas = maskCanvas;
        }
        const mCtx = topWin.shapeMaskCanvas.getContext('2d')!;
        mCtx.save();
        if (op === 0) mCtx.clearRect(0, 0, topWin.shapeMaskCanvas.width, topWin.shapeMaskCanvas.height);
        mCtx.globalCompositeOperation = op === 3 ? 'destination-out' : 'source-over';
        mCtx.fillStyle = '#ffffff';
        while (reader.remaining() >= 8) {
          const rx = reader.readInt16();
          const ry = reader.readInt16();
          const rw = reader.readCard16();
          const rh = reader.readCard16();
          mCtx.fillRect(offset.x + xOff + rx, offset.y + yOff + ry, rw, rh);
        }
        mCtx.restore();
        topWin.shaped = true;
        win.shaped = true;
        server.applyShapeMask(topWin);
        server.windows = new Map(server.windows);
        server.notifyGeomChange?.();
      }
      return;
    }

    if (minorOpcode === 2) {
      // ShapeMask
      const op = reader.readCard8();
      const destKind = reader.readCard8();
      reader.skip(2);
      const destWinId = reader.readCard32();
      const xOff = reader.readInt16();
      const yOff = reader.readInt16();
      const srcBitmap = reader.readCard32();

      if (destKind === 0) {
        const win = server.windows.get(destWinId);
        if (!win) return;
        const topWin = server.getTopLevelWindow(win);
        const offset = server.getDrawableOffset(win.id);

        if (srcBitmap === 0) {
          topWin.shaped = false;
          win.shaped = false;
          topWin.shapeMask = 0;
          topWin.shapeMaskCanvas = undefined;
        } else {
          const srcPix = server.pixmaps.get(srcBitmap);
          if (srcPix && srcPix.canvas) {
            if (!topWin.shapeMaskCanvas || topWin.shapeMaskCanvas.width !== topWin.width || topWin.shapeMaskCanvas.height !== topWin.height) {
              const maskCanvas = document.createElement('canvas');
              maskCanvas.width = Math.max(1, topWin.width);
              maskCanvas.height = Math.max(1, topWin.height);
              topWin.shapeMaskCanvas = maskCanvas;
            }
            const mCtx = topWin.shapeMaskCanvas.getContext('2d')!;
            mCtx.save();
            if (op === 0) {
              mCtx.clearRect(0, 0, topWin.shapeMaskCanvas.width, topWin.shapeMaskCanvas.height);
              mCtx.globalCompositeOperation = 'source-over';
            } else if (op === 2) {
              mCtx.globalCompositeOperation = 'destination-in';
            } else if (op === 3) {
              mCtx.globalCompositeOperation = 'destination-out';
            } else {
              mCtx.globalCompositeOperation = 'source-over';
            }
            mCtx.drawImage(srcPix.canvas, offset.x + xOff, offset.y + yOff);
            mCtx.restore();

            topWin.shaped = true;
            win.shaped = true;
            topWin.shapeMask = srcBitmap;
            server.applyShapeMask(topWin);
          }
        }
        server.windows = new Map(server.windows);
        server.notifyGeomChange?.();
      }
      return;
    }

    // Other void shape operations: Combine (3), Offset (4), SelectInput (6)
  }
);

export const handleXInput = createHandler(
  OPCODES.XInput,
  'XInput',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
    const minorOpcode = dataByte;

    switch (minorOpcode) {
      case XINPUT_OPCODES.GetExtensionVersion: {
        const w = new BinaryWriter(32, isLE);
        w.writeCard8(1); // Reply
        w.writeCard8(1);
        w.writeCard16(seq);
        w.writeCard32(0); // length = 0
        w.writeCard16(2); // major_version = 2
        w.writeCard16(2); // minor_version = 2
        w.writeCard8(1); // present = 1
        for (let i = 0; i < 19; i++) w.writeCard8(0);
        server.sendToClient(client.id, w.toUint8Array());
        server.addLog('XInput GetExtensionVersion -> 2.2', 'x11');
        return;
      }

      case XINPUT_OPCODES.ListInputDevices: {
        const w = new BinaryWriter(32, isLE);
        w.writeCard8(1); // Reply
        w.writeCard8(2);
        w.writeCard16(seq);
        w.writeCard32(0); // length = 0
        w.writeCard8(0); // ndevices = 0
        for (let i = 0; i < 23; i++) w.writeCard8(0);
        server.sendToClient(client.id, w.toUint8Array());
        server.addLog('XInput ListInputDevices -> 0 devices', 'x11');
        return;
      }

      case XINPUT_OPCODES.QueryVersion: {
        const clientMajor = reader.remaining() >= 2 ? reader.readCard16() : 2;
        const clientMinor = reader.remaining() >= 2 ? reader.readCard16() : 2;
        const negotiatedMajor = Math.min(clientMajor, 2);
        const negotiatedMinor = clientMajor >= 2 ? Math.min(clientMinor, 2) : 0;

        const w = new BinaryWriter(32, isLE);
        w.writeCard8(1); // Reply
        w.writeCard8(0);
        w.writeCard16(seq);
        w.writeCard32(0); // length = 0
        w.writeCard16(negotiatedMajor);
        w.writeCard16(negotiatedMinor);
        for (let i = 0; i < 20; i++) w.writeCard8(0);
        server.sendToClient(client.id, w.toUint8Array());
        server.addLog(`XIQueryVersion: requested ${clientMajor}.${clientMinor} -> negotiated ${negotiatedMajor}.${negotiatedMinor}`, 'x11');
        return;
      }

      case XINPUT_OPCODES.QueryDevice: {
        const deviceId = reader.remaining() >= 2 ? reader.readCard16() : 0;
        const includePointer = deviceId === 0 || deviceId === 1 || deviceId === 2;
        const includeKeyboard = deviceId === 0 || deviceId === 1 || deviceId === 3;

        const devBuffers: Uint8Array[] = [];
        let numDevices = 0;

        if (includePointer) {
          numDevices++;
          const name = 'Virtual core pointer';
          const nameBytes = new TextEncoder().encode(name);
          const padLen = (4 - (nameBytes.length % 4)) % 4;
          const devW = new BinaryWriter(12 + nameBytes.length + padLen, isLE);
          devW.writeCard16(2); // deviceid = 2
          devW.writeCard16(XINPUT_DEVICE_USE.MasterPointer); // use = 1
          devW.writeCard16(3); // attachment = 3 (Master Keyboard)
          devW.writeCard16(0); // num_classes = 0
          devW.writeCard16(nameBytes.length); // name_len = 20
          devW.writeCard8(1); // enabled = 1
          devW.writeCard8(0); // pad
          devW.writeBytes(nameBytes);
          for (let i = 0; i < padLen; i++) devW.writeCard8(0);
          devBuffers.push(devW.toUint8Array());
        }

        if (includeKeyboard) {
          numDevices++;
          const name = 'Virtual core keyboard';
          const nameBytes = new TextEncoder().encode(name);
          const padLen = (4 - (nameBytes.length % 4)) % 4;
          const devW = new BinaryWriter(12 + nameBytes.length + padLen, isLE);
          devW.writeCard16(3); // deviceid = 3
          devW.writeCard16(XINPUT_DEVICE_USE.MasterKeyboard); // use = 2
          devW.writeCard16(2); // attachment = 2 (Master Pointer)
          devW.writeCard16(0); // num_classes = 0
          devW.writeCard16(nameBytes.length); // name_len = 21
          devW.writeCard8(1); // enabled = 1
          devW.writeCard8(0); // pad
          devW.writeBytes(nameBytes);
          for (let i = 0; i < padLen; i++) devW.writeCard8(0);
          devBuffers.push(devW.toUint8Array());
        }

        const totalDevBytes = devBuffers.reduce((sum, b) => sum + b.length, 0);
        const extraWords = totalDevBytes / 4;

        const w = new BinaryWriter(32 + totalDevBytes, isLE);
        w.writeCard8(1); // Reply
        w.writeCard8(0);
        w.writeCard16(seq);
        w.writeCard32(extraWords);
        w.writeCard16(numDevices);
        for (let i = 0; i < 22; i++) w.writeCard8(0);
        for (const b of devBuffers) {
          w.writeBytes(b);
        }
        server.sendToClient(client.id, w.toUint8Array());
        server.addLog(`XIQueryDevice: id=${deviceId} returned ${numDevices} devices`, 'x11');
        return;
      }

      case XINPUT_OPCODES.SelectEvents: {
        const winId = reader.readCard32();
        const numMasks = reader.readCard16();
        reader.skip(2);
        let wantsRawMotion = false;
        for (let i = 0; i < numMasks; i++) {
          if (reader.remaining() < 4) break;
          const _deviceId = reader.readCard16();
          const maskLen = reader.readCard16(); // in 4-byte units
          const maskBytes = reader.readBytes(Math.min(maskLen * 4, reader.remaining()));
          // XI_RawMotion = event type 17 -> byte 2, bit 1 (0x02)
          if (maskBytes.length > 2 && (maskBytes[2] & 0x02) !== 0) {
            wantsRawMotion = true;
          }
        }
        if (wantsRawMotion) {
          server.xiRawMotionClients.add(client.id);
        } else if (winId === server.rootWindowId) {
          server.xiRawMotionClients.delete(client.id);
        }
        return;
      }

      case XINPUT_OPCODES.GetSelectedEvents: {
        const w = new BinaryWriter(32, isLE);
        w.writeCard8(1);
        w.writeCard8(0);
        w.writeCard16(seq);
        w.writeCard32(0); // length = 0
        w.writeCard16(0); // num_masks = 0
        for (let i = 0; i < 22; i++) w.writeCard8(0);
        server.sendToClient(client.id, w.toUint8Array());
        return;
      }

      case XINPUT_OPCODES.SetClientPointer: {
        // Void reply
        return;
      }

      case XINPUT_OPCODES.GetClientPointer: {
        const w = new BinaryWriter(32, isLE);
        w.writeCard8(1);
        w.writeCard8(0);
        w.writeCard16(seq);
        w.writeCard32(0); // length = 0
        w.writeCard8(1); // set = 1
        w.writeCard8(0); // pad
        w.writeCard16(2); // deviceid = 2 (Master Pointer)
        for (let i = 0; i < 20; i++) w.writeCard8(0);
        server.sendToClient(client.id, w.toUint8Array());
        return;
      }

      case XINPUT_OPCODES.QueryPointer: {
        const w = new BinaryWriter(56, isLE);
        w.writeCard8(1); // Reply
        w.writeCard8(0);
        w.writeCard16(seq);
        w.writeCard32(6); // extra words = 6 ((56 - 32) / 4)
        w.writeCard32(server.rootWindowId);
        w.writeCard32(server.activeWindowId || 0);
        w.writeCard32(server.rootPointerX << 16); // FP1616
        w.writeCard32(server.rootPointerY << 16); // FP1616
        w.writeCard32(server.rootPointerX << 16); // FP1616
        w.writeCard32(server.rootPointerY << 16); // FP1616
        w.writeCard8(1); // same_screen = 1
        w.writeCard8(0); // pad1
        w.writeCard16(0); // buttons_len = 0
        w.writeCard32(0); // base_mods
        w.writeCard32(0); // latched_mods
        w.writeCard32(0); // locked_mods
        w.writeCard32(0); // effective_mods
        w.writeCard8(0); // base_group
        w.writeCard8(0); // latched_group
        w.writeCard8(0); // locked_group
        w.writeCard8(0); // effective_group
        server.sendToClient(client.id, w.toUint8Array());
        return;
      }

      case XINPUT_OPCODES.PassiveGrabDevice: {
        const w = new BinaryWriter(32, isLE);
        w.writeCard8(1);
        w.writeCard8(0);
        w.writeCard16(seq);
        w.writeCard32(0);
        w.writeCard16(0); // num_modifiers = 0
        for (let i = 0; i < 22; i++) w.writeCard8(0);
        server.sendToClient(client.id, w.toUint8Array());
        return;
      }

      case XINPUT_OPCODES.PassiveUngrabDevice: {
        // Void reply
        return;
      }

      case XINPUT_OPCODES.ListProperties: {
        const w = new BinaryWriter(32, isLE);
        w.writeCard8(1);
        w.writeCard8(0);
        w.writeCard16(seq);
        w.writeCard32(0);
        w.writeCard16(0); // num_properties = 0
        for (let i = 0; i < 22; i++) w.writeCard8(0);
        server.sendToClient(client.id, w.toUint8Array());
        return;
      }

      case XINPUT_OPCODES.GetProperty: {
        const w = new BinaryWriter(32, isLE);
        w.writeCard8(1);
        w.writeCard8(0);
        w.writeCard16(seq);
        w.writeCard32(0);
        w.writeCard32(0); // type = None
        w.writeCard32(0); // bytesAfter = 0
        w.writeCard32(0); // numItems = 0
        w.writeCard8(0); // format = 0
        for (let i = 0; i < 11; i++) w.writeCard8(0);
        server.sendToClient(client.id, w.toUint8Array());
        return;
      }

      default: {
        server.addLog(`XInput minor opcode ${minorOpcode} -> default empty reply`, 'x11');
        const w = new BinaryWriter(32, isLE);
        w.writeCard8(1); // Reply
        w.writeCard8(minorOpcode);
        w.writeCard16(seq);
        w.writeCard32(0);
        for (let i = 0; i < 24; i++) w.writeCard8(0);
        server.sendToClient(client.id, w.toUint8Array());
        return;
      }
    }
  }
);

export const handleXKB = createHandler(
  OPCODES.XKB,
  'XKB',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
    const minorOpcode = dataByte;

    switch (minorOpcode) {
      case XKB_OPCODES.UseExtension: {
        const wantedMajor = reader.remaining() >= 2 ? reader.readCard16() : 1;
        const wantedMinor = reader.remaining() >= 2 ? reader.readCard16() : 0;
        const w = new BinaryWriter(32, isLE);
        w.writeCard8(1); // Reply
        w.writeCard8(1); // supported = 1 (BOOL)
        w.writeCard16(seq);
        w.writeCard32(0); // length = 0
        w.writeCard16(1); // serverMajor = 1
        w.writeCard16(0); // serverMinor = 0
        for (let i = 0; i < 20; i++) w.writeCard8(0);
        server.sendToClient(client.id, w.toUint8Array());
        server.addLog(`XKB UseExtension: wanted ${wantedMajor}.${wantedMinor} -> supported 1.0`, 'x11');
        return;
      }

      case XKB_OPCODES.SelectEvents:
      case XKB_OPCODES.Bell:
      case XKB_OPCODES.LatchLockState:
      case XKB_OPCODES.SetControls:
      case XKB_OPCODES.SetDeviceInfo: {
        // Void replies
        return;
      }

      case XKB_OPCODES.GetState: {
        const devId = reader.remaining() >= 2 ? reader.readCard16() : 3;
        const w = new BinaryWriter(32, isLE);
        w.writeCard8(1); // Reply
        w.writeCard8((devId & 0xff) || 3); // deviceID
        w.writeCard16(seq);
        w.writeCard32(0); // length = 0
        w.writeCard8(0); // mods
        w.writeCard8(0); // baseMods
        w.writeCard8(0); // latchedMods
        w.writeCard8(0); // lockedMods
        w.writeCard8(0); // group
        w.writeCard8(0); // lockedGroup
        w.writeCard16(0); // baseGroup (INT16)
        w.writeCard16(0); // latchedGroup (INT16)
        w.writeCard8(0); // compatState
        w.writeCard8(0); // grabMods
        w.writeCard8(0); // compatGrabMods
        w.writeCard8(0); // lookupMods
        w.writeCard8(0); // compatLookupMods
        w.writeCard8(0); // pad1
        w.writeCard16(server.pointerButtons & 0xffff); // ptrBtnState
        w.writeCard16(0); // pad2
        w.writeCard32(0); // pad3
        server.sendToClient(client.id, w.toUint8Array());
        return;
      }

      case XKB_OPCODES.GetControls: {
        const devId = reader.remaining() >= 2 ? reader.readCard16() : 3;
        const w = new BinaryWriter(92, isLE);
        w.writeCard8(1); // Reply
        w.writeCard8((devId & 0xff) || 3); // deviceID
        w.writeCard16(seq);
        w.writeCard32(15); // extra words = 15 ((92 - 32) / 4)
        w.writeCard8(0); // mkDfltBtn
        w.writeCard8(1); // numGroups
        w.writeCard8(0); // groupsWrap
        w.writeCard8(0); // internalMods
        w.writeCard8(0); // ignoreLockMods
        w.writeCard8(0); // internalRealMods
        w.writeCard8(0); // ignoreLockRealMods
        w.writeCard8(0); // pad1
        w.writeCard16(0); // internalVMods
        w.writeCard16(0); // ignoreLockVMods
        w.writeCard16(500); // repeatDelay (500ms)
        w.writeCard16(30); // repeatInterval (30ms)
        w.writeCard16(0); // slowKeysDelay
        w.writeCard16(0); // debounceDelay
        w.writeCard16(0); // mkDelay
        w.writeCard16(0); // mkInterval
        w.writeCard16(0); // mkTimeToMax
        w.writeCard16(0); // mkMaxSpeed
        w.writeCard16(0); // mkCurve
        w.writeCard16(0); // axOptions
        w.writeCard16(0); // axTimeout
        w.writeCard16(0); // axtOptsMask
        w.writeCard16(0); // axtOptsValues
        w.writeCard16(0); // pad2
        w.writeCard32(0); // axtCtrlsMask
        w.writeCard32(0); // axtCtrlsValues
        w.writeCard32(0); // enabledCtrls
        for (let i = 0; i < 32; i++) w.writeCard8(0xff); // perKeyRepeat
        server.sendToClient(client.id, w.toUint8Array());
        return;
      }

      case XKB_OPCODES.GetMap: {
        const devId = reader.remaining() >= 2 ? reader.readCard16() : 3;
        const full = reader.remaining() >= 2 ? reader.readCard16() : 0;
        const partial = reader.remaining() >= 2 ? reader.readCard16() : 0;
        const reqMask = full | partial;
        const wantTypes = reqMask === 0 || (reqMask & 0x01) !== 0;
        const wantSyms = reqMask === 0 || (reqMask & 0x02) !== 0;
        const present = (wantTypes ? 0x01 : 0) | (wantSyms ? 0x02 : 0);

        const typesBytes = wantTypes ? 64 : 0;
        const symsBytes = wantSyms ? 248 * 16 : 0;
        const totalBytes = 40 + typesBytes + symsBytes;
        const length = (totalBytes - 32) / 4;

        const w = new BinaryWriter(totalBytes, isLE);
        w.writeCard8(1); // Reply
        w.writeCard8((devId & 0xff) || 3); // deviceID
        w.writeCard16(seq);
        w.writeCard32(length);
        w.writeCard16(0); // pad1
        w.writeCard8(8); // minKeyCode = 8
        w.writeCard8(255); // maxKeyCode = 255
        w.writeCard16(present);
        w.writeCard8(0); // firstType
        w.writeCard8(wantTypes ? 4 : 0); // nTypes
        w.writeCard8(4); // totalTypes
        w.writeCard8(wantSyms ? 8 : 0); // firstKeySym
        w.writeCard16(wantSyms ? 496 : 0); // totalSyms
        w.writeCard8(wantSyms ? 248 : 0); // nKeySyms
        w.writeCard8(0); // firstKeyAct
        w.writeCard16(0); // totalActs
        w.writeCard8(0); // nKeyActs
        w.writeCard8(0); // firstKeyBehavior
        w.writeCard8(0); // nKeyBehaviors
        w.writeCard8(0); // totalKeyBehaviors
        w.writeCard8(0); // firstKeyExplicit
        w.writeCard8(0); // nKeyExplicit
        w.writeCard8(0); // totalKeyExplicit
        w.writeCard8(0); // firstModMapKey
        w.writeCard8(0); // nModMapKeys
        w.writeCard8(0); // totalModMapKeys
        w.writeCard8(0); // firstVModMapKey
        w.writeCard8(0); // nVModMapKeys
        w.writeCard8(0); // totalVModMapKeys
        w.writeCard8(0); // pad2
        w.writeCard16(0); // virtualMods

        if (wantTypes) {
          // Type 0 (ONE_LEVEL)
          w.writeCard8(0); w.writeCard8(0); w.writeCard16(0); w.writeCard8(1); w.writeCard8(0); w.writeCard16(0); // 8 bytes
          // Type 1 (TWO_LEVEL)
          w.writeCard8(1); w.writeCard8(1); w.writeCard16(0); w.writeCard8(2); w.writeCard8(1); w.writeCard16(0); // 8 bytes
          w.writeCard8(1); w.writeCard8(1); w.writeCard8(1); w.writeCard8(1); w.writeCard16(0); w.writeCard16(0); // entry (8 bytes)
          // Type 2 (ALPHABETIC)
          w.writeCard8(3); w.writeCard8(3); w.writeCard16(0); w.writeCard8(2); w.writeCard8(2); w.writeCard16(0); // 8 bytes
          w.writeCard8(1); w.writeCard8(1); w.writeCard8(1); w.writeCard8(1); w.writeCard16(0); w.writeCard16(0); // entry1 (8 bytes)
          w.writeCard8(1); w.writeCard8(2); w.writeCard8(1); w.writeCard8(2); w.writeCard16(0); w.writeCard16(0); // entry2 (8 bytes)
          // Type 3 (KEYPAD)
          w.writeCard8(0x11); w.writeCard8(0x11); w.writeCard16(0); w.writeCard8(2); w.writeCard8(1); w.writeCard16(0); // 8 bytes
          w.writeCard8(1); w.writeCard8(1); w.writeCard8(1); w.writeCard8(1); w.writeCard16(0); w.writeCard16(0); // entry (8 bytes)
        }

        if (wantSyms) {
          for (let k = 8; k <= 255; k++) {
            const def = KEYCODE_MAP.get(k);
            const sym0 = def ? def.keysym : 0;
            const sym1 = def ? (def.shiftedKeysym || def.keysym) : 0;
            const isAlpha = sym0 >= 0x61 && sym0 <= 0x7a;
            const typeIdx = isAlpha ? 2 : 1;
            // xkbSymMapWireDesc (8 bytes)
            w.writeCard8(typeIdx); w.writeCard8(0); w.writeCard8(0); w.writeCard8(0);
            w.writeCard8(1); // groupInfo
            w.writeCard8(2); // width
            w.writeCard16(2); // nSyms
            // 2 keysyms (8 bytes)
            w.writeCard32(sym0);
            w.writeCard32(sym1);
          }
        }

        server.sendToClient(client.id, w.toUint8Array());
        return;
      }

      case XKB_OPCODES.PerClientFlags: {
        const devId = reader.remaining() >= 2 ? reader.readCard16() : 3;
        const w = new BinaryWriter(32, isLE);
        w.writeCard8(1);
        w.writeCard8((devId & 0xff) || 3);
        w.writeCard16(seq);
        w.writeCard32(0);
        w.writeCard32(1); // supported = 1 (XkbPCF_DetectableAutoRepeatMask)
        w.writeCard32(1); // value = 1
        w.writeCard32(0); // autoCtrls
        w.writeCard32(0); // autoCtrlValues
        w.writeCard32(0); // pad1
        w.writeCard32(0); // pad2
        server.sendToClient(client.id, w.toUint8Array());
        return;
      }

      case XKB_OPCODES.GetDeviceInfo: {
        const devId = reader.remaining() >= 2 ? reader.readCard16() : 3;
        const w = new BinaryWriter(32, isLE);
        w.writeCard8(1);
        w.writeCard8((devId & 0xff) || 3);
        w.writeCard16(seq);
        w.writeCard32(0);
        w.writeCard16(0); // present
        w.writeCard16(0); // supported
        w.writeCard16(0); // unsupported
        w.writeCard16(0); // nDeviceLedFBs
        w.writeCard8(0); // firstBtnWanted
        w.writeCard8(0); // nBtnsWanted
        w.writeCard8(0); // firstBtnRtrn
        w.writeCard8(0); // nBtnsRtrn
        w.writeCard8(0); // totalBtns
        w.writeCard8(0); // hasOwnState
        w.writeCard16(0); // dfltKbdFB
        w.writeCard16(0); // dfltLedFB
        w.writeCard16(0); // pad
        w.writeCard32(0); // devType
        server.sendToClient(client.id, w.toUint8Array());
        return;
      }

      default: {
        server.addLog(`XKB minor opcode ${minorOpcode} -> default empty reply`, 'x11');
        const w = new BinaryWriter(32, isLE);
        w.writeCard8(1); // Reply
        w.writeCard8(minorOpcode);
        w.writeCard16(seq);
        w.writeCard32(0);
        for (let i = 0; i < 24; i++) w.writeCard8(0);
        server.sendToClient(client.id, w.toUint8Array());
        return;
      }
    }
  }
);

interface XFixesRect { x: number; y: number; w: number; h: number }
interface ExtRuntimeState {
  regions: Map<number, XFixesRect[]>;
  counters: Map<number, bigint>;
  fences: Map<number, boolean>;
}
const extStates = new WeakMap<object, ExtRuntimeState>();
function getExtState(server: object): ExtRuntimeState {
  let s = extStates.get(server);
  if (!s) {
    s = { regions: new Map(), counters: new Map(), fences: new Map() };
    extStates.set(server, s);
  }
  return s;
}

export const handleBigRequests = createHandler(
  OPCODES.BigRequests,
  'BigRequests',
  (server, { client, dataByte, seq, isLE }) => {
    if (dataByte === 0) {
      // BigReqEnable -> max request length in 4-byte words (16 MB)
      const w = new BinaryWriter(32, isLE);
      w.writeCard8(1);
      w.writeCard8(0);
      w.writeCard16(seq);
      w.writeCard32(0);
      w.writeCard32(4194303);
      for (let i = 0; i < 20; i++) w.writeCard8(0);
      server.sendToClient(client.id, w.toUint8Array());
    }
  }
);

export const handleXFixes = createHandler(
  OPCODES.XFixes,
  'XFixes',
  (server, { client, dataByte, reader, seq, isLE }) => {
    const ext = getExtState(server);
    switch (dataByte) {
      case 0: {
        // QueryVersion -> 5.0
        const w = new BinaryWriter(32, isLE);
        w.writeCard8(1);
        w.writeCard8(0);
        w.writeCard16(seq);
        w.writeCard32(0);
        w.writeCard32(5);
        w.writeCard32(0);
        for (let i = 0; i < 16; i++) w.writeCard8(0);
        server.sendToClient(client.id, w.toUint8Array());
        return;
      }
      case 4: {
        // GetCursorImage -> 1x1 transparent cursor
        const w = new BinaryWriter(36, isLE);
        w.writeCard8(1);
        w.writeCard8(0);
        w.writeCard16(seq);
        w.writeCard32(1);
        w.writeInt16(Math.round(server.rootPointerX));
        w.writeInt16(Math.round(server.rootPointerY));
        w.writeCard16(1);
        w.writeCard16(1);
        w.writeCard16(0);
        w.writeCard16(0);
        w.writeCard32(1); // cursor_serial
        for (let i = 0; i < 8; i++) w.writeCard8(0);
        w.writeCard32(0); // ARGB pixel
        server.sendToClient(client.id, w.toUint8Array());
        return;
      }
      case 5: {
        // CreateRegion
        const rid = reader.readCard32();
        const rects: XFixesRect[] = [];
        while (reader.remaining() >= 8) {
          rects.push({ x: reader.readInt16(), y: reader.readInt16(), w: reader.readCard16(), h: reader.readCard16() });
        }
        ext.regions.set(rid, rects);
        return;
      }
      case 7: {
        // CreateRegionFromWindow
        const rid = reader.readCard32();
        const wid = reader.readCard32();
        const win = server.windows.get(wid);
        ext.regions.set(rid, win ? [{ x: 0, y: 0, w: win.width, h: win.height }] : []);
        return;
      }
      case 10: {
        ext.regions.delete(reader.readCard32());
        return;
      }
      case 11: {
        // SetRegion
        const rid = reader.readCard32();
        const rects: XFixesRect[] = [];
        while (reader.remaining() >= 8) {
          rects.push({ x: reader.readInt16(), y: reader.readInt16(), w: reader.readCard16(), h: reader.readCard16() });
        }
        ext.regions.set(rid, rects);
        return;
      }
      case 12: {
        // CopyRegion
        const src = reader.readCard32();
        const dst = reader.readCard32();
        ext.regions.set(dst, [...(ext.regions.get(src) || [])]);
        return;
      }
      case 19: {
        // FetchRegion
        const rid = reader.readCard32();
        const rects = ext.regions.get(rid) || [];
        let minX = 0, minY = 0, maxX = 0, maxY = 0;
        if (rects.length > 0) {
          minX = rects[0].x; minY = rects[0].y;
          maxX = rects[0].x + rects[0].w; maxY = rects[0].y + rects[0].h;
          for (const r of rects) {
            minX = Math.min(minX, r.x); minY = Math.min(minY, r.y);
            maxX = Math.max(maxX, r.x + r.w); maxY = Math.max(maxY, r.y + r.h);
          }
        }
        const w = new BinaryWriter(32 + rects.length * 8, isLE);
        w.writeCard8(1);
        w.writeCard8(0);
        w.writeCard16(seq);
        w.writeCard32(rects.length * 2);
        w.writeInt16(minX);
        w.writeInt16(minY);
        w.writeCard16(Math.max(0, maxX - minX));
        w.writeCard16(Math.max(0, maxY - minY));
        for (let i = 0; i < 16; i++) w.writeCard8(0);
        for (const r of rects) {
          w.writeInt16(r.x); w.writeInt16(r.y); w.writeCard16(r.w); w.writeCard16(r.h);
        }
        server.sendToClient(client.id, w.toUint8Array());
        return;
      }
      case 24: {
        // GetCursorName
        const w = new BinaryWriter(32, isLE);
        w.writeCard8(1); w.writeCard8(0); w.writeCard16(seq); w.writeCard32(0);
        for (let i = 0; i < 24; i++) w.writeCard8(0);
        server.sendToClient(client.id, w.toUint8Array());
        return;
      }
      case 25: {
        // GetCursorImageAndName
        const w = new BinaryWriter(36, isLE);
        w.writeCard8(1); w.writeCard8(0); w.writeCard16(seq); w.writeCard32(1);
        w.writeInt16(Math.round(server.rootPointerX));
        w.writeInt16(Math.round(server.rootPointerY));
        w.writeCard16(1); w.writeCard16(1); w.writeCard16(0); w.writeCard16(0);
        w.writeCard32(1); // cursor_serial
        w.writeCard32(0); // cursor_atom
        w.writeCard16(0); // nbytes
        w.writeCard16(0);
        w.writeCard32(0); // pixel
        server.sendToClient(client.id, w.toUint8Array());
        return;
      }
      default:
        // Void XFIXES ops (SelectSelectionInput, SetWindowShapeRegion, SetPictureClipRegion, HideCursor, ShowCursor, etc.)
        return;
    }
  }
);

export const handleSync = createHandler(
  OPCODES.Sync,
  'Sync',
  (server, { client, dataByte, reader, seq, isLE }) => {
    const ext = getExtState(server);
    switch (dataByte) {
      case 0: {
        // Initialize -> 3.1
        const w = new BinaryWriter(32, isLE);
        w.writeCard8(1); w.writeCard8(0); w.writeCard16(seq); w.writeCard32(0);
        w.writeCard8(3); // major
        w.writeCard8(1); // minor
        for (let i = 0; i < 22; i++) w.writeCard8(0);
        server.sendToClient(client.id, w.toUint8Array());
        return;
      }
      case 1: {
        // ListSystemCounters -> 0
        const w = new BinaryWriter(32, isLE);
        w.writeCard8(1); w.writeCard8(0); w.writeCard16(seq); w.writeCard32(0);
        w.writeCard32(0); // nCounters
        for (let i = 0; i < 20; i++) w.writeCard8(0);
        server.sendToClient(client.id, w.toUint8Array());
        return;
      }
      case 2:
      case 3: {
        // CreateCounter / SetCounter
        const cid = reader.readCard32();
        const hi = BigInt(reader.readInt32());
        const lo = BigInt(reader.readCard32());
        ext.counters.set(cid, (hi << 32n) | lo);
        return;
      }
      case 4: {
        // ChangeCounter
        const cid = reader.readCard32();
        const hi = BigInt(reader.readInt32());
        const lo = BigInt(reader.readCard32());
        const cur = ext.counters.get(cid) ?? 0n;
        ext.counters.set(cid, cur + ((hi << 32n) | lo));
        return;
      }
      case 5: {
        // QueryCounter
        const cid = reader.readCard32();
        const val = ext.counters.get(cid) ?? 0n;
        const hi = Number(BigInt.asIntN(32, val >> 32n));
        const lo = Number(val & 0xffffffffn);
        const w = new BinaryWriter(32, isLE);
        w.writeCard8(1); w.writeCard8(0); w.writeCard16(seq); w.writeCard32(0);
        w.writeInt32(hi);
        w.writeCard32(lo);
        for (let i = 0; i < 16; i++) w.writeCard8(0);
        server.sendToClient(client.id, w.toUint8Array());
        return;
      }
      case 6: {
        ext.counters.delete(reader.readCard32());
        return;
      }
      case 10: {
        // QueryAlarm
        const w = new BinaryWriter(40, isLE);
        w.writeCard8(1); w.writeCard8(0); w.writeCard16(seq); w.writeCard32(2);
        for (let i = 0; i < 32; i++) w.writeCard8(0);
        server.sendToClient(client.id, w.toUint8Array());
        return;
      }
      case 13: {
        // GetPriority
        const w = new BinaryWriter(32, isLE);
        w.writeCard8(1); w.writeCard8(0); w.writeCard16(seq); w.writeCard32(0);
        w.writeInt32(0);
        for (let i = 0; i < 20; i++) w.writeCard8(0);
        server.sendToClient(client.id, w.toUint8Array());
        return;
      }
      case 14: {
        // CreateFence
        reader.skip(4); // drawable
        const fid = reader.readCard32();
        const triggered = reader.readCard8() !== 0;
        ext.fences.set(fid, triggered);
        return;
      }
      case 15: {
        ext.fences.set(reader.readCard32(), true);
        return;
      }
      case 16: {
        ext.fences.set(reader.readCard32(), false);
        return;
      }
      case 17: {
        ext.fences.delete(reader.readCard32());
        return;
      }
      case 18: {
        // QueryFence
        const fid = reader.readCard32();
        const triggered = ext.fences.get(fid) ? 1 : 0;
        const w = new BinaryWriter(32, isLE);
        w.writeCard8(1); w.writeCard8(0); w.writeCard16(seq); w.writeCard32(0);
        w.writeCard8(triggered);
        for (let i = 0; i < 23; i++) w.writeCard8(0);
        server.sendToClient(client.id, w.toUint8Array());
        return;
      }
      default:
        // Void SYNC ops (Await, CreateAlarm, ChangeAlarm, DestroyAlarm, SetPriority, AwaitFence)
        return;
    }
  }
);

export const extensionHandlers = [
  handleQueryBestSize,
  handleListExtensions,
  handleQueryExtension,
  handleRandR,
  handleShape,
  handleXInput,
  handleXKB,
  handleBigRequests,
  handleXFixes,
  handleSync,
];
