// Minimal WebGL2 fixed-function executor for Indirect GLX (OpenGL 1.x / 2.1).
// Compiles GL display lists into cached GPU VBOs so apps like glxgears run on the browser GPU.

import { BinaryReader } from './buffer';
import type { X11Window } from './types';

// GL constants
const GL_POINTS = 0x0000;
const GL_LINES = 0x0001;
const GL_LINE_LOOP = 0x0002;
const GL_LINE_STRIP = 0x0003;
const GL_TRIANGLES = 0x0004;
const GL_TRIANGLE_STRIP = 0x0005;
const GL_TRIANGLE_FAN = 0x0006;
const GL_QUADS = 0x0007;
const GL_QUAD_STRIP = 0x0008;
const GL_POLYGON = 0x0009;

const GL_DEPTH_BUFFER_BIT = 0x0100;
const GL_COLOR_BUFFER_BIT = 0x4000;

const GL_CULL_FACE = 0x0b44;
const GL_LIGHTING = 0x0b50;
const GL_DEPTH_TEST = 0x0b71;
const GL_NORMALIZE = 0x0ba1;
const GL_BLEND = 0x0be2;
const GL_LIGHT0 = 0x4000;

const GL_MODELVIEW = 0x1700;
const GL_PROJECTION = 0x1701;

const GL_FLAT = 0x1d00;
const GL_SMOOTH = 0x1d01;

const GL_AMBIENT = 0x1200;
const GL_DIFFUSE = 0x1201;
const GL_POSITION = 0x1203;
const GL_AMBIENT_AND_DIFFUSE = 0x1602;

const VERT_SRC = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNormal;
layout(location = 2) in vec4 aColor;

uniform mat4 uProjection;
uniform mat4 uModelView;
uniform mat3 uNormalMatrix;

out vec3 vEyePos;
out vec3 vNormal;
out vec4 vColor;

void main() {
  vec4 eyePos = uModelView * vec4(aPos, 1.0);
  vEyePos = eyePos.xyz;
  vNormal = uNormalMatrix * aNormal;
  vColor = aColor;
  gl_Position = uProjection * eyePos;
}`;

const FRAG_SRC = `#version 300 es
precision highp float;
in vec3 vEyePos;
in vec3 vNormal;
in vec4 vColor;

uniform int uLighting;
uniform vec4 uLightPos;
uniform vec4 uLightAmbient;
uniform vec4 uLightDiffuse;
uniform vec4 uMatAmbient;
uniform vec4 uMatDiffuse;

out vec4 outColor;

void main() {
  if (uLighting == 0) {
    outColor = vColor;
    return;
  }
  vec3 N = normalize(vNormal);
  if (!gl_FrontFacing) N = -N;
  vec3 L = uLightPos.w == 0.0
    ? normalize(uLightPos.xyz)
    : normalize(uLightPos.xyz - vEyePos);
  float NdotL = max(dot(N, L), 0.0);
  vec3 rgb = uMatAmbient.rgb * (vec3(0.2) + uLightAmbient.rgb)
           + uMatDiffuse.rgb * uLightDiffuse.rgb * NdotL;
  outColor = vec4(clamp(rgb, 0.0, 1.0), uMatDiffuse.a);
}`;

// 4x4 column-major matrix helpers
function mat4Identity(): Float32Array {
  const m = new Float32Array(16);
  m[0] = 1; m[5] = 1; m[10] = 1; m[15] = 1;
  return m;
}

function mat4Multiply(a: Float32Array, b: Float32Array): Float32Array {
  const out = new Float32Array(16);
  for (let c = 0; c < 4; c++) {
    const b0 = b[c * 4], b1 = b[c * 4 + 1], b2 = b[c * 4 + 2], b3 = b[c * 4 + 3];
    out[c * 4 + 0] = a[0] * b0 + a[4] * b1 + a[8] * b2 + a[12] * b3;
    out[c * 4 + 1] = a[1] * b0 + a[5] * b1 + a[9] * b2 + a[13] * b3;
    out[c * 4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
    out[c * 4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
  }
  return out;
}

function mat4TransformVec4(m: Float32Array, x: number, y: number, z: number, w: number): [number, number, number, number] {
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12] * w,
    m[1] * x + m[5] * y + m[9] * z + m[13] * w,
    m[2] * x + m[6] * y + m[10] * z + m[14] * w,
    m[3] * x + m[7] * y + m[11] * z + m[15] * w,
  ];
}

function mat4NormalMat3(m: Float32Array): Float32Array {
  const a00 = m[0], a01 = m[1], a02 = m[2];
  const a10 = m[4], a11 = m[5], a12 = m[6];
  const a20 = m[8], a21 = m[9], a22 = m[10];
  const b01 = a22 * a11 - a12 * a21;
  const b11 = -a22 * a10 + a12 * a20;
  const b21 = a21 * a10 - a11 * a20;
  let det = a00 * b01 + a01 * b11 + a02 * b21;
  if (Math.abs(det) < 1e-8) {
    return new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);
  }
  det = 1 / det;
  // Inverse-transpose in column-major order
  return new Float32Array([
    b01 * det,
    b11 * det,
    b21 * det,
    (-a22 * a01 + a02 * a21) * det,
    (a22 * a00 - a02 * a20) * det,
    (-a21 * a00 + a01 * a20) * det,
    (a12 * a01 - a02 * a11) * det,
    (-a12 * a00 + a02 * a10) * det,
    (a11 * a00 - a01 * a10) * det,
  ]);
}

function mat4Frustum(l: number, r: number, b: number, t: number, n: number, f: number): Float32Array {
  const m = new Float32Array(16);
  const rl = r - l || 1, tb = t - b || 1, fn = f - n || 1;
  m[0] = (2 * n) / rl;
  m[5] = (2 * n) / tb;
  m[8] = (r + l) / rl;
  m[9] = (t + b) / tb;
  m[10] = -(f + n) / fn;
  m[11] = -1;
  m[14] = -(2 * f * n) / fn;
  return m;
}

function mat4Ortho(l: number, r: number, b: number, t: number, n: number, f: number): Float32Array {
  const m = new Float32Array(16);
  const rl = r - l || 1, tb = t - b || 1, fn = f - n || 1;
  m[0] = 2 / rl;
  m[5] = 2 / tb;
  m[10] = -2 / fn;
  m[12] = -(r + l) / rl;
  m[13] = -(t + b) / tb;
  m[14] = -(f + n) / fn;
  m[15] = 1;
  return m;
}

function mat4Translate(x: number, y: number, z: number): Float32Array {
  const m = mat4Identity();
  m[12] = x; m[13] = y; m[14] = z;
  return m;
}

function mat4Scale(x: number, y: number, z: number): Float32Array {
  const m = mat4Identity();
  m[0] = x; m[5] = y; m[10] = z;
  return m;
}

function mat4Rotate(deg: number, x: number, y: number, z: number): Float32Array {
  const len = Math.hypot(x, y, z);
  if (len < 1e-8) return mat4Identity();
  x /= len; y /= len; z /= len;
  const rad = (deg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const t = 1 - c;
  const m = mat4Identity();
  m[0] = x * x * t + c;     m[4] = x * y * t - z * s; m[8] = x * z * t + y * s;
  m[1] = y * x * t + z * s; m[5] = y * y * t + c;     m[9] = y * z * t - x * s;
  m[2] = z * x * t - y * s; m[6] = z * y * t + x * s; m[10] = z * z * t + c;
  return m;
}

interface Vertex {
  x: number; y: number; z: number;
  nx: number; ny: number; nz: number;
  r: number; g: number; b: number; a: number;
}

interface DrawBatch {
  glMode: number; // WebGL TRIANGLES / LINES / POINTS
  vertices: Float32Array; // stride 10 floats: pos(3) normal(3) color(4)
  vbo?: WebGLBuffer | null;
  matAmbient?: [number, number, number, number];
  matDiffuse?: [number, number, number, number];
}

interface CompiledList {
  batches: DrawBatch[];
  rawCommands: Array<Uint8Array>;
}

interface QueuedDraw {
  batch: DrawBatch;
  useCachedVbo: boolean;
  mv: Float32Array;
  proj: Float32Array;
  lighting: boolean;
  lightPos: [number, number, number, number];
  lightAmbient: [number, number, number, number];
  lightDiffuse: [number, number, number, number];
  matAmbient: [number, number, number, number];
  matDiffuse: [number, number, number, number];
}

interface QueuedFrame {
  clearMask: number;
  clearColor: [number, number, number, number];
  clearDepth: number;
  draws: QueuedDraw[];
}

export class GLXWebGLContext {
  public canvas: HTMLCanvasElement | null = null;
  private gl: WebGL2RenderingContext | null = null;
  private program: WebGLProgram | null = null;
  private dynamicVbo: WebGLBuffer | null = null;
  private vao: WebGLVertexArrayObject | null = null;

  // Uniform locations
  private uProjection: WebGLUniformLocation | null = null;
  private uModelView: WebGLUniformLocation | null = null;
  private uNormalMatrix: WebGLUniformLocation | null = null;
  private uLighting: WebGLUniformLocation | null = null;
  private uLightPos: WebGLUniformLocation | null = null;
  private uLightAmbient: WebGLUniformLocation | null = null;
  private uLightDiffuse: WebGLUniformLocation | null = null;
  private uMatAmbient: WebGLUniformLocation | null = null;
  private uMatDiffuse: WebGLUniformLocation | null = null;

  // Matrix stacks
  private matrixMode: number = GL_MODELVIEW;
  private mvStack: Float32Array[] = [mat4Identity()];
  private projStack: Float32Array[] = [mat4Identity()];

  // GL state
  private clearColor: [number, number, number, number] = [0, 0, 0, 1];
  private clearDepth = 1.0;
  private depthTest = false;
  private cullFace = false;
  private blend = false;
  private lighting = false;
  private light0 = false;
  private shadeModel = GL_SMOOTH;

  private lightPos: [number, number, number, number] = [0, 0, 1, 0];
  private lightAmbient: [number, number, number, number] = [0, 0, 0, 1];
  private lightDiffuse: [number, number, number, number] = [1, 1, 1, 1];
  private matAmbient: [number, number, number, number] = [0.2, 0.2, 0.2, 1];
  private matDiffuse: [number, number, number, number] = [0.8, 0.8, 0.8, 1];

  private curNormal: [number, number, number] = [0, 0, 1];
  private curColor: [number, number, number, number] = [1, 1, 1, 1];

  // Immediate mode accumulator
  private inBegin = false;
  private beginMode = GL_TRIANGLES;
  private beginVerts: Vertex[] = [];

  // Display lists
  private displayLists = new Map<number, CompiledList>();
  private recordingListId = 0;
  private recordingExecute = false;
  private recordingBatches: DrawBatch[] = [];

  // RenderLarge buffer
  private largeBuffer: Uint8Array[] = [];

  // Latest-frame coalescing so uncapped GLX apps (like glxgears) render smoothly at browser 60Hz vsync
  private pendingFrame: QueuedFrame = {
    clearMask: 0,
    clearColor: [0, 0, 0, 1],
    clearDepth: 1.0,
    draws: [],
  };
  private readyFrame: QueuedFrame | null = null;
  private rafHandle: number | null = null;
  private presentTargetWin: X11Window | null = null;

  constructor() {
    this.initWebGL(300, 300);
  }

  private initWebGL(w: number, h: number) {
    if (typeof document === 'undefined') return;
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, w);
    canvas.height = Math.max(1, h);
    const gl = canvas.getContext('webgl2', {
      alpha: true,
      depth: true,
      antialias: true,
      preserveDrawingBuffer: true,
    }) as WebGL2RenderingContext | null;
    if (!gl || typeof gl.createShader !== 'function') return;

    const vs = gl.createShader(gl.VERTEX_SHADER)!;
    gl.shaderSource(vs, VERT_SRC);
    gl.compileShader(vs);
    const fs = gl.createShader(gl.FRAGMENT_SHADER)!;
    gl.shaderSource(fs, FRAG_SRC);
    gl.compileShader(fs);
    const prog = gl.createProgram()!;
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.useProgram(prog);

    this.canvas = canvas;
    this.gl = gl;
    this.program = prog;
    this.uProjection = gl.getUniformLocation(prog, 'uProjection');
    this.uModelView = gl.getUniformLocation(prog, 'uModelView');
    this.uNormalMatrix = gl.getUniformLocation(prog, 'uNormalMatrix');
    this.uLighting = gl.getUniformLocation(prog, 'uLighting');
    this.uLightPos = gl.getUniformLocation(prog, 'uLightPos');
    this.uLightAmbient = gl.getUniformLocation(prog, 'uLightAmbient');
    this.uLightDiffuse = gl.getUniformLocation(prog, 'uLightDiffuse');
    this.uMatAmbient = gl.getUniformLocation(prog, 'uMatAmbient');
    this.uMatDiffuse = gl.getUniformLocation(prog, 'uMatDiffuse');

    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);
    this.dynamicVbo = gl.createBuffer();
  }

  public ensureSize(w: number, h: number) {
    if (!this.canvas || !this.gl) return;
    const tw = Math.max(1, w);
    const th = Math.max(1, h);
    if (this.canvas.width !== tw || this.canvas.height !== th) {
      this.canvas.width = tw;
      this.canvas.height = th;
      this.gl.viewport(0, 0, tw, th);
    }
  }

  public destroy() {
    if (this.rafHandle !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.rafHandle);
      this.rafHandle = null;
    }
    this.presentTargetWin = null;
    this.readyFrame = null;
    if (!this.gl) return;
    for (const list of this.displayLists.values()) {
      for (const b of list.batches) {
        if (b.vbo) this.gl.deleteBuffer(b.vbo);
      }
    }
    this.displayLists.clear();
    if (this.dynamicVbo) this.gl.deleteBuffer(this.dynamicVbo);
    if (this.vao) this.gl.deleteVertexArray(this.vao);
    if (this.program) this.gl.deleteProgram(this.program);
    this.gl = null;
    this.canvas = null;
  }

  public startList(listId: number, mode: number) {
    this.deleteLists(listId, 1);
    this.recordingListId = listId;
    this.recordingExecute = mode === 0x1301; // GL_COMPILE_AND_EXECUTE
    this.recordingBatches = [];
  }

  public endList() {
    if (this.recordingListId === 0) return;
    // Merge consecutive triangle batches with identical materials into one GPU VBO per material
    const merged: DrawBatch[] = [];
    for (const b of this.recordingBatches) {
      const prev = merged[merged.length - 1];
      if (
        prev &&
        prev.glMode === b.glMode &&
        prev.matDiffuse?.[0] === b.matDiffuse?.[0] &&
        prev.matDiffuse?.[1] === b.matDiffuse?.[1] &&
        prev.matDiffuse?.[2] === b.matDiffuse?.[2] &&
        prev.matDiffuse?.[3] === b.matDiffuse?.[3]
      ) {
        const combined = new Float32Array(prev.vertices.length + b.vertices.length);
        combined.set(prev.vertices);
        combined.set(b.vertices, prev.vertices.length);
        prev.vertices = combined;
      } else {
        merged.push(b);
      }
    }
    this.displayLists.set(this.recordingListId, { batches: merged, rawCommands: [] });
    this.recordingListId = 0;
    this.recordingExecute = false;
    this.recordingBatches = [];
  }

  public deleteLists(base: number, range: number) {
    for (let i = 0; i < range; i++) {
      const list = this.displayLists.get(base + i);
      if (list && this.gl) {
        for (const b of list.batches) {
          if (b.vbo) this.gl.deleteBuffer(b.vbo);
        }
      }
      this.displayLists.delete(base + i);
    }
  }

  public isEnabled(cap: number): boolean {
    switch (cap) {
      case GL_DEPTH_TEST: return this.depthTest;
      case GL_CULL_FACE: return this.cullFace;
      case GL_BLEND: return this.blend;
      case GL_LIGHTING: return this.lighting;
      case GL_LIGHT0: return this.light0;
      default: return false;
    }
  }

  private currentStack(): Float32Array[] {
    return this.matrixMode === GL_PROJECTION ? this.projStack : this.mvStack;
  }

  private multTop(m: Float32Array) {
    const stack = this.currentStack();
    stack[stack.length - 1] = mat4Multiply(stack[stack.length - 1], m);
  }

  private setCap(cap: number, enabled: boolean) {
    const gl = this.gl;
    switch (cap) {
      case GL_DEPTH_TEST:
        this.depthTest = enabled;
        if (gl) enabled ? gl.enable(gl.DEPTH_TEST) : gl.disable(gl.DEPTH_TEST);
        break;
      case GL_CULL_FACE:
        this.cullFace = enabled;
        if (gl) enabled ? gl.enable(gl.CULL_FACE) : gl.disable(gl.CULL_FACE);
        break;
      case GL_BLEND:
        this.blend = enabled;
        if (gl) enabled ? gl.enable(gl.BLEND) : gl.disable(gl.BLEND);
        break;
      case GL_LIGHTING:
        this.lighting = enabled;
        break;
      case GL_LIGHT0:
        this.light0 = enabled;
        break;
      case GL_NORMALIZE:
        break; // Fragment shader normalizes unconditionally
    }
  }

  private emitBatch(mode: number, verts: Vertex[]) {
    if (verts.length === 0) return;
    const flat = this.shadeModel === GL_FLAT;
    const out: number[] = [];
    const pushV = (v: Vertex, nSource: Vertex) => {
      out.push(v.x, v.y, v.z, nSource.nx, nSource.ny, nSource.nz, nSource.r, nSource.g, nSource.b, nSource.a);
    };
    const pushTri = (a: Vertex, b: Vertex, c: Vertex, prov: Vertex) => {
      if (flat) {
        pushV(a, prov); pushV(b, prov); pushV(c, prov);
      } else {
        pushV(a, a); pushV(b, b); pushV(c, c);
      }
    };

    let glMode = 4; // gl.TRIANGLES
    if (mode === GL_POINTS) {
      glMode = 0;
      for (const v of verts) pushV(v, v);
    } else if (mode === GL_LINES) {
      glMode = 1;
      for (let i = 0; i + 1 < verts.length; i += 2) {
        pushV(verts[i], verts[i]);
        pushV(verts[i + 1], verts[i + 1]);
      }
    } else if (mode === GL_LINE_STRIP || mode === GL_LINE_LOOP) {
      glMode = 1;
      for (let i = 0; i + 1 < verts.length; i++) {
        pushV(verts[i], verts[i]);
        pushV(verts[i + 1], verts[i + 1]);
      }
      if (mode === GL_LINE_LOOP && verts.length >= 2) {
        pushV(verts[verts.length - 1], verts[verts.length - 1]);
        pushV(verts[0], verts[0]);
      }
    } else if (mode === GL_TRIANGLES) {
      for (let i = 0; i + 2 < verts.length; i += 3) {
        pushTri(verts[i], verts[i + 1], verts[i + 2], verts[i + 2]);
      }
    } else if (mode === GL_TRIANGLE_STRIP) {
      for (let i = 0; i + 2 < verts.length; i++) {
        if ((i & 1) === 0) {
          pushTri(verts[i], verts[i + 1], verts[i + 2], verts[i + 2]);
        } else {
          pushTri(verts[i + 1], verts[i], verts[i + 2], verts[i + 2]);
        }
      }
    } else if (mode === GL_TRIANGLE_FAN || mode === GL_POLYGON) {
      for (let i = 1; i + 1 < verts.length; i++) {
        pushTri(verts[0], verts[i], verts[i + 1], mode === GL_POLYGON ? verts[0] : verts[i + 1]);
      }
    } else if (mode === GL_QUADS) {
      for (let i = 0; i + 3 < verts.length; i += 4) {
        const prov = verts[i + 3];
        pushTri(verts[i], verts[i + 1], verts[i + 2], prov);
        pushTri(verts[i], verts[i + 2], verts[i + 3], prov);
      }
    } else if (mode === GL_QUAD_STRIP) {
      for (let i = 0; i + 3 < verts.length; i += 2) {
        const prov = verts[i + 3];
        pushTri(verts[i], verts[i + 1], verts[i + 3], prov);
        pushTri(verts[i], verts[i + 3], verts[i + 2], prov);
      }
    }

    if (out.length === 0) return;
    const batch: DrawBatch = {
      glMode,
      vertices: new Float32Array(out),
      matAmbient: [...this.matAmbient],
      matDiffuse: [...this.matDiffuse],
    };

    if (this.recordingListId !== 0) {
      this.recordingBatches.push(batch);
      if (this.recordingExecute) {
        this.queueDraw(batch, false);
      }
    } else {
      this.queueDraw(batch, false);
    }
  }

  private queueDraw(batch: DrawBatch, useCachedVbo: boolean) {
    this.pendingFrame.draws.push({
      batch,
      useCachedVbo,
      mv: new Float32Array(this.mvStack[this.mvStack.length - 1]),
      proj: new Float32Array(this.projStack[this.projStack.length - 1]),
      lighting: this.lighting && this.light0,
      lightPos: [...this.lightPos],
      lightAmbient: [...this.lightAmbient],
      lightDiffuse: [...this.lightDiffuse],
      matAmbient: batch.matAmbient ? [...batch.matAmbient] : [...this.matAmbient],
      matDiffuse: batch.matDiffuse ? [...batch.matDiffuse] : [...this.matDiffuse],
    });
  }

  private drawQueued(item: QueuedDraw) {
    const gl = this.gl;
    const { batch, useCachedVbo } = item;
    if (!gl || !this.program || batch.vertices.length === 0) return;

    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);

    gl.uniformMatrix4fv(this.uProjection, false, item.proj);
    gl.uniformMatrix4fv(this.uModelView, false, item.mv);
    gl.uniformMatrix3fv(this.uNormalMatrix, false, mat4NormalMat3(item.mv));
    gl.uniform1i(this.uLighting, item.lighting ? 1 : 0);
    gl.uniform4fv(this.uLightPos, item.lightPos);
    gl.uniform4fv(this.uLightAmbient, item.lightAmbient);
    gl.uniform4fv(this.uLightDiffuse, item.lightDiffuse);
    gl.uniform4fv(this.uMatAmbient, item.matAmbient);
    gl.uniform4fv(this.uMatDiffuse, item.matDiffuse);

    if (useCachedVbo) {
      if (!batch.vbo) {
        batch.vbo = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, batch.vbo);
        gl.bufferData(gl.ARRAY_BUFFER, batch.vertices, gl.STATIC_DRAW);
      } else {
        gl.bindBuffer(gl.ARRAY_BUFFER, batch.vbo);
      }
    } else {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.dynamicVbo);
      gl.bufferData(gl.ARRAY_BUFFER, batch.vertices, gl.STREAM_DRAW);
    }

    const stride = 10 * 4;
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, stride, 3 * 4);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 4, gl.FLOAT, false, stride, 6 * 4);

    gl.drawArrays(batch.glMode, 0, batch.vertices.length / 10);
  }

  private renderFrameToWindow(frame: QueuedFrame, win: X11Window) {
    const gl = this.gl;
    if (!gl || !this.canvas || !win.ctx) return;

    this.ensureSize(win.width, win.height);
    if (frame.clearMask) {
      let glMask = 0;
      if (frame.clearMask & GL_COLOR_BUFFER_BIT) glMask |= gl.COLOR_BUFFER_BIT;
      if (frame.clearMask & GL_DEPTH_BUFFER_BIT) glMask |= gl.DEPTH_BUFFER_BIT;
      gl.clearColor(frame.clearColor[0], frame.clearColor[1], frame.clearColor[2], frame.clearColor[3]);
      gl.clearDepth(frame.clearDepth);
      if (glMask) gl.clear(glMask);
    }
    for (const item of frame.draws) {
      this.drawQueued(item);
    }
    gl.flush();
    win.ctx.clearRect(0, 0, win.width, win.height);
    win.ctx.drawImage(this.canvas, 0, 0, win.width, win.height);
  }

  public executeRenderLarge(reqNum: number, reqTotal: number, chunk: Uint8Array, isLE: boolean) {
    if (reqNum === 1) this.largeBuffer = [];
    this.largeBuffer.push(new Uint8Array(chunk));
    if (reqNum === reqTotal) {
      let total = 0;
      for (const c of this.largeBuffer) total += c.length;
      const merged = new Uint8Array(total);
      let off = 0;
      for (const c of this.largeBuffer) {
        merged.set(c, off);
        off += c.length;
      }
      this.largeBuffer = [];
      this.executeRenderStream(merged, isLE);
    }
  }

  public executeRenderStream(data: Uint8Array, isLE: boolean) {
    const r = new BinaryReader(data, 0, isLE);
    const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);

    while (r.remaining() >= 4) {
      const cmdStart = r.offset;
      const cmdLen = r.readCard16();
      const cmdOp = r.readCard16();
      if (cmdLen < 4 || cmdStart + cmdLen > data.byteLength) break;

      const argOff = cmdStart + 4;
      const argLen = cmdLen - 4;
      const f32 = (i: number) => dv.getFloat32(argOff + i * 4, isLE);
      const f64 = (i: number) => dv.getFloat64(argOff + i * 8, isLE);
      const u32 = (i: number) => dv.getUint32(argOff + i * 4, isLE);
      const i32 = (i: number) => dv.getInt32(argOff + i * 4, isLE);

      switch (cmdOp) {
        case 1: {
          // CallList
          const listId = u32(0);
          const list = this.displayLists.get(listId);
          if (list) {
            for (const batch of list.batches) {
              this.queueDraw(batch, true);
            }
          }
          break;
        }
        case 4: // Begin
          this.inBegin = true;
          this.beginMode = u32(0);
          this.beginVerts = [];
          break;
        case 23: // End
          if (this.inBegin) {
            this.inBegin = false;
            this.emitBatch(this.beginMode, this.beginVerts);
            this.beginVerts = [];
          }
          break;
        case 8: // Color3fv
          this.curColor = [f32(0), f32(1), f32(2), 1];
          break;
        case 16: // Color4fv
          this.curColor = [f32(0), f32(1), f32(2), f32(3)];
          break;
        case 30: // Normal3fv
          this.curNormal = [f32(0), f32(1), f32(2)];
          break;
        case 62: // Vertex2fv
          if (this.inBegin) {
            this.beginVerts.push({
              x: f32(0), y: f32(1), z: 0,
              nx: this.curNormal[0], ny: this.curNormal[1], nz: this.curNormal[2],
              r: this.curColor[0], g: this.curColor[1], b: this.curColor[2], a: this.curColor[3],
            });
          }
          break;
        case 69: // Vertex3dv
          if (this.inBegin) {
            this.beginVerts.push({
              x: f64(0), y: f64(1), z: f64(2),
              nx: this.curNormal[0], ny: this.curNormal[1], nz: this.curNormal[2],
              r: this.curColor[0], g: this.curColor[1], b: this.curColor[2], a: this.curColor[3],
            });
          }
          break;
        case 70: // Vertex3fv
          if (this.inBegin) {
            this.beginVerts.push({
              x: f32(0), y: f32(1), z: f32(2),
              nx: this.curNormal[0], ny: this.curNormal[1], nz: this.curNormal[2],
              r: this.curColor[0], g: this.curColor[1], b: this.curColor[2], a: this.curColor[3],
            });
          }
          break;
        case 87: {
          // Lightfv: light(u32), pname(u32), params(f32[4])
          const light = u32(0);
          const pname = u32(1);
          if (light === GL_LIGHT0 && argLen >= 24) {
            if (pname === GL_POSITION) {
              const mv = this.mvStack[this.mvStack.length - 1];
              this.lightPos = mat4TransformVec4(mv, f32(2), f32(3), f32(4), f32(5));
            } else if (pname === GL_AMBIENT) {
              this.lightAmbient = [f32(2), f32(3), f32(4), f32(5)];
            } else if (pname === GL_DIFFUSE) {
              this.lightDiffuse = [f32(2), f32(3), f32(4), f32(5)];
            }
          }
          break;
        }
        case 97: {
          // Materialfv: face(u32), pname(u32), params(f32[4])
          const pname = u32(1);
          if (argLen >= 24) {
            const c: [number, number, number, number] = [f32(2), f32(3), f32(4), f32(5)];
            if (pname === GL_AMBIENT_AND_DIFFUSE) {
              this.matAmbient = [...c];
              this.matDiffuse = [...c];
            } else if (pname === GL_DIFFUSE) {
              this.matDiffuse = c;
            } else if (pname === GL_AMBIENT) {
              this.matAmbient = c;
            }
          }
          break;
        }
        case 100: // FrontFace
          if (this.gl) this.gl.frontFace(u32(0));
          break;
        case 104: // ShadeModel
          this.shadeModel = u32(0);
          break;
        case 127: {
          // Clear — discard any superseded unpresented draws when clearing color buffer
          const mask = u32(0);
          if (mask & GL_COLOR_BUFFER_BIT) {
            this.pendingFrame = {
              clearMask: mask,
              clearColor: [...this.clearColor],
              clearDepth: this.clearDepth,
              draws: [],
            };
          } else {
            this.pendingFrame.clearMask |= mask;
            this.pendingFrame.clearDepth = this.clearDepth;
          }
          break;
        }
        case 130: // ClearColor
          this.clearColor = [f32(0), f32(1), f32(2), f32(3)];
          break;
        case 131: // ClearDepth
          this.clearDepth = f64(0);
          break;
        case 135: // DepthFunc
          if (this.gl) this.gl.depthFunc(u32(0));
          break;
        case 138: // Disable
          this.setCap(u32(0), false);
          break;
        case 139: // Enable
          this.setCap(u32(0), true);
          break;
        case 140: // BlendFunc
          if (this.gl) this.gl.blendFunc(u32(0), u32(1));
          break;
        case 149: // CullFace
          if (this.gl) this.gl.cullFace(u32(0));
          break;
        case 175: // Frustum (6 float64)
          this.multTop(mat4Frustum(f64(0), f64(1), f64(2), f64(3), f64(4), f64(5)));
          break;
        case 176: {
          // LoadIdentity
          const stack = this.currentStack();
          stack[stack.length - 1] = mat4Identity();
          break;
        }
        case 178: {
          // LoadMatrixf
          const m = new Float32Array(16);
          for (let i = 0; i < 16; i++) m[i] = f32(i);
          const stack = this.currentStack();
          stack[stack.length - 1] = m;
          break;
        }
        case 179: // MatrixMode
          this.matrixMode = u32(0);
          break;
        case 181: {
          // MultMatrixf
          const m = new Float32Array(16);
          for (let i = 0; i < 16; i++) m[i] = f32(i);
          this.multTop(m);
          break;
        }
        case 182: // Ortho (6 float64)
          this.multTop(mat4Ortho(f64(0), f64(1), f64(2), f64(3), f64(4), f64(5)));
          break;
        case 183: {
          // PopMatrix
          const stack = this.currentStack();
          if (stack.length > 1) stack.pop();
          break;
        }
        case 184: {
          // PushMatrix
          const stack = this.currentStack();
          stack.push(new Float32Array(stack[stack.length - 1]));
          break;
        }
        case 185: // Rotated
          this.multTop(mat4Rotate(f64(0), f64(1), f64(2), f64(3)));
          break;
        case 186: // Rotatef
          this.multTop(mat4Rotate(f32(0), f32(1), f32(2), f32(3)));
          break;
        case 187: // Scaled
          this.multTop(mat4Scale(f64(0), f64(1), f64(2)));
          break;
        case 188: // Scalef
          this.multTop(mat4Scale(f32(0), f32(1), f32(2)));
          break;
        case 189: // Translated
          this.multTop(mat4Translate(f64(0), f64(1), f64(2)));
          break;
        case 190: // Translatef
          this.multTop(mat4Translate(f32(0), f32(1), f32(2)));
          break;
        case 191: // Viewport
          if (this.gl) {
            const x = i32(0), y = i32(1), w = i32(2), h = i32(3);
            this.ensureSize(x + w, y + h);
            this.gl.viewport(x, y, Math.max(1, w), Math.max(1, h));
          }
          break;
      }

      r.offset = cmdStart + cmdLen;
    }
  }

  public swapTo(win: X11Window) {
    if (!this.gl || !this.canvas || !win.ctx) return;
    // Snapshot latest completed frame and present once per browser display refresh (60Hz)
    this.readyFrame = this.pendingFrame;
    this.pendingFrame = {
      clearMask: 0,
      clearColor: [...this.clearColor],
      clearDepth: this.clearDepth,
      draws: [],
    };
    this.presentTargetWin = win;

    if (typeof requestAnimationFrame !== 'function') {
      this.renderFrameToWindow(this.readyFrame, win);
      this.readyFrame = null;
      return;
    }

    if (this.rafHandle === null) {
      this.rafHandle = requestAnimationFrame(() => {
        this.rafHandle = null;
        if (this.readyFrame && this.presentTargetWin) {
          const frame = this.readyFrame;
          const target = this.presentTargetWin;
          this.readyFrame = null;
          this.renderFrameToWindow(frame, target);
        }
      });
    }
  }
}
