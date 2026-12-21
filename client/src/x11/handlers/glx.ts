import { GLX_OPCODES } from '../protocol';
import { BinaryWriter } from '../buffer';
import { GLXWebGLContext } from '../webgl_glx';
import type { ExtensionSubRequest } from '../requests';
import type { TypedHandlerMap } from './types';

interface GLXContextRecord {
  id: number;
  isDirect: boolean;
  drawable: number;
  tag: number;
  webgl: GLXWebGLContext | null;
}

interface GLXServerState {
  contexts: Map<number, GLXContextRecord>;
  tagToContext: Map<number, GLXContextRecord>;
  nextTag: number;
  nextDisplayList: number;
}

const glxStates = new WeakMap<object, GLXServerState>();
export function resetGLXState(server: object) {
  glxStates.delete(server);
}
function getGLXState(server: object): GLXServerState {
  let s = glxStates.get(server);
  if (!s) {
    s = {
      contexts: new Map(),
      tagToContext: new Map(),
      nextTag: 1,
      nextDisplayList: 1,
    };
    glxStates.set(server, s);
  }
  return s;
}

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

export const glxHandlerMap: TypedHandlerMap<ExtensionSubRequest<'GLX'>> = {
  GLX(server, { minorOpcode, reader, payload }, { client, seq, isLE }) {
    const glxState = getGLXState(server);

    switch (minorOpcode) {
      case GLX_OPCODES.Render: {
        const contextTag = reader.readCard32();
        const rec = glxState.tagToContext.get(contextTag);
        if (rec?.webgl) {
          rec.webgl.executeRenderStream(payload.subarray(8), isLE);
        }
        return;
      }

      case GLX_OPCODES.RenderLarge: {
        const contextTag = reader.readCard32();
        const reqNum = reader.readCard16();
        const reqTotal = reader.readCard16();
        const dataBytes = reader.readCard32();
        const rec = glxState.tagToContext.get(contextTag);
        if (rec?.webgl && dataBytes > 0) {
          rec.webgl.executeRenderLarge(reqNum, reqTotal, payload.subarray(16, 16 + dataBytes), isLE);
        }
        return;
      }

      case GLX_OPCODES.CreateContext: {
        const ctxId = reader.readCard32();
        reader.skip(12); // visual, screen, shareList
        const requestedDirect = reader.remaining() >= 1 ? reader.readCard8() !== 0 : false;
        const webgl = requestedDirect ? null : new GLXWebGLContext();
        glxState.contexts.set(ctxId, {
          id: ctxId,
          isDirect: requestedDirect,
          drawable: 0,
          tag: 0,
          webgl,
        });
        server.addLog(`GLX: CreateContext ctx=0x${ctxId.toString(16)} direct=${requestedDirect}`, 'x11');
        return;
      }

      case GLX_OPCODES.CreateNewContext: {
        const ctxId = reader.readCard32();
        reader.skip(16); // fbconfig, screen, renderType, shareList
        const requestedDirect = reader.remaining() >= 1 ? reader.readCard8() !== 0 : false;
        const webgl = requestedDirect ? null : new GLXWebGLContext();
        glxState.contexts.set(ctxId, {
          id: ctxId,
          isDirect: requestedDirect,
          drawable: 0,
          tag: 0,
          webgl,
        });
        server.addLog(`GLX: CreateNewContext ctx=0x${ctxId.toString(16)} direct=${requestedDirect}`, 'x11');
        return;
      }

      case GLX_OPCODES.CreateContextAttribsARB: {
        // Modern GL 3.0+ contexts fall back to Mesa llvmpipe direct rendering + PutImage
        const ctxId = reader.readCard32();
        glxState.contexts.set(ctxId, {
          id: ctxId,
          isDirect: true,
          drawable: 0,
          tag: 0,
          webgl: null,
        });
        server.addLog(`GLX: CreateContextAttribsARB ctx=0x${ctxId.toString(16)} (direct fallback)`, 'x11');
        return;
      }

      case GLX_OPCODES.DestroyContext: {
        const ctxId = reader.readCard32();
        const rec = glxState.contexts.get(ctxId);
        if (rec) {
          rec.webgl?.destroy();
          if (rec.tag) glxState.tagToContext.delete(rec.tag);
          glxState.contexts.delete(ctxId);
        }
        return;
      }

      case GLX_OPCODES.SwapBuffers: {
        const contextTag = reader.readCard32();
        const drawable = reader.readCard32();
        const rec = glxState.tagToContext.get(contextTag);
        if (rec?.webgl) {
          const win = server.windows?.get(drawable || rec.drawable);
          if (win) {
            rec.webgl.ensureSize(win.width, win.height);
            rec.webgl.swapTo(win);
          }
        }
        return;
      }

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
        const ctxId = reader.readCard32();
        const rec = glxState.contexts.get(ctxId);
        const isDirect = rec ? rec.isDirect : true;
        const w = new BinaryWriter(32, isLE);
        w.writeCard8(1);
        w.writeCard8(0);
        w.writeCard16(seq);
        w.writeCard32(0);
        w.writeCard8(isDirect ? 1 : 0);
        for (let i = 0; i < 23; i++) w.writeCard8(0);
        server.sendToClient(client.id, w.toUint8Array());
        server.addLog(`GLX: IsDirect ctx=0x${ctxId.toString(16)} -> ${isDirect}`, 'x11');
        return;
      }

      case GLX_OPCODES.MakeCurrent: {
        const drawable = reader.readCard32();
        const context = reader.readCard32();
        const _oldContextTag = reader.readCard32();

        let tag = 0;
        if (context !== 0) {
          let rec = glxState.contexts.get(context);
          if (!rec) {
            rec = { id: context, isDirect: false, drawable, tag: 0, webgl: new GLXWebGLContext() };
            glxState.contexts.set(context, rec);
          }
          rec.drawable = drawable;
          if (!rec.tag) {
            rec.tag = glxState.nextTag++;
          }
          tag = rec.tag;
          glxState.tagToContext.set(tag, rec);
          const win = server.windows?.get(drawable);
          if (win && rec.webgl) rec.webgl.ensureSize(win.width, win.height);
        }

        const w = new BinaryWriter(32, isLE);
        w.writeCard8(1);
        w.writeCard8(0);
        w.writeCard16(seq);
        w.writeCard32(0);
        w.writeCard32(tag);
        for (let i = 0; i < 20; i++) w.writeCard8(0);
        server.sendToClient(client.id, w.toUint8Array());
        server.addLog(`GLX: MakeCurrent (drawable=0x${drawable.toString(16)}, ctx=0x${context.toString(16)}) -> tag=${tag}`, 'x11');
        return;
      }

      case GLX_OPCODES.MakeContextCurrent: {
        const _oldContextTag = reader.readCard32();
        const drawable = reader.readCard32();
        const _readDrawable = reader.readCard32();
        const context = reader.readCard32();

        let tag = 0;
        if (context !== 0) {
          let rec = glxState.contexts.get(context);
          if (!rec) {
            rec = { id: context, isDirect: false, drawable, tag: 0, webgl: new GLXWebGLContext() };
            glxState.contexts.set(context, rec);
          }
          rec.drawable = drawable;
          if (!rec.tag) {
            rec.tag = glxState.nextTag++;
          }
          tag = rec.tag;
          glxState.tagToContext.set(tag, rec);
          const win = server.windows?.get(drawable);
          if (win && rec.webgl) rec.webgl.ensureSize(win.width, win.height);
        }

        const w = new BinaryWriter(32, isLE);
        w.writeCard8(1);
        w.writeCard8(0);
        w.writeCard16(seq);
        w.writeCard32(0);
        w.writeCard32(tag);
        for (let i = 0; i < 20; i++) w.writeCard8(0);
        server.sendToClient(client.id, w.toUint8Array());
        server.addLog(`GLX: MakeContextCurrent (draw=0x${drawable.toString(16)}, ctx=0x${context.toString(16)}) -> tag=${tag}`, 'x11');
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

      // Indirect GLX Single Opcodes (X_GLsop_*)
      case 101: {
        // NewList: tag(4), list(4), mode(4)
        const tag = reader.readCard32();
        const listId = reader.readCard32();
        const mode = reader.readCard32();
        glxState.tagToContext.get(tag)?.webgl?.startList(listId, mode);
        return;
      }

      case 102: {
        // EndList: tag(4)
        const tag = reader.readCard32();
        glxState.tagToContext.get(tag)?.webgl?.endList();
        return;
      }

      case 103: {
        // DeleteLists: tag(4), list(4), range(4)
        const tag = reader.readCard32();
        const base = reader.readCard32();
        const range = reader.readInt32();
        glxState.tagToContext.get(tag)?.webgl?.deleteLists(base, range);
        return;
      }

      case 104: {
        // GenLists: tag(4), range(4) -> reply base(4)
        reader.skip(4);
        const range = reader.readInt32();
        const base = range > 0 ? glxState.nextDisplayList : 0;
        if (range > 0) glxState.nextDisplayList += range;
        const w = new BinaryWriter(32, isLE);
        w.writeCard8(1); w.writeCard8(0); w.writeCard16(seq); w.writeCard32(0);
        w.writeCard32(base);
        for (let i = 0; i < 20; i++) w.writeCard8(0);
        server.sendToClient(client.id, w.toUint8Array());
        return;
      }

      case 108: // Finish
      case 115: {
        // GetError -> 0 (GL_NO_ERROR)
        const w = new BinaryWriter(32, isLE);
        w.writeCard8(1); w.writeCard8(0); w.writeCard16(seq); w.writeCard32(0);
        for (let i = 0; i < 24; i++) w.writeCard8(0);
        server.sendToClient(client.id, w.toUint8Array());
        return;
      }

      case 112: {
        // GetBooleanv -> 1 byte = 0
        const w = new BinaryWriter(32, isLE);
        w.writeCard8(1); w.writeCard8(0); w.writeCard16(seq); w.writeCard32(0);
        w.writeCard32(0); // pad
        w.writeCard32(1); // n = 1
        for (let i = 0; i < 16; i++) w.writeCard8(0);
        server.sendToClient(client.id, w.toUint8Array());
        return;
      }

      case 116: {
        // GetFloatv -> 1 float = 1.0
        const w = new BinaryWriter(32, isLE);
        w.writeCard8(1); w.writeCard8(0); w.writeCard16(seq); w.writeCard32(0);
        w.writeCard32(0);
        w.writeCard32(1);
        w.writeCard32(0x3f800000); // 1.0f
        for (let i = 0; i < 12; i++) w.writeCard8(0);
        server.sendToClient(client.id, w.toUint8Array());
        return;
      }

      case 117: {
        // GetIntegerv: tag(4), pname(4)
        reader.skip(4);
        const pname = reader.readCard32();
        let val = 16;
        if (pname === 0x0d33) val = 4096; // GL_MAX_TEXTURE_SIZE
        else if (pname === 0x0d31) val = 8; // GL_MAX_LIGHTS
        else if (pname === 0x0d36) val = 32; // GL_MAX_MODELVIEW_STACK_DEPTH
        else if (pname === 0x0d38) val = 16; // GL_MAX_PROJECTION_STACK_DEPTH
        const w = new BinaryWriter(32, isLE);
        w.writeCard8(1); w.writeCard8(0); w.writeCard16(seq); w.writeCard32(0);
        w.writeCard32(0); // pad
        w.writeCard32(1); // n = 1
        w.writeInt32(val);
        for (let i = 0; i < 12; i++) w.writeCard8(0);
        server.sendToClient(client.id, w.toUint8Array());
        return;
      }

      case 129: {
        // GetString: tag(4), name(4)
        reader.skip(4);
        const name = reader.readCard32();
        let str = '1.4 X-Svelte WebGL2';
        if (name === 0x1f00) str = 'X-Svelte'; // GL_VENDOR
        else if (name === 0x1f01) str = 'X-Svelte Browser WebGL2'; // GL_RENDERER
        else if (name === 0x1f03) str = ''; // GL_EXTENSIONS
        const strLen = str.length + 1;
        const padBytes = (4 - (strLen % 4)) % 4;
        const w = new BinaryWriter(32 + strLen + padBytes, isLE);
        w.writeCard8(1); w.writeCard8(0); w.writeCard16(seq);
        w.writeCard32((strLen + padBytes) / 4);
        w.writeCard32(0);
        w.writeCard32(strLen);
        for (let i = 0; i < 16; i++) w.writeCard8(0);
        w.writeString(str);
        w.writeCard8(0);
        for (let i = 0; i < padBytes; i++) w.writeCard8(0);
        server.sendToClient(client.id, w.toUint8Array());
        return;
      }

      case 136: {
        // IsEnabled: tag(4), cap(4)
        const tag = reader.readCard32();
        const cap = reader.readCard32();
        const enabled = glxState.tagToContext.get(tag)?.webgl?.isEnabled(cap) ? 1 : 0;
        const w = new BinaryWriter(32, isLE);
        w.writeCard8(1); w.writeCard8(0); w.writeCard16(seq); w.writeCard32(0);
        w.writeCard32(enabled);
        for (let i = 0; i < 20; i++) w.writeCard8(0);
        server.sendToClient(client.id, w.toUint8Array());
        return;
      }

      case 142: // Flush (void)
      case GLX_OPCODES.WaitGL:
      case GLX_OPCODES.WaitX:
      case GLX_OPCODES.ChangeDrawableAttributes:
      case GLX_OPCODES.ClientInfo:
      case GLX_OPCODES.SetClientInfoARB:
      case GLX_OPCODES.SetClientInfo2ARB:
      case GLX_OPCODES.CreateWindow:
      case GLX_OPCODES.DestroyWindow: {
        return;
      }

      default: {
        server.addLog(`GLX: unhandled opcode=${minorOpcode}`, 'x11');
        return;
      }
    }
  },
};
