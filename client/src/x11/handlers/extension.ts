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

export const handleListExtensions = createHandler(
  OPCODES.ListExtensions,
  'ListExtensions',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
    // Report extensions "SHAPE" (5 bytes), "RANDR" (5 bytes), "XInputExtension" (15 bytes), "XKEYBOARD" (9 bytes), "GLX" (3 bytes), "RENDER" (6 bytes)
    // String 1: 1 byte len + 5 bytes "SHAPE" = 6 bytes
    // String 2: 1 byte len + 5 bytes "RANDR" = 6 bytes
    // String 3: 1 byte len + 15 bytes "XInputExtension" = 16 bytes
    // String 4: 1 byte len + 9 bytes "XKEYBOARD" = 10 bytes
    // String 5: 1 byte len + 3 bytes "GLX" = 4 bytes
    // String 6: 1 byte len + 6 bytes "RENDER" = 7 bytes
    // Total string bytes = 49 bytes + 3 pad bytes = 52 bytes = 13 words
    const w = new BinaryWriter(32 + 52, isLE);
    w.writeCard8(1);
    w.writeCard8(6); // nExtensions = 6
    w.writeCard16(seq);
    w.writeCard32(13); // extra words = 13 (52 bytes)
    for (let i = 0; i < 24; i++) w.writeCard8(0);
    w.writeCard8(5);
    w.writeString('SHAPE');
    w.writeCard8(5);
    w.writeString('RANDR');
    w.writeCard8(15);
    w.writeString('XInputExtension');
    w.writeCard8(9);
    w.writeString('XKEYBOARD');
    w.writeCard8(3);
    w.writeString('GLX');
    w.writeCard8(6);
    w.writeString('RENDER');
    w.writeCard8(0); // 3 bytes padding to 4-byte boundary
    w.writeCard8(0);
    w.writeCard8(0);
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

    if (name === 'SHAPE') {
      const w = new BinaryWriter(32, isLE);
      w.writeCard8(1); // Reply
      w.writeCard8(0);
      w.writeCard16(seq);
      w.writeCard32(0); // Extra length = 0
      w.writeCard8(1); // present = 1
      w.writeCard8(129); // major opcode = 129
      w.writeCard8(64); // first event = 64
      w.writeCard8(0); // first error = 0
      for (let i = 0; i < 20; i++) w.writeCard8(0);
      server.sendToClient(client.id, w.toUint8Array());
      server.addLog(`QueryExtension "SHAPE" -> present (major=129)`, 'x11');
      return;
    }

    if (name === 'RANDR') {
      const w = new BinaryWriter(32, isLE);
      w.writeCard8(1); // Reply
      w.writeCard8(0);
      w.writeCard16(seq);
      w.writeCard32(0); // Extra length = 0
      w.writeCard8(1); // present = 1
      w.writeCard8(OPCODES.RandR); // major opcode = 140
      w.writeCard8(65); // first event = 65 (RRScreenChangeNotify)
      w.writeCard8(0); // first error = 0
      for (let i = 0; i < 20; i++) w.writeCard8(0);
      server.sendToClient(client.id, w.toUint8Array());
      server.addLog(`QueryExtension "RANDR" -> present (major=140, firstEvent=65)`, 'x11');
      return;
    }

    if (name === 'XInputExtension') {
      const w = new BinaryWriter(32, isLE);
      w.writeCard8(1); // Reply
      w.writeCard8(0);
      w.writeCard16(seq);
      w.writeCard32(0); // Extra length = 0
      w.writeCard8(1); // present = 1
      w.writeCard8(OPCODES.XInput); // major opcode = 131
      w.writeCard8(66); // first event = 66
      w.writeCard8(0); // first error = 0
      for (let i = 0; i < 20; i++) w.writeCard8(0);
      server.sendToClient(client.id, w.toUint8Array());
      server.addLog(`QueryExtension "XInputExtension" -> present (major=131, firstEvent=66)`, 'x11');
      return;
    }

    if (name === 'XKEYBOARD') {
      const w = new BinaryWriter(32, isLE);
      w.writeCard8(1); // Reply
      w.writeCard8(0);
      w.writeCard16(seq);
      w.writeCard32(0); // Extra length = 0
      w.writeCard8(1); // present = 1
      w.writeCard8(OPCODES.XKB); // major opcode = 137
      w.writeCard8(85); // first event = 85
      w.writeCard8(0); // first error = 0
      for (let i = 0; i < 20; i++) w.writeCard8(0);
      server.sendToClient(client.id, w.toUint8Array());
      server.addLog(`QueryExtension "XKEYBOARD" -> present (major=137, firstEvent=85)`, 'x11');
      return;
    }

    if (name === 'RENDER') {
      const w = new BinaryWriter(32, isLE);
      w.writeCard8(1); // Reply
      w.writeCard8(0);
      w.writeCard16(seq);
      w.writeCard32(0); // Extra length = 0
      w.writeCard8(1); // present = 1
      w.writeCard8(OPCODES.Render); // major opcode = 139
      w.writeCard8(0); // first event = 0
      w.writeCard8(142); // first error = 142
      for (let i = 0; i < 20; i++) w.writeCard8(0);
      server.sendToClient(client.id, w.toUint8Array());
      server.addLog(`QueryExtension "RENDER" -> present (major=139, firstError=142)`, 'x11');
      return;
    }

    // Default: return present = 0
    const w = new BinaryWriter(32, isLE);
    w.writeCard8(1);
    w.writeCard8(0);
    w.writeCard16(seq);
    w.writeCard32(0);
    w.writeCard8(0); // present = 0
    w.writeCard8(0); // major opcode
    w.writeCard8(0); // first event
    w.writeCard8(0); // first error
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
    const widthMm = Math.round((width * 25.4) / 96);
    const heightMm = Math.round((height * 25.4) / 96);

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
    // Void shape operations: Rectangles (1), Mask (2), Combine (3), Offset (4), SelectInput (6)
    // Accept silently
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
        // Void reply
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

export const extensionHandlers = [
  handleQueryBestSize,
  handleListExtensions,
  handleQueryExtension,
  handleRandR,
  handleShape,
  handleXInput,
  handleXKB,
];
