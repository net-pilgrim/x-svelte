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

interface GLXDrawableRecord {
  id: number;
  width: number;
  height: number;
  fbconfigId: number;
}

interface GLXServerState {
  contexts: Map<number, GLXContextRecord>;
  tagToContext: Map<number, GLXContextRecord>;
  drawables: Map<number, GLXDrawableRecord>;
  nextTag: number;
  nextDisplayList: number;
  nextTextureId: number;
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
      drawables: new Map(),
      nextTag: 1,
      nextDisplayList: 1,
      nextTextureId: 1,
    };
    glxStates.set(server, s);
  }
  return s;
}

const GL_EXTENSIONS_STR = [
  'GL_ARB_multitexture',
  'GL_ARB_texture_env_add',
  'GL_EXT_bgra',
  'GL_EXT_blend_color',
  'GL_EXT_blend_func_separate',
  'GL_EXT_blend_minmax',
  'GL_EXT_texture_edge_clamp',
  'GL_SGIS_generate_mipmap',
].join(' ');

// GLX Single Reply helper for GetBooleanv / GetIntegerv / GetFloatv / GetDoublev.
// Per GLX 1.4 spec: n == 1 stores datum inline at byte offset 16 (extraWords = 0);
// n > 1 appends padded array after the 32-byte header.
function writeGLXValueReply(
  seq: number,
  isLE: boolean,
  elemSize: 1 | 4 | 8,
  values: number[],
  writeElem: (w: BinaryWriter, v: number) => void,
): Uint8Array {
  const n = values.length;
  if (n <= 1) {
    const w = new BinaryWriter(32, isLE);
    w.writeCard8(1);
    w.writeCard8(0);
    w.writeCard16(seq);
    w.writeCard32(0); // extraWords = 0
    w.writeCard32(0); // retval
    w.writeCard32(n); // size
    if (n === 1) {
      writeElem(w, values[0]);
      for (let i = elemSize; i < 16; i++) w.writeCard8(0);
    } else {
      for (let i = 0; i < 16; i++) w.writeCard8(0);
    }
    return w.toUint8Array();
  }
  const rawBytes = n * elemSize;
  const padBytes = (4 - (rawBytes % 4)) % 4;
  const totalBytes = rawBytes + padBytes;
  const w = new BinaryWriter(32 + totalBytes, isLE);
  w.writeCard8(1);
  w.writeCard8(0);
  w.writeCard16(seq);
  w.writeCard32(totalBytes / 4);
  w.writeCard32(0); // retval
  w.writeCard32(n); // size
  for (let i = 0; i < 16; i++) w.writeCard8(0);
  for (const v of values) writeElem(w, v);
  for (let i = 0; i < padBytes; i++) w.writeCard8(0);
  return w.toUint8Array();
}

// Standard GLX visual configs (numProps = 18)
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
  GLX(server, { minorOpcode, reader }, { client, seq, isLE }) {
    const glxState = getGLXState(server);

    switch (minorOpcode) {
      case GLX_OPCODES.Render: {
        const contextTag = reader.readCard32();
        const rec = glxState.tagToContext.get(contextTag);
        if (rec?.webgl && reader.remaining() > 0) {
          rec.webgl.executeRenderStream(reader.readBytes(reader.remaining()), isLE);
        }
        return;
      }

      case GLX_OPCODES.RenderLarge: {
        const contextTag = reader.readCard32();
        const reqNum = reader.readCard16();
        const reqTotal = reader.readCard16();
        const dataBytes = reader.readCard32();
        const rec = glxState.tagToContext.get(contextTag);
        if (rec?.webgl && dataBytes > 0 && reader.remaining() > 0) {
          const n = Math.min(dataBytes, reader.remaining());
          rec.webgl.executeRenderLarge(reqNum, reqTotal, reader.readBytes(n), isLE);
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

      case GLX_OPCODES.CreateGLXPixmap: {
        // screen(4), visual(4), pixmap(4), glxpixmap(4)
        reader.skip(8);
        const pixmapId = reader.readCard32();
        const glxPixmapId = reader.readCard32();
        const pm = server.pixmaps?.get(pixmapId);
        glxState.drawables.set(glxPixmapId, {
          id: glxPixmapId,
          width: pm ? pm.width : 300,
          height: pm ? pm.height : 300,
          fbconfigId: 1,
        });
        return;
      }

      case GLX_OPCODES.CreatePixmap: {
        // screen(4), fbconfig(4), pixmap(4), glxpixmap(4), numAttribs(4)
        reader.skip(4);
        const fbconfigId = reader.readCard32();
        const pixmapId = reader.readCard32();
        const glxPixmapId = reader.readCard32();
        const pm = server.pixmaps?.get(pixmapId);
        glxState.drawables.set(glxPixmapId, {
          id: glxPixmapId,
          width: pm ? pm.width : 300,
          height: pm ? pm.height : 300,
          fbconfigId: fbconfigId || 1,
        });
        return;
      }

      case GLX_OPCODES.CreatePbuffer: {
        // screen(4), fbconfig(4), pbuffer(4), numAttribs(4), attribs[2*numAttribs]
        reader.skip(4);
        const fbconfigId = reader.readCard32();
        const pbufferId = reader.readCard32();
        const numAttribs = reader.remaining() >= 4 ? reader.readCard32() : 0;
        let width = 300;
        let height = 300;
        for (let i = 0; i < numAttribs && reader.remaining() >= 8; i++) {
          const attr = reader.readCard32();
          const val = reader.readCard32();
          if (attr === 0x8041) width = val;       // GLX_PBUFFER_WIDTH
          else if (attr === 0x8040) height = val; // GLX_PBUFFER_HEIGHT
        }
        glxState.drawables.set(pbufferId, {
          id: pbufferId,
          width: Math.max(1, width),
          height: Math.max(1, height),
          fbconfigId: fbconfigId || 1,
        });
        return;
      }

      case GLX_OPCODES.CreateWindow: {
        // screen(4), fbconfig(4), window(4), glxwindow(4), numAttribs(4)
        reader.skip(4);
        const fbconfigId = reader.readCard32();
        const winId = reader.readCard32();
        const glxWinId = reader.readCard32();
        const win = server.windows?.get(winId);
        glxState.drawables.set(glxWinId, {
          id: glxWinId,
          width: win ? win.width : 300,
          height: win ? win.height : 300,
          fbconfigId: fbconfigId || 1,
        });
        return;
      }

      case GLX_OPCODES.DestroyGLXPixmap:
      case GLX_OPCODES.DestroyPixmap:
      case GLX_OPCODES.DestroyPbuffer:
      case GLX_OPCODES.DestroyWindow: {
        if (reader.remaining() >= 4) {
          glxState.drawables.delete(reader.readCard32());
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
        const extraWords = numVisuals * numProps;

        const w = new BinaryWriter(32 + extraWords * 4, isLE);
        w.writeCard8(1);
        w.writeCard8(0);
        w.writeCard16(seq);
        w.writeCard32(extraWords);
        w.writeCard32(numVisuals);
        w.writeCard32(numProps);
        for (let i = 0; i < 16; i++) w.writeCard8(0);

        writeVisualConfig(w, 0x20, true);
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

        writeFBConfig(w, 1, 0x20, true);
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
          const glxDraw = glxState.drawables.get(drawable);
          if (rec.webgl) {
            if (win) rec.webgl.ensureSize(win.width, win.height);
            else if (glxDraw) rec.webgl.ensureSize(glxDraw.width, glxDraw.height);
          }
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
          const glxDraw = glxState.drawables.get(drawable);
          if (rec.webgl) {
            if (win) rec.webgl.ensureSize(win.width, win.height);
            else if (glxDraw) rec.webgl.ensureSize(glxDraw.width, glxDraw.height);
          }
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
        const win = server.windows?.get(drawable);
        const glxDraw = glxState.drawables.get(drawable);
        const width = win ? win.width : (glxDraw ? glxDraw.width : 300);
        const height = win ? win.height : (glxDraw ? glxDraw.height : 300);
        const fbconfigId = glxDraw ? glxDraw.fbconfigId : 1;

        const attrs: [number, number][] = [
          [0x801d, width],      // GLX_WIDTH
          [0x801e, height],     // GLX_HEIGHT
          [0x8013, fbconfigId], // GLX_FBCONFIG_ID
          [0x800b, 0x20],       // GLX_VISUAL_ID
          [0x801b, 1],          // GLX_PRESERVED_CONTENTS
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
        server.addLog(`GLX: GetDrawableAttributes (drawable=0x${drawable.toString(16)}, ${width}x${height})`, 'x11');
        return;
      }

      case GLX_OPCODES.QueryContext: {
        const _ctx = reader.readCard32();
        const attrs: [number, number][] = [
          [0x8013, 1], // GLX_FBCONFIG_ID
          [0x8011, 1], // GLX_RENDER_TYPE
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

      // --- Indirect GLX Single Opcodes (X_GLsop_*) ---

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
        const tag = reader.readCard32();
        const range = reader.readInt32();
        const webgl = glxState.tagToContext.get(tag)?.webgl;
        let base = 0;
        if (webgl) {
          base = webgl.genLists(range);
        } else if (range > 0) {
          base = glxState.nextDisplayList;
          glxState.nextDisplayList += range;
        }
        const w = new BinaryWriter(32, isLE);
        w.writeCard8(1); w.writeCard8(0); w.writeCard16(seq); w.writeCard32(0);
        w.writeCard32(base);
        for (let i = 0; i < 20; i++) w.writeCard8(0);
        server.sendToClient(client.id, w.toUint8Array());
        return;
      }

      case 108: {
        // Finish
        const w = new BinaryWriter(32, isLE);
        w.writeCard8(1); w.writeCard8(0); w.writeCard16(seq); w.writeCard32(0);
        for (let i = 0; i < 24; i++) w.writeCard8(0);
        server.sendToClient(client.id, w.toUint8Array());
        return;
      }

      case 109: {
        // PixelStoref: tag(4), pname(4), param(f32)
        const tag = reader.readCard32();
        const pname = reader.readCard32();
        const raw = reader.remaining() >= 4 ? reader.readBytes(4) : null;
        const param = raw ? new DataView(raw.buffer, raw.byteOffset, 4).getFloat32(0, isLE) : 0;
        glxState.tagToContext.get(tag)?.webgl?.pixelStore(pname, param);
        return;
      }

      case 110: {
        // PixelStorei: tag(4), pname(4), param(i32)
        const tag = reader.readCard32();
        const pname = reader.readCard32();
        const param = reader.readInt32();
        glxState.tagToContext.get(tag)?.webgl?.pixelStore(pname, param);
        return;
      }

      case 111: {
        // ReadPixels: tag(4), x(4), y(4), width(4), height(4), format(4), type(4), swapBytes(1), lsbFirst(1)
        const tag = reader.readCard32();
        const x = reader.readInt32();
        const y = reader.readInt32();
        const width = reader.readInt32();
        const height = reader.readInt32();
        const format = reader.readCard32();
        const type = reader.readCard32();
        const webgl = glxState.tagToContext.get(tag)?.webgl;
        const pixels = webgl
          ? webgl.readPixels(x, y, width, height, format, type)
          : new Uint8Array(Math.max(0, width) * Math.max(0, height) * 4);
        const padBytes = (4 - (pixels.byteLength % 4)) % 4;
        const totalBytes = pixels.byteLength + padBytes;
        const w = new BinaryWriter(32 + totalBytes, isLE);
        w.writeCard8(1); w.writeCard8(0); w.writeCard16(seq);
        w.writeCard32(totalBytes / 4);
        for (let i = 0; i < 24; i++) w.writeCard8(0);
        w.writeBytes(pixels);
        for (let i = 0; i < padBytes; i++) w.writeCard8(0);
        server.sendToClient(client.id, w.toUint8Array());
        return;
      }

      case 112: {
        // GetBooleanv: tag(4), pname(4)
        const tag = reader.readCard32();
        const pname = reader.readCard32();
        const webgl = glxState.tagToContext.get(tag)?.webgl;
        const vals = webgl ? webgl.getBooleanv(pname) : [0];
        server.sendToClient(
          client.id,
          writeGLXValueReply(seq, isLE, 1, vals, (w, v) => w.writeCard8(v ? 1 : 0)),
        );
        return;
      }

      case 114: {
        // GetDoublev: tag(4), pname(4)
        const tag = reader.readCard32();
        const pname = reader.readCard32();
        const webgl = glxState.tagToContext.get(tag)?.webgl;
        const vals = webgl ? webgl.getDoublev(pname) : [0];
        const tmp = new ArrayBuffer(8);
        const dv = new DataView(tmp);
        const bytes = new Uint8Array(tmp);
        server.sendToClient(
          client.id,
          writeGLXValueReply(seq, isLE, 8, vals, (w, v) => {
            dv.setFloat64(0, v, isLE);
            w.writeBytes(bytes);
          }),
        );
        return;
      }

      case 115: {
        // GetError
        const tag = reader.readCard32();
        const err = glxState.tagToContext.get(tag)?.webgl?.getError() ?? 0;
        const w = new BinaryWriter(32, isLE);
        w.writeCard8(1); w.writeCard8(0); w.writeCard16(seq); w.writeCard32(0);
        w.writeCard32(err);
        for (let i = 0; i < 20; i++) w.writeCard8(0);
        server.sendToClient(client.id, w.toUint8Array());
        return;
      }

      case 116: {
        // GetFloatv: tag(4), pname(4)
        const tag = reader.readCard32();
        const pname = reader.readCard32();
        const webgl = glxState.tagToContext.get(tag)?.webgl;
        const vals = webgl ? webgl.getFloatv(pname) : [1.0];
        const tmp = new ArrayBuffer(4);
        const dv = new DataView(tmp);
        const bytes = new Uint8Array(tmp);
        server.sendToClient(
          client.id,
          writeGLXValueReply(seq, isLE, 4, vals, (w, v) => {
            dv.setFloat32(0, v, isLE);
            w.writeBytes(bytes);
          }),
        );
        return;
      }

      case 117: {
        // GetIntegerv: tag(4), pname(4)
        const tag = reader.readCard32();
        const pname = reader.readCard32();
        const webgl = glxState.tagToContext.get(tag)?.webgl;
        let vals: number[];
        if (webgl) {
          vals = webgl.getIntegerv(pname);
        } else {
          let val = 16;
          if (pname === 0x0d33) val = 4096;      // GL_MAX_TEXTURE_SIZE
          else if (pname === 0x0d31) val = 8;    // GL_MAX_LIGHTS
          else if (pname === 0x0d36) val = 32;   // GL_MAX_MODELVIEW_STACK_DEPTH
          else if (pname === 0x0d38) val = 16;   // GL_MAX_PROJECTION_STACK_DEPTH
          vals = [val];
        }
        server.sendToClient(
          client.id,
          writeGLXValueReply(seq, isLE, 4, vals, (w, v) => w.writeInt32(v)),
        );
        return;
      }

      case 129: {
        // GetString: tag(4), name(4)
        reader.skip(4);
        const name = reader.readCard32();
        let str = '1.4 X-Svelte WebGL2';
        if (name === 0x1f00) str = 'X-Svelte'; // GL_VENDOR
        else if (name === 0x1f01) str = 'X-Svelte Browser WebGL2'; // GL_RENDERER
        else if (name === 0x1f03) str = GL_EXTENSIONS_STR; // GL_EXTENSIONS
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

      case 141: {
        // IsList: tag(4), list(4)
        const tag = reader.readCard32();
        const listId = reader.readCard32();
        const isList = glxState.tagToContext.get(tag)?.webgl?.isList(listId) ? 1 : 0;
        const w = new BinaryWriter(32, isLE);
        w.writeCard8(1); w.writeCard8(0); w.writeCard16(seq); w.writeCard32(0);
        w.writeCard32(isList);
        for (let i = 0; i < 20; i++) w.writeCard8(0);
        server.sendToClient(client.id, w.toUint8Array());
        return;
      }

      case 144: {
        // DeleteTextures: tag(4), n(4), textures[n]
        const tag = reader.readCard32();
        const n = reader.readInt32();
        const ids: number[] = [];
        for (let i = 0; i < n && reader.remaining() >= 4; i++) {
          ids.push(reader.readCard32());
        }
        glxState.tagToContext.get(tag)?.webgl?.deleteTextures(ids);
        return;
      }

      case 145: {
        // GenTextures: tag(4), n(4) -> always_array reply with n CARD32 texture IDs
        const tag = reader.readCard32();
        const n = Math.max(0, Math.min(reader.readInt32(), 65536));
        const webgl = glxState.tagToContext.get(tag)?.webgl;
        const ids: number[] = webgl
          ? webgl.genTextures(n)
          : Array.from({ length: n }, () => glxState.nextTextureId++);
        const w = new BinaryWriter(32 + ids.length * 4, isLE);
        w.writeCard8(1); w.writeCard8(0); w.writeCard16(seq);
        w.writeCard32(ids.length);
        w.writeCard32(0); // retval
        w.writeCard32(ids.length); // size
        for (let i = 0; i < 16; i++) w.writeCard8(0);
        for (const id of ids) w.writeCard32(id);
        server.sendToClient(client.id, w.toUint8Array());
        return;
      }

      case 146: {
        // IsTexture: tag(4), texture(4)
        const tag = reader.readCard32();
        const texId = reader.readCard32();
        const isTex = glxState.tagToContext.get(tag)?.webgl?.isTexture(texId) ? 1 : 0;
        const w = new BinaryWriter(32, isLE);
        w.writeCard8(1); w.writeCard8(0); w.writeCard16(seq); w.writeCard32(0);
        w.writeCard32(isTex);
        for (let i = 0; i < 20; i++) w.writeCard8(0);
        server.sendToClient(client.id, w.toUint8Array());
        return;
      }

      case 142: // Flush (void)
      case GLX_OPCODES.WaitGL:
      case GLX_OPCODES.WaitX:
      case GLX_OPCODES.CopyContext:
      case GLX_OPCODES.UseXFont:
      case GLX_OPCODES.VendorPrivate:
      case GLX_OPCODES.ChangeDrawableAttributes:
      case GLX_OPCODES.ClientInfo:
      case GLX_OPCODES.SetClientInfoARB:
      case GLX_OPCODES.SetClientInfo2ARB: {
        return;
      }

      default: {
        server.addLog(`GLX: unhandled opcode=${minorOpcode}`, 'x11');
        return;
      }
    }
  },
};
