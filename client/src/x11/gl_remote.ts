// Browser WebGL2 remote GPU executor for container EGL + OpenGL ES 3.0 apps over /ws/gl.
// Receives packed binary command batches from server/glshim via Go GLHub, executes 1:1 on
// the browser's WebGL2 GPU, and blits swapped surfaces directly onto the target X11Window.

import { decompress as zstdDecompress } from 'fzstd';
import type { X11Window } from './types';

export const GL_MSG_OPEN = 0x01;
export const GL_MSG_CLOSE = 0x02;
export const GL_MSG_CMD = 0x03;
export const GL_MSG_REPLY = 0x04;
export const GL_MSG_SWAP_ACK = 0x05;
export const GL_MSG_ZSTD = 0x09;

export const XSGL_OP = {
  CREATE_SURFACE: 0x0001,
  RESIZE_SURFACE: 0x0002,
  DESTROY_SURFACE: 0x0003,
  MAKE_CURRENT: 0x0004,
  SWAP_BUFFERS: 0x0005,
  DESTROY_CONTEXT: 0x0006,
  CREATE_WL_SURFACE: 0x0007,

  VIEWPORT: 0x0010,
  SCISSOR: 0x0011,
  CLEAR_COLOR: 0x0012,
  CLEAR_DEPTH: 0x0013,
  CLEAR_STENCIL: 0x0014,
  CLEAR: 0x0015,
  ENABLE: 0x0016,
  DISABLE: 0x0017,
  DEPTH_FUNC: 0x0018,
  DEPTH_MASK: 0x0019,
  DEPTH_RANGE: 0x001a,
  COLOR_MASK: 0x001b,
  CULL_FACE: 0x001c,
  FRONT_FACE: 0x001d,
  BLEND_FUNC: 0x001e,
  BLEND_FUNC_SEP: 0x001f,
  BLEND_EQ: 0x0020,
  BLEND_EQ_SEP: 0x0021,
  BLEND_COLOR: 0x0022,
  STENCIL_FUNC_SEP: 0x0023,
  STENCIL_OP_SEP: 0x0024,
  STENCIL_MASK_SEP: 0x0025,
  POLYGON_OFFSET: 0x0026,
  LINE_WIDTH: 0x0027,
  PIXEL_STOREI: 0x0028,
  HINT: 0x0029,
  FLUSH: 0x002a,

  BIND_BUFFER: 0x0030,
  DELETE_BUFFERS: 0x0031,
  BUFFER_DATA: 0x0032,
  BUFFER_SUB_DATA: 0x0033,
  BIND_VAO: 0x0034,
  DELETE_VAOS: 0x0035,
  BIND_BUFFER_BASE: 0x0036,
  BIND_BUFFER_RANGE: 0x0037,

  CREATE_SHADER: 0x0040,
  DELETE_SHADER: 0x0041,
  SHADER_SOURCE: 0x0042,
  COMPILE_SHADER: 0x0043,
  CREATE_PROGRAM: 0x0044,
  DELETE_PROGRAM: 0x0045,
  ATTACH_SHADER: 0x0046,
  DETACH_SHADER: 0x0047,
  BIND_ATTRIB_LOC: 0x0048,
  LINK_PROGRAM: 0x0049,
  USE_PROGRAM: 0x004a,
  UNIFORM_1FV: 0x004b,
  UNIFORM_2FV: 0x004c,
  UNIFORM_3FV: 0x004d,
  UNIFORM_4FV: 0x004e,
  UNIFORM_1IV: 0x004f,
  UNIFORM_2IV: 0x0050,
  UNIFORM_3IV: 0x0051,
  UNIFORM_4IV: 0x0052,
  UNIFORM_MAT2FV: 0x0053,
  UNIFORM_MAT3FV: 0x0054,
  UNIFORM_MAT4FV: 0x0055,
  UNIFORM_BLOCK_BIND: 0x0056,

  ENABLE_VAA: 0x0060,
  DISABLE_VAA: 0x0061,
  VERTEX_ATTRIB_PTR: 0x0062,
  VERTEX_ATTRIB_IPTR: 0x0063,
  VERTEX_ATTRIB_DIV: 0x0064,
  VERTEX_ATTRIB_4F: 0x0065,
  DRAW_ARRAYS: 0x0066,
  DRAW_ELEMENTS: 0x0067,
  DRAW_ARRAYS_INST: 0x0068,
  DRAW_ELEMENTS_INST: 0x0069,

  ACTIVE_TEXTURE: 0x0070,
  BIND_TEXTURE: 0x0071,
  DELETE_TEXTURES: 0x0072,
  TEX_PARAM_I: 0x0073,
  TEX_PARAM_F: 0x0074,
  TEX_IMAGE_2D: 0x0075,
  TEX_SUB_IMAGE_2D: 0x0076,
  TEX_STORAGE_2D: 0x0077,
  GENERATE_MIPMAP: 0x0078,
  COPY_TEX_SUB_2D: 0x0079,

  BIND_FRAMEBUFFER: 0x0080,
  DELETE_FRAMEBUFFERS: 0x0081,
  BIND_RENDERBUFFER: 0x0082,
  DELETE_RENDERBUFFERS: 0x0083,
  RB_STORAGE: 0x0084,
  FB_TEXTURE_2D: 0x0085,
  FB_RENDERBUFFER: 0x0086,
  BLIT_FRAMEBUFFER: 0x0087,
  DRAW_BUFFERS: 0x0088,
  READ_BUFFER: 0x0089,

  FINISH: 0x00f0,
  GET_ERROR: 0x00f1,
  GET_UNIFORM_LOC: 0x00f2,
  GET_ATTRIB_LOC: 0x00f3,
  GET_UNIFORM_BLK_IDX: 0x00f4,
  GET_SHADER_IV: 0x00f5,
  GET_SHADER_LOG: 0x00f6,
  GET_PROGRAM_IV: 0x00f7,
  GET_PROGRAM_LOG: 0x00f8,
  CHECK_FB_STATUS: 0x00f9,
  READ_PIXELS: 0x00fa,
  GET_INTEGER: 0x00fb,
  GET_STRING: 0x00fc,
} as const;

const WS_SESSION_PROTOCOL_PREFIX = 'x-svelte-sid.';
const textDecoder = new TextDecoder();
const textEncoder = new TextEncoder();

export function deriveGlWsUrl(x11WsUrl: string): string {
  try {
    const u = new URL(x11WsUrl);
    u.search = '';
    if (u.pathname.endsWith('/ws')) {
      u.pathname = `${u.pathname}/gl`;
    } else if (!u.pathname.endsWith('/ws/gl')) {
      u.pathname = `${u.pathname.replace(/\/+$/, '')}/ws/gl`;
    }
    return u.toString();
  } catch {
    const clean = x11WsUrl.split('?')[0].replace(/\/+$/, '');
    return clean.endsWith('/ws') ? `${clean}/gl` : `${clean}/ws/gl`;
  }
}

interface RemoteSurface {
  id: number;
  x11WinId: number;
  wlPid?: number;
  wlSurfaceId?: number;
  width: number;
  height: number;
}

export type WindowLookup = (x11WinId: number) => X11Window | undefined;
export type WaylandWindowLookup = (pid: number, wlSurfaceId: number) => X11Window | undefined;
export type ReplySender = (frame: Uint8Array<ArrayBuffer>) => void;

function buildSwapAckFrame(connId: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(5);
  out[0] = GL_MSG_SWAP_ACK;
  new DataView(out.buffer).setUint32(1, connId, true);
  return out;
}

function batchHasSyncQuery(batch: Uint8Array): boolean {
  const dv = new DataView(batch.buffer, batch.byteOffset, batch.byteLength);
  let off = 0;
  while (off + 6 <= batch.byteLength) {
    const op = dv.getUint16(off, true);
    const argLen = dv.getUint32(off + 2, true);
    if (off + 6 + argLen > batch.byteLength) break;
    if (op >= 0x00f0) return true;
    off += 6 + argLen;
  }
  return false;
}

function buildReplyFrame(connId: number, reqId: number, status: number, payload?: Uint8Array): Uint8Array<ArrayBuffer> {
  const plen = payload ? payload.byteLength : 0;
  const out = new Uint8Array(13 + plen);
  const dv = new DataView(out.buffer);
  out[0] = GL_MSG_REPLY;
  dv.setUint32(1, connId, true);
  dv.setUint32(5, reqId, true);
  dv.setUint32(9, status, true);
  if (payload && plen > 0) out.set(payload, 13);
  return out;
}

function u32Bytes(v: number): Uint8Array {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, v >>> 0, true);
  return b;
}

function i32Bytes(v: number): Uint8Array {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setInt32(0, v | 0, true);
  return b;
}

function strPayload(s: string): Uint8Array {
  const enc = textEncoder.encode(s);
  const out = new Uint8Array(4 + enc.byteLength);
  new DataView(out.buffer).setUint32(0, enc.byteLength, true);
  out.set(enc, 4);
  return out;
}

function makeTypedPixelView(type: number, slice: Uint8Array): ArrayBufferView {
  // Ensure aligned buffer copy for multi-byte typed arrays
  if (type === 0x1406) { // GL_FLOAT
    const copy = slice.slice();
    return new Float32Array(copy.buffer);
  }
  if (type === 0x1403 || type === 0x8033 || type === 0x8034 || type === 0x8363 || type === 0x140b) {
    const copy = slice.slice();
    return new Uint16Array(copy.buffer);
  }
  if (type === 0x1402) {
    const copy = slice.slice();
    return new Int16Array(copy.buffer);
  }
  if (type === 0x1405) {
    const copy = slice.slice();
    return new Uint32Array(copy.buffer);
  }
  if (type === 0x1404) {
    const copy = slice.slice();
    return new Int32Array(copy.buffer);
  }
  return slice;
}

// One WebGL2 execution context per container EGL/GLES3 Unix connection.
export class RemoteGLSession {
  public readonly connId: number;
  public canvas: HTMLCanvasElement | null = null;
  private gl: WebGL2RenderingContext | null = null;

  private surfaces = new Map<number, RemoteSurface>();
  private currentDrawSurfaceId = 0;

  private buffers = new Map<number, WebGLBuffer>();
  private vaos = new Map<number, WebGLVertexArrayObject>();
  private shaders = new Map<number, WebGLShader>();
  private programs = new Map<number, WebGLProgram>();
  private textures = new Map<number, WebGLTexture>();
  private framebuffers = new Map<number, WebGLFramebuffer>();
  private renderbuffers = new Map<number, WebGLRenderbuffer>();
  private uniformLocs = new Map<number, WebGLUniformLocation>();
  private nextUniformLocId = 1;
  private mountedWinId = 0;
  private pendingBatches: Uint8Array[] = [];
  private rafHandle: number | null = null;
  private scratchF32 = new Float32Array(16);
  private scratchI32 = new Int32Array(4);

  constructor(
    connId: number,
    private readonly getWindow: WindowLookup,
    private readonly sendReply: ReplySender,
    mockGl?: WebGL2RenderingContext | null,
    private readonly getWaylandWindow?: WaylandWindowLookup,
  ) {
    this.connId = connId;
    if (mockGl !== undefined) {
      this.gl = mockGl;
    } else {
      this.initCanvas(640, 480);
    }
  }

  private initCanvas(w: number, h: number) {
    if (typeof document === 'undefined') return;
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, w);
    canvas.height = Math.max(1, h);
    canvas.style.position = 'absolute';
    canvas.style.left = '0';
    canvas.style.top = '0';
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    canvas.style.display = 'block';
    canvas.style.pointerEvents = 'none';
    const gl = canvas.getContext('webgl2', {
      alpha: true,
      depth: true,
      stencil: true,
      antialias: true,
      preserveDrawingBuffer: false,
    }) as WebGL2RenderingContext | null;
    if (!gl) return;
    this.canvas = canvas;
    this.gl = gl;
  }

  // Mount the WebGL2 canvas directly into the X11 window container so the browser
  // GPU compositor presents frames zero-copy without ctx2d.drawImage readbacks.
  private attachToWindow(win: X11Window) {
    if (!this.canvas || !win.canvas) return;
    const parent = win.canvas.parentElement;
    if (parent && this.canvas.parentElement !== parent) {
      parent.appendChild(this.canvas);
      this.mountedWinId = win.id;
    }
    this.canvas.style.width = `${win.width}px`;
    this.canvas.style.height = `${win.height}px`;
  }

  private ensureSize(w: number, h: number) {
    if (!this.canvas || w <= 0 || h <= 0) return;
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
  }

  private getOrCreateBuffer(id: number): WebGLBuffer | null {
    if (id === 0 || !this.gl) return null;
    let b = this.buffers.get(id);
    if (!b) {
      const created = this.gl.createBuffer();
      if (!created) return null;
      b = created;
      this.buffers.set(id, b);
    }
    return b;
  }

  private getOrCreateVao(id: number): WebGLVertexArrayObject | null {
    if (id === 0 || !this.gl) return null;
    let v = this.vaos.get(id);
    if (!v) {
      const created = this.gl.createVertexArray();
      if (!created) return null;
      v = created;
      this.vaos.set(id, v);
    }
    return v;
  }

  private getOrCreateTexture(id: number): WebGLTexture | null {
    if (id === 0 || !this.gl) return null;
    let t = this.textures.get(id);
    if (!t) {
      const created = this.gl.createTexture();
      if (!created) return null;
      t = created;
      this.textures.set(id, t);
    }
    return t;
  }

  private getOrCreateFramebuffer(id: number): WebGLFramebuffer | null {
    if (id === 0 || !this.gl) return null;
    let fb = this.framebuffers.get(id);
    if (!fb) {
      const created = this.gl.createFramebuffer();
      if (!created) return null;
      fb = created;
      this.framebuffers.set(id, fb);
    }
    return fb;
  }

  private getOrCreateRenderbuffer(id: number): WebGLRenderbuffer | null {
    if (id === 0 || !this.gl) return null;
    let rb = this.renderbuffers.get(id);
    if (!rb) {
      const created = this.gl.createRenderbuffer();
      if (!created) return null;
      rb = created;
      this.renderbuffers.set(id, rb);
    }
    return rb;
  }

  public enqueueBatch(batch: Uint8Array) {
    // Sync queries (shader compile status, uniform locations, ReadPixels) execute
    // immediately after draining queued commands; pure draw frames run on rAF so
    // incoming WebSocket traffic never starves the browser compositor.
    if (batchHasSyncQuery(batch) || typeof requestAnimationFrame !== 'function') {
      this.flushPendingBatches();
      this.executeBatch(batch);
      return;
    }
    this.pendingBatches.push(batch);
    if (this.rafHandle === null) {
      this.rafHandle = requestAnimationFrame(() => {
        this.rafHandle = null;
        this.flushPendingBatches();
      });
    }
  }

  private flushPendingBatches() {
    if (this.rafHandle !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.rafHandle);
      this.rafHandle = null;
    }
    if (this.pendingBatches.length === 0) return;
    const batches = this.pendingBatches;
    this.pendingBatches = [];
    // Present at most one SwapBuffers per rAF: execute every batch so state/buffers
    // stay consistent, while ensuring the browser compositor paints every vsync.
    for (const b of batches) {
      this.executeBatch(b);
    }
  }

  private resolveSurfaceWindow(s: RemoteSurface): X11Window | undefined {
    if (s.wlSurfaceId && this.getWaylandWindow) {
      return this.getWaylandWindow(s.wlPid ?? 0, s.wlSurfaceId);
    }
    if (s.x11WinId) {
      return this.getWindow(s.x11WinId);
    }
    return undefined;
  }

  private syncCurrentSurface() {
    const s = this.surfaces.get(this.currentDrawSurfaceId);
    if (!s) return;
    const win = this.resolveSurfaceWindow(s);
    if (!win) return;
    this.attachToWindow(win);
    this.ensureSize(s.width || win.width, s.height || win.height);
  }

  public executeBatch(batch: Uint8Array) {
    this.syncCurrentSurface();
    const dv = new DataView(batch.buffer, batch.byteOffset, batch.byteLength);
    let off = 0;
    while (off + 6 <= batch.byteLength) {
      const op = dv.getUint16(off, true);
      const argLen = dv.getUint32(off + 2, true);
      const argOff = off + 6;
      if (argOff + argLen > batch.byteLength) break;
      this.executeCommand(op, dv, batch, argOff, argLen);
      off = argOff + argLen;
    }
  }

  private executeCommand(op: number, dv: DataView, buf: Uint8Array, a: number, len: number) {
    const gl = this.gl;
    const u8 = (o: number) => dv.getUint8(a + o);
    const u32 = (o: number) => dv.getUint32(a + o, true);
    const i32 = (o: number) => dv.getInt32(a + o, true);
    const f32 = (o: number) => dv.getFloat32(a + o, true);

    switch (op) {
      // --- Lifecycle / EGL ---
      case XSGL_OP.CREATE_SURFACE: {
        const id = u32(0), x11WinId = u32(4), width = u32(8), height = u32(12);
        const s: RemoteSurface = { id, x11WinId, width, height };
        this.surfaces.set(id, s);
        const win = this.resolveSurfaceWindow(s);
        if (win) this.attachToWindow(win);
        this.ensureSize(width || win?.width || 640, height || win?.height || 480);
        return;
      }
      case XSGL_OP.CREATE_WL_SURFACE: {
        const id = u32(0), wlPid = u32(4), wlSurfaceId = u32(8), width = u32(12), height = u32(16);
        const s: RemoteSurface = { id, x11WinId: 0, wlPid, wlSurfaceId, width, height };
        this.surfaces.set(id, s);
        const win = this.resolveSurfaceWindow(s);
        if (win) this.attachToWindow(win);
        this.ensureSize(width || win?.width || 640, height || win?.height || 480);
        return;
      }
      case XSGL_OP.RESIZE_SURFACE: {
        const s = this.surfaces.get(u32(0));
        if (s) {
          s.width = u32(4);
          s.height = u32(8);
          this.ensureSize(s.width, s.height);
        }
        return;
      }
      case XSGL_OP.DESTROY_SURFACE: {
        const id = u32(0);
        const s = this.surfaces.get(id);
        const targetWinId = s ? (this.resolveSurfaceWindow(s)?.id ?? s.x11WinId) : 0;
        if (targetWinId && targetWinId === this.mountedWinId && this.canvas?.parentElement) {
          this.canvas.remove();
          this.mountedWinId = 0;
        }
        this.surfaces.delete(id);
        return;
      }
      case XSGL_OP.MAKE_CURRENT: {
        this.currentDrawSurfaceId = u32(0);
        const s = this.surfaces.get(this.currentDrawSurfaceId);
        if (s) {
          const win = this.resolveSurfaceWindow(s);
          if (win) this.attachToWindow(win);
          this.ensureSize(s.width || win?.width || 640, s.height || win?.height || 480);
        }
        return;
      }
      case XSGL_OP.SWAP_BUFFERS: {
        const surfId = u32(0);
        const s = this.surfaces.get(surfId) || this.surfaces.get(this.currentDrawSurfaceId);
        if (s) {
          const win = this.resolveSurfaceWindow(s);
          if (win) this.attachToWindow(win);
        }
        this.sendReply(buildSwapAckFrame(this.connId));
        return;
      }
      case XSGL_OP.DESTROY_CONTEXT:
        return;

      // --- Sync Queries (always reply even if headless / no WebGL2) ---
      case XSGL_OP.FINISH: {
        const reqId = u32(0);
        gl?.finish();
        this.sendReply(buildReplyFrame(this.connId, reqId, 0));
        return;
      }
      case XSGL_OP.GET_ERROR: {
        const reqId = u32(0);
        const err = gl ? gl.getError() : 0;
        this.sendReply(buildReplyFrame(this.connId, reqId, 0, u32Bytes(err)));
        return;
      }
      case XSGL_OP.GET_UNIFORM_LOC: {
        const reqId = u32(0), progId = u32(4), nlen = u32(8);
        const name = textDecoder.decode(buf.subarray(a + 12, a + 12 + nlen));
        const prog = this.programs.get(progId);
        let locId = -1;
        if (gl && prog) {
          const loc = gl.getUniformLocation(prog, name);
          if (loc !== null) {
            locId = this.nextUniformLocId++;
            this.uniformLocs.set(locId, loc);
          }
        }
        this.sendReply(buildReplyFrame(this.connId, reqId, 0, i32Bytes(locId)));
        return;
      }
      case XSGL_OP.GET_ATTRIB_LOC: {
        const reqId = u32(0), progId = u32(4), nlen = u32(8);
        const name = textDecoder.decode(buf.subarray(a + 12, a + 12 + nlen));
        const prog = this.programs.get(progId);
        const loc = gl && prog ? gl.getAttribLocation(prog, name) : -1;
        this.sendReply(buildReplyFrame(this.connId, reqId, 0, i32Bytes(loc)));
        return;
      }
      case XSGL_OP.GET_UNIFORM_BLK_IDX: {
        const reqId = u32(0), progId = u32(4), nlen = u32(8);
        const name = textDecoder.decode(buf.subarray(a + 12, a + 12 + nlen));
        const prog = this.programs.get(progId);
        const idx = gl && prog ? gl.getUniformBlockIndex(prog, name) : 0xffffffff;
        this.sendReply(buildReplyFrame(this.connId, reqId, 0, u32Bytes(idx)));
        return;
      }
      case XSGL_OP.GET_SHADER_IV: {
        const reqId = u32(0), shId = u32(4), pname = u32(8);
        const sh = this.shaders.get(shId);
        let val = 0;
        if (gl && sh) {
          if (pname === 0x8b84) { // GL_INFO_LOG_LENGTH
            const log = gl.getShaderInfoLog(sh) ?? '';
            val = log.length > 0 ? log.length + 1 : 0;
          } else {
            const r = gl.getShaderParameter(sh, pname);
            val = typeof r === 'boolean' ? (r ? 1 : 0) : Number(r ?? 0);
          }
        }
        this.sendReply(buildReplyFrame(this.connId, reqId, 0, i32Bytes(val)));
        return;
      }
      case XSGL_OP.GET_SHADER_LOG: {
        const reqId = u32(0), shId = u32(4);
        const sh = this.shaders.get(shId);
        const log = gl && sh ? (gl.getShaderInfoLog(sh) ?? '') : '';
        this.sendReply(buildReplyFrame(this.connId, reqId, 0, strPayload(log)));
        return;
      }
      case XSGL_OP.GET_PROGRAM_IV: {
        const reqId = u32(0), progId = u32(4), pname = u32(8);
        const prog = this.programs.get(progId);
        let val = 0;
        if (gl && prog) {
          if (pname === 0x8b84) { // GL_INFO_LOG_LENGTH
            const log = gl.getProgramInfoLog(prog) ?? '';
            val = log.length > 0 ? log.length + 1 : 0;
          } else {
            const r = gl.getProgramParameter(prog, pname);
            val = typeof r === 'boolean' ? (r ? 1 : 0) : Number(r ?? 0);
          }
        }
        this.sendReply(buildReplyFrame(this.connId, reqId, 0, i32Bytes(val)));
        return;
      }
      case XSGL_OP.GET_PROGRAM_LOG: {
        const reqId = u32(0), progId = u32(4);
        const prog = this.programs.get(progId);
        const log = gl && prog ? (gl.getProgramInfoLog(prog) ?? '') : '';
        this.sendReply(buildReplyFrame(this.connId, reqId, 0, strPayload(log)));
        return;
      }
      case XSGL_OP.CHECK_FB_STATUS: {
        const reqId = u32(0), target = u32(4);
        const status = gl ? gl.checkFramebufferStatus(target) : 0x8cd5;
        this.sendReply(buildReplyFrame(this.connId, reqId, 0, u32Bytes(status)));
        return;
      }
      case XSGL_OP.READ_PIXELS: {
        const reqId = u32(0), x = i32(4), y = i32(8), w = i32(12), h = i32(16), fmt = u32(20), typ = u32(24);
        const comps = fmt === 0x1907 ? 3 : fmt === 0x1906 || fmt === 0x1903 ? 1 : 4;
        const out = new Uint8Array(Math.max(0, w) * Math.max(0, h) * comps);
        if (gl && w > 0 && h > 0) {
          if (fmt === gl.RGBA && typ === gl.UNSIGNED_BYTE) {
            gl.readPixels(x, y, w, h, gl.RGBA, gl.UNSIGNED_BYTE, out);
          } else {
            const rgba = new Uint8Array(w * h * 4);
            gl.readPixels(x, y, w, h, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
            for (let p = 0; p < w * h; p++) {
              for (let c = 0; c < comps; c++) out[p * comps + c] = rgba[p * 4 + c];
            }
          }
        }
        this.sendReply(buildReplyFrame(this.connId, reqId, 0, out));
        return;
      }
      case XSGL_OP.GET_INTEGER: {
        const reqId = u32(0), pname = u32(4);
        const raw = gl ? gl.getParameter(pname) : 0;
        let vals: number[];
        if (ArrayBuffer.isView(raw)) {
          vals = Array.from(raw as unknown as ArrayLike<number>);
        } else if (typeof raw === 'boolean') {
          vals = [raw ? 1 : 0];
        } else {
          vals = [Number(raw ?? 0)];
        }
        const out = new Uint8Array(4 + vals.length * 4);
        const odv = new DataView(out.buffer);
        odv.setUint32(0, vals.length, true);
        vals.forEach((v, i) => odv.setInt32(4 + i * 4, v | 0, true));
        this.sendReply(buildReplyFrame(this.connId, reqId, 0, out));
        return;
      }
      case XSGL_OP.GET_STRING: {
        const reqId = u32(0), name = u32(4);
        const s = gl ? String(gl.getParameter(name) ?? '') : 'X-Svelte WebGL2';
        this.sendReply(buildReplyFrame(this.connId, reqId, 0, strPayload(s)));
        return;
      }
    }

    if (!gl) return;

    switch (op) {
      // --- Core State ---
      case XSGL_OP.VIEWPORT: gl.viewport(i32(0), i32(4), i32(8), i32(12)); break;
      case XSGL_OP.SCISSOR: gl.scissor(i32(0), i32(4), i32(8), i32(12)); break;
      case XSGL_OP.CLEAR_COLOR: gl.clearColor(f32(0), f32(4), f32(8), f32(12)); break;
      case XSGL_OP.CLEAR_DEPTH: gl.clearDepth(f32(0)); break;
      case XSGL_OP.CLEAR_STENCIL: gl.clearStencil(i32(0)); break;
      case XSGL_OP.CLEAR: gl.clear(u32(0)); break;
      case XSGL_OP.ENABLE: gl.enable(u32(0)); break;
      case XSGL_OP.DISABLE: gl.disable(u32(0)); break;
      case XSGL_OP.DEPTH_FUNC: gl.depthFunc(u32(0)); break;
      case XSGL_OP.DEPTH_MASK: gl.depthMask(u8(0) !== 0); break;
      case XSGL_OP.DEPTH_RANGE: gl.depthRange(f32(0), f32(4)); break;
      case XSGL_OP.COLOR_MASK: gl.colorMask(u8(0) !== 0, u8(1) !== 0, u8(2) !== 0, u8(3) !== 0); break;
      case XSGL_OP.CULL_FACE: gl.cullFace(u32(0)); break;
      case XSGL_OP.FRONT_FACE: gl.frontFace(u32(0)); break;
      case XSGL_OP.BLEND_FUNC: gl.blendFunc(u32(0), u32(4)); break;
      case XSGL_OP.BLEND_FUNC_SEP: gl.blendFuncSeparate(u32(0), u32(4), u32(8), u32(12)); break;
      case XSGL_OP.BLEND_EQ: gl.blendEquation(u32(0)); break;
      case XSGL_OP.BLEND_EQ_SEP: gl.blendEquationSeparate(u32(0), u32(4)); break;
      case XSGL_OP.BLEND_COLOR: gl.blendColor(f32(0), f32(4), f32(8), f32(12)); break;
      case XSGL_OP.STENCIL_FUNC_SEP: gl.stencilFuncSeparate(u32(0), u32(4), i32(8), u32(12)); break;
      case XSGL_OP.STENCIL_OP_SEP: gl.stencilOpSeparate(u32(0), u32(4), u32(8), u32(12)); break;
      case XSGL_OP.STENCIL_MASK_SEP: gl.stencilMaskSeparate(u32(0), u32(4)); break;
      case XSGL_OP.POLYGON_OFFSET: gl.polygonOffset(f32(0), f32(4)); break;
      case XSGL_OP.LINE_WIDTH: gl.lineWidth(Math.max(1, f32(0))); break;
      case XSGL_OP.PIXEL_STOREI: gl.pixelStorei(u32(0), i32(4)); break;
      case XSGL_OP.HINT: gl.hint(u32(0), u32(4)); break;
      case XSGL_OP.FLUSH: gl.flush(); break;

      // --- Buffers & VAOs ---
      case XSGL_OP.BIND_BUFFER:
        gl.bindBuffer(u32(0), this.getOrCreateBuffer(u32(4)));
        break;
      case XSGL_OP.DELETE_BUFFERS: {
        const n = u32(0);
        for (let i = 0; i < n && 4 + i * 4 + 4 <= len; i++) {
          const id = u32(4 + i * 4);
          const b = this.buffers.get(id);
          if (b) { gl.deleteBuffer(b); this.buffers.delete(id); }
        }
        break;
      }
      case XSGL_OP.BUFFER_DATA: {
        const target = u32(0), size = u32(4), usage = u32(8), hasData = u8(12);
        if (hasData && 13 + size <= len) {
          gl.bufferData(target, buf.subarray(a + 13, a + 13 + size), usage);
        } else {
          gl.bufferData(target, size, usage);
        }
        break;
      }
      case XSGL_OP.BUFFER_SUB_DATA: {
        const target = u32(0), offset = u32(4), size = u32(8);
        if (12 + size <= len) {
          gl.bufferSubData(target, offset, buf.subarray(a + 12, a + 12 + size));
        }
        break;
      }
      case XSGL_OP.BIND_VAO:
        gl.bindVertexArray(this.getOrCreateVao(u32(0)));
        break;
      case XSGL_OP.DELETE_VAOS: {
        const n = u32(0);
        for (let i = 0; i < n && 4 + i * 4 + 4 <= len; i++) {
          const id = u32(4 + i * 4);
          const v = this.vaos.get(id);
          if (v) { gl.deleteVertexArray(v); this.vaos.delete(id); }
        }
        break;
      }
      case XSGL_OP.BIND_BUFFER_BASE:
        gl.bindBufferBase(u32(0), u32(4), this.getOrCreateBuffer(u32(8)));
        break;
      case XSGL_OP.BIND_BUFFER_RANGE:
        gl.bindBufferRange(u32(0), u32(4), this.getOrCreateBuffer(u32(8)), u32(12), u32(16));
        break;

      // --- Shaders & Programs ---
      case XSGL_OP.CREATE_SHADER: {
        const id = u32(0), type = u32(4);
        const sh = gl.createShader(type);
        if (sh) this.shaders.set(id, sh);
        break;
      }
      case XSGL_OP.DELETE_SHADER: {
        const id = u32(0);
        const sh = this.shaders.get(id);
        if (sh) { gl.deleteShader(sh); this.shaders.delete(id); }
        break;
      }
      case XSGL_OP.SHADER_SOURCE: {
        const id = u32(0), slen = u32(4);
        const sh = this.shaders.get(id);
        if (sh && 8 + slen <= len) {
          gl.shaderSource(sh, textDecoder.decode(buf.subarray(a + 8, a + 8 + slen)));
        }
        break;
      }
      case XSGL_OP.COMPILE_SHADER: {
        const sh = this.shaders.get(u32(0));
        if (sh) gl.compileShader(sh);
        break;
      }
      case XSGL_OP.CREATE_PROGRAM: {
        const prog = gl.createProgram();
        if (prog) this.programs.set(u32(0), prog);
        break;
      }
      case XSGL_OP.DELETE_PROGRAM: {
        const id = u32(0);
        const p = this.programs.get(id);
        if (p) { gl.deleteProgram(p); this.programs.delete(id); }
        break;
      }
      case XSGL_OP.ATTACH_SHADER: {
        const p = this.programs.get(u32(0)), s = this.shaders.get(u32(4));
        if (p && s) gl.attachShader(p, s);
        break;
      }
      case XSGL_OP.DETACH_SHADER: {
        const p = this.programs.get(u32(0)), s = this.shaders.get(u32(4));
        if (p && s) gl.detachShader(p, s);
        break;
      }
      case XSGL_OP.BIND_ATTRIB_LOC: {
        const p = this.programs.get(u32(0)), idx = u32(4), nlen = u32(8);
        if (p && 12 + nlen <= len) {
          gl.bindAttribLocation(p, idx, textDecoder.decode(buf.subarray(a + 12, a + 12 + nlen)));
        }
        break;
      }
      case XSGL_OP.LINK_PROGRAM: {
        const p = this.programs.get(u32(0));
        if (p) gl.linkProgram(p);
        break;
      }
      case XSGL_OP.USE_PROGRAM: {
        const id = u32(0);
        gl.useProgram(id ? (this.programs.get(id) ?? null) : null);
        break;
      }
      case XSGL_OP.UNIFORM_1FV:
      case XSGL_OP.UNIFORM_2FV:
      case XSGL_OP.UNIFORM_3FV:
      case XSGL_OP.UNIFORM_4FV: {
        const loc = this.uniformLocs.get(i32(0));
        const count = i32(4);
        const comps = op - XSGL_OP.UNIFORM_1FV + 1;
        const total = count * comps;
        if (loc && count > 0 && 8 + total * 4 <= len) {
          let arr: Float32Array;
          if (total <= 16) {
            for (let k = 0; k < total; k++) this.scratchF32[k] = dv.getFloat32(a + 8 + k * 4, true);
            arr = this.scratchF32.subarray(0, total);
          } else {
            arr = new Float32Array(buf.slice(a + 8, a + 8 + total * 4).buffer);
          }
          if (comps === 1) gl.uniform1fv(loc, arr);
          else if (comps === 2) gl.uniform2fv(loc, arr);
          else if (comps === 3) gl.uniform3fv(loc, arr);
          else gl.uniform4fv(loc, arr);
        }
        break;
      }
      case XSGL_OP.UNIFORM_1IV:
      case XSGL_OP.UNIFORM_2IV:
      case XSGL_OP.UNIFORM_3IV:
      case XSGL_OP.UNIFORM_4IV: {
        const loc = this.uniformLocs.get(i32(0));
        const count = i32(4);
        const comps = op - XSGL_OP.UNIFORM_1IV + 1;
        const total = count * comps;
        if (loc && count > 0 && 8 + total * 4 <= len) {
          let arr: Int32Array;
          if (total <= 4) {
            for (let k = 0; k < total; k++) this.scratchI32[k] = dv.getInt32(a + 8 + k * 4, true);
            arr = this.scratchI32.subarray(0, total);
          } else {
            arr = new Int32Array(buf.slice(a + 8, a + 8 + total * 4).buffer);
          }
          if (comps === 1) gl.uniform1iv(loc, arr);
          else if (comps === 2) gl.uniform2iv(loc, arr);
          else if (comps === 3) gl.uniform3iv(loc, arr);
          else gl.uniform4iv(loc, arr);
        }
        break;
      }
      case XSGL_OP.UNIFORM_MAT2FV:
      case XSGL_OP.UNIFORM_MAT3FV:
      case XSGL_OP.UNIFORM_MAT4FV: {
        const loc = this.uniformLocs.get(i32(0));
        const count = i32(4);
        const transpose = u8(8) !== 0;
        const elems = op === XSGL_OP.UNIFORM_MAT2FV ? 4 : op === XSGL_OP.UNIFORM_MAT3FV ? 9 : 16;
        const total = count * elems;
        if (loc && count > 0 && 9 + total * 4 <= len) {
          let arr: Float32Array;
          if (total <= 16) {
            for (let k = 0; k < total; k++) this.scratchF32[k] = dv.getFloat32(a + 9 + k * 4, true);
            arr = this.scratchF32.subarray(0, total);
          } else {
            arr = new Float32Array(buf.slice(a + 9, a + 9 + total * 4).buffer);
          }
          if (elems === 4) gl.uniformMatrix2fv(loc, transpose, arr);
          else if (elems === 9) gl.uniformMatrix3fv(loc, transpose, arr);
          else gl.uniformMatrix4fv(loc, transpose, arr);
        }
        break;
      }
      case XSGL_OP.UNIFORM_BLOCK_BIND: {
        const p = this.programs.get(u32(0));
        if (p) gl.uniformBlockBinding(p, u32(4), u32(8));
        break;
      }

      // --- Vertex Attributes & Drawing ---
      case XSGL_OP.ENABLE_VAA: gl.enableVertexAttribArray(u32(0)); break;
      case XSGL_OP.DISABLE_VAA: gl.disableVertexAttribArray(u32(0)); break;
      case XSGL_OP.VERTEX_ATTRIB_PTR:
        gl.vertexAttribPointer(u32(0), i32(4), u32(8), u8(12) !== 0, i32(13), u32(17));
        break;
      case XSGL_OP.VERTEX_ATTRIB_IPTR:
        gl.vertexAttribIPointer(u32(0), i32(4), u32(8), i32(12), u32(16));
        break;
      case XSGL_OP.VERTEX_ATTRIB_DIV: gl.vertexAttribDivisor(u32(0), u32(4)); break;
      case XSGL_OP.VERTEX_ATTRIB_4F: gl.vertexAttrib4f(u32(0), f32(4), f32(8), f32(12), f32(16)); break;
      case XSGL_OP.DRAW_ARRAYS: gl.drawArrays(u32(0), i32(4), i32(8)); break;
      case XSGL_OP.DRAW_ELEMENTS: gl.drawElements(u32(0), i32(4), u32(8), u32(12)); break;
      case XSGL_OP.DRAW_ARRAYS_INST: gl.drawArraysInstanced(u32(0), i32(4), i32(8), i32(12)); break;
      case XSGL_OP.DRAW_ELEMENTS_INST: gl.drawElementsInstanced(u32(0), i32(4), u32(8), u32(12), i32(16)); break;

      // --- Textures ---
      case XSGL_OP.ACTIVE_TEXTURE: gl.activeTexture(u32(0)); break;
      case XSGL_OP.BIND_TEXTURE:
        gl.bindTexture(u32(0), this.getOrCreateTexture(u32(4)));
        break;
      case XSGL_OP.DELETE_TEXTURES: {
        const n = u32(0);
        for (let i = 0; i < n && 4 + i * 4 + 4 <= len; i++) {
          const id = u32(4 + i * 4);
          const t = this.textures.get(id);
          if (t) { gl.deleteTexture(t); this.textures.delete(id); }
        }
        break;
      }
      case XSGL_OP.TEX_PARAM_I: gl.texParameteri(u32(0), u32(4), i32(8)); break;
      case XSGL_OP.TEX_PARAM_F: gl.texParameterf(u32(0), u32(4), f32(8)); break;
      case XSGL_OP.TEX_IMAGE_2D: {
        const target = u32(0), level = i32(4), internalFmt = i32(8), w = i32(12), h = i32(16);
        const border = i32(20), fmt = u32(24), typ = u32(28), dlen = u32(32);
        const pixels = dlen > 0 && 36 + dlen <= len
          ? makeTypedPixelView(typ, buf.subarray(a + 36, a + 36 + dlen))
          : null;
        gl.texImage2D(target, level, internalFmt, w, h, border, fmt, typ, pixels);
        break;
      }
      case XSGL_OP.TEX_SUB_IMAGE_2D: {
        const target = u32(0), level = i32(4), xoff = i32(8), yoff = i32(12), w = i32(16), h = i32(20);
        const fmt = u32(24), typ = u32(28), dlen = u32(32);
        if (dlen > 0 && 36 + dlen <= len) {
          gl.texSubImage2D(target, level, xoff, yoff, w, h, fmt, typ, makeTypedPixelView(typ, buf.subarray(a + 36, a + 36 + dlen)));
        }
        break;
      }
      case XSGL_OP.TEX_STORAGE_2D:
        gl.texStorage2D(u32(0), i32(4), u32(8), i32(12), i32(16));
        break;
      case XSGL_OP.GENERATE_MIPMAP: gl.generateMipmap(u32(0)); break;
      case XSGL_OP.COPY_TEX_SUB_2D:
        gl.copyTexSubImage2D(u32(0), i32(4), i32(8), i32(12), i32(16), i32(20), i32(24), i32(28));
        break;

      // --- Framebuffers & Renderbuffers ---
      case XSGL_OP.BIND_FRAMEBUFFER:
        gl.bindFramebuffer(u32(0), this.getOrCreateFramebuffer(u32(4)));
        break;
      case XSGL_OP.DELETE_FRAMEBUFFERS: {
        const n = u32(0);
        for (let i = 0; i < n && 4 + i * 4 + 4 <= len; i++) {
          const id = u32(4 + i * 4);
          const fb = this.framebuffers.get(id);
          if (fb) { gl.deleteFramebuffer(fb); this.framebuffers.delete(id); }
        }
        break;
      }
      case XSGL_OP.BIND_RENDERBUFFER:
        gl.bindRenderbuffer(u32(0), this.getOrCreateRenderbuffer(u32(4)));
        break;
      case XSGL_OP.DELETE_RENDERBUFFERS: {
        const n = u32(0);
        for (let i = 0; i < n && 4 + i * 4 + 4 <= len; i++) {
          const id = u32(4 + i * 4);
          const rb = this.renderbuffers.get(id);
          if (rb) { gl.deleteRenderbuffer(rb); this.renderbuffers.delete(id); }
        }
        break;
      }
      case XSGL_OP.RB_STORAGE: gl.renderbufferStorage(u32(0), u32(4), i32(8), i32(12)); break;
      case XSGL_OP.FB_TEXTURE_2D:
        gl.framebufferTexture2D(u32(0), u32(4), u32(8), this.getOrCreateTexture(u32(12)), i32(16));
        break;
      case XSGL_OP.FB_RENDERBUFFER:
        gl.framebufferRenderbuffer(u32(0), u32(4), u32(8), this.getOrCreateRenderbuffer(u32(12)));
        break;
      case XSGL_OP.BLIT_FRAMEBUFFER:
        gl.blitFramebuffer(i32(0), i32(4), i32(8), i32(12), i32(16), i32(20), i32(24), i32(28), u32(32), u32(36));
        break;
      case XSGL_OP.DRAW_BUFFERS: {
        const n = u32(0);
        const bufs: number[] = [];
        for (let i = 0; i < n && 4 + i * 4 + 4 <= len; i++) bufs.push(u32(4 + i * 4));
        gl.drawBuffers(bufs);
        break;
      }
      case XSGL_OP.READ_BUFFER: gl.readBuffer(u32(0)); break;
    }
  }

  public destroy() {
    if (this.rafHandle !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.rafHandle);
      this.rafHandle = null;
    }
    this.pendingBatches = [];
    if (this.canvas?.parentElement) {
      this.canvas.remove();
    }
    this.mountedWinId = 0;
    const gl = this.gl;
    if (gl) {
      for (const b of this.buffers.values()) gl.deleteBuffer(b);
      for (const v of this.vaos.values()) gl.deleteVertexArray(v);
      for (const s of this.shaders.values()) gl.deleteShader(s);
      for (const p of this.programs.values()) gl.deleteProgram(p);
      for (const t of this.textures.values()) gl.deleteTexture(t);
      for (const fb of this.framebuffers.values()) gl.deleteFramebuffer(fb);
      for (const rb of this.renderbuffers.values()) gl.deleteRenderbuffer(rb);
    }
    this.buffers.clear();
    this.vaos.clear();
    this.shaders.clear();
    this.programs.clear();
    this.textures.clear();
    this.framebuffers.clear();
    this.renderbuffers.clear();
    this.uniformLocs.clear();
    this.surfaces.clear();
    this.gl = null;
    this.canvas = null;
  }
}

// Routes multiplexed /ws/gl frames to per-connection RemoteGLSession instances.
export class RemoteGLManager {
  private sessions = new Map<number, RemoteGLSession>();

  constructor(
    private readonly getWindow: WindowLookup,
    private readonly sendReply: ReplySender,
    private readonly mockGl?: WebGL2RenderingContext | null,
    private readonly getWaylandWindow?: WaylandWindowLookup,
  ) {}

  public handleFrame(raw: Uint8Array) {
    let frame = raw;
    if (frame.byteLength > 1 && frame[0] === GL_MSG_ZSTD) {
      try {
        frame = zstdDecompress(frame.subarray(1));
      } catch {
        return;
      }
    }
    if (frame.byteLength < 5) return;
    const msgType = frame[0];
    const connId = new DataView(frame.buffer, frame.byteOffset, frame.byteLength).getUint32(1, true);

    if (msgType === GL_MSG_OPEN) {
      this.sessions.get(connId)?.destroy();
      this.sessions.set(connId, new RemoteGLSession(connId, this.getWindow, this.sendReply, this.mockGl, this.getWaylandWindow));
    } else if (msgType === GL_MSG_CLOSE) {
      this.sessions.get(connId)?.destroy();
      this.sessions.delete(connId);
    } else if (msgType === GL_MSG_CMD) {
      let s = this.sessions.get(connId);
      if (!s) {
        s = new RemoteGLSession(connId, this.getWindow, this.sendReply, this.mockGl, this.getWaylandWindow);
        this.sessions.set(connId, s);
      }
      s.enqueueBatch(frame.subarray(5));
    }
  }

  public get sessionCount(): number {
    return this.sessions.size;
  }

  public destroyAll() {
    for (const s of this.sessions.values()) s.destroy();
    this.sessions.clear();
  }
}

export class RemoteGLClient {
  private ws: WebSocket | null = null;
  private url = '';
  private sessionId = '';
  private wantConnected = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private manager: RemoteGLManager;

  private onTraffic?: (rxBytes: number, txBytes: number) => void;

  constructor(
    getWindow: WindowLookup,
    getWaylandWindow?: WaylandWindowLookup,
    onTraffic?: (rxBytes: number, txBytes: number) => void,
  ) {
    this.onTraffic = onTraffic;
    this.manager = new RemoteGLManager(
      getWindow,
      (reply) => {
        if (this.ws && this.ws.readyState === WebSocket.OPEN) {
          this.ws.send(reply);
          this.onTraffic?.(0, reply.byteLength);
        }
      },
      undefined,
      getWaylandWindow,
    );
  }

  public connect(wsUrl: string, sessionId = '') {
    if (typeof WebSocket === 'undefined') return;
    if (this.ws && this.url === wsUrl && this.sessionId === sessionId && this.wantConnected) {
      return;
    }
    this.disconnect();
    this.url = wsUrl;
    this.sessionId = sessionId;
    this.wantConnected = true;
    this.openSocket();
  }

  private openSocket() {
    if (!this.wantConnected || !this.url) return;
    try {
      const targetUrl = this.url.includes('?') ? this.url : `${this.url}?compress=zstd`;
      const protocols = this.sessionId ? [`${WS_SESSION_PROTOCOL_PREFIX}${this.sessionId}`] : undefined;
      const ws = protocols ? new WebSocket(targetUrl, protocols) : new WebSocket(targetUrl);
      ws.binaryType = 'arraybuffer';
      this.ws = ws;

      ws.onmessage = (ev) => {
        if (ev.data instanceof ArrayBuffer) {
          this.onTraffic?.(ev.data.byteLength, 0);
          this.manager.handleFrame(new Uint8Array(ev.data));
        }
      };
      ws.onclose = () => {
        if (this.ws === ws) this.ws = null;
        this.manager.destroyAll();
        if (this.wantConnected && !this.reconnectTimer) {
          this.reconnectTimer = setTimeout(() => {
            this.reconnectTimer = null;
            this.openSocket();
          }, 1500);
        }
      };
      ws.onerror = () => {
        try { ws.close(); } catch {}
      };
    } catch {
      this.ws = null;
    }
  }

  public disconnect() {
    this.wantConnected = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      const ws = this.ws;
      this.ws = null;
      try { ws.close(); } catch {}
    }
    this.manager.destroyAll();
  }
}
