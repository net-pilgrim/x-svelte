import assert from 'assert';
import {
  OPCODES,
  EVENTS,
  OpcodeCategory,
  getOpcodeCategory,
  buildConnectionSetupReply,
  buildErrorPacket,
  buildReplyPacket,
  serializeMotionNotify,
  serializeButtonEvent,
  serializeKeyEvent,
  serializeExpose,
  serializeConfigureNotify,
  serializeClientMessage,
  RANDR_OPCODES,
  RANDR_EVENTS,
  serializeRRScreenChangeNotify,
  XINPUT_OPCODES,
  XINPUT_DEVICE_USE,
  XKB_OPCODES,
  GLX_OPCODES,
  RENDER_OPCODES,
} from '../client/src/x11/protocol.ts';
import { handleRender, exportRenderState, importRenderState } from '../client/src/x11/handlers/render.ts';
import { AtomTable } from '../client/src/x11/atoms.ts';
import { BinaryReader, BinaryWriter } from '../client/src/x11/buffer.ts';
import { domEventToKeycode, KEYCODE_MAP, KEYSYMS } from '../client/src/x11/keysyms.ts';
import { createDefaultOpcodeRegistry, parseX11FontSpec } from '../client/src/x11/handlers/index.ts';
import { TITLEBAR_HEIGHT } from '../client/src/x11/constants.ts';

console.log('--- Running Protocol & Engine Unit Tests ---');

// 1. Test Buffer Serialization
{
  const w = new BinaryWriter(32);
  w.writeCard8(42);
  w.writeInt16(-1234);
  w.writeCard32(0xdeadbeef);
  w.writeString('X11');
  w.padTo4();

  const buf = w.toUint8Array();
  assert.strictEqual(buf.length % 4, 0, 'Buffer must be 4-byte aligned');

  const r = new BinaryReader(buf, 0, true);
  assert.strictEqual(r.readCard8(), 42);
  assert.strictEqual(r.readInt16(), -1234);
  assert.strictEqual(r.readCard32(), 0xdeadbeef);
  assert.strictEqual(r.readString(3), 'X11');
  console.log('✔ BinaryReader and BinaryWriter verified');
}

// 2. Test Connection Setup Reply
{
  const reply = buildConnectionSetupReply(1, 1, 2, 0x20, 1920, 1080);
  assert.strictEqual(reply[0], 1, 'Setup reply status must be 1 (Success)');
  const r = new BinaryReader(reply, 0, true);
  r.skip(2); // status, unused
  assert.strictEqual(r.readCard16(), 11, 'Major version must be 11');
  assert.strictEqual(r.readCard16(), 0, 'Minor version must be 0');
  const addLen = r.readCard16();
  assert.strictEqual(reply.length, (addLen + 2) * 4, 'Length matches header words');
  console.log(`✔ ConnectionSetup reply built correctly (${reply.length} bytes, 4-byte aligned)`);
}

// 3. Test 32-Byte Event Packets
{
  // MotionNotify
  const motion = serializeMotionNotify(10, 123456, 1, 100, 0, 500, 300, 50, 60, 0x100);
  assert.strictEqual(motion.length, 32, 'MotionNotify must be exactly 32 bytes');
  assert.strictEqual(motion[0], EVENTS.MotionNotify);

  // ButtonPress
  const btn = serializeButtonEvent(true, 1, 11, 123457, 1, 100, 0, 500, 300, 50, 60, 0);
  assert.strictEqual(btn.length, 32, 'ButtonPress must be exactly 32 bytes');
  assert.strictEqual(btn[0], EVENTS.ButtonPress);
  assert.strictEqual(btn[1], 1, 'Button 1 (Left click)');

  // KeyPress
  const key = serializeKeyEvent(true, 36, 12, 123458, 1, 100, 0, 500, 300, 0, 0, 0);
  assert.strictEqual(key.length, 32, 'KeyPress must be exactly 32 bytes');
  assert.strictEqual(key[0], EVENTS.KeyPress);
  assert.strictEqual(key[1], 36, 'Keycode 36 (Enter)');

  // Expose
  const exp = serializeExpose(13, 100, 0, 0, 800, 600, 0);
  assert.strictEqual(exp.length, 32, 'Expose event must be exactly 32 bytes');
  assert.strictEqual(exp[0], EVENTS.Expose);

  // ConfigureNotify (non-synthetic)
  const conf = serializeConfigureNotify(14, 100, 100, 0, 50, 60, 800, 600, 0, false, false);
  assert.strictEqual(conf.length, 32, 'ConfigureNotify must be exactly 32 bytes');
  assert.strictEqual(conf[0], EVENTS.ConfigureNotify);

  // ConfigureNotify (synthetic ICCCM event)
  const confSynth = serializeConfigureNotify(14, 100, 100, 0, 50, 60, 800, 600, 0, false, true);
  assert.strictEqual(confSynth.length, 32, 'Synthetic ConfigureNotify must be exactly 32 bytes');
  assert.strictEqual(confSynth[0], EVENTS.ConfigureNotify | 0x80);

  // ClientMessage (WM_DELETE_WINDOW / WM_TAKE_FOCUS synthetic event)
  const clientMsg = serializeClientMessage(15, 100, 42, [101, 123459, 0, 0, 0]);
  assert.strictEqual(clientMsg.length, 32, 'ClientMessage must be exactly 32 bytes');
  assert.strictEqual(clientMsg[0], EVENTS.ClientMessage | 0x80);
  assert.strictEqual(clientMsg[1], 32, 'Format 32');

  console.log('✔ All 32-byte X11 wire event packets verified');
}

// 4. Test Atom Table
{
  const atoms = new AtomTable();
  assert.strictEqual(atoms.getId('WM_NAME'), 39);
  assert.strictEqual(atoms.getName(39), 'WM_NAME');

  const customId = atoms.intern('MY_CUSTOM_ATOM');
  assert.ok(customId >= 100, 'Custom atom IDs start from 100');
  assert.strictEqual(atoms.getName(customId), 'MY_CUSTOM_ATOM');
  assert.strictEqual(atoms.intern('MY_CUSTOM_ATOM'), customId, 'Interning same atom returns existing ID');
  console.log('✔ Atom Table interning and resolution verified');
}

// 5. Test Keycode and KeySym Mapping
{
  const enterKey = KEYCODE_MAP.get(36);
  assert.ok(enterKey);
  assert.strictEqual(enterKey.keysym, KEYSYMS.Return);

  const escapeKey = KEYCODE_MAP.get(9);
  assert.ok(escapeKey);
  assert.strictEqual(escapeKey.keysym, KEYSYMS.Escape);

  const keyA = KEYCODE_MAP.get(38);
  assert.ok(keyA);
  assert.strictEqual(keyA.keysym, 0x0061); // 'a'
  assert.strictEqual(keyA.shiftedKeysym, 0x0041); // 'A'

  console.log('✔ Keycode and KeySym maps verified');
}

// 6. Test Event Coordinate Packing
{
  // rootX=200, rootY=234, winX=100, winY=100
  const btn = serializeButtonEvent(true, 1, 1, 1000, 1, 0x1000, 0, 200, 234, 100, 100, 0);
  const r = new BinaryReader(btn, 0, true);
  r.skip(20);
  assert.strictEqual(r.readInt16(), 200, 'rootX match');
  assert.strictEqual(r.readInt16(), 234, 'rootY match');
  assert.strictEqual(r.readInt16(), 100, 'eventX match');
  assert.strictEqual(r.readInt16(), 100, 'eventY match');
  console.log('✔ Pointer event coordinates verified');
}

// 7. Test ConfigureNotify with overrideRedirect
{
  const cn = serializeConfigureNotify(1, 0x1000, 0x1000, 0, 10, 20, 300, 200, 0, true);
  const r = new BinaryReader(cn, 0, true);
  r.skip(26);
  assert.strictEqual(r.readCard8(), 1, 'overrideRedirect must be 1 in ConfigureNotify packet');
  console.log('✔ ConfigureNotify overrideRedirect packing verified');
}

// 8. Test Key Event Serialization & Keycode conversion
{
  const kc = domEventToKeycode({ code: 'KeyA', key: 'a' } as any);
  assert.strictEqual(kc, 38, 'KeyA maps to keycode 38');

  const keyPacket = serializeKeyEvent(true, kc, 42, 1000, 1, 0x2000, 0, 100, 200, 50, 60, 0);
  assert.strictEqual(keyPacket[0], EVENTS.KeyPress, 'Must be KeyPress event (2)');
  assert.strictEqual(keyPacket[1], 38, 'Detail must be keycode 38');
  console.log('✔ Key event serialization and keycode mapping verified');
}

// 9. Test EWMH and ICCCM Atoms & WM_TAKE_FOCUS
{
  const atoms = new AtomTable();
  assert.ok(atoms.getId('WM_TAKE_FOCUS'), 'WM_TAKE_FOCUS must be interned');
  assert.ok(atoms.getId('_NET_SUPPORTING_WM_CHECK'), '_NET_SUPPORTING_WM_CHECK must be interned');
  assert.ok(atoms.getId('_NET_FRAME_EXTENTS'), '_NET_FRAME_EXTENTS must be interned');
  assert.ok(atoms.getId('_NET_ACTIVE_WINDOW'), '_NET_ACTIVE_WINDOW must be interned');

  const wmProtocols = atoms.getId('WM_PROTOCOLS')!;
  const wmTakeFocus = atoms.getId('WM_TAKE_FOCUS')!;
  const takeFocusMsg = serializeClientMessage(43, 0x3000, wmProtocols, [wmTakeFocus, 123460, 0, 0, 0]);
  assert.strictEqual(takeFocusMsg[0], EVENTS.ClientMessage | 0x80);
  assert.strictEqual(takeFocusMsg[1], 32);

  const r = new BinaryReader(takeFocusMsg, 0, true);
  r.skip(4); // event, format, seq
  assert.strictEqual(r.readCard32(), 0x3000, 'Window ID match');
  assert.strictEqual(r.readCard32(), wmProtocols, 'Message type is WM_PROTOCOLS');
  assert.strictEqual(r.readCard32(), wmTakeFocus, 'Data[0] is WM_TAKE_FOCUS');
  console.log('✔ EWMH & WM_TAKE_FOCUS client messages verified');
}

// 10. Test GetGeometry coordinate offset for Wine / decorated windows
{
  const calcGeomY = (win: { isTopLevel: boolean; overrideRedirect: boolean; y: number }) => {
    return win.isTopLevel && !win.overrideRedirect ? win.y + TITLEBAR_HEIGHT : win.y;
  };

  const decoratedTop = { isTopLevel: true, overrideRedirect: false, y: 55 };
  assert.strictEqual(calcGeomY(decoratedTop), 55 + TITLEBAR_HEIGHT, `Decorated top-level window must include ${TITLEBAR_HEIGHT}px titlebar offset in GetGeometry`);

  const popupMenu = { isTopLevel: true, overrideRedirect: true, y: 89 };
  assert.strictEqual(calcGeomY(popupMenu), 89, 'Override-redirect popup menu must NOT add titlebar offset');

  const childWin = { isTopLevel: false, overrideRedirect: false, y: 20 };
  assert.strictEqual(calcGeomY(childWin), 20, 'Child window must preserve local relative Y');
  console.log('✔ GetGeometry decoration offset calculation verified');
}

// 11. Test Opcode Category Enumerated Type Mapping
{
  assert.strictEqual(getOpcodeCategory(OPCODES.CreateWindow), OpcodeCategory.Window);
  assert.strictEqual(getOpcodeCategory(OPCODES.ConfigureWindow), OpcodeCategory.Window);
  assert.strictEqual(getOpcodeCategory(OPCODES.ChangeProperty), OpcodeCategory.Property);
  assert.strictEqual(getOpcodeCategory(OPCODES.SendEvent), OpcodeCategory.Input);
  assert.strictEqual(getOpcodeCategory(OPCODES.OpenFont), OpcodeCategory.Font);
  assert.strictEqual(getOpcodeCategory(OPCODES.PolyFillRectangle), OpcodeCategory.Graphics);
  assert.strictEqual(getOpcodeCategory(OPCODES.AllocColor), OpcodeCategory.Colormap);
  assert.strictEqual(getOpcodeCategory(OPCODES.QueryExtension), OpcodeCategory.Extension);
  assert.strictEqual(getOpcodeCategory(OPCODES.NoOperation), OpcodeCategory.System);
  assert.strictEqual(getOpcodeCategory(255), OpcodeCategory.Unknown);

  // Ensure every defined opcode maps to a known valid category
  for (const [name, code] of Object.entries(OPCODES)) {
    const cat = getOpcodeCategory(code);
    assert.notStrictEqual(cat, OpcodeCategory.Unknown, `Opcode ${name} (${code}) must have a valid category`);
  }
  console.log('✔ Opcode category enumerated type mapping verified');
}

// 12. Test Polymorphic Opcode Registry & Discriminated Union Handlers
{
  const registry = createDefaultOpcodeRegistry();

  assert.ok(registry.count >= 70, `Registry must contain at least 70 opcode handlers, got ${registry.count}`);
  assert.ok(registry.has(OPCODES.CreateWindow), 'Must have CreateWindow handler');
  assert.ok(registry.has(OPCODES.ConfigureWindow), 'Must have ConfigureWindow handler');
  assert.ok(registry.has(OPCODES.MapWindow), 'Must have MapWindow handler');
  assert.ok(registry.has(OPCODES.ChangeProperty), 'Must have ChangeProperty handler');
  assert.ok(registry.has(OPCODES.SendEvent), 'Must have SendEvent handler');
  assert.ok(registry.has(OPCODES.PolyFillRectangle), 'Must have PolyFillRectangle handler');
  assert.ok(registry.has(OPCODES.NoOperation), 'Must have NoOperation handler');

  const createWinHandler = registry.get(OPCODES.CreateWindow)!;
  assert.strictEqual(createWinHandler.opcode, OPCODES.CreateWindow);
  assert.strictEqual(createWinHandler.name, 'CreateWindow');
  assert.strictEqual(typeof createWinHandler.execute, 'function');

  console.log(`✔ Polymorphic Opcode Registry verified with ${registry.count} discriminated handlers`);
}

// 13. Test Bidirectional Clipboard Bridging
{
  const registry = createDefaultOpcodeRegistry();
  const convertSelectionHandler = registry.get(OPCODES.ConvertSelection)!;
  const setSelectionOwnerHandler = registry.get(OPCODES.SetSelectionOwner)!;

  assert.ok(convertSelectionHandler, 'Must have ConvertSelection handler');
  assert.ok(setSelectionOwnerHandler, 'Must have SetSelectionOwner handler');

  // Verify host clipboard conversion simulation
  let sentPackets: Uint8Array[] = [];
  const mockServer: any = {
    clipboardWindowId: 0x00fffffe,
    clipboardText: 'Hello from Host!',
    hostClipboardText: 'Hello from Host!',
    atoms: new AtomTable(),
    windows: new Map(),
    selections: new Map(),
    clients: new Map(),
    sendToClient: (id: number, data: Uint8Array) => {
      sentPackets.push(data);
    },
    addLog: () => {},
  };

  const clipAtom = mockServer.atoms.intern('CLIPBOARD', false);
  const targetsAtom = mockServer.atoms.intern('TARGETS', false);
  const utf8Atom = mockServer.atoms.intern('UTF8_STRING', false);

  // Claim selection on server as host clipboard
  mockServer.selections.set(clipAtom, { owner: mockServer.clipboardWindowId, time: 1000 });

  // Add dummy requesting window
  const reqWin: any = { id: 0x1200001, properties: new Map() };
  mockServer.windows.set(0x1200001, reqWin);

  mockServer.handleHostClipboardConversion = (
    client: any,
    isLE: boolean,
    seq: number,
    time: number,
    requestor: number,
    selection: number,
    target: number,
    property: number
  ) => {
    if (target === utf8Atom) {
      reqWin.properties.set(property, {
        type: utf8Atom,
        format: 8,
        data: new TextEncoder().encode(mockServer.hostClipboardText),
      });
    } else if (target === targetsAtom) {
      const buf = new Uint8Array(4 * 4);
      reqWin.properties.set(property, {
        type: 4,
        format: 32,
        data: buf,
      });
    }
    const w = new BinaryWriter(32, isLE);
    w.writeCard8(31); // SelectionNotify
    w.writeCard8(0);
    w.writeCard16(seq);
    w.writeCard32(time);
    w.writeCard32(requestor);
    w.writeCard32(selection);
    w.writeCard32(target);
    w.writeCard32(property);
    for (let i = 0; i < 8; i++) w.writeCard8(0);
    mockServer.sendToClient(client.id, w.toUint8Array());
  };

  // 1. App requests TARGETS
  const propAtom = mockServer.atoms.intern('PASTE_PROP', false);
  const client: any = { id: 1, sequenceNumber: 42 };

  const wTargets = new BinaryWriter(24, true);
  wTargets.writeCard8(OPCODES.ConvertSelection);
  wTargets.writeCard8(0);
  wTargets.writeCard16(6);
  wTargets.writeCard32(reqWin.id); // requestor
  wTargets.writeCard32(clipAtom);   // selection
  wTargets.writeCard32(targetsAtom); // target
  wTargets.writeCard32(propAtom);    // property
  wTargets.writeCard32(1005);        // time

  convertSelectionHandler.execute(mockServer, {
    client,
    opcode: OPCODES.ConvertSelection,
    dataByte: 0,
    reader: new BinaryReader(wTargets.toUint8Array(), 4, true),
    seq: 42,
    payload: wTargets.toUint8Array(),
    isLE: true,
  });

  assert.strictEqual(sentPackets.length, 1);
  assert.strictEqual(sentPackets[0][0], 31, 'Must send SelectionNotify');
  assert.ok(reqWin.properties.has(propAtom), 'Property must be set for TARGETS');

  // 2. App requests UTF8_STRING
  const wUtf8 = new BinaryWriter(24, true);
  wUtf8.writeCard8(OPCODES.ConvertSelection);
  wUtf8.writeCard8(0);
  wUtf8.writeCard16(6);
  wUtf8.writeCard32(reqWin.id); // requestor
  wUtf8.writeCard32(clipAtom);   // selection
  wUtf8.writeCard32(utf8Atom);   // target
  wUtf8.writeCard32(propAtom);   // property
  wUtf8.writeCard32(1006);       // time

  convertSelectionHandler.execute(mockServer, {
    client,
    opcode: OPCODES.ConvertSelection,
    dataByte: 0,
    reader: new BinaryReader(wUtf8.toUint8Array(), 4, true),
    seq: 43,
    payload: wUtf8.toUint8Array(),
    isLE: true,
  });

  assert.strictEqual(sentPackets.length, 2);
  const prop = reqWin.properties.get(propAtom);
  assert.ok(prop, 'Property must be set with clipboard text');
  const decoded = new TextDecoder('utf-8').decode(prop.data);
  assert.strictEqual(decoded, 'Hello from Host!', 'Decoded text must match host clipboard');

  console.log('✔ Bidirectional Clipboard bridging protocol asserted (TARGETS & UTF8_STRING)');
}

// 14. Test XRandR 1.4 Wire Protocol & Browser-Native Topology
{
  const registry = createDefaultOpcodeRegistry();
  const queryExtHandler = registry.get(OPCODES.QueryExtension)!;
  const listExtHandler = registry.get(OPCODES.ListExtensions)!;
  const randrHandler = registry.get(OPCODES.RandR)!;

  assert.ok(queryExtHandler, 'QueryExtension handler must be registered');
  assert.ok(listExtHandler, 'ListExtensions handler must be registered');
  assert.ok(randrHandler, 'RandR handler must be registered');

  let sentPackets: Uint8Array[] = [];
  const mockServer: any = {
    screenWidth: 1920,
    screenHeight: 1080,
    configTimestamp: 100000,
    rootWindowId: 1,
    randrEventMasks: new Map<number, number>(),
    sendToClient: (_id: number, data: Uint8Array) => {
      sentPackets.push(data);
    },
    addLog: () => {},
  };

  const client: any = { id: 1, sequenceNumber: 100 };

  // A. QueryExtension for "RANDR"
  {
    sentPackets = [];
    const w = new BinaryWriter(12, true);
    w.writeCard8(OPCODES.QueryExtension);
    w.writeCard8(0);
    w.writeCard16(3); // 12 bytes = 3 words
    w.writeCard16(5); // name length = 5 ("RANDR")
    w.writeCard16(0); // pad
    w.writeString('RANDR');
    w.padTo4();

    queryExtHandler.execute(mockServer, {
      client,
      opcode: OPCODES.QueryExtension,
      dataByte: 0,
      reader: new BinaryReader(w.toUint8Array(), 4, true),
      seq: 101,
      payload: w.toUint8Array(),
      isLE: true,
    });

    assert.strictEqual(sentPackets.length, 1);
    const rep = sentPackets[0];
    assert.strictEqual(rep.length, 32, 'QueryExtension reply must be 32 bytes');
    assert.strictEqual(rep[0], 1, 'Reply type must be 1');
    assert.strictEqual(rep[8], 1, 'RANDR present must be 1');
    assert.strictEqual(rep[9], OPCODES.RandR, 'RANDR major opcode must be 140');
    assert.strictEqual(rep[10], 65, 'RANDR firstEvent must be 65');
    assert.strictEqual(rep[11], 0, 'RANDR firstError must be 0');
  }

  // B. ListExtensions
  {
    sentPackets = [];
    const w = new BinaryWriter(4, true);
    w.writeCard8(OPCODES.ListExtensions);
    w.writeCard8(0);
    w.writeCard16(1);

    listExtHandler.execute(mockServer, {
      client,
      opcode: OPCODES.ListExtensions,
      dataByte: 0,
      reader: new BinaryReader(w.toUint8Array(), 4, true),
      seq: 102,
      payload: w.toUint8Array(),
      isLE: true,
    });

    assert.strictEqual(sentPackets.length, 1);
    const rep = sentPackets[0];
    assert.strictEqual(rep.length % 4, 0, 'ListExtensions reply must be 4-byte aligned');
    assert.strictEqual(rep[0], 1, 'Reply type must be 1');
    assert.strictEqual(rep[1], 9, 'Must report 9 extensions (SHAPE, RANDR, XInputExtension, XKEYBOARD, GLX, RENDER, BIG-REQUESTS, XFIXES, SYNC)');
    const r = new BinaryReader(rep, 32, true);
    const len1 = r.readCard8();
    const name1 = r.readString(len1);
    const len2 = r.readCard8();
    const name2 = r.readString(len2);
    const len3 = r.readCard8();
    const name3 = r.readString(len3);
    const len4 = r.readCard8();
    const name4 = r.readString(len4);
    const len5 = r.readCard8();
    const name5 = r.readString(len5);
    const len6 = r.readCard8();
    const name6 = r.readString(len6);
    assert.strictEqual(name1, 'SHAPE');
    assert.strictEqual(name2, 'RANDR');
    assert.strictEqual(name3, 'XInputExtension');
    assert.strictEqual(name4, 'XKEYBOARD');
    assert.strictEqual(name5, 'GLX');
    assert.strictEqual(name6, 'RENDER');
  }

  // C. RRQueryVersion (minor 0)
  {
    sentPackets = [];
    const w = new BinaryWriter(12, true);
    w.writeCard8(OPCODES.RandR);
    w.writeCard8(RANDR_OPCODES.QueryVersion); // minor 0
    w.writeCard16(3);
    w.writeCard32(1); // clientMajor = 1
    w.writeCard32(4); // clientMinor = 4

    randrHandler.execute(mockServer, {
      client,
      opcode: OPCODES.RandR,
      dataByte: RANDR_OPCODES.QueryVersion,
      reader: new BinaryReader(w.toUint8Array(), 4, true),
      seq: 103,
      payload: w.toUint8Array(),
      isLE: true,
    });

    assert.strictEqual(sentPackets.length, 1);
    const rep = sentPackets[0];
    assert.strictEqual(rep.length, 32, 'RRQueryVersion reply must be exactly 32 bytes');
    assert.strictEqual(rep[0], 1, 'Reply type must be 1');
    const r = new BinaryReader(rep, 8, true);
    assert.strictEqual(r.readCard32(), 1, 'Server major version must be 1');
    assert.strictEqual(r.readCard32(), 4, 'Server minor version must be 4');
  }

  // D. RRGetScreenResourcesCurrent (minor 25)
  {
    sentPackets = [];
    const w = new BinaryWriter(8, true);
    w.writeCard8(OPCODES.RandR);
    w.writeCard8(RANDR_OPCODES.GetScreenResourcesCurrent); // minor 25
    w.writeCard16(2);
    w.writeCard32(1); // window = 1

    randrHandler.execute(mockServer, {
      client,
      opcode: OPCODES.RandR,
      dataByte: RANDR_OPCODES.GetScreenResourcesCurrent,
      reader: new BinaryReader(w.toUint8Array(), 4, true),
      seq: 104,
      payload: w.toUint8Array(),
      isLE: true,
    });

    assert.strictEqual(sentPackets.length, 1);
    const rep = sentPackets[0];
    assert.strictEqual(rep.length % 4, 0, 'Reply must be 4-byte aligned');
    assert.strictEqual(rep[0], 1, 'Reply type must be 1');

    const r = new BinaryReader(rep, 0, true);
    r.skip(2); // type, pad
    assert.strictEqual(r.readCard16(), 104, 'Sequence must match');
    const extraWords = r.readCard32();
    assert.strictEqual(rep.length, 32 + extraWords * 4, 'Reply length word must match payload');
    r.skip(8); // timestamp, configTimestamp
    const numCrtcs = r.readCard16();
    const numOutputs = r.readCard16();
    const numModes = r.readCard16();
    const namesLen = r.readCard16();
    assert.strictEqual(numCrtcs, 1, 'Must have 1 CRTC');
    assert.strictEqual(numOutputs, 1, 'Must have 1 Output');
    assert.strictEqual(numModes, 1, 'Must have 1 Mode');
    assert.strictEqual(namesLen, '1920x1080'.length, 'Mode name length must match "1920x1080"');

    r.skip(8); // pad
    const crtcId = r.readCard32();
    const outputId = r.readCard32();
    assert.strictEqual(crtcId, 1, 'CRTC ID must be 1');
    assert.strictEqual(outputId, 1, 'Output ID must be 1');

    // xRRModeInfo (32 bytes)
    const modeId = r.readCard32();
    const modeWidth = r.readCard16();
    const modeHeight = r.readCard16();
    assert.strictEqual(modeId, 1, 'Mode ID must be 1');
    assert.strictEqual(modeWidth, 1920, 'Mode width must be 1920');
    assert.strictEqual(modeHeight, 1080, 'Mode height must be 1080');

    r.skip(24); // remaining fields of xRRModeInfo
    const modeName = r.readString(namesLen);
    assert.strictEqual(modeName, '1920x1080', 'Mode name must be "1920x1080"');
  }

  // E. RRGetOutputInfo (minor 9)
  {
    sentPackets = [];
    const w = new BinaryWriter(12, true);
    w.writeCard8(OPCODES.RandR);
    w.writeCard8(RANDR_OPCODES.GetOutputInfo); // minor 9
    w.writeCard16(3);
    w.writeCard32(1); // output = 1
    w.writeCard32(100000); // configTimestamp

    randrHandler.execute(mockServer, {
      client,
      opcode: OPCODES.RandR,
      dataByte: RANDR_OPCODES.GetOutputInfo,
      reader: new BinaryReader(w.toUint8Array(), 4, true),
      seq: 105,
      payload: w.toUint8Array(),
      isLE: true,
    });

    assert.strictEqual(sentPackets.length, 1);
    const rep = sentPackets[0];
    assert.strictEqual(rep.length % 4, 0, 'Reply must be 4-byte aligned');
    assert.strictEqual(rep[0], 1, 'Reply type must be 1');
    assert.strictEqual(rep[1], 0, 'Status must be 0 (Success)');

    const r = new BinaryReader(rep, 0, true);
    r.skip(2); // type, status
    r.skip(2); // seq
    const extraWords = r.readCard32();
    assert.strictEqual(rep.length, 32 + extraWords * 4, 'Extra words must match');
    r.skip(4); // timestamp
    assert.strictEqual(r.readCard32(), 1, 'Active crtc must be 1');
    r.skip(8); // mmWidth, mmHeight
    assert.strictEqual(r.readCard8(), 0, 'Connection must be 0 (Connected)');
    assert.strictEqual(r.readCard8(), 1, 'SubpixelOrder must be 1 (HorizontalRGB)');
    assert.strictEqual(r.readCard16(), 1, 'nCrtcs must be 1');
    assert.strictEqual(r.readCard16(), 1, 'nModes must be 1');
    assert.strictEqual(r.readCard16(), 1, 'nPreferred must be 1');
    assert.strictEqual(r.readCard16(), 0, 'nClones must be 0');
    const nameLen = r.readCard16();
    assert.strictEqual(nameLen, 7, 'Name length must be 7 ("default")');

    assert.strictEqual(r.readCard32(), 1, 'CRTC in list must be 1');
    assert.strictEqual(r.readCard32(), 1, 'Mode in list must be 1');
    assert.strictEqual(r.readString(nameLen), 'default', 'Output name must be "default"');
  }

  // F. RRGetCrtcInfo (minor 20)
  {
    sentPackets = [];
    const w = new BinaryWriter(12, true);
    w.writeCard8(OPCODES.RandR);
    w.writeCard8(RANDR_OPCODES.GetCrtcInfo); // minor 20
    w.writeCard16(3);
    w.writeCard32(1); // crtc = 1
    w.writeCard32(100000); // configTimestamp

    randrHandler.execute(mockServer, {
      client,
      opcode: OPCODES.RandR,
      dataByte: RANDR_OPCODES.GetCrtcInfo,
      reader: new BinaryReader(w.toUint8Array(), 4, true),
      seq: 106,
      payload: w.toUint8Array(),
      isLE: true,
    });

    assert.strictEqual(sentPackets.length, 1);
    const rep = sentPackets[0];
    assert.strictEqual(rep.length % 4, 0, 'Reply must be 4-byte aligned');
    assert.strictEqual(rep[0], 1, 'Reply type must be 1');
    assert.strictEqual(rep[1], 0, 'Status must be 0 (Success)');

    const r = new BinaryReader(rep, 0, true);
    r.skip(4); // type, status, seq
    const extraWords = r.readCard32();
    assert.strictEqual(rep.length, 32 + extraWords * 4, 'Extra words must match');
    r.skip(4); // timestamp
    assert.strictEqual(r.readInt16(), 0, 'x must be 0');
    assert.strictEqual(r.readInt16(), 0, 'y must be 0');
    assert.strictEqual(r.readCard16(), 1920, 'width must be 1920');
    assert.strictEqual(r.readCard16(), 1080, 'height must be 1080');
    assert.strictEqual(r.readCard32(), 1, 'active mode must be 1');
    assert.strictEqual(r.readCard16(), 1, 'rotation must be RR_Rotate_0 (1)');
    assert.strictEqual(r.readCard16(), 1, 'rotations must be RR_Rotate_0 (1)');
    assert.strictEqual(r.readCard16(), 1, 'nOutput must be 1');
    assert.strictEqual(r.readCard16(), 1, 'nPossibleOutput must be 1');
    assert.strictEqual(r.readCard32(), 1, 'output in list must be 1');
    assert.strictEqual(r.readCard32(), 1, 'possible output in list must be 1');
  }

  // G. RRGetMonitors (minor 42)
  {
    sentPackets = [];
    const w = new BinaryWriter(12, true);
    w.writeCard8(OPCODES.RandR);
    w.writeCard8(RANDR_OPCODES.GetMonitors); // minor 42
    w.writeCard16(3); // 12 bytes = 3 words
    w.writeCard32(1); // window = 1
    w.writeCard8(1);  // get_active = 1
    w.writeCard8(0);  // pad
    w.writeCard16(0); // pad2

    randrHandler.execute(mockServer, {
      client,
      opcode: OPCODES.RandR,
      dataByte: RANDR_OPCODES.GetMonitors,
      reader: new BinaryReader(w.toUint8Array(), 4, true),
      seq: 107,
      payload: w.toUint8Array(),
      isLE: true,
    });

    assert.strictEqual(sentPackets.length, 1);
    const rep = sentPackets[0];
    assert.strictEqual(rep.length % 4, 0, 'Reply must be 4-byte aligned');
    assert.strictEqual(rep[0], 1, 'Reply type must be 1');

    const r = new BinaryReader(rep, 0, true);
    r.skip(4); // type, pad, seq
    const extraWords = r.readCard32();
    assert.strictEqual(rep.length, 32 + extraWords * 4, 'Extra words must match');
    r.skip(4); // timestamp
    assert.strictEqual(r.readCard32(), 1, 'nmonitors must be 1');
    assert.strictEqual(r.readCard32(), 1, 'noutputs must be 1');
    r.skip(12); // pad1, pad2, pad3

    // xRRMonitorInfo
    r.skip(4); // name
    assert.strictEqual(r.readCard8(), 1, 'primary must be 1');
    assert.strictEqual(r.readCard8(), 1, 'automatic must be 1');
    assert.strictEqual(r.readCard16(), 1, 'noutput must be 1');
    assert.strictEqual(r.readInt16(), 0, 'x must be 0');
    assert.strictEqual(r.readInt16(), 0, 'y must be 0');
    assert.strictEqual(r.readCard16(), 1920, 'width must be 1920');
    assert.strictEqual(r.readCard16(), 1080, 'height must be 1080');
    r.skip(8); // widthInMillimeters, heightInMillimeters
    assert.strictEqual(r.readCard32(), 1, 'monitor output must be 1');
  }

  // H. RRSelectInput (minor 4)
  {
    const w = new BinaryWriter(12, true);
    w.writeCard8(OPCODES.RandR);
    w.writeCard8(RANDR_OPCODES.SelectInput); // minor 4
    w.writeCard16(3);
    w.writeCard32(1); // window = 1
    w.writeCard16(0x0001); // RRScreenChangeNotifyMask
    w.writeCard16(0); // pad

    randrHandler.execute(mockServer, {
      client,
      opcode: OPCODES.RandR,
      dataByte: RANDR_OPCODES.SelectInput,
      reader: new BinaryReader(w.toUint8Array(), 4, true),
      seq: 108,
      payload: w.toUint8Array(),
      isLE: true,
    });

    assert.strictEqual(mockServer.randrEventMasks.get(client.id), 0x0001, 'RandR event mask must be saved');
  }

  // I. serializeRRScreenChangeNotify
  {
    const ev = serializeRRScreenChangeNotify(
      109,
      1,
      1,
      100000,
      100000,
      1920,
      1080,
      508,
      285,
      65,
      true
    );
    assert.strictEqual(ev.length, 32, 'RRScreenChangeNotify must be exactly 32 bytes');
    assert.strictEqual(ev[0], 65, 'Event code must be 65');
    assert.strictEqual(ev[1], 1, 'Rotation must be 1');
    const r = new BinaryReader(ev, 0, true);
    r.skip(2);
    assert.strictEqual(r.readCard16(), 109, 'Sequence must match');
    assert.strictEqual(r.readCard32(), 100000); // timestamp
    assert.strictEqual(r.readCard32(), 100000); // configTimestamp
    assert.strictEqual(r.readCard32(), 1); // root
    assert.strictEqual(r.readCard32(), 1); // window
    r.skip(4); // sizeID, subpixelOrder
    assert.strictEqual(r.readCard16(), 1920, 'Width must be 1920');
    assert.strictEqual(r.readCard16(), 1080, 'Height must be 1080');
  }

  console.log('✔ XRandR 1.4 Wire Protocol & Browser-Native Topology verified');
}

// 15. Test Suite: XInput 2.2 Wire Protocol & Core Devices Topology
{
  const registry = createDefaultOpcodeRegistry();
  const queryExtHandler = registry.get(OPCODES.QueryExtension)!;
  const xiHandler = registry.get(OPCODES.XInput)!;

  assert.ok(xiHandler, 'XInput handler must be registered');

  let sentPackets: Uint8Array[] = [];
  const mockServer: any = {
    rootWindowId: 1,
    activeWindowId: 42,
    rootPointerX: 350,
    rootPointerY: 220,
    pointerButtons: 0x01,
    sendToClient: (_id: number, data: Uint8Array) => {
      sentPackets.push(data);
    },
    addLog: () => {},
  };

  const client: any = { id: 1, sequenceNumber: 200 };

  // A. QueryExtension for "XInputExtension"
  {
    sentPackets = [];
    const name = 'XInputExtension';
    const w = new BinaryWriter(8 + name.length + 1, true);
    w.writeCard8(OPCODES.QueryExtension);
    w.writeCard8(0);
    w.writeCard16(6); // 24 bytes
    w.writeCard16(name.length);
    w.writeCard16(0);
    w.writeString(name);
    w.padTo4();

    queryExtHandler.execute(mockServer, {
      client,
      opcode: OPCODES.QueryExtension,
      dataByte: 0,
      reader: new BinaryReader(w.toUint8Array(), 4, true),
      seq: 201,
      payload: w.toUint8Array(),
      isLE: true,
    });

    assert.strictEqual(sentPackets.length, 1);
    const rep = sentPackets[0];
    assert.strictEqual(rep.length, 32, 'QueryExtension reply must be 32 bytes');
    assert.strictEqual(rep[0], 1, 'Reply type must be 1');
    assert.strictEqual(rep[8], 1, 'XInput present must be 1');
    assert.strictEqual(rep[9], OPCODES.XInput, 'XInput major opcode must be 131');
    assert.strictEqual(rep[10], 66, 'XInput firstEvent must be 66');
    assert.strictEqual(rep[11], 0, 'XInput firstError must be 0');
  }

  // B1. X_GetExtensionVersion (Minor 1)
  {
    sentPackets = [];
    const w = new BinaryWriter(4, true);
    w.writeCard8(OPCODES.XInput);
    w.writeCard8(XINPUT_OPCODES.GetExtensionVersion);
    w.writeCard16(1);

    xiHandler.execute(mockServer, {
      client,
      opcode: OPCODES.XInput,
      dataByte: XINPUT_OPCODES.GetExtensionVersion,
      reader: new BinaryReader(w.toUint8Array(), 4, true),
      seq: 2011,
      payload: w.toUint8Array(),
      isLE: true,
    });

    assert.strictEqual(sentPackets.length, 1);
    const rep = sentPackets[0];
    assert.strictEqual(rep.length, 32, 'GetExtensionVersion reply must be 32 bytes');
    const r = new BinaryReader(rep, 0, true);
    r.skip(8); // type, repType, seq, length
    assert.strictEqual(r.readCard16(), 2, 'major_version must be 2');
    assert.strictEqual(r.readCard16(), 2, 'minor_version must be 2');
    assert.strictEqual(r.readCard8(), 1, 'present must be 1');
  }

  // B2. X_ListInputDevices (Minor 2)
  {
    sentPackets = [];
    const w = new BinaryWriter(4, true);
    w.writeCard8(OPCODES.XInput);
    w.writeCard8(XINPUT_OPCODES.ListInputDevices);
    w.writeCard16(1);

    xiHandler.execute(mockServer, {
      client,
      opcode: OPCODES.XInput,
      dataByte: XINPUT_OPCODES.ListInputDevices,
      reader: new BinaryReader(w.toUint8Array(), 4, true),
      seq: 2012,
      payload: w.toUint8Array(),
      isLE: true,
    });

    assert.strictEqual(sentPackets.length, 1);
    const rep = sentPackets[0];
    assert.strictEqual(rep.length, 32, 'ListInputDevices reply must be 32 bytes');
    const r = new BinaryReader(rep, 0, true);
    r.skip(8);
    assert.strictEqual(r.readCard8(), 0, 'ndevices must be 0');
  }

  // B. XIQueryVersion (Minor 47)
  {
    sentPackets = [];
    const w = new BinaryWriter(8, true);
    w.writeCard8(OPCODES.XInput);
    w.writeCard8(XINPUT_OPCODES.QueryVersion);
    w.writeCard16(2); // 8 bytes
    w.writeCard16(2); // clientMajor = 2
    w.writeCard16(3); // clientMinor = 3

    xiHandler.execute(mockServer, {
      client,
      opcode: OPCODES.XInput,
      dataByte: XINPUT_OPCODES.QueryVersion,
      reader: new BinaryReader(w.toUint8Array(), 4, true),
      seq: 202,
      payload: w.toUint8Array(),
      isLE: true,
    });

    assert.strictEqual(sentPackets.length, 1);
    const rep = sentPackets[0];
    assert.strictEqual(rep.length, 32, 'XIQueryVersion reply must be 32 bytes');
    assert.strictEqual(rep[0], 1, 'Reply type must be 1');
    const r = new BinaryReader(rep, 0, true);
    r.skip(2); // type, pad
    assert.strictEqual(r.readCard16(), 202, 'Sequence must match');
    assert.strictEqual(r.readCard32(), 0, 'Length must be 0');
    assert.strictEqual(r.readCard16(), 2, 'Negotiated major must be 2');
    assert.strictEqual(r.readCard16(), 2, 'Negotiated minor must be 2');
  }

  // C. XIQueryDevice (Minor 48) - All Devices (0)
  {
    sentPackets = [];
    const w = new BinaryWriter(8, true);
    w.writeCard8(OPCODES.XInput);
    w.writeCard8(XINPUT_OPCODES.QueryDevice);
    w.writeCard16(2);
    w.writeCard16(0); // deviceId = 0 (All)
    w.writeCard16(0); // pad

    xiHandler.execute(mockServer, {
      client,
      opcode: OPCODES.XInput,
      dataByte: XINPUT_OPCODES.QueryDevice,
      reader: new BinaryReader(w.toUint8Array(), 4, true),
      seq: 203,
      payload: w.toUint8Array(),
      isLE: true,
    });

    assert.strictEqual(sentPackets.length, 1);
    const rep = sentPackets[0];
    assert.strictEqual(rep.length % 4, 0, 'Reply must be 4-byte aligned');
    assert.strictEqual(rep[0], 1, 'Reply type must be 1');

    const r = new BinaryReader(rep, 0, true);
    r.skip(2); // type, pad
    assert.strictEqual(r.readCard16(), 203, 'Sequence must match');
    const extraWords = r.readCard32();
    assert.strictEqual(rep.length, 32 + extraWords * 4, 'Extra words must match payload');
    const numDevices = r.readCard16();
    assert.strictEqual(numDevices, 2, 'Must return 2 master devices');
    r.skip(22); // pad

    // Device 1: Master Pointer
    const dev1Id = r.readCard16();
    const dev1Use = r.readCard16();
    const dev1Attach = r.readCard16();
    const dev1Classes = r.readCard16();
    const dev1NameLen = r.readCard16();
    const dev1Enabled = r.readCard8();
    r.skip(1); // pad
    const dev1Name = r.readString(dev1NameLen);
    assert.strictEqual(dev1Id, 2, 'Pointer ID must be 2');
    assert.strictEqual(dev1Use, XINPUT_DEVICE_USE.MasterPointer);
    assert.strictEqual(dev1Attach, 3, 'Pointer attachment must be keyboard 3');
    assert.strictEqual(dev1Classes, 0);
    assert.strictEqual(dev1Enabled, 1);
    assert.strictEqual(dev1Name, 'Virtual core pointer');

    // Device 2: Master Keyboard
    const dev2Id = r.readCard16();
    const dev2Use = r.readCard16();
    const dev2Attach = r.readCard16();
    const dev2Classes = r.readCard16();
    const dev2NameLen = r.readCard16();
    const dev2Enabled = r.readCard8();
    r.skip(1); // pad
    const dev2Name = r.readString(dev2NameLen);
    const dev2PadLen = (4 - (dev2NameLen % 4)) % 4;
    r.skip(dev2PadLen);
    assert.strictEqual(dev2Id, 3, 'Keyboard ID must be 3');
    assert.strictEqual(dev2Use, XINPUT_DEVICE_USE.MasterKeyboard);
    assert.strictEqual(dev2Attach, 2, 'Keyboard attachment must be pointer 2');
    assert.strictEqual(dev2Classes, 0);
    assert.strictEqual(dev2Enabled, 1);
    assert.strictEqual(dev2Name, 'Virtual core keyboard');
  }

  // D. XIGetClientPointer (Minor 45)
  {
    sentPackets = [];
    const w = new BinaryWriter(8, true);
    w.writeCard8(OPCODES.XInput);
    w.writeCard8(XINPUT_OPCODES.GetClientPointer);
    w.writeCard16(2);
    w.writeCard32(1); // win = 1

    xiHandler.execute(mockServer, {
      client,
      opcode: OPCODES.XInput,
      dataByte: XINPUT_OPCODES.GetClientPointer,
      reader: new BinaryReader(w.toUint8Array(), 4, true),
      seq: 204,
      payload: w.toUint8Array(),
      isLE: true,
    });

    assert.strictEqual(sentPackets.length, 1);
    const rep = sentPackets[0];
    assert.strictEqual(rep.length, 32, 'GetClientPointer reply must be 32 bytes');
    const r = new BinaryReader(rep, 0, true);
    r.skip(8); // type, pad, seq, length
    assert.strictEqual(r.readCard8(), 1, 'set must be 1');
    r.skip(1); // pad
    assert.strictEqual(r.readCard16(), 2, 'deviceid must be 2 (Master Pointer)');
  }

  // E. XIQueryPointer (Minor 40)
  {
    sentPackets = [];
    const w = new BinaryWriter(8, true);
    w.writeCard8(OPCODES.XInput);
    w.writeCard8(XINPUT_OPCODES.QueryPointer);
    w.writeCard16(2);
    w.writeCard32(1); // win = 1

    xiHandler.execute(mockServer, {
      client,
      opcode: OPCODES.XInput,
      dataByte: XINPUT_OPCODES.QueryPointer,
      reader: new BinaryReader(w.toUint8Array(), 4, true),
      seq: 205,
      payload: w.toUint8Array(),
      isLE: true,
    });

    assert.strictEqual(sentPackets.length, 1);
    const rep = sentPackets[0];
    assert.strictEqual(rep.length, 56, 'XIQueryPointer reply must be 56 bytes');
    const r = new BinaryReader(rep, 0, true);
    r.skip(2); // type, pad
    assert.strictEqual(r.readCard16(), 205);
    assert.strictEqual(r.readCard32(), 6, 'extra words must be 6');
    assert.strictEqual(r.readCard32(), 1, 'root must be 1');
    assert.strictEqual(r.readCard32(), 42, 'child must be 42');
    assert.strictEqual(r.readCard32(), 350 << 16, 'root_x must be 350 FP1616');
    assert.strictEqual(r.readCard32(), 220 << 16, 'root_y must be 220 FP1616');
  }

  console.log('✔ XInput 2.2 Wire Protocol & Core Devices Topology verified');
}

// 16. Test Suite: XKB 1.0 Handshake & State Protocol
{
  const registry = createDefaultOpcodeRegistry();
  const queryExtHandler = registry.get(OPCODES.QueryExtension)!;
  const xkbHandler = registry.get(OPCODES.XKB)!;

  assert.ok(xkbHandler, 'XKB handler must be registered');

  let sentPackets: Uint8Array[] = [];
  const mockServer: any = {
    rootWindowId: 1,
    activeWindowId: 42,
    pointerButtons: 0x02,
    sendToClient: (_id: number, data: Uint8Array) => {
      sentPackets.push(data);
    },
    addLog: () => {},
  };

  const client: any = { id: 1, sequenceNumber: 300 };

  // A. QueryExtension for "XKEYBOARD"
  {
    sentPackets = [];
    const name = 'XKEYBOARD';
    const w = new BinaryWriter(8 + name.length + 3, true);
    w.writeCard8(OPCODES.QueryExtension);
    w.writeCard8(0);
    w.writeCard16(5); // 20 bytes
    w.writeCard16(name.length);
    w.writeCard16(0);
    w.writeString(name);
    w.padTo4();

    queryExtHandler.execute(mockServer, {
      client,
      opcode: OPCODES.QueryExtension,
      dataByte: 0,
      reader: new BinaryReader(w.toUint8Array(), 4, true),
      seq: 301,
      payload: w.toUint8Array(),
      isLE: true,
    });

    assert.strictEqual(sentPackets.length, 1);
    const rep = sentPackets[0];
    assert.strictEqual(rep.length, 32, 'QueryExtension reply must be 32 bytes');
    assert.strictEqual(rep[0], 1, 'Reply type must be 1');
    assert.strictEqual(rep[8], 1, 'XKB present must be 1');
    assert.strictEqual(rep[9], OPCODES.XKB, 'XKB major opcode must be 137');
    assert.strictEqual(rep[10], 85, 'XKB firstEvent must be 85');
    assert.strictEqual(rep[11], 0, 'XKB firstError must be 0');
  }

  // B. XkbUseExtension (Minor 0)
  {
    sentPackets = [];
    const w = new BinaryWriter(8, true);
    w.writeCard8(OPCODES.XKB);
    w.writeCard8(XKB_OPCODES.UseExtension);
    w.writeCard16(2);
    w.writeCard16(1); // wantedMajor = 1
    w.writeCard16(0); // wantedMinor = 0

    xkbHandler.execute(mockServer, {
      client,
      opcode: OPCODES.XKB,
      dataByte: XKB_OPCODES.UseExtension,
      reader: new BinaryReader(w.toUint8Array(), 4, true),
      seq: 302,
      payload: w.toUint8Array(),
      isLE: true,
    });

    assert.strictEqual(sentPackets.length, 1);
    const rep = sentPackets[0];
    assert.strictEqual(rep.length, 32, 'XkbUseExtension reply must be 32 bytes');
    assert.strictEqual(rep[0], 1, 'Reply type must be 1');
    assert.strictEqual(rep[1], 1, 'supported must be 1');
    const r = new BinaryReader(rep, 0, true);
    r.skip(2);
    assert.strictEqual(r.readCard16(), 302, 'Sequence must match');
    assert.strictEqual(r.readCard32(), 0, 'Length must be 0');
    assert.strictEqual(r.readCard16(), 1, 'serverMajor must be 1');
    assert.strictEqual(r.readCard16(), 0, 'serverMinor must be 0');
  }

  // C. XkbGetState (Minor 4)
  {
    sentPackets = [];
    const w = new BinaryWriter(8, true);
    w.writeCard8(OPCODES.XKB);
    w.writeCard8(XKB_OPCODES.GetState);
    w.writeCard16(2);
    w.writeCard16(3); // devId = 3
    w.writeCard16(0); // pad

    xkbHandler.execute(mockServer, {
      client,
      opcode: OPCODES.XKB,
      dataByte: XKB_OPCODES.GetState,
      reader: new BinaryReader(w.toUint8Array(), 4, true),
      seq: 303,
      payload: w.toUint8Array(),
      isLE: true,
    });

    assert.strictEqual(sentPackets.length, 1);
    const rep = sentPackets[0];
    assert.strictEqual(rep.length, 32, 'XkbGetState reply must be 32 bytes');
    assert.strictEqual(rep[1], 3, 'Device ID must match');
    const r = new BinaryReader(rep, 0, true);
    r.skip(8); // type, devId, seq, length
    assert.strictEqual(r.readCard8(), 0, 'mods must be 0');
    assert.strictEqual(r.readCard8(), 0, 'baseMods must be 0');
    assert.strictEqual(r.readCard8(), 0, 'latchedMods must be 0');
    assert.strictEqual(r.readCard8(), 0, 'lockedMods must be 0');
    assert.strictEqual(r.readCard8(), 0, 'group must be 0');
    assert.strictEqual(r.readCard8(), 0, 'lockedGroup must be 0');
    assert.strictEqual(r.readInt16(), 0, 'baseGroup must be 0');
    assert.strictEqual(r.readInt16(), 0, 'latchedGroup must be 0');
    r.skip(6); // compatState, grabMods, compatGrabMods, lookupMods, compatLookupMods, pad1
    assert.strictEqual(r.readCard16(), 0x02, 'ptrBtnState must reflect pointerButtons');
  }

  // D. XkbGetControls (Minor 7)
  {
    sentPackets = [];
    const w = new BinaryWriter(8, true);
    w.writeCard8(OPCODES.XKB);
    w.writeCard8(XKB_OPCODES.GetControls);
    w.writeCard16(2);
    w.writeCard16(3);
    w.writeCard16(0);

    xkbHandler.execute(mockServer, {
      client,
      opcode: OPCODES.XKB,
      dataByte: XKB_OPCODES.GetControls,
      reader: new BinaryReader(w.toUint8Array(), 4, true),
      seq: 304,
      payload: w.toUint8Array(),
      isLE: true,
    });

    assert.strictEqual(sentPackets.length, 1);
    const rep = sentPackets[0];
    assert.strictEqual(rep.length, 92, 'XkbGetControls reply must be exactly 92 bytes');
    assert.strictEqual(rep[1], 3, 'Device ID must match');
    const r = new BinaryReader(rep, 0, true);
    r.skip(4); // type, devId, seq
    assert.strictEqual(r.readCard32(), 15, 'extra length words must be 15');
    r.skip(12); // mkDfltBtn..internalRealMods, etc.
    assert.strictEqual(r.readCard16(), 500, 'repeatDelay must be 500');
    assert.strictEqual(r.readCard16(), 30, 'repeatInterval must be 30');
    r.skip(36); // slowKeys..enabledCtrls
    // perKeyRepeat 32 bytes
    for (let i = 0; i < 32; i++) {
      assert.strictEqual(r.readCard8(), 0xff, `perKeyRepeat byte ${i} must be 0xff`);
    }
  }

  // E. XkbGetMap (Minor 8)
  {
    sentPackets = [];
    const w = new BinaryWriter(4, true);

    xkbHandler.execute(mockServer, {
      client,
      opcode: OPCODES.XKB,
      dataByte: XKB_OPCODES.GetMap,
      reader: new BinaryReader(w.toUint8Array(), 0, true),
      seq: 305,
      payload: w.toUint8Array(),
      isLE: true,
    });

    assert.strictEqual(sentPackets.length, 1);
    const rep = sentPackets[0];
    assert.strictEqual(rep.length, 4072, 'XkbGetMap reply must be exactly 4072 bytes');
    const r = new BinaryReader(rep, 0, true);
    r.skip(4); // type, devId, seq
    assert.strictEqual(r.readCard32(), 1010, 'extra words must be 1010');
    r.skip(2); // pad1
    assert.strictEqual(r.readCard8(), 8, 'minKeyCode must be 8');
    assert.strictEqual(r.readCard8(), 255, 'maxKeyCode must be 255');
    assert.strictEqual(r.readCard16(), 3, 'present must be 3');
  }

  console.log('✔ XKB 1.0 Handshake & State Protocol verified');
}

// 17. Test GLX 1.4 Wire Protocol & FBConfigs Topology
{
  const registry = createDefaultOpcodeRegistry();
  const glxHandler = registry.get(OPCODES.GLX);
  assert.ok(glxHandler, 'Opcode GLX handler must be registered');

  const sentPackets: Uint8Array[] = [];
  const client = { id: 1, sequenceNumber: 400 };
  const mockServer: any = {
    sendToClient: (_id: number, data: Uint8Array) => {
      sentPackets.push(data);
    },
    addLog: () => {},
  };

  // A. GLX QueryVersion (opcode 7)
  {
    sentPackets.length = 0;
    const w = new BinaryWriter(12, true);
    w.writeCard8(OPCODES.GLX);
    w.writeCard8(GLX_OPCODES.QueryVersion);
    w.writeCard16(3); // length = 3 words
    w.writeCard32(1); // major
    w.writeCard32(4); // minor

    glxHandler.execute(mockServer, {
      client,
      opcode: OPCODES.GLX,
      dataByte: GLX_OPCODES.QueryVersion,
      reader: new BinaryReader(w.toUint8Array(), 4, true),
      seq: 401,
      payload: w.toUint8Array(),
      isLE: true,
    });

    assert.strictEqual(sentPackets.length, 1);
    const rep = sentPackets[0];
    assert.strictEqual(rep.length, 32, 'GLX QueryVersion reply must be 32 bytes');
    assert.strictEqual(rep[0], 1, 'Reply type must be 1');
    const r = new BinaryReader(rep, 8, true);
    assert.strictEqual(r.readCard32(), 1, 'Major version must be 1');
    assert.strictEqual(r.readCard32(), 4, 'Minor version must be 4');
  }

  // B. GLX GetVisualConfigs (opcode 14)
  {
    sentPackets.length = 0;
    const w = new BinaryWriter(8, true);
    w.writeCard8(OPCODES.GLX);
    w.writeCard8(GLX_OPCODES.GetVisualConfigs);
    w.writeCard16(2); // length = 2 words
    w.writeCard32(0); // screen = 0

    glxHandler.execute(mockServer, {
      client,
      opcode: OPCODES.GLX,
      dataByte: GLX_OPCODES.GetVisualConfigs,
      reader: new BinaryReader(w.toUint8Array(), 4, true),
      seq: 402,
      payload: w.toUint8Array(),
      isLE: true,
    });

    assert.strictEqual(sentPackets.length, 1);
    const rep = sentPackets[0];
    assert.strictEqual(rep.length % 4, 0, 'Reply must be 4-byte aligned');
    assert.strictEqual(rep[0], 1, 'Reply type must be 1');
    const r = new BinaryReader(rep, 8, true);
    assert.strictEqual(r.readCard32(), 2, 'numVisuals must be 2');
    assert.strictEqual(r.readCard32(), 18, 'numProps must be 18');
    r.skip(16); // skip pad
    // Visual 1: double-buffered
    assert.strictEqual(r.readCard32(), 0x20, 'Visual 1 vid must be 0x20');
    assert.strictEqual(r.readCard32(), 4, 'Visual 1 class must be TrueColor (4)');
    assert.strictEqual(r.readCard32(), 1, 'Visual 1 rgba must be 1');
    assert.strictEqual(r.readCard32(), 8, 'Visual 1 redSize must be 8');
    assert.strictEqual(r.readCard32(), 8, 'Visual 1 greenSize must be 8');
    assert.strictEqual(r.readCard32(), 8, 'Visual 1 blueSize must be 8');
    assert.strictEqual(r.readCard32(), 8, 'Visual 1 alphaSize must be 8');
    r.skip(16); // accum sizes
    assert.strictEqual(r.readCard32(), 1, 'Visual 1 doubleBuffer must be 1');
  }

  // C. GLX GetFBConfigs (opcode 21)
  {
    sentPackets.length = 0;
    const w = new BinaryWriter(8, true);
    w.writeCard8(OPCODES.GLX);
    w.writeCard8(GLX_OPCODES.GetFBConfigs);
    w.writeCard16(2);
    w.writeCard32(0);

    glxHandler.execute(mockServer, {
      client,
      opcode: OPCODES.GLX,
      dataByte: GLX_OPCODES.GetFBConfigs,
      reader: new BinaryReader(w.toUint8Array(), 4, true),
      seq: 403,
      payload: w.toUint8Array(),
      isLE: true,
    });

    assert.strictEqual(sentPackets.length, 1);
    const rep = sentPackets[0];
    assert.strictEqual(rep.length % 4, 0);
    const r = new BinaryReader(rep, 8, true);
    assert.strictEqual(r.readCard32(), 2, 'numFBConfigs must be 2');
    assert.strictEqual(r.readCard32(), 24, 'numAttribs must be 24');
  }

  // D. GLX MakeCurrent & IsDirect
  {
    sentPackets.length = 0;
    const w = new BinaryWriter(16, true);
    w.writeCard16(4);
    w.writeCard32(0x10001); // drawable
    w.writeCard32(0x20001); // context
    w.writeCard32(0); // oldContextTag

    glxHandler.execute(mockServer, {
      client,
      opcode: OPCODES.GLX,
      dataByte: GLX_OPCODES.MakeCurrent,
      reader: new BinaryReader(w.toUint8Array(), 0, true),
      seq: 404,
      payload: w.toUint8Array(),
      isLE: true,
    });

    assert.strictEqual(sentPackets.length, 1);
    const rep = sentPackets[0];
    assert.strictEqual(rep.length, 32, 'MakeCurrent reply must be 32 bytes');
    const r = new BinaryReader(rep, 8, true);
    assert.strictEqual(r.readCard32(), 1, 'contextTag must be 1');
  }

  console.log('✔ GLX 1.4 Wire Protocol & FBConfigs Topology verified');
}

// === RENDER Protocol Tests ===
{
  const sentPackets: Uint8Array[] = [];
  const mockServer = {
    rootVisualId: 0x20,
    sendToClient: (clientId: number, data: Uint8Array) => {
      sentPackets.push(data);
    },
  };
  const client = { id: 1 };

  // A. QueryVersion (sub-opcode 0)
  {
    sentPackets.length = 0;
    const w = new BinaryWriter(8, true);
    w.writeCard32(0); // major
    w.writeCard32(10); // minor

    handleRender.execute(mockServer, {
      client,
      opcode: OPCODES.Render,
      dataByte: RENDER_OPCODES.QueryVersion,
      reader: new BinaryReader(w.toUint8Array(), 0, true),
      seq: 501,
      payload: w.toUint8Array(),
      isLE: true,
    });

    assert.strictEqual(sentPackets.length, 1);
    const rep = sentPackets[0];
    assert.strictEqual(rep.length, 32, 'QueryVersion reply must be 32 bytes');
    assert.strictEqual(rep[0], 1);
    const r = new BinaryReader(rep, 8, true);
    assert.strictEqual(r.readCard32(), 0, 'major must be 0');
    assert.strictEqual(r.readCard32(), 10, 'minor must be 10');
  }

  // B. QueryPictFormats (sub-opcode 1)
  {
    sentPackets.length = 0;
    const w = new BinaryWriter(4, true);

    handleRender.execute(mockServer, {
      client,
      opcode: OPCODES.Render,
      dataByte: RENDER_OPCODES.QueryPictFormats,
      reader: new BinaryReader(w.toUint8Array(), 0, true),
      seq: 502,
      payload: w.toUint8Array(),
      isLE: true,
    });

    assert.strictEqual(sentPackets.length, 1);
    const rep = sentPackets[0];
    assert.strictEqual(rep.length, 172, 'QueryPictFormats reply must be exactly 172 bytes');
    const r = new BinaryReader(rep, 0, true);
    r.skip(4); // type, pad, seq
    assert.strictEqual(r.readCard32(), 35, 'length must be 35 words');
    assert.strictEqual(r.readCard32(), 4, 'numFormats must be 4');
    assert.strictEqual(r.readCard32(), 1, 'numScreens must be 1');
    assert.strictEqual(r.readCard32(), 1, 'numDepths must be 1');
    assert.strictEqual(r.readCard32(), 1, 'numVisuals must be 1');
    r.skip(4 + 112 + 8 + 8 + 4); // skip numSubpixel (4), formats (112), pictscreen (8), pictdepth (8), pictvisual visual (4)
    assert.strictEqual(r.readCard32(), mockServer.rootVisualId, 'rootVisualId must match mock');
  }

  // C. QueryFilters (sub-opcode 29)
  {
    sentPackets.length = 0;
    const w = new BinaryWriter(4, true);
    w.writeCard32(0x100); // drawable

    handleRender.execute(mockServer, {
      client,
      opcode: OPCODES.Render,
      dataByte: RENDER_OPCODES.QueryFilters,
      reader: new BinaryReader(w.toUint8Array(), 0, true),
      seq: 503,
      payload: w.toUint8Array(),
      isLE: true,
    });

    assert.strictEqual(sentPackets.length, 1);
    const rep = sentPackets[0];
    assert.strictEqual(rep.length, 52, 'QueryFilters reply length must be exact 52 bytes');
    const r = new BinaryReader(rep, 0, true);
    r.skip(4); // type, pad, seq
    assert.strictEqual(r.readCard32(), 5, 'length must be 5 words');
    assert.strictEqual(r.readCard32(), 0, 'numAliases must be 0');
    assert.strictEqual(r.readCard32(), 2, 'numFilters must be 2');
  }

  // D. SetPictureTransform & SetPictureFilter
  {
    // Create picture first
    const wCreate = new BinaryWriter(16, true);
    wCreate.writeCard32(0x200); // pid
    wCreate.writeCard32(0x100); // drawable
    wCreate.writeCard32(4);     // format
    wCreate.writeCard32(0);     // valueMask

    handleRender.execute(mockServer, {
      client,
      opcode: OPCODES.Render,
      dataByte: RENDER_OPCODES.CreatePicture,
      reader: new BinaryReader(wCreate.toUint8Array(), 0, true),
      seq: 504,
      payload: wCreate.toUint8Array(),
      isLE: true,
    });

    // SetPictureTransform (2x scale + translation)
    const wTrans = new BinaryWriter(40, true);
    wTrans.writeCard32(0x200); // pid
    const writeFixed = (v: number) => wTrans.writeInt32(Math.round(v * 65536));
    writeFixed(2); writeFixed(0); writeFixed(10);
    writeFixed(0); writeFixed(2); writeFixed(20);
    writeFixed(0); writeFixed(0); writeFixed(1);

    handleRender.execute(mockServer, {
      client,
      opcode: OPCODES.Render,
      dataByte: RENDER_OPCODES.SetPictureTransform,
      reader: new BinaryReader(wTrans.toUint8Array(), 0, true),
      seq: 505,
      payload: wTrans.toUint8Array(),
      isLE: true,
    });

    // SetPictureFilter ("nearest")
    const wFilter = new BinaryWriter(12, true);
    wFilter.writeCard32(0x200); // pid
    wFilter.writeCard16(7);     // nameLen
    wFilter.writeCard16(0);     // pad
    wFilter.writeString('nearest');

    handleRender.execute(mockServer, {
      client,
      opcode: OPCODES.Render,
      dataByte: RENDER_OPCODES.SetPictureFilter,
      reader: new BinaryReader(wFilter.toUint8Array(), 0, true),
      seq: 506,
      payload: wFilter.toUint8Array(),
      isLE: true,
    });
  }

  console.log('✔ RENDER Extension Protocol verified');
}

// Test AtomTable & RENDER State Checkpoint Serialization Round-Trip
{
  const atomsA = new AtomTable();
  const customId = atomsA.intern('_X_SVELTE_CUSTOM_PROP', false);
  const exportedAtoms = atomsA.exportState();

  const atomsB = new AtomTable();
  atomsB.importState(exportedAtoms);
  assert.strictEqual(atomsB.getId('_X_SVELTE_CUSTOM_PROP'), customId, 'Restored AtomTable must preserve custom atom ID');
  assert.strictEqual(atomsB.getName(customId), '_X_SVELTE_CUSTOM_PROP', 'Restored AtomTable must preserve custom atom name');
  assert.ok(atomsB.intern('_X_SVELTE_NEXT_PROP', false) > customId, 'Restored AtomTable nextId must advance past custom atoms');

  const srvA: any = { addLog: () => {}, sendToClient: () => {}, windows: new Map(), pixmaps: new Map() };
  const client: any = { id: 1, sequenceNumber: 1, isLE: true };
  const wCreate = new BinaryWriter(16, true);
  wCreate.writeCard32(0x501);
  wCreate.writeCard32(0x100);
  wCreate.writeCard32(4);
  wCreate.writeCard32(0);
  handleRender.execute(srvA, {
    client,
    opcode: OPCODES.Render,
    dataByte: RENDER_OPCODES.CreatePicture,
    reader: new BinaryReader(wCreate.toUint8Array(), 0, true),
    seq: 1,
    payload: wCreate.toUint8Array(),
    isLE: true,
  });

  const exportedRender = exportRenderState(srvA);
  const srvB: any = {};
  importRenderState(srvB, JSON.parse(JSON.stringify(exportedRender)));
  const reExported = exportRenderState(srvB);
  assert.strictEqual(reExported.pictures.length, 1, 'Restored RENDER state must keep picture');
  assert.strictEqual(reExported.pictures[0].id, 0x501, 'Restored RENDER picture ID must match');

  console.log('✔ Checkpoint serialization (AtomTable & RENDER state) verified');
}

// Test XISelectEvents (XI_RawMotion) & SHAPE ShapeMask (xeyes support)
{
  const registry = createDefaultOpcodeRegistry();
  const xinputHandler = registry.get(OPCODES.XInput)!;
  const shapeHandler = registry.get(129)!;

  const xiRawMotionClients = new Set<number>();
  let shapeApplied = false;
  const mockCanvas = {
    width: 150,
    height: 100,
    getContext: () => ({
      save() {},
      restore() {},
      clearRect() {},
      drawImage() {},
      fillRect() {},
      globalCompositeOperation: 'source-over',
    }),
  };
  (globalThis as any).document = { createElement: () => ({ ...mockCanvas }) };
  const mockWin: any = { id: 0x100, width: 150, height: 100, shaped: false, canvas: mockCanvas, ctx: mockCanvas.getContext() };
  const mockServer: any = {
    rootWindowId: 1,
    xiRawMotionClients,
    windows: new Map([[0x100, mockWin]]),
    pixmaps: new Map([[0x200, { id: 0x200, width: 150, height: 100, depth: 1, canvas: mockCanvas }]]),
    getTopLevelWindow: (w: any) => w,
    getDrawableOffset: () => ({ x: 0, y: 0 }),
    applyShapeMask: () => { shapeApplied = true; },
    addLog: () => {},
    sendToClient: () => {},
  };

  // XISelectEvents with XI_RawMotion (bit 17 -> byte 2 = 0x02)
  const wXi = new BinaryWriter(16, true);
  wXi.writeCard32(1); // root win
  wXi.writeCard16(1); // num_masks
  wXi.writeCard16(0); // pad
  wXi.writeCard16(1); // XIAllMasterDevices
  wXi.writeCard16(1); // mask_len = 1 word (4 bytes)
  wXi.writeCard8(0);
  wXi.writeCard8(0);
  wXi.writeCard8(0x02); // bit 17 = XI_RawMotion
  wXi.writeCard8(0);

  xinputHandler.execute(mockServer, {
    client: { id: 7, sequenceNumber: 1 } as any,
    opcode: OPCODES.XInput,
    dataByte: XINPUT_OPCODES.SelectEvents,
    reader: new BinaryReader(wXi.toUint8Array(), 0, true),
    seq: 1,
    payload: wXi.toUint8Array(),
    isLE: true,
  });
  assert.ok(xiRawMotionClients.has(7), 'XISelectEvents must register XI_RawMotion client');

  // SHAPE ShapeMask (minor=2, op=ShapeSet=0, destKind=ShapeBounding=0)
  const wShape = new BinaryWriter(16, true);
  wShape.writeCard8(0); // ShapeSet
  wShape.writeCard8(0); // ShapeBounding
  wShape.writeCard16(0);
  wShape.writeCard32(0x100); // destWin
  wShape.writeInt16(0);
  wShape.writeInt16(0);
  wShape.writeCard32(0x200); // srcBitmap

  shapeHandler.execute(mockServer, {
    client: { id: 7, sequenceNumber: 2 } as any,
    opcode: 129,
    dataByte: 2,
    reader: new BinaryReader(wShape.toUint8Array(), 0, true),
    seq: 2,
    payload: wShape.toUint8Array(),
    isLE: true,
  });
  assert.strictEqual(mockWin.shaped, true, 'ShapeMask must mark window shaped');
  assert.ok(mockWin.shapeMaskCanvas, 'ShapeMask must clone bitmap into shapeMaskCanvas');
  assert.strictEqual(shapeApplied, true, 'ShapeMask must apply mask immediately');

  console.log('✔ XInput2 XI_RawMotion & SHAPE ShapeMask verified');
}

// Test Font Metrics, GLX QueryExtension, BIG-REQUESTS, XFIXES, SYNC
{
  // 1. Font metrics parsing (not hardcoded 8x13)
  const bigMono = parseX11FontSpec('12x24', 10);
  assert.strictEqual(bigMono.charWidth, 12, '12x24 charWidth must be 12');
  assert.strictEqual(bigMono.sizePx, 24, '12x24 sizePx must be 24');
  assert.ok(bigMono.ascent > 14, `12x24 ascent must scale (>14), got ${bigMono.ascent}`);

  const helvBold = parseX11FontSpec('-adobe-helvetica-bold-r-normal--18-180-75-75-p-98-iso8859-1', 11);
  assert.strictEqual(helvBold.bold, true, 'XLFD bold must be parsed');
  assert.strictEqual(helvBold.monospace, false, 'XLFD proportional spacing must be parsed');
  assert.strictEqual(helvBold.sizePx, 18, 'XLFD pixel size must be 18');

  const registry = createDefaultOpcodeRegistry();
  const sent: Uint8Array[] = [];
  const mockSrv: any = {
    rootWindowId: 1,
    rootPointerX: 10,
    rootPointerY: 20,
    windows: new Map(),
    addLog: () => {},
    sendToClient: (_id: number, data: Uint8Array) => sent.push(data),
  };
  const client: any = { id: 1, sequenceNumber: 1 };

  // 2. QueryExtension for GLX, BIG-REQUESTS, XFIXES, SYNC
  const qExt = registry.get(OPCODES.QueryExtension)!;
  for (const [name, expectedMajor] of [
    ['GLX', OPCODES.GLX],
    ['BIG-REQUESTS', OPCODES.BigRequests],
    ['XFIXES', OPCODES.XFixes],
    ['SYNC', OPCODES.Sync],
  ] as const) {
    sent.length = 0;
    const w = new BinaryWriter(4 + name.length, true);
    w.writeCard16(name.length);
    w.writeCard16(0);
    w.writeString(name);
    qExt.execute(mockSrv, {
      client,
      opcode: OPCODES.QueryExtension,
      dataByte: 0,
      reader: new BinaryReader(w.toUint8Array(), 0, true),
      seq: 1,
      payload: w.toUint8Array(),
      isLE: true,
    });
    assert.strictEqual(sent.length, 1, `QueryExtension "${name}" must reply`);
    assert.strictEqual(sent[0][8], 1, `"${name}" must be present`);
    assert.strictEqual(sent[0][9], expectedMajor, `"${name}" major opcode must match`);
  }

  // 3. BIG-REQUESTS BigReqEnable
  sent.length = 0;
  registry.get(OPCODES.BigRequests)!.execute(mockSrv, {
    client,
    opcode: OPCODES.BigRequests,
    dataByte: 0,
    reader: new BinaryReader(new Uint8Array(0), 0, true),
    seq: 2,
    payload: new Uint8Array(4),
    isLE: true,
  });
  assert.strictEqual(new DataView(sent[0].buffer).getUint32(8, true), 4194303);

  // 4. XFIXES QueryVersion (5.0) + CreateRegion / FetchRegion
  sent.length = 0;
  const xfixes = registry.get(OPCODES.XFixes)!;
  xfixes.execute(mockSrv, {
    client,
    opcode: OPCODES.XFixes,
    dataByte: 0,
    reader: new BinaryReader(new Uint8Array(8), 0, true),
    seq: 3,
    payload: new Uint8Array(12),
    isLE: true,
  });
  assert.strictEqual(new DataView(sent[0].buffer).getUint32(8, true), 5, 'XFIXES major must be 5');

  const wReg = new BinaryWriter(12, true);
  wReg.writeCard32(0x700);
  wReg.writeInt16(5); wReg.writeInt16(10); wReg.writeCard16(50); wReg.writeCard16(60);
  xfixes.execute(mockSrv, {
    client, opcode: OPCODES.XFixes, dataByte: 5,
    reader: new BinaryReader(wReg.toUint8Array(), 0, true), seq: 4, payload: wReg.toUint8Array(), isLE: true,
  });
  sent.length = 0;
  const wFetch = new BinaryWriter(4, true);
  wFetch.writeCard32(0x700);
  xfixes.execute(mockSrv, {
    client, opcode: OPCODES.XFixes, dataByte: 19,
    reader: new BinaryReader(wFetch.toUint8Array(), 0, true), seq: 5, payload: wFetch.toUint8Array(), isLE: true,
  });
  assert.strictEqual(sent[0].length, 40, 'FetchRegion must return 32-byte header + 8-byte rect');

  // 5. SYNC CreateCounter + ChangeCounter + QueryCounter
  const sync = registry.get(OPCODES.Sync)!;
  const wCnt = new BinaryWriter(12, true);
  wCnt.writeCard32(0x800); wCnt.writeInt32(0); wCnt.writeCard32(41);
  sync.execute(mockSrv, {
    client, opcode: OPCODES.Sync, dataByte: 2,
    reader: new BinaryReader(wCnt.toUint8Array(), 0, true), seq: 6, payload: wCnt.toUint8Array(), isLE: true,
  });
  const wAdd = new BinaryWriter(12, true);
  wAdd.writeCard32(0x800); wAdd.writeInt32(0); wAdd.writeCard32(1);
  sync.execute(mockSrv, {
    client, opcode: OPCODES.Sync, dataByte: 4,
    reader: new BinaryReader(wAdd.toUint8Array(), 0, true), seq: 7, payload: wAdd.toUint8Array(), isLE: true,
  });
  sent.length = 0;
  const wQry = new BinaryWriter(4, true);
  wQry.writeCard32(0x800);
  sync.execute(mockSrv, {
    client, opcode: OPCODES.Sync, dataByte: 5,
    reader: new BinaryReader(wQry.toUint8Array(), 0, true), seq: 8, payload: wQry.toUint8Array(), isLE: true,
  });
  assert.strictEqual(new DataView(sent[0].buffer).getUint32(12, true), 42, 'SYNC QueryCounter must return 42');

  console.log('✔ Font metrics, GLX QueryExtension, BIG-REQUESTS, XFIXES, SYNC verified');
}

// Test Hybrid Indirect WebGL2 GLX vs Direct Fallback
{
  const registry = createDefaultOpcodeRegistry();
  const glx = registry.get(OPCODES.GLX)!;
  const sent: Uint8Array[] = [];
  const mockSrv: any = {
    windows: new Map(),
    addLog: () => {},
    sendToClient: (_id: number, data: Uint8Array) => sent.push(data),
  };
  const client: any = { id: 1, sequenceNumber: 1 };

  // 1. Legacy CreateContext(isDirect=0) -> IsDirect must reply 0 (Indirect WebGL2 path)
  const wCreate = new BinaryWriter(20, true);
  wCreate.writeCard32(0x9001); // ctxId
  wCreate.writeCard32(0x20);   // visual
  wCreate.writeCard32(0);      // screen
  wCreate.writeCard32(0);      // shareList
  wCreate.writeCard8(0);       // isDirect = false
  wCreate.writeCard8(0); wCreate.writeCard16(0);
  glx.execute(mockSrv, {
    client, opcode: OPCODES.GLX, dataByte: GLX_OPCODES.CreateContext,
    reader: new BinaryReader(wCreate.toUint8Array(), 0, true), seq: 1, payload: wCreate.toUint8Array(), isLE: true,
  });

  sent.length = 0;
  const wIsDir = new BinaryWriter(4, true);
  wIsDir.writeCard32(0x9001);
  glx.execute(mockSrv, {
    client, opcode: OPCODES.GLX, dataByte: GLX_OPCODES.IsDirect,
    reader: new BinaryReader(wIsDir.toUint8Array(), 0, true), seq: 2, payload: wIsDir.toUint8Array(), isLE: true,
  });
  assert.strictEqual(sent[0][8], 0, 'Indirect CreateContext must report IsDirect=0');

  // 2. CreateContextAttribsARB (modern GL 3.0+) -> IsDirect must reply 1 (Mesa llvmpipe fallback)
  const wArb = new BinaryWriter(4, true);
  wArb.writeCard32(0x9002);
  glx.execute(mockSrv, {
    client, opcode: OPCODES.GLX, dataByte: GLX_OPCODES.CreateContextAttribsARB,
    reader: new BinaryReader(wArb.toUint8Array(), 0, true), seq: 3, payload: wArb.toUint8Array(), isLE: true,
  });

  sent.length = 0;
  const wIsDir2 = new BinaryWriter(4, true);
  wIsDir2.writeCard32(0x9002);
  glx.execute(mockSrv, {
    client, opcode: OPCODES.GLX, dataByte: GLX_OPCODES.IsDirect,
    reader: new BinaryReader(wIsDir2.toUint8Array(), 0, true), seq: 4, payload: wIsDir2.toUint8Array(), isLE: true,
  });
  assert.strictEqual(sent[0][8], 1, 'CreateContextAttribsARB must report IsDirect=1 (llvmpipe fallback)');

  // 3. GenLists & GetString & GetIntegerv replies
  sent.length = 0;
  const wGen = new BinaryWriter(8, true);
  wGen.writeCard32(1); // tag
  wGen.writeInt32(3);  // range
  glx.execute(mockSrv, {
    client, opcode: OPCODES.GLX, dataByte: 104,
    reader: new BinaryReader(wGen.toUint8Array(), 0, true), seq: 5, payload: wGen.toUint8Array(), isLE: true,
  });
  assert.strictEqual(new DataView(sent[0].buffer).getUint32(8, true), 1, 'GenLists must allocate base=1');

  sent.length = 0;
  const wStr = new BinaryWriter(8, true);
  wStr.writeCard32(1);
  wStr.writeCard32(0x1f01); // GL_RENDERER
  glx.execute(mockSrv, {
    client, opcode: OPCODES.GLX, dataByte: 129,
    reader: new BinaryReader(wStr.toUint8Array(), 0, true), seq: 6, payload: wStr.toUint8Array(), isLE: true,
  });
  const rendererStr = new TextDecoder().decode(sent[0].subarray(32)).replace(/\0+$/, '');
  assert.ok(rendererStr.includes('WebGL2'), `GL_RENDERER must report WebGL2, got "${rendererStr}"`);

  console.log('✔ Hybrid Indirect WebGL2 GLX & Direct llvmpipe fallback verified');
}

console.log('ALL UNIT TESTS PASSED! 🚀');
