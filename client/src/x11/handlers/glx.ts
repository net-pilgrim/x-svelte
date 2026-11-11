import { OPCODES, GLX_OPCODES } from '../protocol';
import { BinaryWriter } from '../buffer';
import { createHandler } from './types';

// Standard GLX visual configs (numProps = 18)
// 18 properties per visual:
// 1: vid, 2: class, 3: rgba, 4: redSize, 5: greenSize, 6: blueSize, 7: alphaSize,
// 8: accumRedSize, 9: accumGreenSize, 10: accumBlueSize, 11: accumAlphaSize,
// 12: doubleBuffer, 13: stereo, 14: bufferSize, 15: depthSize, 16: stencilSize,
// 17: auxBuffers, 18: level
function writeVisualConfig(w: BinaryWriter, vid: number, doubleBuffer: boolean) {
  w.writeCard32(vid);             // 1: visualID
  w.writeCard32(4);                // 2: class (TrueColor = 4)
  w.writeCard32(1);                // 3: rgba (True)
  w.writeCard32(8);                // 4: redSize
  w.writeCard32(8);                // 5: greenSize
  w.writeCard32(8);                // 6: blueSize
  w.writeCard32(8);                // 7: alphaSize
  w.writeCard32(0);                // 8: accumRedSize
  w.writeCard32(0);                // 9: accumGreenSize
  w.writeCard32(0);                // 10: accumBlueSize
  w.writeCard32(0);                // 11: accumAlphaSize
  w.writeCard32(doubleBuffer ? 1 : 0); // 12: doubleBuffer
  w.writeCard32(0);                // 13: stereo
  w.writeCard32(32);               // 14: bufferSize
  w.writeCard32(24);               // 15: depthSize
  w.writeCard32(8);                // 16: stencilSize
  w.writeCard32(0);                // 17: auxBuffers
  w.writeCard32(0);                // 18: level
}

// Standard GLX FBConfig attribute pairs
const BASE_FB_ATTRS: [number, number][] = [
  [0x800b, 0x20],                 // GLX_VISUAL_ID
  [0x8013, 1],                    // GLX_FBCONFIG_ID
  [2, 32],                        // GLX_BUFFER_SIZE
  [3, 0],                         // GLX_LEVEL
  [4, 1],                         // GLX_RGBA
  [5, 1],                         // GLX_DOUBLEBUFFER
  [6, 0],                         // GLX_STEREO
  [7, 0],                         // GLX_AUX_BUFFERS
  [8, 8],                         // GLX_RED_SIZE
  [9, 8],                         // GLX_GREEN_SIZE
  [10, 8],                        // GLX_BLUE_SIZE
  [11, 8],                        // GLX_ALPHA_SIZE
  [12, 24],                       // GLX_DEPTH_SIZE
  [13, 8],                        // GLX_STENCIL_SIZE
  [14, 0],                        // GLX_ACCUM_RED_SIZE
  [15, 0],                        // GLX_ACCUM_GREEN_SIZE
  [16, 0],                        // GLX_ACCUM_BLUE_SIZE
  [17, 0],                        // GLX_ACCUM_ALPHA_SIZE
  [0x8011, 1],                    // GLX_RENDER_TYPE = GLX_RGBA_BIT
  [0x8010, 7],                    // GLX_DRAWABLE_TYPE = WINDOW | PIXMAP | PBUFFER
  [0x8012, 1],                    // GLX_X_RENDERABLE = 1
  [0x22, 0x8002],                 // GLX_X_VISUAL_TYPE = GLX_TRUE_COLOR
  [0x20, 0x8000],                 // GLX_CONFIG_CAVEAT = GLX_NONE
  [0x23, 0x8000],                 // GLX_TRANSPARENT_TYPE = GLX_NONE
];

function writeFBConfig(w: BinaryWriter, id: number, vid: number, doubleBuffer: boolean) {
  for (const [attr, val] of BASE_FB_ATTRS) {
    w.writeCard32(attr);
    if (attr === 0x800b) {
      w.writeCard32(vid);
    } else if (attr === 0x8013) {
      w.writeCard32(id);
    } else if (attr === 5) {
      w.writeCard32(doubleBuffer ? 1 : 0);
    } else {
      w.writeCard32(val);
    }
  }
}

export const handleGLX = createHandler(
  OPCODES.GLX,
  'GLX',
  (server, { client, opcode, dataByte, reader, seq, payload, isLE }) => {
    const minorOpcode = dataByte;

    switch (minorOpcode) {
      case GLX_OPCODES.QueryVersion: {
        const major = reader.readCard32();
        const minor = reader.readCard32();
        const w = new BinaryWriter(32, isLE);
        w.writeCard8(1); // Reply
        w.writeCard8(0);
        w.writeCard16(seq);
        w.writeCard32(0); // Extra length = 0
        w.writeCard32(1); // Major = 1
        w.writeCard32(4); // Minor = 4
        for (let i = 0; i < 16; i++) w.writeCard8(0);
        server.sendToClient(client.id, w.toUint8Array());
        server.addLog(`GLX: QueryVersion (client=${major}.${minor}) -> 1.4`, 'x11');
        return;
      }

      case GLX_OPCODES.QueryServerString: {
        const _screen = reader.readCard32();
        const name = reader.readCard32();
        let str = '';
        if (name === 1) { // GLX_VENDOR
          str = 'Mesa Project and SGI';
        } else if (name === 2) { // GLX_VERSION
          str = '1.4';
        } else if (name === 3) { // GLX_EXTENSIONS
          str = 'GLX_ARB_create_context GLX_ARB_create_context_profile GLX_EXT_visual_info GLX_EXT_visual_rating GLX_SGIX_fbconfig GLX_SGIX_pbuffer GLX_SGI_make_current_read';
        }

        const strLen = str.length + 1; // include null terminator
        const padBytes = (4 - (strLen % 4)) % 4;
        const totalStrBytes = strLen + padBytes;
        const extraWords = totalStrBytes / 4;

        const w = new BinaryWriter(32 + totalStrBytes, isLE);
        w.writeCard8(1);
        w.writeCard8(0);
        w.writeCard16(seq);
        w.writeCard32(extraWords);
        w.writeCard32(0); // pad1
        w.writeCard32(strLen); // n = length including null
        for (let i = 0; i < 16; i++) w.writeCard8(0);
        w.writeString(str);
        w.writeCard8(0); // null terminator
        for (let i = 0; i < padBytes; i++) w.writeCard8(0);
        server.sendToClient(client.id, w.toUint8Array());
        server.addLog(`GLX: QueryServerString name=${name} -> "${str}"`, 'x11');
        return;
      }

      case GLX_OPCODES.QueryExtensionsString: {
        const _screen = reader.readCard32();
        const str = 'GLX_ARB_create_context GLX_ARB_create_context_profile GLX_EXT_visual_info GLX_EXT_visual_rating GLX_SGIX_fbconfig GLX_SGIX_pbuffer GLX_SGI_make_current_read';
        const strLen = str.length + 1;
        const padBytes = (4 - (strLen % 4)) % 4;
        const totalStrBytes = strLen + padBytes;
        const extraWords = totalStrBytes / 4;

        const w = new BinaryWriter(32 + totalStrBytes, isLE);
        w.writeCard8(1);
        w.writeCard8(0);
        w.writeCard16(seq);
        w.writeCard32(extraWords);
        w.writeCard32(0);
        w.writeCard32(strLen);
        for (let i = 0; i < 16; i++) w.writeCard8(0);
        w.writeString(str);
        w.writeCard8(0);
        for (let i = 0; i < padBytes; i++) w.writeCard8(0);
        server.sendToClient(client.id, w.toUint8Array());
        server.addLog(`GLX: QueryExtensionsString`, 'x11');
        return;
      }

      case GLX_OPCODES.GetVisualConfigs: {
        const _screen = reader.readCard32();
        const numVisuals = 2;
        const numProps = 18;
        const extraWords = numVisuals * numProps; // 36 words = 144 bytes

        const w = new BinaryWriter(32 + extraWords * 4, isLE);
        w.writeCard8(1); // Reply
        w.writeCard8(0);
        w.writeCard16(seq);
        w.writeCard32(extraWords);
        w.writeCard32(numVisuals);
        w.writeCard32(numProps);
        for (let i = 0; i < 16; i++) w.writeCard8(0);

        // Visual 1: Double-buffered (vid = 0x20)
        writeVisualConfig(w, 0x20, true);
        // Visual 2: Single-buffered (vid = 0x20)
        writeVisualConfig(w, 0x20, false);

        server.sendToClient(client.id, w.toUint8Array());
        server.addLog(`GLX: GetVisualConfigs -> ${numVisuals} configs`, 'x11');
        return;
      }

      case GLX_OPCODES.GetFBConfigs: {
        const _screen = reader.readCard32();
        const numFBConfigs = 2;
        const numAttribs = BASE_FB_ATTRS.length;
        const extraWords = numFBConfigs * numAttribs * 2;

        const w = new BinaryWriter(32 + extraWords * 4, isLE);
        w.writeCard8(1);
        w.writeCard8(0);
        w.writeCard16(seq);
        w.writeCard32(extraWords);
        w.writeCard32(numFBConfigs);
        w.writeCard32(numAttribs);
        for (let i = 0; i < 16; i++) w.writeCard8(0);

        // FBConfig 1: Double-buffered
        writeFBConfig(w, 1, 0x20, true);
        // FBConfig 2: Single-buffered
        writeFBConfig(w, 2, 0x20, false);

        server.sendToClient(client.id, w.toUint8Array());
        server.addLog(`GLX: GetFBConfigs -> ${numFBConfigs} configs`, 'x11');
        return;
      }

      case GLX_OPCODES.IsDirect: {
        const _ctx = reader.readCard32();
        const w = new BinaryWriter(32, isLE);
        w.writeCard8(1);
        w.writeCard8(0);
        w.writeCard16(seq);
        w.writeCard32(0);
        w.writeCard8(1); // isDirect = true
        for (let i = 0; i < 23; i++) w.writeCard8(0);
        server.sendToClient(client.id, w.toUint8Array());
        server.addLog(`GLX: IsDirect -> true`, 'x11');
        return;
      }

      case GLX_OPCODES.MakeCurrent: {
        const drawable = reader.readCard32();
        const context = reader.readCard32();
        const _oldContextTag = reader.readCard32();

        const w = new BinaryWriter(32, isLE);
        w.writeCard8(1);
        w.writeCard8(0);
        w.writeCard16(seq);
        w.writeCard32(0);
        w.writeCard32(1); // contextTag = 1
        for (let i = 0; i < 20; i++) w.writeCard8(0);
        server.sendToClient(client.id, w.toUint8Array());
        server.addLog(`GLX: MakeCurrent (drawable=0x${drawable.toString(16)}, ctx=0x${context.toString(16)}) -> tag=1`, 'x11');
        return;
      }

      case GLX_OPCODES.MakeContextCurrent: {
        const _oldContextTag = reader.readCard32();
        const drawable = reader.readCard32();
        const _readDrawable = reader.readCard32();
        const context = reader.readCard32();

        const w = new BinaryWriter(32, isLE);
        w.writeCard8(1);
        w.writeCard8(0);
        w.writeCard16(seq);
        w.writeCard32(0);
        w.writeCard32(1); // contextTag = 1
        for (let i = 0; i < 20; i++) w.writeCard8(0);
        server.sendToClient(client.id, w.toUint8Array());
        server.addLog(`GLX: MakeContextCurrent (draw=0x${drawable.toString(16)}, ctx=0x${context.toString(16)}) -> tag=1`, 'x11');
        return;
      }

      case GLX_OPCODES.VendorPrivateWithReply: {
        const vendorCode = reader.readCard32();
        server.addLog(`GLX: VendorPrivateWithReply vendorCode=${vendorCode}`, 'x11');
        const w = new BinaryWriter(32, isLE);
        w.writeCard8(1);
        w.writeCard8(0);
        w.writeCard16(seq);
        w.writeCard32(0);
        for (let i = 0; i < 24; i++) w.writeCard8(0);
        server.sendToClient(client.id, w.toUint8Array());
        return;
      }

      case GLX_OPCODES.GetDrawableAttributes: {
        const drawable = reader.readCard32();
        const win = server.windows.get(drawable);
        const width = win ? win.width : 300;
        const height = win ? win.height : 300;

        const attrs: [number, number][] = [
          [0x801d, width],  // GLX_WIDTH
          [0x801e, height], // GLX_HEIGHT
          [0x8013, 1],      // GLX_FBCONFIG_ID
          [0x800b, 0x20],   // GLX_VISUAL_ID
          [0x801b, 1],      // GLX_PRESERVED_CONTENTS
        ];

        const numAttribs = attrs.length;
        const extraWords = numAttribs * 2; // each attrib is 2 words (attr, val)

        const w = new BinaryWriter(32 + extraWords * 4, isLE);
        w.writeCard8(1); // Reply
        w.writeCard8(0);
        w.writeCard16(seq);
        w.writeCard32(extraWords);
        w.writeCard32(numAttribs);
        for (let i = 0; i < 20; i++) w.writeCard8(0); // pad2..pad6 = 20 bytes

        for (const [attr, val] of attrs) {
          w.writeCard32(attr);
          w.writeCard32(val);
        }

        server.sendToClient(client.id, w.toUint8Array());
        server.addLog(`GLX: GetDrawableAttributes (drawable=0x${drawable.toString(16)}, ${width}x${height})`, 'x11');
        return;
      }

      case GLX_OPCODES.QueryContext: {
        const _ctx = reader.readCard32();
        const attrs: [number, number][] = [
          [0x8013, 1],    // GLX_FBCONFIG_ID
          [0x8011, 1],    // GLX_RENDER_TYPE
        ];
        const numAttribs = attrs.length;
        const extraWords = numAttribs * 2;

        const w = new BinaryWriter(32 + extraWords * 4, isLE);
        w.writeCard8(1);
        w.writeCard8(0);
        w.writeCard16(seq);
        w.writeCard32(extraWords);
        w.writeCard32(numAttribs);
        for (let i = 0; i < 20; i++) w.writeCard8(0);

        for (const [attr, val] of attrs) {
          w.writeCard32(attr);
          w.writeCard32(val);
        }

        server.sendToClient(client.id, w.toUint8Array());
        server.addLog(`GLX: QueryContext`, 'x11');
        return;
      }

      case GLX_OPCODES.ChangeDrawableAttributes:
      case GLX_OPCODES.CreateContext:
      case GLX_OPCODES.CreateNewContext:
      case GLX_OPCODES.CreateContextAttribsARB:
      case GLX_OPCODES.DestroyContext:
      case GLX_OPCODES.SwapBuffers:
      case GLX_OPCODES.ClientInfo:
      case GLX_OPCODES.SetClientInfoARB:
      case GLX_OPCODES.SetClientInfo2ARB:
      case GLX_OPCODES.CreateWindow:
      case GLX_OPCODES.DestroyWindow: {
        // Void requests - no reply required
        server.addLog(`GLX: void request opcode=${minorOpcode}`, 'x11');
        return;
      }

      default: {
        server.addLog(`GLX: unhandled opcode=${minorOpcode}`, 'x11');
        return;
      }
    }
  }
);

export const glxHandlers = [handleGLX];
