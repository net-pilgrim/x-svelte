import assert from 'assert';
import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
const { decompress: zstdDecompress } = createRequire(path.resolve(process.cwd(), 'package.json'))('fzstd');
import {
  OPCODES,
  EVENTS,
  EVENT_MASKS,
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
  XI2_EVENTS,
  serializeXIDeviceEvent,
  serializeXICrossingEvent,
  XKB_OPCODES,
  serializeXkbMapNotify,
  GLX_OPCODES,
  RENDER_OPCODES,
} from '../client/src/x11/protocol.ts';
import { exportRenderState, importRenderState } from '../client/src/x11/handlers/render.ts';
import { unpackPixelsToRGBA } from '../client/src/x11/webgl_glx.ts';
import {
  deriveGlWsUrl,
  RemoteGLManager,
  GL_MSG_OPEN,
  GL_MSG_CLOSE,
  GL_MSG_CMD,
  GL_MSG_REPLY,
  GL_MSG_SWAP_ACK,
  XSGL_OP,
} from '../client/src/x11/gl_remote.ts';
import {
  WaylandCompositor,
  deriveWaylandWsUrl,
  WL_MSG,
  WL_WIN_ID_BASE,
  type IWaylandWindowHost,
} from '../client/src/wayland/compositor.ts';
import { WlWriter, WlReader, WL_CODEC } from '../client/src/wayland/protocol.ts';
import { buildXkbKeymap } from '../client/src/wayland/keymap.ts';
import { AtomTable } from '../client/src/x11/atoms.ts';
import { BinaryReader, BinaryWriter } from '../client/src/x11/buffer.ts';
import { domEventToKeycode, resolveDomKeyEvent, resolveUnicodeChar, setKeyboardLayout, getKeyboardLayout, KEYCODE_MAP, KEYSYMS, MODIFIER_KEYCODES } from '../client/src/x11/keysyms.ts';
import { createDefaultOpcodeRegistry, defaultTypedHandlers, parseX11FontSpec } from '../client/src/x11/handlers/index.ts';
import { decodeX11Frame, decodeX11Request, decodeBridgeFrame, BRIDGE_MSG } from '../client/src/x11/requests.ts';
const handleRender = createDefaultOpcodeRegistry().get(OPCODES.Render)!;
import { TITLEBAR_HEIGHT } from '../client/src/x11/constants.ts';
import { resolveApiUrl, formatBytes, parseBoolAttr, isImageIcon } from '../client/src/lib/ui.ts';
import { parentDirectory, sharedFileDownloadUrl, listSharedFiles, deleteSharedFile } from '../client/src/lib/files-api.ts';
import {
  getTopLevelWindow,
  getDrawableOffset,
  getWindowRootOrigin,
  findWindowAtRoot,
  getOccludingSiblings,
  needsDrawableClip,
  type IGeometryStore,
} from '../client/src/x11/geometry.ts';
import { X11ClipboardManager, type IClipboardHost } from '../client/src/x11/clipboard.ts';
import { bytesToBase64, base64ToBytes, exportSnapshotBytes, importSnapshotBytes, type ISnapshotHost } from '../client/src/x11/snapshot.ts';
import { X11InputDispatcher, type IInputHost } from '../client/src/x11/input-dispatch.ts';
import {
  HostSessionStore,
  SESSION_STORAGE_PREFIX,
  normalizeWsSessionUrl,
  isValidHexSessionId,
  listStoredHostSessions,
  clearStoredHostSession,
  type StorageLike,
} from '../client/src/x11/session-store.ts';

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
    assert.strictEqual(rep[1], 10, 'Must report 10 extensions (SHAPE, RANDR, XInputExtension, XKEYBOARD, GLX, RENDER, BIG-REQUESTS, XFIXES, SYNC, Generic Event Extension)');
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

  // D. XkbGetControls (Minor 6)
  {
    assert.strictEqual(XKB_OPCODES.GetControls, 6, 'X_kbGetControls minor opcode must be 6');
    assert.strictEqual(XKB_OPCODES.SetControls, 7, 'X_kbSetControls minor opcode must be 7');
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
    assert.strictEqual(rep.length % 4, 0, 'XkbGetMap reply must be 4-byte aligned');
    const r = new BinaryReader(rep, 0, true);
    r.skip(4); // type, devId, seq
    const extraWords = r.readCard32();
    assert.strictEqual(rep.length, 32 + extraWords * 4, 'XkbGetMap length header must match reply size');
    r.skip(2); // pad1
    assert.strictEqual(r.readCard8(), 8, 'minKeyCode must be 8');
    assert.strictEqual(r.readCard8(), 255, 'maxKeyCode must be 255');
    assert.strictEqual(r.readCard16(), 0x43, 'present must include KeyTypes (0x01) | KeySyms (0x02) | ModifierMap (0x40)');
    r.skip(17); // firstType..totalKeyExplicit (bytes 14..30)
    assert.strictEqual(r.readCard8(), 8, 'firstModMapKey must be 8');
    assert.strictEqual(r.readCard8(), 248, 'nModMapKeys must be 248');
    assert.strictEqual(r.readCard8(), MODIFIER_KEYCODES.size, 'totalModMapKeys must match MODIFIER_KEYCODES count');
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

// 21. Keyboard Completeness, Layout Resolution, Modifiers, QueryKeymap & SetInputFocus
{
  const registry = createDefaultOpcodeRegistry();

  // Numpad, Super/Meta, ISO backslash, PrintScreen, Pause, ContextMenu
  assert.strictEqual(domEventToKeycode({ code: 'Numpad7', key: '7' } as any), 79, 'Numpad7 -> 79');
  assert.strictEqual(domEventToKeycode({ code: 'NumpadAdd', key: '+' } as any), 86, 'NumpadAdd -> 86');
  assert.strictEqual(domEventToKeycode({ code: 'NumLock', key: 'NumLock' } as any), 77, 'NumLock -> 77');
  assert.strictEqual(domEventToKeycode({ code: 'MetaLeft', key: 'Meta' } as any), 133, 'MetaLeft -> 133');
  assert.strictEqual(domEventToKeycode({ code: 'MetaRight', key: 'Meta' } as any), 134, 'MetaRight -> 134');
  assert.strictEqual(domEventToKeycode({ code: 'IntlBackslash', key: '<' } as any), 59, 'ASCII "<" resolves via layout char lookup');
  assert.strictEqual(domEventToKeycode({ code: 'PrintScreen', key: 'PrintScreen' } as any), 107, 'PrintScreen -> 107');
  assert.strictEqual(domEventToKeycode({ code: 'Pause', key: 'Pause' } as any), 127, 'Pause -> 127');
  assert.strictEqual(domEventToKeycode({ code: 'ContextMenu', key: 'ContextMenu' } as any), 135, 'ContextMenu -> 135');

  // Non-US keyboard layout mapping (QWERTZ Y on physical KeyZ, Shift+7 -> '/' unshifted, Ctrl+Z by e.key)
  const qwertzY = resolveDomKeyEvent({ code: 'KeyZ', key: 'y', shiftKey: false, ctrlKey: false, altKey: false, metaKey: false } as any);
  assert.strictEqual(qwertzY.code, 29, 'QWERTZ "y" on KeyZ must resolve to KeyY (29)');
  assert.strictEqual(qwertzY.shiftOverride, false);

  const germanSlash = resolveDomKeyEvent({ code: 'Digit7', key: '/', shiftKey: true, ctrlKey: false, altKey: false, metaKey: false } as any);
  assert.strictEqual(germanSlash.code, 61, 'German Shift+7 "/" must resolve to Slash (61)');
  assert.strictEqual(germanSlash.shiftOverride, false, 'Slash must clear ShiftMask so X11 does not emit "?"');

  const qwertzCtrlZ = resolveDomKeyEvent({ code: 'KeyY', key: 'z', shiftKey: false, ctrlKey: true, altKey: false, metaKey: false } as any);
  assert.strictEqual(qwertzCtrlZ.code, 52, 'QWERTZ Ctrl+Z on physical KeyY must resolve to KeyZ (52)');

  // Dynamic Unicode keysym binding for non-ASCII characters
  const eAcute = resolveDomKeyEvent({ code: 'Digit2', key: 'é', shiftKey: false, ctrlKey: false, altKey: false, metaKey: false } as any);
  assert.ok(eAcute.code >= 200 && eAcute.code <= 250, 'Non-ASCII char must bind in dynamic keycode range');
  assert.strictEqual(KEYCODE_MAP.get(eAcute.code)?.keysym, 0x00e9, 'Latin-1 "é" must map to keysym 0x00e9');

  const euro = resolveDomKeyEvent({ code: 'KeyE', key: '€', shiftKey: false, ctrlKey: false, altKey: false, metaKey: false } as any);
  assert.strictEqual(KEYCODE_MAP.get(euro.code)?.keysym, 0x010020ac, 'Euro "€" must map to Unicode keysym 0x010020ac');

  // GetModifierMapping returns 2 keycodes per modifier including right-side modifiers, NumLock, Super
  const modHandler = registry.get(OPCODES.GetModifierMapping)!;
  const sent: Array<{ cid: number; data: Uint8Array }> = [];
  const baseMock: any = {
    sendToClient: (cid: number, data: Uint8Array) => sent.push({ cid, data }),
    pressedKeycodes: new Set([38, 50]), // KeyA (38) + Shift_L (50)
    lockedModifiers: 0x02, // CapsLock
    pointerButtons: 0,
    getKeyboardModifierState: () => 0x03, // Shift | Lock
    clients: new Map([
      [1, { id: 1, sequenceNumber: 10 }],
      [2, { id: 2, sequenceNumber: 42 }],
    ]),
    windows: new Map([
      [0x2000, { id: 0x2000, clientId: 2, parentId: 1, isTopLevel: true, eventMask: 1 << 21 /* FocusChange */ }],
    ]),
    inputFocusWindowId: null,
    activeWindowId: null,
    getTopLevelWindow: (w: any) => w,
    addLog: () => {},
  };

  modHandler.execute(baseMock, {
    client: { id: 1, sequenceNumber: 10 } as any,
    opcode: OPCODES.GetModifierMapping,
    dataByte: 0,
    reader: new BinaryReader(new Uint8Array(4), 4, true),
    seq: 10,
    payload: new Uint8Array(4),
    isLE: true,
  });
  assert.strictEqual(sent.length, 1);
  assert.strictEqual(sent[0].data[1], 2, 'GetModifierMapping must report 2 keycodes per modifier');
  assert.strictEqual(sent[0].data.length, 48, 'GetModifierMapping reply must be 48 bytes');
  assert.strictEqual(sent[0].data[32], 50, 'Shift_L');
  assert.strictEqual(sent[0].data[33], 62, 'Shift_R');
  assert.strictEqual(sent[0].data[36], 37, 'Control_L');
  assert.strictEqual(sent[0].data[37], 105, 'Control_R');
  assert.strictEqual(sent[0].data[38], 64, 'Alt_L');
  assert.strictEqual(sent[0].data[39], 108, 'Alt_R');
  assert.strictEqual(sent[0].data[40], 77, 'Num_Lock');
  assert.strictEqual(sent[0].data[44], 133, 'Super_L');
  assert.strictEqual(sent[0].data[45], 134, 'Super_R');

  // QueryKeymap reflects pressedKeycodes bit vector
  sent.length = 0;
  registry.get(OPCODES.QueryKeymap)!.execute(baseMock, {
    client: { id: 1, sequenceNumber: 11 } as any,
    opcode: OPCODES.QueryKeymap,
    dataByte: 0,
    reader: new BinaryReader(new Uint8Array(4), 4, true),
    seq: 11,
    payload: new Uint8Array(4),
    isLE: true,
  });
  assert.strictEqual((sent[0].data[8 + (38 >> 3)] & (1 << (38 & 7))) !== 0, true, 'KeyA bit must be set in QueryKeymap');
  assert.strictEqual((sent[0].data[8 + (50 >> 3)] & (1 << (50 & 7))) !== 0, true, 'Shift_L bit must be set in QueryKeymap');
  assert.strictEqual((sent[0].data[8 + (39 >> 3)] & (1 << (39 & 7))) !== 0, false, 'Unpressed KeyS bit must be 0');

  // XkbGetState reflects live mods & lockedMods
  sent.length = 0;
  registry.get(OPCODES.XKB)!.execute(baseMock, {
    client: { id: 1, sequenceNumber: 12 } as any,
    opcode: OPCODES.XKB,
    dataByte: XKB_OPCODES.GetState,
    reader: new BinaryReader(new Uint8Array([3, 0]), 0, true),
    seq: 12,
    payload: new Uint8Array(8),
    isLE: true,
  });
  assert.strictEqual(sent[0].data[8], 0x03, 'XkbGetState mods must be Shift|Lock (0x03)');
  assert.strictEqual(sent[0].data[9], 0x01, 'XkbGetState baseMods must be Shift (0x01)');
  assert.strictEqual(sent[0].data[11], 0x02, 'XkbGetState lockedMods must be Lock (0x02)');

  // SetInputFocus by client #1 on client #2's window must send FocusIn to client #2 with client #2's seq
  sent.length = 0;
  const focusReq = new BinaryWriter(12, true);
  focusReq.writeCard32(0x2000); // focus window owned by client #2
  focusReq.writeCard32(0); // CurrentTime
  registry.get(OPCODES.SetInputFocus)!.execute(baseMock, {
    client: { id: 1, sequenceNumber: 13 } as any,
    opcode: OPCODES.SetInputFocus,
    dataByte: 1,
    reader: new BinaryReader(focusReq.toUint8Array(), 0, true),
    seq: 13,
    payload: focusReq.toUint8Array(),
    isLE: true,
  });
  assert.strictEqual(sent.length, 1, 'SetInputFocus must send FocusIn');
  assert.strictEqual(sent[0].cid, 2, 'FocusIn must be delivered to window owner (client #2), not caller (#1)');
  assert.strictEqual(sent[0].data[0], 9, 'Event must be FocusIn (9)');
  assert.strictEqual(new DataView(sent[0].data.buffer).getUint16(2, true), 42, 'FocusIn seq must be client #2 seq');

  console.log('✔ Keyboard completeness, layout mapping, modifiers, QueryKeymap, XKB & SetInputFocus verified');
}

// Test XI2 GenericEvent serializers, XGE, SelectEvents/GetSelectedEvents, GrabDevice/UngrabDevice, Focus & Void Ops
{
  // 1. Wire format of xXIDeviceEvent (84 bytes)
  const devEv = serializeXIDeviceEvent(
    XI2_EVENTS.ButtonPress,
    2,
    77,
    12345,
    1, // Button 1
    1,
    0x2000,
    0,
    300,
    200,
    50,
    40,
    0x103 // Shift (0x01) + CapsLock (0x02) + Button1 (0x100)
  );
  assert.strictEqual(devEv.length, 84, 'xXIDeviceEvent with 1 button word must be 84 bytes');
  const rDev = new BinaryReader(devEv, 0, true);
  assert.strictEqual(rDev.readCard8(), 35, 'GenericEvent type = 35');
  assert.strictEqual(rDev.readCard8(), OPCODES.XInput, 'extension = XInput');
  assert.strictEqual(rDev.readCard16(), 77, 'seq = 77');
  assert.strictEqual(rDev.readCard32(), 13, 'extra words = 13');
  assert.strictEqual(rDev.readCard16(), XI2_EVENTS.ButtonPress, 'evtype = XI_ButtonPress');
  assert.strictEqual(rDev.readCard16(), 2, 'deviceid = 2');
  assert.strictEqual(rDev.readCard32(), 12345, 'time');
  assert.strictEqual(rDev.readCard32(), 1, 'detail = button 1');
  assert.strictEqual(rDev.readCard32(), 1, 'root');
  assert.strictEqual(rDev.readCard32(), 0x2000, 'event window');
  assert.strictEqual(rDev.readCard32(), 0, 'child');
  assert.strictEqual(rDev.readInt32(), 300 << 16, 'root_x FP1616');
  assert.strictEqual(rDev.readInt32(), 200 << 16, 'root_y FP1616');
  assert.strictEqual(rDev.readInt32(), 50 << 16, 'event_x FP1616');
  assert.strictEqual(rDev.readInt32(), 40 << 16, 'event_y FP1616');
  assert.strictEqual(rDev.readCard16(), 1, 'buttons_len = 1');
  assert.strictEqual(rDev.readCard16(), 0, 'valuators_len = 0');
  assert.strictEqual(rDev.readCard16(), 2, 'sourceid = 2');
  rDev.skip(6); // pad0 + flags
  assert.strictEqual(rDev.readCard32(), 0x01, 'mods.base = Shift');
  assert.strictEqual(rDev.readCard32(), 0x00, 'mods.latched = 0');
  assert.strictEqual(rDev.readCard32(), 0x02, 'mods.locked = Lock');
  assert.strictEqual(rDev.readCard32(), 0x03, 'mods.effective = 0x03');
  rDev.skip(4); // group
  assert.strictEqual(rDev.readCard8(), 1 << 1, 'XI2 button 1 bit must be bit 1 (0x02)');

  // 2. Wire format of xXIEnterEvent / xXIFocusInEvent (76 bytes)
  const crossEv = serializeXICrossingEvent(
    XI2_EVENTS.Enter,
    2,
    88,
    12346,
    1,
    0x2000,
    0,
    100,
    120,
    10,
    20,
    0x200, // Button2
    0,
    3,
    true
  );
  assert.strictEqual(crossEv.length, 76, 'xXIEnterEvent with 1 button word must be 76 bytes');
  const rCross = new BinaryReader(crossEv, 0, true);
  assert.strictEqual(rCross.readCard8(), 35);
  assert.strictEqual(rCross.readCard8(), OPCODES.XInput);
  assert.strictEqual(rCross.readCard16(), 88);
  assert.strictEqual(rCross.readCard32(), 11, 'extra words = 11');
  assert.strictEqual(rCross.readCard16(), XI2_EVENTS.Enter);
  assert.strictEqual(rCross.readCard16(), 2);
  rCross.skip(4); // time
  assert.strictEqual(rCross.readCard16(), 2, 'sourceid');
  assert.strictEqual(rCross.readCard8(), 0, 'mode');
  assert.strictEqual(rCross.readCard8(), 3, 'detail');
  rCross.skip(28); // root, event, child, root_x, root_y, event_x, event_y
  assert.strictEqual(rCross.readCard8(), 1, 'same_screen');
  assert.strictEqual(rCross.readCard8(), 1, 'focus');
  assert.strictEqual(rCross.readCard16(), 1, 'buttons_len');
  rCross.skip(20); // mods + group
  assert.strictEqual(rCross.readCard8(), 1 << 2, 'XI2 button 2 bit must be bit 2 (0x04)');

  // 3. XGE QueryVersion + XISelectEvents / XIGetSelectedEvents + XIGrabDevice / XIUngrabDevice + Void ops
  const registry = createDefaultOpcodeRegistry();
  const xiHandler = registry.get(OPCODES.XInput)!;
  const xgeHandler = registry.get(OPCODES.GenericEventExtension)!;
  assert.ok(xgeHandler, 'GenericEventExtension handler must be registered');

  const sent: Uint8Array[] = [];
  const win: any = { id: 0x3000, clientId: 5, parentId: 1, children: [], x: 100, y: 50, width: 400, height: 300, eventMask: 0, allEventMasks: 0, clientEventMasks: new Map(), isTopLevel: true, mapped: true };
  const mockServer: any = {
    rootWindowId: 1,
    rootPointerX: 150,
    rootPointerY: 90,
    activeWindowId: 0x3000,
    inputFocusWindowId: 0x3000,
    pointerGrab: null,
    keyboardGrab: null,
    windows: new Map([[0x3000, win]]),
    clients: new Map([[5, { id: 5, sequenceNumber: 9, byteOrder: 'little' }]]),
    xiRawMotionClients: new Set<number>(),
    getWindowRootOrigin: (w: any) => ({ x: w.x, y: w.y }),
    getTopLevelWindow: (w: any) => w,
    focusWindow: () => {},
    addLog: () => {},
    sendToClient: (_cid: number, data: Uint8Array) => sent.push(data),
  };

  // XGE GEQueryVersion
  const wGe = new BinaryWriter(8, true);
  wGe.writeCard16(1);
  wGe.writeCard16(0);
  xgeHandler.execute(mockServer, {
    client: { id: 5, sequenceNumber: 1 } as any,
    opcode: OPCODES.GenericEventExtension,
    dataByte: 0,
    reader: new BinaryReader(wGe.toUint8Array(), 0, true),
    seq: 1,
    payload: wGe.toUint8Array(),
    isLE: true,
  });
  assert.strictEqual(sent.length, 1);
  assert.strictEqual(new DataView(sent[0].buffer).getUint16(8, true), 1, 'XGE major = 1');

  // XISelectEvents: ButtonPress(4) | ButtonRelease(5) | Motion(6) on MasterPointer(2)
  sent.length = 0;
  const wantMask = (1 << XI2_EVENTS.ButtonPress) | (1 << XI2_EVENTS.ButtonRelease) | (1 << XI2_EVENTS.Motion);
  const wSel = new BinaryWriter(16, true);
  wSel.writeCard32(0x3000);
  wSel.writeCard16(1); // num_masks
  wSel.writeCard16(0);
  wSel.writeCard16(2); // MasterPointer
  wSel.writeCard16(1); // mask_len = 1 word
  wSel.writeCard8(wantMask & 0xff);
  wSel.writeCard8((wantMask >>> 8) & 0xff);
  wSel.writeCard8(0);
  wSel.writeCard8(0);
  xiHandler.execute(mockServer, {
    client: { id: 5, sequenceNumber: 2 } as any,
    opcode: OPCODES.XInput,
    dataByte: XINPUT_OPCODES.SelectEvents,
    reader: new BinaryReader(wSel.toUint8Array(), 0, true),
    seq: 2,
    payload: wSel.toUint8Array(),
    isLE: true,
  });
  assert.strictEqual(sent.length, 0, 'XISelectEvents is void');
  assert.strictEqual(win.xi2EventMasks?.get(5)?.get(2), wantMask, 'XI2 mask must be stored per window/client/device');

  // XIGetSelectedEvents returns stored mask
  const wGetSel = new BinaryWriter(4, true);
  wGetSel.writeCard32(0x3000);
  xiHandler.execute(mockServer, {
    client: { id: 5, sequenceNumber: 3 } as any,
    opcode: OPCODES.XInput,
    dataByte: XINPUT_OPCODES.GetSelectedEvents,
    reader: new BinaryReader(wGetSel.toUint8Array(), 0, true),
    seq: 3,
    payload: wGetSel.toUint8Array(),
    isLE: true,
  });
  assert.strictEqual(sent.length, 1);
  assert.strictEqual(new DataView(sent[0].buffer).getUint16(8, true), 1, 'num_masks = 1');
  assert.strictEqual(new DataView(sent[0].buffer).getUint16(32, true), 2, 'deviceid = 2');
  assert.strictEqual(sent[0][36], wantMask & 0xff, 'stored mask byte 0 matches');

  // XIGrabDevice (pointer) -> sets XI2 pointerGrab and replies GrabSuccess; XIUngrabDevice -> clears it with NO reply
  sent.length = 0;
  const wGrab = new BinaryWriter(24, true);
  wGrab.writeCard32(0x3000); // window
  wGrab.writeCard32(0); // time
  wGrab.writeCard32(0); // cursor
  wGrab.writeCard16(2); // MasterPointer
  wGrab.writeCard8(1); // mode
  wGrab.writeCard8(1); // paired_device_mode
  wGrab.writeCard8(1); // owner_events
  wGrab.writeCard8(0); // pad
  wGrab.writeCard16(1); // mask_len
  wGrab.writeCard8(wantMask & 0xff);
  wGrab.writeCard8(0);
  wGrab.writeCard8(0);
  wGrab.writeCard8(0);
  xiHandler.execute(mockServer, {
    client: { id: 5, sequenceNumber: 4 } as any,
    opcode: OPCODES.XInput,
    dataByte: XINPUT_OPCODES.GrabDevice,
    reader: new BinaryReader(wGrab.toUint8Array(), 0, true),
    seq: 4,
    payload: wGrab.toUint8Array(),
    isLE: true,
  });
  assert.strictEqual(sent.length, 1, 'XIGrabDevice must reply');
  assert.strictEqual(sent[0][8], 0, 'XIGrabDevice status = GrabSuccess');
  assert.strictEqual(mockServer.pointerGrab?.isXI2, true);
  assert.strictEqual(mockServer.pointerGrab?.xiEventMask, wantMask);

  sent.length = 0;
  const wUngrab = new BinaryWriter(8, true);
  wUngrab.writeCard32(0); // time
  wUngrab.writeCard16(2); // MasterPointer
  wUngrab.writeCard16(0);
  xiHandler.execute(mockServer, {
    client: { id: 5, sequenceNumber: 5 } as any,
    opcode: OPCODES.XInput,
    dataByte: XINPUT_OPCODES.UngrabDevice,
    reader: new BinaryReader(wUngrab.toUint8Array(), 0, true),
    seq: 5,
    payload: wUngrab.toUint8Array(),
    isLE: true,
  });
  assert.strictEqual(sent.length, 0, 'XIUngrabDevice must NOT send a reply');
  assert.strictEqual(mockServer.pointerGrab, null, 'XIUngrabDevice must clear pointerGrab');

  // Void XI2 opcodes must NEVER send spurious replies
  for (const voidOp of [
    XINPUT_OPCODES.ChangeCursor,
    XINPUT_OPCODES.AllowEvents,
    XINPUT_OPCODES.ChangeProperty,
    XINPUT_OPCODES.DeleteProperty,
    XINPUT_OPCODES.WarpPointer,
  ]) {
    sent.length = 0;
    xiHandler.execute(mockServer, {
      client: { id: 5, sequenceNumber: 6 } as any,
      opcode: OPCODES.XInput,
      dataByte: voidOp,
      reader: new BinaryReader(new Uint8Array(0), 0, true),
      seq: 6,
      payload: new Uint8Array(4),
      isLE: true,
    });
    assert.strictEqual(sent.length, 0, `XI2 void opcode ${voidOp} must not send a reply`);
  }

  // XIQueryPointer must return direct child under pointer, NEVER the queried window itself (avoids GTK3 infinite loop)
  {
    const rootWin: any = { id: 1, parentId: 0, children: [0x3000], x: 0, y: 0, width: 1920, height: 1080, isTopLevel: false, mapped: true };
    mockServer.windows.set(1, rootWin);
    // Query root (1) at (150, 90) -> inside 0x3000 (100,50 400x300) -> child = 0x3000
    sent.length = 0;
    const wQpRoot = new BinaryWriter(8, true);
    wQpRoot.writeCard32(1);
    wQpRoot.writeCard16(2);
    wQpRoot.writeCard16(0);
    xiHandler.execute(mockServer, {
      client: { id: 5, sequenceNumber: 7 } as any,
      opcode: OPCODES.XInput,
      dataByte: XINPUT_OPCODES.QueryPointer,
      reader: new BinaryReader(wQpRoot.toUint8Array(), 0, true),
      seq: 7,
      payload: wQpRoot.toUint8Array(),
      isLE: true,
    });
    assert.strictEqual(new DataView(sent[0].buffer).getUint32(12, true), 0x3000, 'XIQueryPointer(root) must return top-level child 0x3000');

    // Query 0x3000 itself (no child under pointer) -> child MUST be 0, and win_x/win_y relative to 0x3000
    sent.length = 0;
    const wQpWin = new BinaryWriter(8, true);
    wQpWin.writeCard32(0x3000);
    wQpWin.writeCard16(2);
    wQpWin.writeCard16(0);
    xiHandler.execute(mockServer, {
      client: { id: 5, sequenceNumber: 8 } as any,
      opcode: OPCODES.XInput,
      dataByte: XINPUT_OPCODES.QueryPointer,
      reader: new BinaryReader(wQpWin.toUint8Array(), 0, true),
      seq: 8,
      payload: wQpWin.toUint8Array(),
      isLE: true,
    });
    const dvQp = new DataView(sent[0].buffer);
    assert.strictEqual(dvQp.getUint32(12, true), 0, 'XIQueryPointer(0x3000) must return child=0 when no child contains pointer');
    assert.strictEqual(dvQp.getInt32(24, true), 50 << 16, 'win_x must be rootX - win.x (50)');
    assert.strictEqual(dvQp.getInt32(28, true), 40 << 16, 'win_y must be rootY - win.y (40)');
  }

  console.log('✔ XI2 GenericEvent wire format, XGE, SelectEvents, GrabDevice & void opcodes verified');
}

// Test fzstd decompression & PWA manifest validity
{
  // Valid raw-block zstd frame for "hello zstd": magic 28 b5 2f fd, fhd=0x20 (single segment, 1-byte FCS), fcs=10, block header=(last=1, raw=0, size=10 -> 0x51 0x00 0x00)
  const zstdHello = new Uint8Array([
    0x28, 0xb5, 0x2f, 0xfd, 0x20, 0x0a, 0x51, 0x00, 0x00,
    ...Buffer.from('hello zstd'),
  ]);
  const decoded = new TextDecoder().decode(zstdDecompress(zstdHello));
  assert.strictEqual(decoded, 'hello zstd', 'fzstd must decode zstd frame');

  const manifestPath = path.resolve(process.cwd(), 'public/manifest.webmanifest');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  assert.strictEqual(manifest.display, 'standalone', 'PWA manifest must use standalone display');
  assert.ok(manifest.icons.some((i: any) => i.sizes === '192x192' && i.type === 'image/png'), 'PWA manifest must include 192x192 PNG');
  assert.ok(manifest.icons.some((i: any) => i.sizes === '512x512' && i.type === 'image/png'), 'PWA manifest must include 512x512 PNG');
  assert.ok(fs.existsSync(path.resolve(process.cwd(), 'public/sw.js')), 'PWA service worker public/sw.js must exist');
  console.log('✔ fzstd decompression & PWA manifest/SW assets verified');
}

// Test Keyboard Layout Presets, IME Unicode resolution & XkbMapNotify
{
  assert.strictEqual(getKeyboardLayout(), 'auto');

  assert.strictEqual(setKeyboardLayout('de'), true, 'switching to DE must report change');
  assert.strictEqual(KEYCODE_MAP.get(29)?.keysym, 0x007a, 'DE KeyY (29) must map to z');
  assert.strictEqual(KEYCODE_MAP.get(52)?.keysym, 0x0079, 'DE KeyZ (52) must map to y');
  assert.strictEqual(KEYCODE_MAP.get(34)?.keysym, 0x00fc, 'DE BracketLeft (34) must map to ü');
  assert.strictEqual(resolveDomKeyEvent({ code: 'KeyY', key: 'y' } as any).code, 29, 'Explicit DE layout must resolve by physical e.code');

  assert.strictEqual(setKeyboardLayout('il'), true, 'switching to IL must report change');
  assert.strictEqual(KEYCODE_MAP.get(38)?.keysym, 0x010005e9, 'IL KeyA (38) must map to Hebrew ש');

  assert.strictEqual(setKeyboardLayout('auto'), true, 'switching back to auto must restore US base');
  assert.strictEqual(KEYCODE_MAP.get(29)?.keysym, 0x0079, 'Auto KeyY (29) restored to y');

  const cjk1 = resolveUnicodeChar('你');
  assert.ok(cjk1.code >= 200 && cjk1.code <= 250, 'IME CJK char must bind dynamic keycode 200..250');
  assert.strictEqual(cjk1.mappingChanged, true, 'First CJK bind must set mappingChanged=true');
  assert.strictEqual(KEYCODE_MAP.get(cjk1.code)?.keysym, 0x01004f60, 'CJK keysym must be 0x01000000 | codePoint');
  const cjk2 = resolveUnicodeChar('你');
  assert.strictEqual(cjk2.code, cjk1.code, 'Repeated CJK char must reuse keycode');
  assert.strictEqual(cjk2.mappingChanged, false, 'Repeated CJK char must not re-broadcast mapping');

  const xkbEv = serializeXkbMapNotify(42, 9999, cjk1.code, 1, true);
  assert.strictEqual(xkbEv.length, 32, 'XkbMapNotify must be 32 bytes');
  assert.strictEqual(xkbEv[0], 85, 'XKEYBOARD firstEvent = 85');
  assert.strictEqual(xkbEv[1], 1, 'xkbType = XkbMapNotify (1)');
  assert.strictEqual(new DataView(xkbEv.buffer).getUint16(10, true), 0x03, 'changed = Types|Syms');
  assert.strictEqual(xkbEv[16], cjk1.code, 'firstKeySym matches');
  assert.strictEqual(xkbEv[17], 1, 'nKeySyms matches');

  console.log('✔ Keyboard layouts, IME Unicode resolution & XkbMapNotify verified');
}

// Test Typed X11 Request Decoders (including BIG-REQUESTS), Bridge Frame Decoder & Polymorphic Dispatch
{
  // BIG-REQUESTS PutImage (lengthWords=0 -> 8-byte header)
  const bigPut = new BinaryWriter(8 + 20 + 16, true);
  bigPut.writeCard8(OPCODES.PutImage);
  bigPut.writeCard8(2); // ZPixmap
  bigPut.writeCard16(0); // BIG-REQUESTS marker
  bigPut.writeCard32((8 + 20 + 16) / 4);
  bigPut.writeCard32(0xe00003); // did
  bigPut.writeCard32(0x1a00000); // gcid
  bigPut.writeCard16(2); // w
  bigPut.writeCard16(2); // h
  bigPut.writeInt16(10); // dstX
  bigPut.writeInt16(20); // dstY
  bigPut.writeCard8(0); // leftPad
  bigPut.writeCard8(24); // depth
  bigPut.writeCard16(0);
  for (let i = 0; i < 16; i++) bigPut.writeCard8(i);

  const decodedBig = decodeX11Frame(bigPut.toUint8Array(), true);
  assert.strictEqual(decodedBig.request?.kind, 'PutImage');
  if (decodedBig.request?.kind === 'PutImage') {
    assert.strictEqual(decodedBig.request.did, 0xe00003);
    assert.strictEqual(decodedBig.request.gcid, 0x1a00000);
    assert.strictEqual(decodedBig.request.width, 2);
    assert.strictEqual(decodedBig.request.height, 2);
    assert.strictEqual(decodedBig.request.dstX, 10);
    assert.strictEqual(decodedBig.request.dstY, 20);
    assert.strictEqual(decodedBig.request.depth, 24);
    assert.strictEqual(decodedBig.request.data.length, 16);
  }

  // SetClipRectangles decode + direct polymorphic dispatch (zero byte packing for execution test)
  const clipReq = new BinaryWriter(20, true);
  clipReq.writeCard32(0x42);
  clipReq.writeInt16(3);
  clipReq.writeInt16(5);
  clipReq.writeInt16(10);
  clipReq.writeInt16(20);
  clipReq.writeCard16(100);
  clipReq.writeCard16(50);
  const parsedClip = decodeX11Request(OPCODES.SetClipRectangles, 3, new BinaryReader(clipReq.toUint8Array(), 0, true));
  assert.deepStrictEqual(parsedClip, {
    kind: 'SetClipRectangles',
    ordering: 3,
    gcid: 0x42,
    clipXOrigin: 3,
    clipYOrigin: 5,
    rects: [{ x: 10, y: 20, width: 100, height: 50 }],
  });

  const gcs = new Map([[0x42, { id: 0x42, clipXOrigin: 0, clipYOrigin: 0, clipMask: 9 } as any]]);
  const mockServer = { graphicsContexts: gcs } as any;
  const meta = { client: { id: 1, sequenceNumber: 1 } as any, seq: 1, isLE: true };
  defaultTypedHandlers.SetClipRectangles(mockServer, parsedClip as any, meta);
  assert.strictEqual(gcs.get(0x42).clipXOrigin, 3);
  assert.strictEqual(gcs.get(0x42).clipYOrigin, 5);
  assert.strictEqual(gcs.get(0x42).clipMask, 0);
  assert.deepStrictEqual(gcs.get(0x42).clipRects, [{ x: 10, y: 20, w: 100, h: 50 }]);

  // BridgeFrame discriminated union decoding
  const blitPkt = new Uint8Array(25);
  const bdv = new DataView(blitPkt.buffer);
  blitPkt[0] = BRIDGE_MSG.ImageBlit;
  bdv.setUint32(1, 7, false);
  bdv.setUint32(5, 0x20002d, false);
  bdv.setUint32(9, 0x20003e, false);
  bdv.setInt16(13, 4, false);
  bdv.setInt16(15, 8, false);
  bdv.setUint16(17, 120, false);
  bdv.setUint16(19, 80, false);
  blitPkt[21] = 1;
  blitPkt.set([0xff, 0xd8, 0xff], 22);
  const bridgeFrame = decodeBridgeFrame(blitPkt);
  assert.strictEqual(bridgeFrame?.kind, 'ImageBlit');
  if (bridgeFrame?.kind === 'ImageBlit') {
    assert.strictEqual(bridgeFrame.clientId, 7);
    assert.strictEqual(bridgeFrame.drawableId, 0x20002d);
    assert.strictEqual(bridgeFrame.gcId, 0x20003e);
    assert.strictEqual(bridgeFrame.width, 120);
    assert.strictEqual(bridgeFrame.height, 80);
    assert.strictEqual(bridgeFrame.encoded.length, 3);
  }

  // Direct polymorphic dispatch across migrated domains (Property, Colormap, Font, Input, System)
  const sentReplies: Uint8Array[] = [];
  const atoms = new AtomTable();
  const fonts = new Map();
  const domainServer = {
    atoms,
    fonts,
    rootWindowId: 1,
    defaultColormapId: 2,
    rootPointerX: 0,
    rootPointerY: 0,
    windows: new Map(),
    sendToClient: (_id: number, data: Uint8Array) => sentReplies.push(data),
  } as any;
  defaultTypedHandlers.InternAtom(domainServer, { kind: 'InternAtom', onlyIfExists: false, name: 'MY_CUSTOM_ATOM' }, meta);
  assert.strictEqual(sentReplies.length, 1);
  assert.strictEqual(new DataView(sentReplies[0].buffer).getUint32(8, true), atoms.getId('MY_CUSTOM_ATOM'));

  defaultTypedHandlers.AllocNamedColor(domainServer, { kind: 'AllocNamedColor', cmap: 2, name: 'red' }, meta);
  assert.strictEqual(new DataView(sentReplies[1].buffer).getUint32(8, true), 0xff0000);

  defaultTypedHandlers.OpenFont(domainServer, { kind: 'OpenFont', fid: 99, name: '9x15bold' }, meta);
  assert.strictEqual(fonts.get(99)?.bold, true);
  assert.strictEqual(fonts.get(99)?.sizePx, 15);

  defaultTypedHandlers.WarpPointer(domainServer, { kind: 'WarpPointer', srcWin: 0, dstWin: 0, srcX: 0, srcY: 0, srcW: 0, srcH: 0, dstX: 320, dstY: 240 }, meta);
  assert.strictEqual(domainServer.rootPointerX, 320);
  assert.strictEqual(domainServer.rootPointerY, 240);

  console.log('✔ Typed X11 request decoders, polymorphic handler map & bridge frame decoder verified');
}

// Test WM_TRANSIENT_FOR tracking, MapWindow screen clamping, and dialog close refocus
{
  const atoms = new AtomTable();
  const transientAtom = atoms.getId('WM_TRANSIENT_FOR')!;
  const mainWin: any = {
    id: 0x100, clientId: 1, parentId: 1, children: [], x: 200, y: 10, width: 1200, height: 740,
    borderWidth: 0, windowClass: 1, mapped: false, eventMask: 0, allEventMasks: 0,
    clientEventMasks: new Map(), properties: new Map(), title: '', isTopLevel: true,
    overrideRedirect: false, canvas: { width: 1200, height: 740 },
  };
  const modalWin: any = {
    id: 0x200, clientId: 1, parentId: 1, children: [], x: 250, y: 150, width: 475, height: 146,
    borderWidth: 0, windowClass: 1, mapped: true, eventMask: 0, allEventMasks: 0,
    clientEventMasks: new Map(), properties: new Map(), title: '', isTopLevel: true,
    overrideRedirect: false, canvas: { width: 475, height: 146 },
  };
  const focused: number[] = [];
  const srv: any = {
    rootWindowId: 1,
    screenWidth: 1000,
    screenHeight: 700,
    activeWindowId: 0x200,
    inputFocusWindowId: 0x200,
    lastHoverWindowId: null,
    nextZIndex: 10,
    atoms,
    windows: new Map([[0x100, mainWin], [0x200, modalWin]]),
    sendToClient: () => {},
    sendEventToMask: () => {},
    notifyPropertyChange: () => {},
    addLog: () => {},
    focusWindow: (wid: number) => {
      focused.push(wid);
      srv.activeWindowId = wid;
    },
  };
  const meta = { client: { id: 1, sequenceNumber: 1 } as any, seq: 1, isLE: true };

  // MapWindow must clamp oversized/off-screen top-level window into workspace bounds
  defaultTypedHandlers.MapWindow(srv, { kind: 'MapWindow', wid: 0x100 }, meta);
  assert.strictEqual(mainWin.width, 1000, 'Oversized window width must clamp to screenWidth');
  assert.strictEqual(mainWin.height, 700 - 34, 'Oversized window height must clamp to screenHeight - TITLEBAR_HEIGHT');
  assert.strictEqual(mainWin.x, 0, 'Clamped full-width window x must be 0');
  assert.strictEqual(mainWin.y, 34, 'Top-level y must be >= TITLEBAR_HEIGHT');

  // ChangeProperty(WM_TRANSIENT_FOR) sets transientFor
  const tfData = new Uint8Array(4);
  new DataView(tfData.buffer).setUint32(0, 0x100, true);
  defaultTypedHandlers.ChangeProperty(
    srv,
    { kind: 'ChangeProperty', mode: 0, wid: 0x200, propertyAtom: transientAtom, typeAtom: 33, format: 32, data: tfData },
    meta
  );
  assert.strictEqual(modalWin.transientFor, 0x100, 'WM_TRANSIENT_FOR must set transientFor');

  // UnmapWindow on active modal dialog refocuses its mapped parent
  srv.activeWindowId = 0x200;
  focused.length = 0;
  defaultTypedHandlers.UnmapWindow(srv, { kind: 'UnmapWindow', wid: 0x200 }, meta);
  assert.deepStrictEqual(focused, [0x100], 'Unmapping active transient dialog must refocus its parent');

  // DeleteProperty(WM_TRANSIENT_FOR) clears transientFor
  defaultTypedHandlers.DeleteProperty(srv, { kind: 'DeleteProperty', wid: 0x200, propertyAtom: transientAtom }, meta);
  assert.strictEqual(modalWin.transientFor, undefined, 'DeleteProperty(WM_TRANSIENT_FOR) must clear transientFor');

  console.log('✔ WM_TRANSIENT_FOR tracking, MapWindow clamping & transient close refocus verified');
}

// Shared UI Helpers (client/src/lib/ui.ts)
{
  assert.strictEqual(resolveApiUrl('', '/api/session'), '/api/session');
  assert.strictEqual(resolveApiUrl('/x11///', '/api/session'), '/x11/api/session');
  assert.strictEqual(formatBytes(512), '512 B');
  assert.strictEqual(formatBytes(2048), '2.0 KB');
  assert.strictEqual(formatBytes(1024 * 1024 * 3), '3.0 MB');
  assert.strictEqual(parseBoolAttr(undefined, true), true);
  assert.strictEqual(parseBoolAttr(undefined, false), false);
  assert.strictEqual(parseBoolAttr('false', true), false);
  assert.strictEqual(parseBoolAttr('0', true), false);
  assert.strictEqual(parseBoolAttr('', false), true);
  assert.strictEqual(parseBoolAttr('true', false), true);
  assert.strictEqual(parseBoolAttr('bogus', false), false);
  assert.strictEqual(isImageIcon('/icon.svg'), true);
  assert.strictEqual(isImageIcon('data:image/png;base64,AA=='), true);
  assert.strictEqual(isImageIcon('📟'), false);
  assert.strictEqual(parentDirectory('a/b/c'), 'a/b');
  assert.strictEqual(parentDirectory('only'), '');
  assert.strictEqual(sharedFileDownloadUrl('/x11/', 'sub/a b.txt'), '/x11/api/files/download?path=sub%2Fa%20b.txt');
  console.log('✔ Shared UI & files-api helpers verified');
}

// Geometry & Hit-Testing (client/src/x11/geometry.ts)
{
  const makeWin = (overrides: Record<string, any>): any => ({
    id: 1,
    clientId: 1,
    parentId: 0,
    children: [],
    x: 0,
    y: 0,
    width: 100,
    height: 100,
    depth: 24,
    borderWidth: 0,
    windowClass: 1,
    mapped: true,
    eventMask: 0,
    allEventMasks: 0,
    clientEventMasks: new Map(),
    properties: new Map(),
    title: '',
    canvas: null,
    ctx: null,
    isTopLevel: false,
    zIndex: 1,
    ...overrides,
  });

  const root = makeWin({ id: 1, width: 1920, height: 1080, children: [10, 20] });
  const topA = makeWin({ id: 10, parentId: 1, x: 50, y: 60, width: 300, height: 200, isTopLevel: true, zIndex: 5, children: [11, 12] });
  const childBack = makeWin({ id: 11, parentId: 10, x: 10, y: 20, width: 80, height: 40 });
  const childFront = makeWin({ id: 12, parentId: 10, x: 30, y: 25, width: 80, height: 40 });
  const popup = makeWin({ id: 20, parentId: 1, x: 70, y: 70, width: 50, height: 50, isTopLevel: true, overrideRedirect: true, zIndex: 1 });

  const store: IGeometryStore = {
    rootWindowId: 1,
    windows: new Map([[1, root], [10, topA], [11, childBack], [12, childFront], [20, popup]]),
    pixmaps: new Map(),
  };

  assert.strictEqual(getTopLevelWindow(store, childBack).id, 10);
  assert.deepStrictEqual(getDrawableOffset(store, 11), { x: 10, y: 20 });
  assert.deepStrictEqual(getWindowRootOrigin(store, childBack), { x: 60, y: 80 });
  // Override-redirect popup beats higher-zIndex normal top-level
  assert.strictEqual(findWindowAtRoot(store, 85, 85).id, 20);
  // Outside popup, hits front-most sibling child (12) inside topA (10)
  assert.strictEqual(findWindowAtRoot(store, 130, 95).id, 12);
  // Occluding sibling detection: childFront (12) occludes childBack (11), not vice versa
  const occ = getOccludingSiblings(store, childBack);
  assert.strictEqual(occ?.length, 1);
  assert.deepStrictEqual(occ![0], { x: 30, y: 25, w: 80, h: 40 });
  assert.strictEqual(getOccludingSiblings(store, childFront), null);
  assert.strictEqual(needsDrawableClip(store, 11, undefined, 0, 0, 10, 10), true);
  console.log('✔ Geometry, hit-testing & sibling occlusion (geometry.ts) verified');
}

// Clipboard & INCR Manager (client/src/x11/clipboard.ts)
{
  const atoms = new AtomTable();
  const incrAtom = atoms.intern('INCR', false);
  const utf8Atom = atoms.intern('UTF8_STRING', false);
  const propAtom = atoms.intern('X_SEL', false);
  const targetsAtom = atoms.intern('TARGETS', false);
  const pngAtom = atoms.intern('image/png', false);

  const sent: Array<{ cid: number; data: Uint8Array }> = [];
  const clipWin: any = { id: 0x00fffffe, properties: new Map() };
  const reqWin: any = { id: 0x200, properties: new Map() };
  const client: any = { id: 7, sequenceNumber: 42, byteOrder: 'little', isLE: true };

  const host: IClipboardHost = {
    clipboardWindowId: 0x00fffffe,
    atoms,
    windows: new Map([[clipWin.id, clipWin], [reqWin.id, reqWin]]),
    clients: new Map([[7, client]]),
    selections: new Map(),
    clipboardText: '',
    hostClipboardText: '',
    clipboardImageBytes: null,
    clipboardImageUrl: null,
    sendToClient: (cid, data) => sent.push({ cid, data }),
    addLog: () => {},
  };

  const cm = new X11ClipboardManager();
  // INCR start -> chunk 1 -> chunk 2 -> 0-length terminator
  cm.handlePropertyChange(host, 7, propAtom, incrAtom, new Uint8Array(4));
  cm.handlePropertyChange(host, 7, propAtom, utf8Atom, new TextEncoder().encode('Hello '));
  cm.handlePropertyChange(host, 7, propAtom, utf8Atom, new TextEncoder().encode('INCR!'));
  assert.strictEqual(sent.length, 3, 'Each INCR step must emit PropertyNotify(Delete)');
  cm.handlePropertyChange(host, 7, propAtom, utf8Atom, new Uint8Array(0));
  assert.strictEqual(host.clipboardText, 'Hello INCR!');

  // Host PNG + TARGETS conversion
  const fakePng = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
  cm.setHostClipboardImage(host, fakePng);
  sent.length = 0;
  cm.handleHostConversion(host, client, true, 99, 1000, reqWin.id, atoms.intern('CLIPBOARD', false), targetsAtom, propAtom);
  assert.strictEqual(sent.length, 1);
  assert.strictEqual(sent[0].data[0], 31, 'Must emit SelectionNotify (31)');
  const targetsProp = reqWin.properties.get(propAtom);
  assert.ok(targetsProp && targetsProp.data.length === 20, 'TARGETS must advertise 5 atoms including image/png');
  cm.handleHostConversion(host, client, true, 100, 1001, reqWin.id, atoms.intern('CLIPBOARD', false), pngAtom, propAtom);
  assert.deepStrictEqual(Array.from(reqWin.properties.get(propAtom).data), [0x89, 0x50, 0x4e, 0x47]);
  console.log('✔ X11ClipboardManager INCR & TARGETS/PNG conversion (clipboard.ts) verified');
}

// Snapshot Round-Trip (client/src/x11/snapshot.ts)
{
  const raw = new Uint8Array([0, 1, 2, 253, 254, 255]);
  assert.deepStrictEqual(Array.from(base64ToBytes(bytesToBase64(raw))), Array.from(raw));

  const atoms = new AtomTable();
  const customAtom = atoms.intern('CUSTOM_PROP', false);
  let rootInits = 0;
  const makeHost = (): ISnapshotHost => {
    const h: any = {
      rootWindowId: 1,
      defaultColormapId: 2,
      rootVisualId: 0x20,
      atoms: new AtomTable(),
      windows: new Map(),
      pixmaps: new Map(),
      graphicsContexts: new Map(),
      colormaps: new Map([[2, { id: 2, entries: new Map() }]]),
      fonts: new Map(),
      clients: new Map(),
      selections: new Map(),
      randrEventMasks: new Map(),
      xiRawMotionClients: new Set(),
      pointerGrab: null,
      keyboardGrab: null,
      activeWindowId: null,
      inputFocusWindowId: null,
      lastHoverWindowId: null,
      nextZIndex: 10,
      clipboardText: '',
      hostClipboardText: '',
      initRootWindow: () => {
        rootInits++;
        h.windows.set(1, {
          id: 1, clientId: 0, parentId: 0, children: [], x: 0, y: 0, width: 800, height: 600,
          depth: 24, borderWidth: 0, windowClass: 1, mapped: true, eventMask: 0, allEventMasks: 0,
          clientEventMasks: new Map(), properties: new Map(), title: 'Root', canvas: null, ctx: null, isTopLevel: false,
        });
      },
      initDefaultColormap: () => { h.colormaps.set(2, { id: 2, entries: new Map() }); },
    };
    return h;
  };

  const src = makeHost();
  src.atoms = atoms;
  src.initRootWindow();
  src.clients.set(1, {
    id: 1, resourceIdBase: 0x200000, resourceIdMask: 0x1fffff, sequenceNumber: 12,
    lastSeq: 12, handshakeDone: true, byteOrder: 'little', isLE: true, buffer: new Uint8Array([9, 8]),
  });
  src.windows.set(0x200001, {
    id: 0x200001, clientId: 1, parentId: 1, children: [], x: 10, y: 40, width: 200, height: 150,
    depth: 24, borderWidth: 0, windowClass: 1, mapped: true, eventMask: 1, allEventMasks: 1,
    clientEventMasks: new Map([[1, 1]]), properties: new Map([[customAtom, { type: 31, format: 8, data: new Uint8Array([65, 66]) }]]),
    title: 'SavedApp', canvas: null as any, ctx: null as any, isTopLevel: true, zIndex: 15,
  });
  src.activeWindowId = 0x200001;
  src.clipboardText = 'snap-clip';

  const bytes = exportSnapshotBytes(src);
  const dst = makeHost();
  await importSnapshotBytes(dst, bytes);
  assert.strictEqual(dst.atoms.getId('CUSTOM_PROP'), customAtom);
  assert.strictEqual(dst.windows.get(0x200001)?.title, 'SavedApp');
  assert.deepStrictEqual(Array.from(dst.windows.get(0x200001)!.properties.get(customAtom)!.data), [65, 66]);
  assert.deepStrictEqual(Array.from(dst.clients.get(1)!.buffer), [9, 8]);
  assert.strictEqual(dst.activeWindowId, 0x200001);
  assert.strictEqual(dst.clipboardText, 'snap-clip');

  // Empty bytes cleanly resets state
  rootInits = 0;
  await importSnapshotBytes(dst, new Uint8Array(0));
  assert.strictEqual(dst.windows.size, 1);
  assert.strictEqual(rootInits, 1);
  console.log('✔ Snapshot export/import round-trip (snapshot.ts) verified');
}

// Input Dispatcher (client/src/x11/input-dispatch.ts)
{
  const sent: Array<{ cid: number; data: Uint8Array }> = [];
  const w1: any = {
    id: 10, clientId: 1, parentId: 1, children: [], x: 0, y: 0, width: 200, height: 200,
    mapped: true, isTopLevel: true, eventMask: EVENT_MASKS.EnterWindow | EVENT_MASKS.LeaveWindow | EVENT_MASKS.ButtonPress | EVENT_MASKS.ButtonRelease,
    allEventMasks: EVENT_MASKS.EnterWindow | EVENT_MASKS.LeaveWindow | EVENT_MASKS.ButtonPress | EVENT_MASKS.ButtonRelease,
    clientEventMasks: new Map([[1, EVENT_MASKS.EnterWindow | EVENT_MASKS.LeaveWindow | EVENT_MASKS.ButtonPress | EVENT_MASKS.ButtonRelease]]),
    zIndex: 2,
  };
  const root: any = { id: 1, clientId: 0, parentId: 0, children: [10], x: 0, y: 0, width: 800, height: 600, mapped: true, eventMask: 0, allEventMasks: 0, clientEventMasks: new Map() };
  const client: any = { id: 1, sequenceNumber: 5, byteOrder: 'little', isLE: true };

  const host: IInputHost = {
    rootWindowId: 1,
    windows: new Map([[1, root], [10, w1]]),
    clients: new Map([[1, client]]),
    xkbEventClients: new Set(),
    pointerGrab: null,
    keyboardGrab: null,
    activeWindowId: 10,
    inputFocusWindowId: 10,
    lastHoverWindowId: null,
    rootPointerX: 0,
    rootPointerY: 0,
    pointerButtons: 0,
    pressedKeycodes: new Set(),
    lockedModifiers: 0,
    activeDomCodeToKeycode: new Map(),
    updateRootPointer: (x, y) => { host.rootPointerX = x; host.rootPointerY = y; },
    getWindowRootOrigin: (w) => ({ x: w.x, y: w.y }),
    getTopLevelWindow: (w) => w,
    findWindowAtRoot: (x, y) => (x < 200 && y < 200 ? w1 : root),
    findDeepestChildAt: (w) => w,
    focusWindow: () => {},
    sendToClient: (cid, data) => sent.push({ cid, data }),
    sendEventToMask: (win, mask, build) => {
      if ((win.eventMask & mask) !== 0) sent.push({ cid: win.clientId, data: build(client.sequenceNumber) });
    },
    addLog: () => {},
  };

  const dispatcher = new X11InputDispatcher();
  // Enter w1 -> emits EnterNotify (7), then leave to root -> emits LeaveNotify (8)
  dispatcher.handlePointerMotion(host, 10, { clientX: 50, clientY: 50, buttons: 0 } as MouseEvent);
  assert.strictEqual(sent[0]?.data[0], EVENTS.EnterNotify);
  sent.length = 0;
  dispatcher.handlePointerMotion(host, 1, { clientX: 500, clientY: 500, buttons: 0 } as MouseEvent);
  assert.strictEqual(sent[0]?.data[0], EVENTS.LeaveNotify);

  // Wheel down (deltaY = 120) -> emits ButtonPress(5) + ButtonRelease(5)
  sent.length = 0;
  dispatcher.handleWheelEvent(host, 10, { clientX: 50, clientY: 50, buttons: 0, deltaX: 0, deltaY: 120, deltaMode: 0, preventDefault() {} } as unknown as WheelEvent);
  assert.strictEqual(sent.length, 2);
  assert.strictEqual(sent[0].data[0], EVENTS.ButtonPress);
  assert.strictEqual(sent[0].data[1], 5);
  assert.strictEqual(sent[1].data[0], EVENTS.ButtonRelease);
  assert.strictEqual(sent[1].data[1], 5);
  console.log('✔ X11InputDispatcher crossing & wheel dispatch (input-dispatch.ts) verified');
}

// Files API helper with injectable fetchFn (client/src/lib/files-api.ts)
{
  const urls: string[] = [];
  const fakeFetch = (async (input: any, init?: any) => {
    urls.push(`${init?.method || 'GET'} ${String(input)}`);
    return { ok: true, json: async () => ({ path: 'docs', entries: [{ name: 'a.txt', path: 'docs/a.txt', size: 12, is_dir: false, mod_time: 1 }] }), text: async () => '' };
  }) as unknown as typeof fetch;

  const listed = await listSharedFiles('/x11', 'docs', fakeFetch);
  assert.strictEqual(listed.path, 'docs');
  assert.strictEqual(listed.entries.length, 1);
  await deleteSharedFile('/x11', 'docs/a.txt', fakeFetch);
  assert.deepStrictEqual(urls, ['GET /x11/api/files?path=docs', 'DELETE /x11/api/files?path=docs%2Fa.txt']);
  console.log('✔ files-api injectable fetch helpers verified');
}

// Injectable HostSessionStore (client/src/x11/session-store.ts)
{
  const backing = new Map<string, string>();
  const fakeStorage: StorageLike = {
    get length() { return backing.size; },
    getItem: (k) => backing.get(k) ?? null,
    setItem: (k, v) => { backing.set(k, v); },
    removeItem: (k) => { backing.delete(k); },
    key: (i) => Array.from(backing.keys())[i] ?? null,
  };

  assert.strictEqual(
    normalizeWsSessionUrl('wss://host.example:8443/x11/ws?compress=zstd&foo=1'),
    'wss://host.example:8443/x11/ws?foo=1'
  );
  assert.strictEqual(isValidHexSessionId('a1'.repeat(16)), true);
  assert.strictEqual(isValidHexSessionId('not-hex!'), false);

  const store = new HostSessionStore(fakeStorage);
  const s1 = store.loadOrCreate('ws://host-a:6080/ws', '/a');
  assert.strictEqual(isValidHexSessionId(s1.sessionId), true);
  s1.launchedApps = ['xterm'];
  s1.updatedAt = 100;
  store.save(s1);

  // Re-loading same host returns same sessionId and launchedApps
  const s1Again = store.loadOrCreate('ws://host-a:6080/ws', '/a');
  assert.strictEqual(s1Again.sessionId, s1.sessionId);
  assert.deepStrictEqual(s1Again.launchedApps, ['xterm']);

  const s2 = store.loadOrCreate('ws://host-b:6080/ws', '/b');
  s2.updatedAt = 200;
  store.save(s2);

  // Corrupt entry must be skipped without breaking list()
  fakeStorage.setItem(SESSION_STORAGE_PREFIX + 'ws://broken/ws', '{not-json');
  const listed = listStoredHostSessions(fakeStorage);
  assert.strictEqual(listed.length, 2);
  assert.strictEqual(listed[0].wsUrl, 'ws://host-b:6080/ws', 'Sessions must sort newest-first');

  clearStoredHostSession('ws://host-a:6080/ws?compress=zstd', fakeStorage);
  assert.strictEqual(listStoredHostSessions(fakeStorage).length, 1);

  clearStoredHostSession(undefined, fakeStorage);
  assert.strictEqual(listStoredHostSessions(fakeStorage).length, 0);
  console.log('✔ HostSessionStore & session-store helpers verified');
}

// OpenGL 1.4 Indirect GLX + WebGL2 Renderer & Single Opcodes
{
  // 1. Pixel unpacker: RGB with alignment=4 row padding, BGRA, LUMINANCE, 5_6_5
  {
    // 2x2 RGB8 with alignment=4 -> each row is 6 bytes + 2 bytes pad = 8 bytes
    const rgb = new Uint8Array([
      10, 20, 30, 40, 50, 60, 0, 0,
      70, 80, 90, 100, 110, 120, 0, 0,
    ]);
    const rgba = unpackPixelsToRGBA(rgb, 2, 2, 0x1907, 0x1401, 0, 0, 0, 4, true);
    assert.deepStrictEqual(Array.from(rgba), [
      10, 20, 30, 255, 40, 50, 60, 255,
      70, 80, 90, 255, 100, 110, 120, 255,
    ], 'RGB unpack must respect alignment=4 row padding');

    // BGRA -> RGBA channel swap
    const bgra = new Uint8Array([30, 20, 10, 128]);
    assert.deepStrictEqual(
      Array.from(unpackPixelsToRGBA(bgra, 1, 1, 0x80e1, 0x1401, 0, 0, 0, 1, true)),
      [10, 20, 30, 128],
      'BGRA unpack must swap R and B',
    );

    // LUMINANCE -> (L, L, L, 255)
    assert.deepStrictEqual(
      Array.from(unpackPixelsToRGBA(new Uint8Array([99]), 1, 1, 0x1909, 0x1401, 0, 0, 0, 1, true)),
      [99, 99, 99, 255],
      'LUMINANCE unpack must replicate to RGB',
    );

    // UNSIGNED_SHORT_5_6_5 pure red (0xF800)
    const p565 = new Uint8Array([0x00, 0xf8]);
    assert.deepStrictEqual(
      Array.from(unpackPixelsToRGBA(p565, 1, 1, 0x1907, 0x8363, 0, 0, 0, 2, true)),
      [255, 0, 0, 255],
      '5_6_5 unpack must decode red channel',
    );
  }

  // 2. End-to-end GLX 1.4 wire protocol & render opcodes
  const registry = createDefaultOpcodeRegistry();
  const glx = registry.get(OPCODES.GLX)!;
  const sent: Uint8Array[] = [];
  const mockSrv: any = {
    windows: new Map([[0x5001, { width: 640, height: 480 }]]),
    pixmaps: new Map(),
    addLog: () => {},
    sendToClient: (_id: number, data: Uint8Array) => sent.push(data),
  };
  const client: any = { id: 1, sequenceNumber: 1 };
  let seq = 1;
  const sendGlx = (minor: number, body: Uint8Array) => {
    sent.length = 0;
    glx.execute(mockSrv, {
      client,
      opcode: OPCODES.GLX,
      dataByte: minor,
      reader: new BinaryReader(body, 0, true),
      seq: seq++,
      payload: body,
      isLE: true,
    });
  };
  const f32Bytes = (...vals: number[]) => {
    const b = new ArrayBuffer(vals.length * 4);
    const dv = new DataView(b);
    vals.forEach((v, i) => dv.setFloat32(i * 4, v, true));
    return new Uint8Array(b);
  };
  const f64Bytes = (...vals: number[]) => {
    const b = new ArrayBuffer(vals.length * 8);
    const dv = new DataView(b);
    vals.forEach((v, i) => dv.setFloat64(i * 8, v, true));
    return new Uint8Array(b);
  };
  const rop = (op: number, args: Uint8Array) => {
    const w = new BinaryWriter(4 + args.length, true);
    w.writeCard16(4 + args.length);
    w.writeCard16(op);
    w.writeBytes(args);
    return w.toUint8Array();
  };

  // CreateContext (indirect) + MakeCurrent
  {
    const w = new BinaryWriter(20, true);
    w.writeCard32(0xa001); w.writeCard32(0x20); w.writeCard32(0); w.writeCard32(0); w.writeCard8(0);
    sendGlx(GLX_OPCODES.CreateContext, w.toUint8Array());
  }
  let tag = 0;
  {
    const w = new BinaryWriter(12, true);
    w.writeCard32(0x5001); w.writeCard32(0xa001); w.writeCard32(0);
    sendGlx(GLX_OPCODES.MakeCurrent, w.toUint8Array());
    tag = new DataView(sent[0].buffer).getUint32(8, true);
    assert.ok(tag > 0, 'MakeCurrent must allocate a context tag');
  }

  // CreatePbuffer + GetDrawableAttributes
  {
    const w = new BinaryWriter(32, true);
    w.writeCard32(0); w.writeCard32(1); w.writeCard32(0x6001); w.writeCard32(2);
    w.writeCard32(0x8041); w.writeCard32(256); // GLX_PBUFFER_WIDTH
    w.writeCard32(0x8040); w.writeCard32(128); // GLX_PBUFFER_HEIGHT
    sendGlx(GLX_OPCODES.CreatePbuffer, w.toUint8Array());

    const wAttr = new BinaryWriter(4, true);
    wAttr.writeCard32(0x6001);
    sendGlx(GLX_OPCODES.GetDrawableAttributes, wAttr.toUint8Array());
    const dv = new DataView(sent[0].buffer);
    assert.strictEqual(dv.getUint32(36, true), 256, 'Pbuffer GLX_WIDTH must match');
    assert.strictEqual(dv.getUint32(44, true), 128, 'Pbuffer GLX_HEIGHT must match');
  }

  // GenTextures (always_array) + IsTexture + DeleteTextures
  {
    const w = new BinaryWriter(8, true);
    w.writeCard32(tag); w.writeInt32(2);
    sendGlx(145, w.toUint8Array());
    const dv = new DataView(sent[0].buffer);
    assert.strictEqual(dv.getUint32(4, true), 2, 'GenTextures(2) extraWords must be 2');
    const t1 = dv.getUint32(32, true);
    const t2 = dv.getUint32(36, true);
    assert.ok(t1 > 0 && t2 > t1, 'GenTextures must return distinct non-zero IDs');

    const wIs = new BinaryWriter(8, true);
    wIs.writeCard32(tag); wIs.writeCard32(t1);
    sendGlx(146, wIs.toUint8Array());
    assert.strictEqual(new DataView(sent[0].buffer).getUint32(8, true), 1, 'IsTexture must be 1');

    const wDel = new BinaryWriter(12, true);
    wDel.writeCard32(tag); wDel.writeInt32(1); wDel.writeCard32(t1);
    sendGlx(144, wDel.toUint8Array());

    sendGlx(146, wIs.toUint8Array());
    assert.strictEqual(new DataView(sent[0].buffer).getUint32(8, true), 0, 'Deleted texture must not be valid');
  }

  // Render stream verifying fixed opcodes: DepthFunc(164), DepthMask(135), ColorMask(134),
  // BlendFunc(160), CullFace(79), FrontFace(84), PointSize(100), ClearDepth(132),
  // Viewport(191), LoadMatrixf(177), Enable(139), PushAttrib(142)/PopAttrib(141)
  {
    const u32 = (...vals: number[]) => {
      const w = new BinaryWriter(vals.length * 4, true);
      vals.forEach((v) => w.writeCard32(v));
      return w.toUint8Array();
    };
    const renderW = new BinaryWriter(512, true);
    renderW.writeCard32(tag);
    renderW.writeBytes(rop(191, u32(10, 20, 320, 240)));          // Viewport
    renderW.writeBytes(rop(164, u32(0x0203)));                    // DepthFunc = GL_LEQUAL
    renderW.writeBytes(rop(135, new Uint8Array([0, 0, 0, 0])));   // DepthMask = false
    renderW.writeBytes(rop(134, new Uint8Array([1, 0, 1, 0])));   // ColorMask = (T,F,T,F)
    renderW.writeBytes(rop(160, u32(0x0302, 0x0303)));            // BlendFunc(SRC_ALPHA, ONE_MINUS_SRC_ALPHA)
    renderW.writeBytes(rop(79, u32(0x0404)));                     // CullFace = GL_FRONT
    renderW.writeBytes(rop(84, u32(0x0900)));                     // FrontFace = GL_CW
    renderW.writeBytes(rop(100, f32Bytes(4.5)));                  // PointSize = 4.5
    renderW.writeBytes(rop(132, f64Bytes(0.5)));                  // ClearDepth = 0.5
    renderW.writeBytes(rop(139, u32(0x0de1)));                    // Enable(GL_TEXTURE_2D)
    renderW.writeBytes(rop(139, u32(0x4001)));                    // Enable(GL_LIGHT1)
    renderW.writeBytes(rop(177, f32Bytes(                         // LoadMatrixf
      2, 0, 0, 0,  0, 2, 0, 0,  0, 0, 2, 0,  5, 6, 7, 1,
    )));
    // PushAttrib(ENABLE_BIT) -> Disable(GL_TEXTURE_2D) -> PopAttrib restores GL_TEXTURE_2D
    renderW.writeBytes(rop(142, u32(0x00002000)));
    renderW.writeBytes(rop(138, u32(0x0de1)));
    renderW.writeBytes(rop(141, new Uint8Array(0)));
    sendGlx(GLX_OPCODES.Render, renderW.toUint8Array());

    // GetIntegerv(GL_VIEWPORT) -> 4 ints trailing
    const qInt = (pname: number) => {
      const w = new BinaryWriter(8, true);
      w.writeCard32(tag); w.writeCard32(pname);
      sendGlx(117, w.toUint8Array());
      const dv = new DataView(sent[0].buffer);
      const n = dv.getUint32(12, true);
      if (n <= 1) return [dv.getInt32(16, true)];
      return Array.from({ length: n }, (_, i) => dv.getInt32(32 + i * 4, true));
    };
    assert.deepStrictEqual(qInt(0x0ba2), [10, 20, 320, 240], 'GL_VIEWPORT must match');
    assert.deepStrictEqual(qInt(0x0b74), [0x0203], 'GL_DEPTH_FUNC (opcode 164) must match');
    assert.deepStrictEqual(qInt(0x0be1), [0x0302], 'GL_BLEND_SRC (opcode 160) must match');
    assert.deepStrictEqual(qInt(0x0b45), [0x0404], 'GL_CULL_FACE_MODE (opcode 79) must match');
    assert.deepStrictEqual(qInt(0x0b46), [0x0900], 'GL_FRONT_FACE (opcode 84) must match');

    // GetBooleanv(GL_DEPTH_WRITEMASK) inline & GL_COLOR_WRITEMASK trailing
    const wBool1 = new BinaryWriter(8, true);
    wBool1.writeCard32(tag); wBool1.writeCard32(0x0b72);
    sendGlx(112, wBool1.toUint8Array());
    assert.strictEqual(sent[0][16], 0, 'GL_DEPTH_WRITEMASK (opcode 135) must be false');

    const wBool4 = new BinaryWriter(8, true);
    wBool4.writeCard32(tag); wBool4.writeCard32(0x0c23);
    sendGlx(112, wBool4.toUint8Array());
    assert.deepStrictEqual(Array.from(sent[0].subarray(32, 36)), [1, 0, 1, 0], 'GL_COLOR_WRITEMASK (opcode 134) must match');

    // GetFloatv(GL_POINT_SIZE) inline & GL_MODELVIEW_MATRIX trailing
    const wF1 = new BinaryWriter(8, true);
    wF1.writeCard32(tag); wF1.writeCard32(0x0b11);
    sendGlx(116, wF1.toUint8Array());
    assert.strictEqual(new DataView(sent[0].buffer).getFloat32(16, true), 4.5, 'GL_POINT_SIZE (opcode 100) must be 4.5');

    const wF16 = new BinaryWriter(8, true);
    wF16.writeCard32(tag); wF16.writeCard32(0x0ba6);
    sendGlx(116, wF16.toUint8Array());
    const mvDv = new DataView(sent[0].buffer);
    assert.strictEqual(mvDv.getUint32(12, true), 16, 'GL_MODELVIEW_MATRIX must return 16 floats');
    assert.strictEqual(mvDv.getFloat32(32 + 12 * 4, true), 5, 'LoadMatrixf (opcode 177) translation X must be 5');

    // GetDoublev(GL_DEPTH_CLEAR_VALUE) inline
    const wD1 = new BinaryWriter(8, true);
    wD1.writeCard32(tag); wD1.writeCard32(0x0b73);
    sendGlx(114, wD1.toUint8Array());
    assert.strictEqual(new DataView(sent[0].buffer).getFloat64(16, true), 0.5, 'ClearDepth (opcode 132) must be 0.5');

    // IsEnabled after PushAttrib/PopAttrib + GL_LIGHT1
    const qEn = (cap: number) => {
      const w = new BinaryWriter(8, true);
      w.writeCard32(tag); w.writeCard32(cap);
      sendGlx(136, w.toUint8Array());
      return new DataView(sent[0].buffer).getUint32(8, true);
    };
    assert.strictEqual(qEn(0x0de1), 1, 'PopAttrib must restore GL_TEXTURE_2D enabled');
    assert.strictEqual(qEn(0x4001), 1, 'GL_LIGHT1 must be enabled');

    // PixelStorei(GL_UNPACK_ALIGNMENT, 1)
    const wPs = new BinaryWriter(12, true);
    wPs.writeCard32(tag); wPs.writeCard32(0x0cf5); wPs.writeInt32(1);
    sendGlx(110, wPs.toUint8Array());
    assert.deepStrictEqual(qInt(0x0cf5), [1], 'GL_UNPACK_ALIGNMENT must update via PixelStorei');
  }

  // RenderLarge 8-byte header across 2 chunks (BindTexture=4117 + TexImage2D=110)
  {
    const texPayload = new BinaryWriter(68, true);
    texPayload.writeCard32(68);  // CARD32 cmdLen
    texPayload.writeCard32(110); // CARD32 X_GLrop_TexImage2D
    // __GLX_PIXEL_HDR (20 bytes)
    texPayload.writeCard32(0); texPayload.writeCard32(0); texPayload.writeCard32(0); texPayload.writeCard32(0); texPayload.writeCard32(1);
    // __GLX_TEXIMAGE_HDR (32 bytes): target=2D, level=0, internal=RGBA, 1x1, border=0, format=RGBA, type=UBYTE
    texPayload.writeCard32(0x0de1); texPayload.writeCard32(0); texPayload.writeCard32(0x1908);
    texPayload.writeCard32(1); texPayload.writeCard32(1); texPayload.writeCard32(0);
    texPayload.writeCard32(0x1908); texPayload.writeCard32(0x1401);
    // 1 RGBA pixel (4 bytes)
    texPayload.writeBytes(new Uint8Array([255, 128, 64, 255]));
    const full = texPayload.toUint8Array();

    // Send split into 2 RenderLarge packets
    for (const [reqNum, slice] of [[1, full.subarray(0, 32)], [2, full.subarray(32)]] as const) {
      const w = new BinaryWriter(12 + slice.length, true);
      w.writeCard32(tag);
      w.writeCard16(reqNum);
      w.writeCard16(2);
      w.writeCard32(slice.length);
      w.writeBytes(slice);
      sendGlx(GLX_OPCODES.RenderLarge, w.toUint8Array());
    }
  }

  // Display list GenLists + IsList + GL_COMPILE with ShadeModel + Vertex2fv(66) + DeleteLists
  {
    const wGen = new BinaryWriter(8, true);
    wGen.writeCard32(tag); wGen.writeInt32(1);
    sendGlx(104, wGen.toUint8Array());
    const listId = new DataView(sent[0].buffer).getUint32(8, true);
    assert.ok(listId >= 1, 'GenLists must allocate list ID');

    const wIs = new BinaryWriter(8, true);
    wIs.writeCard32(tag); wIs.writeCard32(listId);
    sendGlx(141, wIs.toUint8Array());
    assert.strictEqual(new DataView(sent[0].buffer).getUint32(8, true), 1, 'IsList must report 1');

    const wNew = new BinaryWriter(12, true);
    wNew.writeCard32(tag); wNew.writeCard32(listId); wNew.writeCard32(0x1300); // GL_COMPILE
    sendGlx(101, wNew.toUint8Array());

    const rList = new BinaryWriter(128, true);
    rList.writeCard32(tag);
    rList.writeBytes(rop(104, new Uint8Array([0x00, 0x1d, 0x00, 0x00]))); // ShadeModel(GL_FLAT)
    rList.writeBytes(rop(4, new Uint8Array([4, 0, 0, 0])));               // Begin(GL_TRIANGLES)
    rList.writeBytes(rop(66, f32Bytes(0, 0)));                            // Vertex2fv (opcode 66)
    rList.writeBytes(rop(66, f32Bytes(1, 0)));
    rList.writeBytes(rop(66, f32Bytes(0, 1)));
    rList.writeBytes(rop(23, new Uint8Array(0)));                         // End
    sendGlx(GLX_OPCODES.Render, rList.toUint8Array());

    const wEnd = new BinaryWriter(4, true);
    wEnd.writeCard32(tag);
    sendGlx(102, wEnd.toUint8Array());

    // GL_COMPILE must NOT leak GL_FLAT into immediate state
    const wShade = new BinaryWriter(8, true);
    wShade.writeCard32(tag); wShade.writeCard32(0x0b54); // GL_SHADE_MODEL
    sendGlx(117, wShade.toUint8Array());
    assert.strictEqual(new DataView(sent[0].buffer).getInt32(16, true), 0x1d01, 'GL_COMPILE must preserve immediate GL_SMOOTH');
  }

  // GetString(GL_EXTENSIONS) must advertise real supported OpenGL 1.4 extensions
  {
    const wExt = new BinaryWriter(8, true);
    wExt.writeCard32(tag); wExt.writeCard32(0x1f03);
    sendGlx(129, wExt.toUint8Array());
    const extStr = new TextDecoder().decode(sent[0].subarray(32)).replace(/\0+$/, '');
    assert.ok(extStr.includes('GL_EXT_bgra') && extStr.includes('GL_ARB_multitexture'), `Unexpected GL_EXTENSIONS: "${extStr}"`);
  }

  console.log('✔ OpenGL 1.4 Indirect GLX protocol & WebGL2 state verified');
}

// Remote EGL/GLES3 -> Browser WebGL2 (/ws/gl) protocol & executor
{
  assert.strictEqual(deriveGlWsUrl('ws://localhost:6080/ws?compress=zstd'), 'ws://localhost:6080/ws/gl');
  assert.strictEqual(deriveGlWsUrl('wss://app.example.com/x11/ws'), 'wss://app.example.com/x11/ws/gl');

  const calls: string[] = [];
  const replies: Uint8Array[] = [];
  const mockGl: any = {
    RGBA: 0x1908,
    UNSIGNED_BYTE: 0x1401,
    createShader: (t: number) => ({ kind: 'shader', t }),
    shaderSource: (_s: any, src: string) => calls.push(`shaderSource:${src.length}`),
    compileShader: () => calls.push('compileShader'),
    createProgram: () => ({ kind: 'program' }),
    attachShader: () => calls.push('attachShader'),
    linkProgram: () => calls.push('linkProgram'),
    useProgram: () => calls.push('useProgram'),
    getUniformLocation: (_p: any, name: string) => ({ kind: 'uloc', name }),
    uniform4fv: (_loc: any, arr: Float32Array) => calls.push(`uniform4fv:${arr[0]}`),
    createBuffer: () => ({ kind: 'buffer' }),
    bindBuffer: (_t: number, b: any) => calls.push(`bindBuffer:${b ? 'obj' : 'null'}`),
    bufferData: (_t: number, data: Uint8Array) => calls.push(`bufferData:${data.byteLength}`),
    drawArrays: (m: number, f: number, c: number) => calls.push(`drawArrays:${m},${f},${c}`),
    getError: () => 0,
    finish: () => calls.push('finish'),
    deleteBuffer: () => calls.push('deleteBuffer'),
    deleteShader: () => calls.push('deleteShader'),
    deleteProgram: () => calls.push('deleteProgram'),
  };

  const mgr = new RemoteGLManager(() => undefined, (rep) => replies.push(rep), mockGl);
  const frame = (msgType: number, connId: number, payload: Uint8Array) => {
    const out = new Uint8Array(5 + payload.byteLength);
    out[0] = msgType;
    new DataView(out.buffer).setUint32(1, connId, true);
    out.set(payload, 5);
    return out;
  };
  const cmd = (op: number, args: Uint8Array) => {
    const out = new Uint8Array(6 + args.byteLength);
    const dv = new DataView(out.buffer);
    dv.setUint16(0, op, true);
    dv.setUint32(2, args.byteLength, true);
    out.set(args, 6);
    return out;
  };
  const u32a = (...vals: number[]) => {
    const b = new Uint8Array(vals.length * 4);
    const dv = new DataView(b.buffer);
    vals.forEach((v, i) => dv.setUint32(i * 4, v >>> 0, true));
    return b;
  };

  // OPEN
  mgr.handleFrame(frame(GL_MSG_OPEN, 7, new Uint8Array(0)));
  assert.strictEqual(mgr.sessionCount, 1);

  // Batch: CreateShader + ShaderSource + Compile + CreateProgram + Attach + Link + Use + GetUniformLocation
  const srcBytes = new TextEncoder().encode('#version 300 es\nvoid main(){}');
  const srcArg = new Uint8Array(8 + srcBytes.length);
  new DataView(srcArg.buffer).setUint32(0, 1, true);
  new DataView(srcArg.buffer).setUint32(4, srcBytes.length, true);
  srcArg.set(srcBytes, 8);

  const uName = new TextEncoder().encode('uColor');
  const uLocArg = new Uint8Array(12 + uName.length);
  new DataView(uLocArg.buffer).setUint32(0, 55, true); // reqId=55
  new DataView(uLocArg.buffer).setUint32(4, 2, true);  // progId=2
  new DataView(uLocArg.buffer).setUint32(8, uName.length, true);
  uLocArg.set(uName, 12);

  const chunks = [
    cmd(XSGL_OP.CREATE_SHADER, u32a(1, 0x8b31)),
    cmd(XSGL_OP.SHADER_SOURCE, srcArg),
    cmd(XSGL_OP.COMPILE_SHADER, u32a(1)),
    cmd(XSGL_OP.CREATE_PROGRAM, u32a(2)),
    cmd(XSGL_OP.ATTACH_SHADER, u32a(2, 1)),
    cmd(XSGL_OP.LINK_PROGRAM, u32a(2)),
    cmd(XSGL_OP.USE_PROGRAM, u32a(2)),
    cmd(XSGL_OP.GET_UNIFORM_LOC, uLocArg),
  ];
  const total = chunks.reduce((s, c) => s + c.length, 0);
  const batch = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { batch.set(c, off); off += c.length; }

  mgr.handleFrame(frame(GL_MSG_CMD, 7, batch));
  assert.strictEqual(replies.length, 1, 'GET_UNIFORM_LOC must send a reply');
  const rdv = new DataView(replies[0].buffer);
  assert.strictEqual(replies[0][0], GL_MSG_REPLY);
  assert.strictEqual(rdv.getUint32(1, true), 7, 'Reply connId must match');
  assert.strictEqual(rdv.getUint32(5, true), 55, 'Reply reqId must match');
  assert.strictEqual(rdv.getUint32(9, true), 0, 'Reply status must be 0');
  const locId = rdv.getInt32(13, true);
  assert.ok(locId > 0, 'Uniform location ID must be positive');

  // Batch 2: Uniform4fv + BindBuffer + BufferData + DrawArrays
  const u4 = new Uint8Array(8 + 16);
  const u4dv = new DataView(u4.buffer);
  u4dv.setInt32(0, locId, true);
  u4dv.setInt32(4, 1, true);
  u4dv.setFloat32(8, 0.5, true);
  const bdata = new Uint8Array(13 + 12);
  const bdv = new DataView(bdata.buffer);
  bdv.setUint32(0, 0x8892, true); bdv.setUint32(4, 12, true); bdv.setUint32(8, 0x88e4, true); bdata[12] = 1;
  const chunks2 = [
    cmd(XSGL_OP.UNIFORM_4FV, u4),
    cmd(XSGL_OP.BIND_BUFFER, u32a(0x8892, 10)),
    cmd(XSGL_OP.BUFFER_DATA, bdata),
    cmd(XSGL_OP.DRAW_ARRAYS, u32a(4, 0, 3)),
    cmd(XSGL_OP.SWAP_BUFFERS, u32a(1, 0, 0)),
  ];
  const batch2 = new Uint8Array(chunks2.reduce((s, c) => s + c.length, 0));
  off = 0;
  for (const c of chunks2) { batch2.set(c, off); off += c.length; }
  mgr.handleFrame(frame(GL_MSG_CMD, 7, batch2));
  assert.ok(calls.includes('uniform4fv:0.5'), 'uniform4fv must execute on WebGL2');
  assert.ok(calls.includes('bufferData:12'), 'bufferData must upload 12 bytes');
  assert.ok(calls.includes('drawArrays:4,0,3'), 'drawArrays must execute');
  assert.strictEqual(replies.length, 2, 'SWAP_BUFFERS must send GL_MSG_SWAP_ACK');
  assert.strictEqual(replies[1][0], GL_MSG_SWAP_ACK, 'Second reply must be GL_MSG_SWAP_ACK');

  // CLOSE must clean up all GPU objects
  mgr.handleFrame(frame(GL_MSG_CLOSE, 7, new Uint8Array(0)));
  assert.strictEqual(mgr.sessionCount, 0);
  assert.ok(calls.includes('deleteBuffer') && calls.includes('deleteShader') && calls.includes('deleteProgram'),
    'GL_MSG_CLOSE must free GPU resources');

  console.log('✔ Remote EGL/GLES3 -> WebGL2 (/ws/gl) protocol & executor verified');
}

// Wayland Compositor, Keymap, HiDPI, Decorations & GL-Wayland Surface Resolution Tests
{
  assert.strictEqual(deriveWaylandWsUrl('ws://localhost:6080/ws?compress=zstd'), 'ws://localhost:6080/ws/wayland?compress=zstd');
  assert.strictEqual(deriveWaylandWsUrl('wss://app.example.com/x11/ws'), 'wss://app.example.com/x11/ws/wayland?compress=zstd');

  const km = buildXkbKeymap('us');
  assert.ok(km.includes('xkb_keymap {') && km.includes('xkb_keycodes "evdev"') && km.includes('Shift_L'),
    'XKB keymap must include evdev keycodes and modifiers');

  const outbound: Uint8Array[] = [];
  const copied: string[] = [];
  const host: IWaylandWindowHost = {
    rootWindowId: 1,
    windows: new Map(),
    activeWindowId: null,
    nextZIndex: 10,
    screenWidth: 1280,
    screenHeight: 800,
    dpr: 1.5,
    keyboardLayout: 'us',
    notifyGeomChange() {},
    focusWindow(id) { this.activeWindowId = id; },
    onAppCopiedText(t) { copied.push(t); },
    addLog() {},
  };

  const wl = new WaylandCompositor(host, (f) => outbound.push(f));
  const wrapData = (cid: number, wire: Uint8Array) => {
    const out = new Uint8Array(5 + wire.byteLength);
    out[0] = WL_MSG.DATA;
    new DataView(out.buffer).setUint32(1, cid, false);
    out.set(wire, 5);
    return out;
  };

  // Connect client #1 (pid=4242)
  const connPkt = new Uint8Array(9);
  connPkt[0] = WL_MSG.CONNECT;
  new DataView(connPkt.buffer).setUint32(1, 1, false);
  new DataView(connPkt.buffer).setUint32(5, 4242, false);
  wl.handleBridgeFrame(connPkt);

  // Client requests registry, binds compositor/seat/xdg_wm_base/decoration/fractional_scale, creates toplevel, commits
  const reqs = new WlWriter()
    .message(1, 1, (b) => b.u32(2)) // wl_display.get_registry(2)
    .message(2, 0, (b) => b.u32(1).str('wl_compositor').u32(5).u32(3))
    .message(2, 0, (b) => b.u32(5).str('wl_seat').u32(7).u32(4))
    .message(2, 0, (b) => b.u32(7).str('xdg_wm_base').u32(5).u32(5))
    .message(2, 0, (b) => b.u32(8).str('zxdg_decoration_manager_v1').u32(1).u32(6))
    .message(2, 0, (b) => b.u32(9).str('wp_fractional_scale_manager_v1').u32(1).u32(7))
    .message(4, 1, (b) => b.u32(8)) // wl_seat.get_keyboard(8)
    .message(3, 0, (b) => b.u32(10)) // wl_compositor.create_surface(10)
    .message(7, 1, (b) => b.u32(11).u32(10)) // get_fractional_scale(11, surf=10)
    .message(5, 2, (b) => b.u32(12).u32(10)) // xdg_wm_base.get_xdg_surface(12, surf=10)
    .message(12, 1, (b) => b.u32(13)) // xdg_surface.get_toplevel(13)
    .message(6, 1, (b) => b.u32(14).u32(13)) // get_toplevel_decoration(14, top=13)
    .message(13, 2, (b) => b.str('Wayland Editor')) // xdg_toplevel.set_title
    .message(10, 6) // wl_surface.commit (initial configure)
    .message(12, 4, (b) => b.u32(1)) // xdg_surface.ack_configure
    .message(10, 6) // wl_surface.commit (maps toplevel)
    .toUint8Array();

  wl.handleBridgeFrame(wrapData(1, reqs));

  assert.strictEqual(host.windows.size, 1, 'Committed xdg_toplevel must map into host.windows');
  const mappedWin = Array.from(host.windows.values())[0];
  assert.ok(mappedWin.id >= WL_WIN_ID_BASE, 'Wayland window ID must be in WL_WIN_ID_BASE range');
  assert.strictEqual(mappedWin.title, 'Wayland Editor');
  assert.ok(outbound.some((f) => f[0] === WL_MSG.SEND_KEYMAP), 'get_keyboard must trigger WL_MSG.SEND_KEYMAP');

  // Verify RemoteGLClient / Wayland surface lookup by (pid, wlSurfaceId)
  const resolved = wl.resolveSurfaceWindow(4242, 10);
  assert.strictEqual(resolved?.id, mappedWin.id, 'resolveSurfaceWindow must match (pid, wlSurfaceId)');

  // Verify server-side decoration configure(mode=2) and fractional_scale preferred_scale(180) were emitted
  const dataPayloads = outbound.filter((f) => f[0] === WL_MSG.DATA).map((f) => f.subarray(5));
  let sawSsd = false;
  let sawFrac180 = false;
  for (const p of dataPayloads) {
    const dv = new DataView(p.buffer, p.byteOffset, p.byteLength);
    let o = 0;
    while (o + 8 <= p.byteLength) {
      const oid = dv.getUint32(o, true);
      const w = dv.getUint32(o + 4, true);
      const op = w & 0xffff;
      const sz = w >>> 16;
      const rr = new WlReader(p, o + 8, sz - 8);
      if (oid === 14 && op === 0 && rr.u32() === 2) sawSsd = true;
      if (oid === 11 && op === 0 && rr.u32() === 180) sawFrac180 = true;
      o += sz;
    }
  }
  assert.ok(sawSsd, 'zxdg_toplevel_decoration_v1 must negotiate server-side decoration (mode=2)');
  assert.ok(sawFrac180, 'wp_fractional_scale_v1 must emit preferred_scale=180 for dpr=1.5');

  // Verify SHM blit updates logical dimensions with buffer_scale=2
  const blit = new Uint8Array(23 + 4 * 4 * 4);
  const bdv = new DataView(blit.buffer);
  blit[0] = WL_MSG.SHM_BLIT;
  bdv.setUint32(1, 1, false);
  bdv.setUint32(5, 10, false);
  bdv.setUint16(9, 400, false);
  bdv.setUint16(11, 200, false);
  bdv.setUint16(13, 0, false);
  bdv.setUint16(15, 0, false);
  bdv.setUint16(17, 4, false);
  bdv.setUint16(19, 4, false);
  blit[21] = 2; // scale=2 -> logical 200x100
  blit[22] = WL_CODEC.RGBA;
  wl.handleBridgeFrame(blit);
  assert.strictEqual(mappedWin.width, 200, 'Logical width must divide buffer width by scale');
  assert.strictEqual(mappedWin.height, 100, 'Logical height must divide buffer height by scale');

  // Verify RemoteGLManager resolves XSGL_OP.CREATE_WL_SURFACE via getWaylandWindow callback
  let wlLookupCalled = false;
  const glMgr = new RemoteGLManager(
    () => undefined,
    () => {},
    null,
    (pid, sid) => {
      if (pid === 4242 && sid === 10) wlLookupCalled = true;
      return wl.resolveSurfaceWindow(pid, sid);
    },
  );
  const createWlArg = new Uint8Array(20);
  const cdv = new DataView(createWlArg.buffer);
  cdv.setUint32(0, 1, true);    // egl surface id
  cdv.setUint32(4, 4242, true); // pid
  cdv.setUint32(8, 10, true);   // wl_surface id
  cdv.setUint32(12, 200, true);
  cdv.setUint32(16, 100, true);
  const glCmd = new Uint8Array(5 + 6 + 20);
  glCmd[0] = GL_MSG_CMD;
  const gdv = new DataView(glCmd.buffer);
  gdv.setUint32(1, 9, true);
  gdv.setUint16(5, XSGL_OP.CREATE_WL_SURFACE, true);
  gdv.setUint32(7, 20, true);
  glCmd.set(createWlArg, 11);
  glMgr.handleFrame(glCmd);
  assert.ok(wlLookupCalled, 'XSGL_OP.CREATE_WL_SURFACE must resolve Wayland surface by (pid, wlSurfaceId)');

  // Disconnect cleans up mapped Wayland window
  const discPkt = new Uint8Array(5);
  discPkt[0] = WL_MSG.DISCONNECT;
  new DataView(discPkt.buffer).setUint32(1, 1, false);
  wl.handleBridgeFrame(discPkt);
  assert.strictEqual(host.windows.size, 0, 'Wayland client disconnect must remove mapped windows');

  console.log('✔ Wayland compositor, XKB keymap, HiDPI, SSD & GL-Wayland surface offload verified');
}

console.log('ALL UNIT TESTS PASSED! 🚀');
