// WebGL2 OpenGL 1.4 fixed-function executor for Indirect GLX.
// Translates X_GLrop_* render streams, display lists, textures, lighting, fog,
// alpha test, scissor/masks, and DrawArrays onto the browser GPU.

import { BinaryReader } from './buffer';
import type { X11Window } from './types';

// Primitives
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

// Buffer bits
const GL_DEPTH_BUFFER_BIT = 0x0100;
const GL_STENCIL_BUFFER_BIT = 0x0400;
const GL_COLOR_BUFFER_BIT = 0x4000;

// Comparison functions
const GL_NEVER = 0x0200;
const GL_LESS = 0x0201;
const GL_EQUAL = 0x0202;
const GL_LEQUAL = 0x0203;
const GL_GREATER = 0x0204;
const GL_NOTEQUAL = 0x0205;
const GL_GEQUAL = 0x0206;
const GL_ALWAYS = 0x0207;

// Caps
const GL_CULL_FACE = 0x0b44;
const GL_LIGHTING = 0x0b50;
const GL_COLOR_MATERIAL = 0x0b57;
const GL_FOG = 0x0b60;
const GL_DEPTH_TEST = 0x0b71;
const GL_STENCIL_TEST = 0x0b90;
const GL_NORMALIZE = 0x0ba1;
const GL_ALPHA_TEST = 0x0bc0;
const GL_BLEND = 0x0be2;
const GL_SCISSOR_TEST = 0x0c11;
const GL_TEXTURE_2D = 0x0de1;
const GL_RESCALE_NORMAL = 0x803a;
const GL_POLYGON_OFFSET_FILL = 0x8037;
const GL_LIGHT0 = 0x4000;
const GL_LIGHT7 = 0x4007;

// Matrix modes
const GL_MODELVIEW = 0x1700;
const GL_PROJECTION = 0x1701;
const GL_TEXTURE = 0x1702;

// Shade model & faces
const GL_FLAT = 0x1d00;
const GL_SMOOTH = 0x1d01;
const GL_CW = 0x0900;
const GL_CCW = 0x0901;
const GL_FRONT = 0x0404;
const GL_BACK = 0x0405;
const GL_FRONT_AND_BACK = 0x0408;

// Blend / Stencil defaults
const GL_ZERO = 0;
const GL_ONE = 1;
const GL_KEEP = 0x1e00;
const GL_FUNC_ADD = 0x8006;

// Lighting & Material pnames
const GL_AMBIENT = 0x1200;
const GL_DIFFUSE = 0x1201;
const GL_SPECULAR = 0x1202;
const GL_POSITION = 0x1203;
const GL_SPOT_DIRECTION = 0x1204;
const GL_SPOT_EXPONENT = 0x1205;
const GL_SPOT_CUTOFF = 0x1206;
const GL_CONSTANT_ATTENUATION = 0x1207;
const GL_LINEAR_ATTENUATION = 0x1208;
const GL_QUADRATIC_ATTENUATION = 0x1209;
const GL_EMISSION = 0x1600;
const GL_SHININESS = 0x1601;
const GL_AMBIENT_AND_DIFFUSE = 0x1602;
const GL_LIGHT_MODEL_LOCAL_VIEWER = 0x0b51;
const GL_LIGHT_MODEL_TWO_SIDE = 0x0b52;
const GL_LIGHT_MODEL_AMBIENT = 0x0b53;

// Fog
const GL_EXP = 0x0800;
const GL_EXP2 = 0x0801;
const GL_LINEAR = 0x2601;
const GL_FOG_DENSITY = 0x0b62;
const GL_FOG_START = 0x0b63;
const GL_FOG_END = 0x0b64;
const GL_FOG_MODE = 0x0b65;
const GL_FOG_COLOR = 0x0b66;

// Textures
const GL_NEAREST = 0x2600;
const GL_NEAREST_MIPMAP_NEAREST = 0x2700;
const GL_LINEAR_MIPMAP_NEAREST = 0x2701;
const GL_NEAREST_MIPMAP_LINEAR = 0x2702;
const GL_LINEAR_MIPMAP_LINEAR = 0x2703;
const GL_TEXTURE_MAG_FILTER = 0x2800;
const GL_TEXTURE_MIN_FILTER = 0x2801;
const GL_TEXTURE_WRAP_S = 0x2802;
const GL_TEXTURE_WRAP_T = 0x2803;
const GL_GENERATE_MIPMAP = 0x8191;
const GL_CLAMP = 0x2900;
const GL_REPEAT = 0x2901;
const GL_CLAMP_TO_EDGE = 0x812f;
const GL_MIRRORED_REPEAT = 0x8370;
const GL_TEXTURE_ENV = 0x2300;
const GL_TEXTURE_ENV_MODE = 0x2200;
const GL_TEXTURE_ENV_COLOR = 0x2201;
const GL_MODULATE = 0x2100;
const GL_DECAL = 0x2101;
const GL_REPLACE = 0x1e01;
const GL_ADD = 0x0104;
const GL_TEXTURE0 = 0x84c0;

// Pixel formats & types
const GL_ALPHA = 0x1906;
const GL_RGB = 0x1907;
const GL_RGBA = 0x1908;
const GL_LUMINANCE = 0x1909;
const GL_LUMINANCE_ALPHA = 0x190a;
const GL_RED = 0x1903;
const GL_INTENSITY = 0x8049;
const GL_BGR = 0x80e0;
const GL_BGRA = 0x80e1;

const GL_BYTE = 0x1400;
const GL_UNSIGNED_BYTE = 0x1401;
const GL_SHORT = 0x1402;
const GL_UNSIGNED_SHORT = 0x1403;
const GL_INT = 0x1404;
const GL_UNSIGNED_INT = 0x1405;
const GL_FLOAT = 0x1406;
const GL_DOUBLE = 0x140a;
const GL_UNSIGNED_SHORT_4_4_4_4 = 0x8033;
const GL_UNSIGNED_SHORT_5_5_5_1 = 0x8034;
const GL_UNSIGNED_SHORT_5_6_5 = 0x8363;

// PixelStore pnames
const GL_UNPACK_SWAP_BYTES = 0x0cf0;
const GL_UNPACK_ROW_LENGTH = 0x0cf2;
const GL_UNPACK_SKIP_ROWS = 0x0cf3;
const GL_UNPACK_SKIP_PIXELS = 0x0cf4;
const GL_UNPACK_ALIGNMENT = 0x0cf5;
const GL_PACK_ALIGNMENT = 0x0d05;

// Client array components for DrawArrays
const GL_VERTEX_ARRAY = 0x8074;
const GL_NORMAL_ARRAY = 0x8075;
const GL_COLOR_ARRAY = 0x8076;
const GL_TEXTURE_COORD_ARRAY = 0x8078;

const MAX_LIGHTS = 8;

const VERT_SRC = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNormal;
layout(location = 2) in vec4 aColor;
layout(location = 3) in vec2 aTexCoord;

uniform mat4 uProjection;
uniform mat4 uModelView;
uniform mat3 uNormalMatrix;
uniform mat4 uTextureMatrix;
uniform float uPointSize;

out vec3 vEyePos;
out vec3 vNormal;
out vec4 vColor;
out vec2 vTexCoord;

void main() {
  vec4 eyePos = uModelView * vec4(aPos, 1.0);
  vEyePos = eyePos.xyz;
  vNormal = uNormalMatrix * aNormal;
  vColor = aColor;
  vec4 tc = uTextureMatrix * vec4(aTexCoord, 0.0, 1.0);
  vTexCoord = tc.xy / (tc.w != 0.0 ? tc.w : 1.0);
  gl_PointSize = uPointSize;
  gl_Position = uProjection * eyePos;
}`;

const FRAG_SRC = `#version 300 es
precision highp float;
in vec3 vEyePos;
in vec3 vNormal;
in vec4 vColor;
in vec2 vTexCoord;

uniform int uLighting;
uniform int uLightMask;
uniform vec4 uLightPos[8];
uniform vec4 uLightAmbient[8];
uniform vec4 uLightDiffuse[8];
uniform vec4 uLightSpecular[8];
uniform vec3 uLightSpotDir[8];
uniform vec2 uLightSpotParams[8]; // (cosCutoff, exponent)
uniform vec3 uLightAtten[8];      // (const, linear, quad)

uniform vec4 uLightModelAmbient;
uniform int uLocalViewer;
uniform int uTwoSide;

uniform vec4 uMatAmbient;
uniform vec4 uMatDiffuse;
uniform vec4 uMatSpecular;
uniform vec4 uMatEmission;
uniform float uMatShininess;
uniform int uColorMaterial; // 0=off, 1=ambient, 2=diffuse, 3=ambient_and_diffuse, 4=specular, 5=emission

uniform int uTexEnabled;
uniform int uTexEnvMode; // 0=MODULATE, 1=REPLACE, 2=DECAL, 3=BLEND, 4=ADD
uniform vec4 uTexEnvColor;
uniform sampler2D uSampler;

uniform int uAlphaTestFunc; // 0=off, else GL_NEVER..GL_ALWAYS
uniform float uAlphaTestRef;

uniform int uFogMode; // 0=off, 1=LINEAR, 2=EXP, 3=EXP2
uniform vec4 uFogColor;
uniform vec3 uFogParams; // (density, start, end)

out vec4 outColor;

bool passAlpha(float a) {
  if (uAlphaTestFunc == 0 || uAlphaTestFunc == 0x0207) return true;
  if (uAlphaTestFunc == 0x0200) return false;
  if (uAlphaTestFunc == 0x0201) return a < uAlphaTestRef;
  if (uAlphaTestFunc == 0x0202) return a == uAlphaTestRef;
  if (uAlphaTestFunc == 0x0203) return a <= uAlphaTestRef;
  if (uAlphaTestFunc == 0x0204) return a > uAlphaTestRef;
  if (uAlphaTestFunc == 0x0205) return a != uAlphaTestRef;
  if (uAlphaTestFunc == 0x0206) return a >= uAlphaTestRef;
  return true;
}

void main() {
  vec4 color = vColor;

  if (uLighting != 0) {
    vec4 mAmb = (uColorMaterial == 1 || uColorMaterial == 3) ? vColor : uMatAmbient;
    vec4 mDif = (uColorMaterial == 2 || uColorMaterial == 3) ? vColor : uMatDiffuse;
    vec4 mSpec = (uColorMaterial == 4) ? vColor : uMatSpecular;
    vec4 mEmis = (uColorMaterial == 5) ? vColor : uMatEmission;

    float nLen = length(vNormal);
    vec3 N = nLen > 1e-6 ? vNormal / nLen : vec3(0.0, 0.0, 1.0);
    if (!gl_FrontFacing && uTwoSide != 0) N = -N;
    else if (!gl_FrontFacing) N = -N;

    vec3 V = uLocalViewer != 0 ? normalize(-vEyePos) : vec3(0.0, 0.0, 1.0);
    vec3 accum = mEmis.rgb + mAmb.rgb * uLightModelAmbient.rgb;

    for (int i = 0; i < 8; i++) {
      if ((uLightMask & (1 << i)) == 0) continue;
      vec3 L;
      float atten = 1.0;
      if (uLightPos[i].w == 0.0) {
        L = normalize(uLightPos[i].xyz);
      } else {
        vec3 toLight = uLightPos[i].xyz - vEyePos;
        float dist = length(toLight);
        L = dist > 1e-6 ? toLight / dist : vec3(0.0, 0.0, 1.0);
        vec3 att = uLightAtten[i];
        atten = 1.0 / max(att.x + att.y * dist + att.z * dist * dist, 1e-6);
        if (uLightSpotParams[i].x > -0.999) {
          float spotCos = dot(-L, normalize(uLightSpotDir[i]));
          if (spotCos < uLightSpotParams[i].x) {
            atten = 0.0;
          } else {
            atten *= pow(max(spotCos, 0.0), uLightSpotParams[i].y);
          }
        }
      }
      float NdotL = max(dot(N, L), 0.0);
      vec3 contrib = mAmb.rgb * uLightAmbient[i].rgb + mDif.rgb * uLightDiffuse[i].rgb * NdotL;
      if (NdotL > 0.0 && uMatShininess >= 0.0) {
        vec3 H = normalize(L + V);
        float NdotH = max(dot(N, H), 0.0);
        float spec = uMatShininess > 0.0 ? pow(NdotH, uMatShininess) : 1.0;
        contrib += mSpec.rgb * uLightSpecular[i].rgb * spec;
      }
      accum += contrib * atten;
    }
    color = vec4(clamp(accum, 0.0, 1.0), clamp(mDif.a, 0.0, 1.0));
  }

  if (uTexEnabled != 0) {
    vec4 tex = texture(uSampler, vTexCoord);
    if (uTexEnvMode == 1) { // REPLACE
      color = tex;
    } else if (uTexEnvMode == 2) { // DECAL
      color = vec4(mix(color.rgb, tex.rgb, tex.a), color.a);
    } else if (uTexEnvMode == 3) { // BLEND
      color = vec4(mix(color.rgb, uTexEnvColor.rgb, tex.rgb), color.a * tex.a);
    } else if (uTexEnvMode == 4) { // ADD
      color = vec4(clamp(color.rgb + tex.rgb, 0.0, 1.0), color.a * tex.a);
    } else { // MODULATE
      color = color * tex;
    }
  }

  if (!passAlpha(color.a)) discard;

  if (uFogMode != 0) {
    float z = abs(vEyePos.z);
    float f = 1.0;
    if (uFogMode == 1) { // LINEAR
      f = (uFogParams.z - z) / max(uFogParams.z - uFogParams.y, 1e-6);
    } else if (uFogMode == 2) { // EXP
      f = exp(-uFogParams.x * z);
    } else if (uFogMode == 3) { // EXP2
      float d = uFogParams.x * z;
      f = exp(-d * d);
    }
    f = clamp(f, 0.0, 1.0);
    color.rgb = mix(uFogColor.rgb, color.rgb, f);
  }

  outColor = color;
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

function colorMaterialCode(enabled: boolean, mode: number): number {
  if (!enabled) return 0;
  switch (mode) {
    case GL_AMBIENT: return 1;
    case GL_DIFFUSE: return 2;
    case GL_AMBIENT_AND_DIFFUSE: return 3;
    case GL_SPECULAR: return 4;
    case GL_EMISSION: return 5;
    default: return 3;
  }
}

function texEnvModeCode(mode: number): number {
  switch (mode) {
    case GL_REPLACE: return 1;
    case GL_DECAL: return 2;
    case GL_BLEND: return 3;
    case GL_ADD: return 4;
    default: return 0; // MODULATE
  }
}

function fogModeCode(enabled: boolean, mode: number): number {
  if (!enabled) return 0;
  switch (mode) {
    case GL_LINEAR: return 1;
    case GL_EXP: return 2;
    case GL_EXP2: return 3;
    default: return 2;
  }
}

function glTypeSize(type: number): number {
  switch (type) {
    case GL_BYTE:
    case GL_UNSIGNED_BYTE: return 1;
    case GL_SHORT:
    case GL_UNSIGNED_SHORT:
    case GL_UNSIGNED_SHORT_5_6_5:
    case GL_UNSIGNED_SHORT_4_4_4_4:
    case GL_UNSIGNED_SHORT_5_5_5_1: return 2;
    case GL_INT:
    case GL_UNSIGNED_INT:
    case GL_FLOAT: return 4;
    case GL_DOUBLE: return 8;
    default: return 1;
  }
}

function glFormatComponents(format: number): number {
  switch (format) {
    case GL_ALPHA:
    case GL_LUMINANCE:
    case GL_INTENSITY:
    case GL_RED: return 1;
    case GL_LUMINANCE_ALPHA: return 2;
    case GL_RGB:
    case GL_BGR: return 3;
    case GL_RGBA:
    case GL_BGRA: return 4;
    default: return 4;
  }
}

// Unpack any OpenGL 1.4 pixel buffer into tightly packed RGBA8 for WebGL2 upload.
export function unpackPixelsToRGBA(
  src: Uint8Array,
  width: number,
  height: number,
  format: number,
  type: number,
  rowLength: number,
  skipRows: number,
  skipPixels: number,
  alignment: number,
  isLE: boolean,
): Uint8Array {
  const out = new Uint8Array(width * height * 4);
  if (width <= 0 || height <= 0 || src.byteLength === 0) return out;

  const dv = new DataView(src.buffer, src.byteOffset, src.byteLength);
  const packed16 =
    type === GL_UNSIGNED_SHORT_5_6_5 ||
    type === GL_UNSIGNED_SHORT_4_4_4_4 ||
    type === GL_UNSIGNED_SHORT_5_5_5_1;
  const comps = packed16 ? 1 : glFormatComponents(format);
  const elemSize = glTypeSize(type);
  const pixelBytes = comps * elemSize;
  const effectiveRowPixels = rowLength > 0 ? rowLength : width;
  const rawRowBytes = effectiveRowPixels * pixelBytes;
  const align = alignment === 1 || alignment === 2 || alignment === 4 || alignment === 8 ? alignment : 4;
  const rowStride = (rawRowBytes + align - 1) & ~(align - 1);

  const readChan = (off: number): number => {
    if (off + elemSize > src.byteLength) return 0;
    switch (type) {
      case GL_UNSIGNED_BYTE: return src[off];
      case GL_BYTE: return Math.max(0, Math.round((dv.getInt8(off) / 127) * 255));
      case GL_UNSIGNED_SHORT: return dv.getUint16(off, isLE) >> 8;
      case GL_SHORT: return Math.max(0, Math.round((dv.getInt16(off, isLE) / 32767) * 255));
      case GL_UNSIGNED_INT: return (dv.getUint32(off, isLE) >>> 24) & 0xff;
      case GL_INT: return Math.max(0, Math.round((dv.getInt32(off, isLE) / 2147483647) * 255));
      case GL_FLOAT: return Math.max(0, Math.min(255, Math.round(dv.getFloat32(off, isLE) * 255)));
      default: return src[off];
    }
  };

  for (let y = 0; y < height; y++) {
    const rowBase = (skipRows + y) * rowStride + skipPixels * pixelBytes;
    const dstRow = y * width * 4;
    for (let x = 0; x < width; x++) {
      const pOff = rowBase + x * pixelBytes;
      const dOff = dstRow + x * 4;
      let r = 0, g = 0, b = 0, a = 255;

      if (packed16) {
        if (pOff + 2 <= src.byteLength) {
          const v = dv.getUint16(pOff, isLE);
          if (type === GL_UNSIGNED_SHORT_5_6_5) {
            r = Math.round(((v >> 11) & 0x1f) * (255 / 31));
            g = Math.round(((v >> 5) & 0x3f) * (255 / 63));
            b = Math.round((v & 0x1f) * (255 / 31));
          } else if (type === GL_UNSIGNED_SHORT_4_4_4_4) {
            r = ((v >> 12) & 0xf) * 17;
            g = ((v >> 8) & 0xf) * 17;
            b = ((v >> 4) & 0xf) * 17;
            a = (v & 0xf) * 17;
          } else {
            r = Math.round(((v >> 11) & 0x1f) * (255 / 31));
            g = Math.round(((v >> 6) & 0x1f) * (255 / 31));
            b = Math.round(((v >> 1) & 0x1f) * (255 / 31));
            a = (v & 1) ? 255 : 0;
          }
        }
      } else {
        const c0 = readChan(pOff);
        const c1 = comps > 1 ? readChan(pOff + elemSize) : 0;
        const c2 = comps > 2 ? readChan(pOff + elemSize * 2) : 0;
        const c3 = comps > 3 ? readChan(pOff + elemSize * 3) : 255;
        switch (format) {
          case GL_RGBA: r = c0; g = c1; b = c2; a = c3; break;
          case GL_BGRA: b = c0; g = c1; r = c2; a = c3; break;
          case GL_RGB: r = c0; g = c1; b = c2; a = 255; break;
          case GL_BGR: b = c0; g = c1; r = c2; a = 255; break;
          case GL_LUMINANCE: r = c0; g = c0; b = c0; a = 255; break;
          case GL_LUMINANCE_ALPHA: r = c0; g = c0; b = c0; a = c1; break;
          case GL_ALPHA: r = 255; g = 255; b = 255; a = c0; break;
          case GL_INTENSITY: r = c0; g = c0; b = c0; a = c0; break;
          case GL_RED: r = c0; g = 0; b = 0; a = 255; break;
          default: r = c0; g = c1; b = c2; a = c3; break;
        }
      }

      out[dOff] = r;
      out[dOff + 1] = g;
      out[dOff + 2] = b;
      out[dOff + 3] = a;
    }
  }
  return out;
}

interface Vertex {
  x: number; y: number; z: number;
  nx: number; ny: number; nz: number;
  r: number; g: number; b: number; a: number;
  s: number; t: number;
}

interface LightState {
  enabled: boolean;
  position: [number, number, number, number];
  ambient: [number, number, number, number];
  diffuse: [number, number, number, number];
  specular: [number, number, number, number];
  spotDir: [number, number, number];
  spotCutoff: number;
  spotExponent: number;
  constAtten: number;
  linearAtten: number;
  quadAtten: number;
}

interface TextureObject {
  id: number;
  tex: WebGLTexture | null;
  minFilter: number;
  magFilter: number;
  wrapS: number;
  wrapT: number;
  generateMipmap: boolean;
  width: number;
  height: number;
  hasMipLevels: boolean;
  uploaded: boolean;
}

interface DrawBatch {
  glMode: number; // WebGL TRIANGLES / LINES / POINTS
  vertices: Float32Array; // stride 12 floats: pos(3) normal(3) color(4) texcoord(2)
  vbo?: WebGLBuffer | null;
}

type ListItem =
  | { kind: 'batch'; batch: DrawBatch }
  | { kind: 'cmd'; bytes: Uint8Array };

interface CompiledList {
  items: ListItem[];
}

interface RasterSnapshot {
  viewport: [number, number, number, number];
  depthRange: [number, number];
  scissorTest: boolean;
  scissorBox: [number, number, number, number];
  depthTest: boolean;
  depthFunc: number;
  depthMask: boolean;
  colorMask: [boolean, boolean, boolean, boolean];
  cullFace: boolean;
  cullFaceMode: number;
  frontFace: number;
  blend: boolean;
  blendSrcRGB: number;
  blendDstRGB: number;
  blendSrcAlpha: number;
  blendDstAlpha: number;
  blendEq: number;
  blendColor: [number, number, number, number];
  stencilTest: boolean;
  stencilFunc: number;
  stencilRef: number;
  stencilValueMask: number;
  stencilMask: number;
  stencilFail: number;
  stencilZFail: number;
  stencilZPass: number;
  polygonOffsetFill: boolean;
  polygonOffsetFactor: number;
  polygonOffsetUnits: number;
  lineWidth: number;
  pointSize: number;
}

interface QueuedClear {
  kind: 'clear';
  mask: number;
  clearColor: [number, number, number, number];
  clearDepth: number;
  clearStencil: number;
  scissorTest: boolean;
  scissorBox: [number, number, number, number];
  depthMask: boolean;
  colorMask: [boolean, boolean, boolean, boolean];
  stencilMask: number;
}

interface QueuedDraw {
  kind: 'draw';
  batch: DrawBatch;
  useCachedVbo: boolean;
  mv: Float32Array;
  proj: Float32Array;
  texMat: Float32Array;
  raster: RasterSnapshot;
  lighting: boolean;
  lightMask: number;
  lightPos: Float32Array;
  lightAmbient: Float32Array;
  lightDiffuse: Float32Array;
  lightSpecular: Float32Array;
  lightSpotDir: Float32Array;
  lightSpotParams: Float32Array;
  lightAtten: Float32Array;
  lightModelAmbient: [number, number, number, number];
  localViewer: boolean;
  twoSide: boolean;
  matAmbient: [number, number, number, number];
  matDiffuse: [number, number, number, number];
  matSpecular: [number, number, number, number];
  matEmission: [number, number, number, number];
  matShininess: number;
  colorMaterial: number;
  texEnabled: boolean;
  boundTexId: number;
  texEnvMode: number;
  texEnvColor: [number, number, number, number];
  alphaTestFunc: number;
  alphaTestRef: number;
  fogMode: number;
  fogColor: [number, number, number, number];
  fogParams: [number, number, number];
}

type QueuedOp = QueuedClear | QueuedDraw;

interface QueuedFrame {
  ops: QueuedOp[];
}

interface AttribSnapshot {
  mask: number;
  clearColor: [number, number, number, number];
  clearDepth: number;
  clearStencil: number;
  depthTest: boolean;
  depthFunc: number;
  depthMask: boolean;
  colorMask: [boolean, boolean, boolean, boolean];
  cullFace: boolean;
  cullFaceMode: number;
  frontFace: number;
  blend: boolean;
  blendSrcRGB: number;
  blendDstRGB: number;
  blendSrcAlpha: number;
  blendDstAlpha: number;
  blendEq: number;
  blendColor: [number, number, number, number];
  stencilTest: boolean;
  stencilFunc: number;
  stencilRef: number;
  stencilValueMask: number;
  stencilMask: number;
  stencilFail: number;
  stencilZFail: number;
  stencilZPass: number;
  scissorTest: boolean;
  scissorBox: [number, number, number, number];
  viewport: [number, number, number, number];
  depthRange: [number, number];
  lighting: boolean;
  lights: LightState[];
  lightModelAmbient: [number, number, number, number];
  localViewer: boolean;
  twoSide: boolean;
  matAmbient: [number, number, number, number];
  matDiffuse: [number, number, number, number];
  matSpecular: [number, number, number, number];
  matEmission: [number, number, number, number];
  matShininess: number;
  colorMaterial: boolean;
  colorMaterialMode: number;
  shadeModel: number;
  curColor: [number, number, number, number];
  curNormal: [number, number, number];
  curTexCoord: [number, number];
  texture2D: boolean;
  boundTexId: number;
  texEnvMode: number;
  texEnvColor: [number, number, number, number];
  alphaTest: boolean;
  alphaTestFunc: number;
  alphaTestRef: number;
  fog: boolean;
  fogMode: number;
  fogDensity: number;
  fogStart: number;
  fogEnd: number;
  fogColor: [number, number, number, number];
  polygonOffsetFill: boolean;
  polygonOffsetFactor: number;
  polygonOffsetUnits: number;
  lineWidth: number;
  pointSize: number;
  matrixMode: number;
  listBase: number;
}

function makeDefaultLight(index: number): LightState {
  const is0 = index === 0;
  return {
    enabled: false,
    position: [0, 0, 1, 0],
    ambient: [0, 0, 0, 1],
    diffuse: is0 ? [1, 1, 1, 1] : [0, 0, 0, 1],
    specular: is0 ? [1, 1, 1, 1] : [0, 0, 0, 1],
    spotDir: [0, 0, -1],
    spotCutoff: 180,
    spotExponent: 0,
    constAtten: 1,
    linearAtten: 0,
    quadAtten: 0,
  };
}

function cloneLights(lights: LightState[]): LightState[] {
  return lights.map((l) => ({
    ...l,
    position: [...l.position],
    ambient: [...l.ambient],
    diffuse: [...l.diffuse],
    specular: [...l.specular],
    spotDir: [...l.spotDir],
  }));
}

export class GLXWebGLContext {
  public canvas: HTMLCanvasElement | null = null;
  private gl: WebGL2RenderingContext | null = null;
  private program: WebGLProgram | null = null;
  private dynamicVbo: WebGLBuffer | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  private whiteTex: WebGLTexture | null = null;

  // Uniform locations
  private uniforms = new Map<string, WebGLUniformLocation | null>();

  // Matrix stacks
  private matrixMode: number = GL_MODELVIEW;
  private mvStack: Float32Array[] = [mat4Identity()];
  private projStack: Float32Array[] = [mat4Identity()];
  private texStack: Float32Array[] = [mat4Identity()];

  // Raster & framebuffer state
  private viewport: [number, number, number, number] = [0, 0, 300, 300];
  private depthRange: [number, number] = [0, 1];
  private scissorTest = false;
  private scissorBox: [number, number, number, number] = [0, 0, 300, 300];
  private clearColor: [number, number, number, number] = [0, 0, 0, 1];
  private clearDepth = 1.0;
  private clearStencil = 0;
  private depthTest = false;
  private depthFunc = GL_LESS;
  private depthMask = true;
  private colorMask: [boolean, boolean, boolean, boolean] = [true, true, true, true];
  private cullFace = false;
  private cullFaceMode = GL_BACK;
  private frontFace = GL_CCW;
  private blend = false;
  private blendSrcRGB = GL_ONE;
  private blendDstRGB = GL_ZERO;
  private blendSrcAlpha = GL_ONE;
  private blendDstAlpha = GL_ZERO;
  private blendEq = GL_FUNC_ADD;
  private blendColor: [number, number, number, number] = [0, 0, 0, 0];
  private stencilTest = false;
  private stencilFunc = GL_ALWAYS;
  private stencilRef = 0;
  private stencilValueMask = 0xffffffff;
  private stencilMask = 0xffffffff;
  private stencilFail = GL_KEEP;
  private stencilZFail = GL_KEEP;
  private stencilZPass = GL_KEEP;
  private polygonOffsetFill = false;
  private polygonOffsetFactor = 0;
  private polygonOffsetUnits = 0;
  private lineWidth = 1.0;
  private pointSize = 1.0;
  private shadeModel = GL_SMOOTH;

  // Lighting & material state
  private lighting = false;
  private normalize = false;
  private rescaleNormal = false;
  private lights: LightState[] = Array.from({ length: MAX_LIGHTS }, (_, i) => makeDefaultLight(i));
  private lightModelAmbient: [number, number, number, number] = [0.2, 0.2, 0.2, 1];
  private localViewer = false;
  private twoSide = false;
  private matAmbient: [number, number, number, number] = [0.2, 0.2, 0.2, 1];
  private matDiffuse: [number, number, number, number] = [0.8, 0.8, 0.8, 1];
  private matSpecular: [number, number, number, number] = [0, 0, 0, 1];
  private matEmission: [number, number, number, number] = [0, 0, 0, 1];
  private matShininess = 0;
  private colorMaterial = false;
  private colorMaterialMode = GL_AMBIENT_AND_DIFFUSE;

  // Texture state
  private texture2D = false;
  private activeTextureUnit = 0;
  private boundTexId = 0;
  private texEnvMode = GL_MODULATE;
  private texEnvColor: [number, number, number, number] = [0, 0, 0, 0];
  private textures = new Map<number, TextureObject>();
  private nextTexId = 1;

  // Alpha test & Fog
  private alphaTest = false;
  private alphaTestFunc = GL_ALWAYS;
  private alphaTestRef = 0;
  private fog = false;
  private fogMode = GL_EXP;
  private fogDensity = 1.0;
  private fogStart = 0.0;
  private fogEnd = 1.0;
  private fogColor: [number, number, number, number] = [0, 0, 0, 0];

  // PixelStore state
  private unpackAlignment = 4;
  private unpackRowLength = 0;
  private unpackSkipRows = 0;
  private unpackSkipPixels = 0;
  private packAlignment = 4;

  // Immediate vertex attributes
  private curNormal: [number, number, number] = [0, 0, 1];
  private curColor: [number, number, number, number] = [1, 1, 1, 1];
  private curTexCoord: [number, number] = [0, 0];

  // Immediate mode accumulator
  private inBegin = false;
  private beginMode = GL_TRIANGLES;
  private beginVerts: Vertex[] = [];

  // Display lists & attrib stack
  private displayLists = new Map<number, CompiledList>();
  private nextDisplayList = 1;
  private listBase = 0;
  private recordingListId = 0;
  private recordingExecute = false;
  private recordingItems: ListItem[] = [];
  private savedCompileState: {
    shadeModel: number;
    curNormal: [number, number, number];
    curColor: [number, number, number, number];
    curTexCoord: [number, number];
  } | null = null;
  private attribStack: AttribSnapshot[] = [];

  // RenderLarge buffer
  private largeBuffer: Uint8Array[] = [];
  private lastError = 0;

  // Latest-frame coalescing so uncapped GLX apps render smoothly at browser 60Hz vsync
  private pendingFrame: QueuedFrame = { ops: [] };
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
      stencil: true,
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

    const uNames = [
      'uProjection', 'uModelView', 'uNormalMatrix', 'uTextureMatrix', 'uPointSize',
      'uLighting', 'uLightMask', 'uLightPos', 'uLightAmbient', 'uLightDiffuse',
      'uLightSpecular', 'uLightSpotDir', 'uLightSpotParams', 'uLightAtten',
      'uLightModelAmbient', 'uLocalViewer', 'uTwoSide',
      'uMatAmbient', 'uMatDiffuse', 'uMatSpecular', 'uMatEmission', 'uMatShininess',
      'uColorMaterial', 'uTexEnabled', 'uTexEnvMode', 'uTexEnvColor', 'uSampler',
      'uAlphaTestFunc', 'uAlphaTestRef', 'uFogMode', 'uFogColor', 'uFogParams',
    ];
    for (const name of uNames) {
      this.uniforms.set(name, gl.getUniformLocation(prog, name));
    }

    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);
    this.dynamicVbo = gl.createBuffer();

    // 1x1 white fallback texture for unbound/incomplete GL_TEXTURE_2D
    const wt = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, wt);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([255, 255, 255, 255]));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    this.whiteTex = wt;
  }

  public ensureSize(w: number, h: number) {
    const tw = Math.max(1, w);
    const th = Math.max(1, h);
    if (this.viewport[2] === 300 && this.viewport[3] === 300 && (tw !== 300 || th !== 300)) {
      this.viewport = [0, 0, tw, th];
      this.scissorBox = [0, 0, tw, th];
    }
    if (!this.canvas || !this.gl) return;
    if (this.canvas.width !== tw || this.canvas.height !== th) {
      this.canvas.width = tw;
      this.canvas.height = th;
      this.gl.viewport(this.viewport[0], this.viewport[1], this.viewport[2], this.viewport[3]);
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
      for (const item of list.items) {
        if (item.kind === 'batch' && item.batch.vbo) this.gl.deleteBuffer(item.batch.vbo);
      }
    }
    this.displayLists.clear();
    for (const t of this.textures.values()) {
      if (t.tex) this.gl.deleteTexture(t.tex);
    }
    this.textures.clear();
    if (this.whiteTex) this.gl.deleteTexture(this.whiteTex);
    if (this.dynamicVbo) this.gl.deleteBuffer(this.dynamicVbo);
    if (this.vao) this.gl.deleteVertexArray(this.vao);
    if (this.program) this.gl.deleteProgram(this.program);
    this.gl = null;
    this.canvas = null;
  }

  // --- Display Lists ---

  public genLists(range: number): number {
    if (range <= 0) return 0;
    const base = this.nextDisplayList;
    this.nextDisplayList += range;
    for (let i = 0; i < range; i++) {
      if (!this.displayLists.has(base + i)) {
        this.displayLists.set(base + i, { items: [] });
      }
    }
    return base;
  }

  public isList(id: number): boolean {
    return this.displayLists.has(id);
  }

  public startList(listId: number, mode: number) {
    this.deleteLists(listId, 1);
    this.recordingListId = listId;
    this.recordingExecute = mode === 0x1301; // GL_COMPILE_AND_EXECUTE
    this.recordingItems = [];
    this.savedCompileState = this.recordingExecute ? null : {
      shadeModel: this.shadeModel,
      curNormal: [...this.curNormal],
      curColor: [...this.curColor],
      curTexCoord: [...this.curTexCoord],
    };
  }

  public endList() {
    if (this.recordingListId === 0) return;
    // Merge adjacent geometry batches with the same primitive mode into single GPU VBOs
    const merged: ListItem[] = [];
    for (const item of this.recordingItems) {
      const prev = merged[merged.length - 1];
      if (
        item.kind === 'batch' &&
        prev?.kind === 'batch' &&
        prev.batch.glMode === item.batch.glMode
      ) {
        const combined = new Float32Array(prev.batch.vertices.length + item.batch.vertices.length);
        combined.set(prev.batch.vertices);
        combined.set(item.batch.vertices, prev.batch.vertices.length);
        prev.batch.vertices = combined;
      } else {
        merged.push(item);
      }
    }
    this.displayLists.set(this.recordingListId, { items: merged });
    this.recordingListId = 0;
    this.recordingExecute = false;
    this.recordingItems = [];
    if (this.savedCompileState) {
      this.shadeModel = this.savedCompileState.shadeModel;
      this.curNormal = this.savedCompileState.curNormal;
      this.curColor = this.savedCompileState.curColor;
      this.curTexCoord = this.savedCompileState.curTexCoord;
      this.savedCompileState = null;
    }
  }

  public deleteLists(base: number, range: number) {
    for (let i = 0; i < range; i++) {
      const list = this.displayLists.get(base + i);
      if (list && this.gl) {
        for (const item of list.items) {
          if (item.kind === 'batch' && item.batch.vbo) this.gl.deleteBuffer(item.batch.vbo);
        }
      }
      this.displayLists.delete(base + i);
    }
  }

  private replayList(listId: number, isLE: boolean, depth = 0) {
    if (depth > 32) return; // guard against recursive display lists
    const list = this.displayLists.get(listId);
    if (!list) return;
    for (const item of list.items) {
      if (item.kind === 'batch') {
        this.queueDraw(item.batch, true);
      } else {
        this.executeRenderStream(item.bytes, isLE, depth + 1);
      }
    }
  }

  // --- Textures ---

  private getOrCreateTexture(id: number): TextureObject {
    let t = this.textures.get(id);
    if (!t) {
      t = {
        id,
        tex: this.gl ? this.gl.createTexture() : null,
        minFilter: GL_NEAREST_MIPMAP_LINEAR,
        magFilter: GL_LINEAR,
        wrapS: GL_REPEAT,
        wrapT: GL_REPEAT,
        generateMipmap: false,
        width: 0,
        height: 0,
        hasMipLevels: false,
        uploaded: false,
      };
      this.textures.set(id, t);
      if (id >= this.nextTexId) this.nextTexId = id + 1;
    }
    return t;
  }

  public genTextures(n: number): number[] {
    const ids: number[] = [];
    const count = Math.max(0, Math.min(n, 65536));
    for (let i = 0; i < count; i++) {
      while (this.textures.has(this.nextTexId)) this.nextTexId++;
      const id = this.nextTexId++;
      this.getOrCreateTexture(id);
      ids.push(id);
    }
    return ids;
  }

  public deleteTextures(ids: number[]) {
    for (const id of ids) {
      if (id === 0) continue;
      const t = this.textures.get(id);
      if (t) {
        if (t.tex && this.gl) this.gl.deleteTexture(t.tex);
        this.textures.delete(id);
      }
      if (this.boundTexId === id) this.boundTexId = 0;
    }
  }

  public isTexture(id: number): boolean {
    return id !== 0 && this.textures.has(id);
  }

  private mapWrap(w: number): number {
    if (w === GL_CLAMP || w === GL_CLAMP_TO_EDGE) return GL_CLAMP_TO_EDGE;
    if (w === GL_MIRRORED_REPEAT) return GL_MIRRORED_REPEAT;
    return GL_REPEAT;
  }

  private applyTextureParams(t: TextureObject) {
    const gl = this.gl;
    if (!gl || !t.tex) return;
    gl.bindTexture(gl.TEXTURE_2D, t.tex);
    const needsMips =
      t.minFilter === GL_NEAREST_MIPMAP_NEAREST ||
      t.minFilter === GL_LINEAR_MIPMAP_NEAREST ||
      t.minFilter === GL_NEAREST_MIPMAP_LINEAR ||
      t.minFilter === GL_LINEAR_MIPMAP_LINEAR;
    let minF = t.minFilter;
    if (needsMips && !t.hasMipLevels && t.uploaded) {
      if (t.generateMipmap) {
        gl.generateMipmap(gl.TEXTURE_2D);
        t.hasMipLevels = true;
      } else {
        // Fallback so GL 1.x apps using default GL_NEAREST_MIPMAP_LINEAR without mipmaps still render
        minF = t.minFilter === GL_NEAREST_MIPMAP_NEAREST || t.minFilter === GL_NEAREST_MIPMAP_LINEAR
          ? GL_NEAREST
          : GL_LINEAR;
      }
    }
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, minF);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, t.magFilter === GL_NEAREST ? gl.NEAREST : gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, this.mapWrap(t.wrapS));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, this.mapWrap(t.wrapT));
  }

  private handleTexParameter(target: number, pname: number, val: number) {
    if (target !== GL_TEXTURE_2D) return;
    const t = this.getOrCreateTexture(this.boundTexId);
    switch (pname) {
      case GL_TEXTURE_MIN_FILTER: t.minFilter = val; break;
      case GL_TEXTURE_MAG_FILTER: t.magFilter = val; break;
      case GL_TEXTURE_WRAP_S: t.wrapS = val; break;
      case GL_TEXTURE_WRAP_T: t.wrapT = val; break;
      case GL_GENERATE_MIPMAP: t.generateMipmap = val !== 0; break;
    }
    this.applyTextureParams(t);
  }

  private handleTexImage2D(dv: DataView, data: Uint8Array, argOff: number, argLen: number, isLE: boolean) {
    // __GLX_PIXEL_HDR (20 bytes) + __GLX_TEXIMAGE_HDR (32 bytes) = 52 bytes
    if (argLen < 52) return;
    const rowLength = dv.getUint32(argOff + 4, isLE);
    const skipRows = dv.getUint32(argOff + 8, isLE);
    const skipPixels = dv.getUint32(argOff + 12, isLE);
    const alignment = dv.getUint32(argOff + 16, isLE) || this.unpackAlignment;

    const target = dv.getUint32(argOff + 20, isLE);
    const level = dv.getInt32(argOff + 24, isLE);
    // const internalFormat = dv.getInt32(argOff + 28, isLE);
    const width = dv.getInt32(argOff + 32, isLE);
    const height = dv.getInt32(argOff + 36, isLE);
    // const border = dv.getInt32(argOff + 40, isLE);
    const format = dv.getUint32(argOff + 44, isLE);
    const type = dv.getUint32(argOff + 48, isLE);

    if (target !== GL_TEXTURE_2D || width < 0 || height < 0 || level < 0) return;
    const t = this.getOrCreateTexture(this.boundTexId);
    if (level === 0) {
      t.width = width;
      t.height = height;
    } else {
      t.hasMipLevels = true;
    }
    t.uploaded = true;

    const gl = this.gl;
    if (!gl || !t.tex) return;

    const pixelSlice = argLen > 52 ? data.subarray(argOff + 52, argOff + argLen) : new Uint8Array(0);
    const rgba = pixelSlice.byteLength > 0
      ? unpackPixelsToRGBA(pixelSlice, width, height, format, type, rowLength, skipRows, skipPixels, alignment, isLE)
      : null;

    gl.bindTexture(gl.TEXTURE_2D, t.tex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, level, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
    if (level === 0 && t.generateMipmap && width > 0 && height > 0) {
      gl.generateMipmap(gl.TEXTURE_2D);
      t.hasMipLevels = true;
    }
    this.applyTextureParams(t);
  }

  private handleTexSubImage2D(dv: DataView, data: Uint8Array, argOff: number, argLen: number, isLE: boolean) {
    // __GLX_PIXEL_HDR (20 bytes) + __GLX_TEXSUBIMAGE_HDR (36 bytes) = 56 bytes
    if (argLen < 56) return;
    const rowLength = dv.getUint32(argOff + 4, isLE);
    const skipRows = dv.getUint32(argOff + 8, isLE);
    const skipPixels = dv.getUint32(argOff + 12, isLE);
    const alignment = dv.getUint32(argOff + 16, isLE) || this.unpackAlignment;

    const target = dv.getUint32(argOff + 20, isLE);
    const level = dv.getInt32(argOff + 24, isLE);
    const xoffset = dv.getInt32(argOff + 28, isLE);
    const yoffset = dv.getInt32(argOff + 32, isLE);
    const width = dv.getInt32(argOff + 36, isLE);
    const height = dv.getInt32(argOff + 40, isLE);
    const format = dv.getUint32(argOff + 44, isLE);
    const type = dv.getUint32(argOff + 48, isLE);
    const nullImage = dv.getUint32(argOff + 52, isLE);

    if (target !== GL_TEXTURE_2D || nullImage !== 0 || width <= 0 || height <= 0) return;
    const t = this.getOrCreateTexture(this.boundTexId);
    const gl = this.gl;
    if (!gl || !t.tex || !t.uploaded) return;

    const pixelSlice = data.subarray(argOff + 56, argOff + argLen);
    const rgba = unpackPixelsToRGBA(pixelSlice, width, height, format, type, rowLength, skipRows, skipPixels, alignment, isLE);
    gl.bindTexture(gl.TEXTURE_2D, t.tex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texSubImage2D(gl.TEXTURE_2D, level, xoffset, yoffset, width, height, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
    if (level === 0 && t.generateMipmap) {
      gl.generateMipmap(gl.TEXTURE_2D);
      t.hasMipLevels = true;
    }
  }

  // --- PixelStore & ReadPixels ---

  public pixelStore(pname: number, param: number) {
    const v = Math.round(param);
    switch (pname) {
      case GL_UNPACK_ALIGNMENT: if (v === 1 || v === 2 || v === 4 || v === 8) this.unpackAlignment = v; break;
      case GL_UNPACK_ROW_LENGTH: this.unpackRowLength = Math.max(0, v); break;
      case GL_UNPACK_SKIP_ROWS: this.unpackSkipRows = Math.max(0, v); break;
      case GL_UNPACK_SKIP_PIXELS: this.unpackSkipPixels = Math.max(0, v); break;
      case GL_PACK_ALIGNMENT: if (v === 1 || v === 2 || v === 4 || v === 8) this.packAlignment = v; break;
      case GL_UNPACK_SWAP_BYTES: break;
    }
  }

  public readPixels(x: number, y: number, width: number, height: number, format: number, type: number): Uint8Array {
    if (width <= 0 || height <= 0) return new Uint8Array(0);
    // Flush any pending ops synchronously before reading back
    if (this.pendingFrame.ops.length > 0 && this.gl) {
      this.executeFrameOnGL(this.pendingFrame);
      this.pendingFrame = { ops: [] };
    }

    const rgba = new Uint8Array(width * height * 4);
    if (this.gl) {
      this.gl.readPixels(x, y, width, height, this.gl.RGBA, this.gl.UNSIGNED_BYTE, rgba);
    }

    const comps = glFormatComponents(format);
    const elemSize = type === GL_FLOAT ? 4 : 1;
    const rawRow = width * comps * elemSize;
    const align = this.packAlignment;
    const rowStride = (rawRow + align - 1) & ~(align - 1);
    const out = new Uint8Array(rowStride * height);
    const outDv = new DataView(out.buffer);

    for (let row = 0; row < height; row++) {
      const srcRow = row * width * 4;
      const dstRow = row * rowStride;
      for (let col = 0; col < width; col++) {
        const s = srcRow + col * 4;
        const r = rgba[s], g = rgba[s + 1], b = rgba[s + 2], a = rgba[s + 3];
        const d = dstRow + col * comps * elemSize;
        const vals =
          format === GL_BGRA ? [b, g, r, a] :
          format === GL_RGB ? [r, g, b] :
          format === GL_BGR ? [b, g, r] :
          format === GL_ALPHA ? [a] :
          format === GL_RED || format === GL_LUMINANCE ? [r] :
          format === GL_LUMINANCE_ALPHA ? [r, a] :
          [r, g, b, a];
        for (let k = 0; k < vals.length; k++) {
          if (type === GL_FLOAT) outDv.setFloat32(d + k * 4, vals[k] / 255, true);
          else out[d + k] = vals[k];
        }
      }
    }
    return out;
  }

  // --- Queries ---

  public getError(): number {
    const e = this.lastError;
    this.lastError = 0;
    return e;
  }

  public isEnabled(cap: number): boolean {
    if (cap >= GL_LIGHT0 && cap <= GL_LIGHT7) return this.lights[cap - GL_LIGHT0].enabled;
    switch (cap) {
      case GL_DEPTH_TEST: return this.depthTest;
      case GL_CULL_FACE: return this.cullFace;
      case GL_BLEND: return this.blend;
      case GL_LIGHTING: return this.lighting;
      case GL_COLOR_MATERIAL: return this.colorMaterial;
      case GL_TEXTURE_2D: return this.texture2D;
      case GL_SCISSOR_TEST: return this.scissorTest;
      case GL_ALPHA_TEST: return this.alphaTest;
      case GL_FOG: return this.fog;
      case GL_STENCIL_TEST: return this.stencilTest;
      case GL_NORMALIZE: return this.normalize;
      case GL_RESCALE_NORMAL: return this.rescaleNormal;
      case GL_POLYGON_OFFSET_FILL: return this.polygonOffsetFill;
      default: return false;
    }
  }

  public getBooleanv(pname: number): number[] {
    switch (pname) {
      case 0x0c32: return [1]; // GL_DOUBLEBUFFER
      case 0x0c31: return [1]; // GL_RGBA_MODE
      case 0x0c33: return [0]; // GL_STEREO
      case 0x0b72: return [this.depthMask ? 1 : 0]; // GL_DEPTH_WRITEMASK
      case 0x0c23: return this.colorMask.map((b) => (b ? 1 : 0)); // GL_COLOR_WRITEMASK
      case GL_LIGHT_MODEL_LOCAL_VIEWER: return [this.localViewer ? 1 : 0];
      case GL_LIGHT_MODEL_TWO_SIDE: return [this.twoSide ? 1 : 0];
      default: return [this.isEnabled(pname) ? 1 : 0];
    }
  }

  public getIntegerv(pname: number): number[] {
    switch (pname) {
      case 0x0ba2: return [...this.viewport]; // GL_VIEWPORT
      case 0x0c10: return [...this.scissorBox]; // GL_SCISSOR_BOX
      case 0x0ba0: return [this.matrixMode]; // GL_MATRIX_MODE
      case 0x0ba3: return [this.mvStack.length]; // GL_MODELVIEW_STACK_DEPTH
      case 0x0ba4: return [this.projStack.length]; // GL_PROJECTION_STACK_DEPTH
      case 0x0ba5: return [this.texStack.length]; // GL_TEXTURE_STACK_DEPTH
      case 0x0d31: return [MAX_LIGHTS]; // GL_MAX_LIGHTS
      case 0x0d32: return [6]; // GL_MAX_CLIP_PLANES
      case 0x0d33: return [4096]; // GL_MAX_TEXTURE_SIZE
      case 0x0d36: return [32]; // GL_MAX_MODELVIEW_STACK_DEPTH
      case 0x0d38: return [16]; // GL_MAX_PROJECTION_STACK_DEPTH
      case 0x0d39: return [16]; // GL_MAX_TEXTURE_STACK_DEPTH
      case 0x0d3a: return [4096, 4096]; // GL_MAX_VIEWPORT_DIMS
      case 0x0d3b: return [16]; // GL_MAX_ATTRIB_STACK_DEPTH
      case 0x84e2: return [2]; // GL_MAX_TEXTURE_UNITS
      case 0x0d50: return [4]; // GL_SUBPIXEL_BITS
      case 0x0d52: return [8]; // GL_RED_BITS
      case 0x0d53: return [8]; // GL_GREEN_BITS
      case 0x0d54: return [8]; // GL_BLUE_BITS
      case 0x0d55: return [8]; // GL_ALPHA_BITS
      case 0x0d56: return [24]; // GL_DEPTH_BITS
      case 0x0d57: return [8]; // GL_STENCIL_BITS
      case 0x8069: return [this.boundTexId]; // GL_TEXTURE_BINDING_2D
      case 0x84e0: return [GL_TEXTURE0 + this.activeTextureUnit]; // GL_ACTIVE_TEXTURE
      case 0x0b45: return [this.cullFaceMode]; // GL_CULL_FACE_MODE
      case 0x0b46: return [this.frontFace]; // GL_FRONT_FACE
      case 0x0b74: return [this.depthFunc]; // GL_DEPTH_FUNC
      case 0x0b54: return [this.shadeModel]; // GL_SHADE_MODEL
      case 0x0be0: return [this.blendDstRGB]; // GL_BLEND_DST
      case 0x0be1: return [this.blendSrcRGB]; // GL_BLEND_SRC
      case GL_UNPACK_ALIGNMENT: return [this.unpackAlignment];
      case GL_PACK_ALIGNMENT: return [this.packAlignment];
      case 0x0b32: return [this.listBase]; // GL_LIST_BASE
      default: return [0];
    }
  }

  public getFloatv(pname: number): number[] {
    switch (pname) {
      case 0x0ba6: return Array.from(this.mvStack[this.mvStack.length - 1]); // GL_MODELVIEW_MATRIX
      case 0x0ba7: return Array.from(this.projStack[this.projStack.length - 1]); // GL_PROJECTION_MATRIX
      case 0x0ba8: return Array.from(this.texStack[this.texStack.length - 1]); // GL_TEXTURE_MATRIX
      case 0x0b00: return [...this.curColor]; // GL_CURRENT_COLOR
      case 0x0b02: return [...this.curNormal]; // GL_CURRENT_NORMAL
      case 0x0b03: return [this.curTexCoord[0], this.curTexCoord[1], 0, 1]; // GL_CURRENT_TEXTURE_COORDS
      case 0x0c22: return [...this.clearColor]; // GL_COLOR_CLEAR_VALUE
      case 0x0b73: return [this.clearDepth]; // GL_DEPTH_CLEAR_VALUE
      case 0x0b70: return [...this.depthRange]; // GL_DEPTH_RANGE
      case 0x0b11: return [this.pointSize]; // GL_POINT_SIZE
      case 0x0b12: return [1, 64]; // GL_POINT_SIZE_RANGE
      case 0x0b21: return [this.lineWidth]; // GL_LINE_WIDTH
      case 0x0b22: return [1, 16]; // GL_LINE_WIDTH_RANGE
      case 0x846e: return [1, 16]; // GL_ALIASED_LINE_WIDTH_RANGE
      case 0x846d: return [1, 64]; // GL_ALIASED_POINT_SIZE_RANGE
      case GL_FOG_COLOR: return [...this.fogColor];
      case GL_FOG_DENSITY: return [this.fogDensity];
      case GL_FOG_START: return [this.fogStart];
      case GL_FOG_END: return [this.fogEnd];
      case GL_LIGHT_MODEL_AMBIENT: return [...this.lightModelAmbient];
      default: return this.getIntegerv(pname);
    }
  }

  public getDoublev(pname: number): number[] {
    return this.getFloatv(pname);
  }

  // --- Internal State Helpers ---

  private currentStack(): Float32Array[] {
    if (this.matrixMode === GL_PROJECTION) return this.projStack;
    if (this.matrixMode === GL_TEXTURE) return this.texStack;
    return this.mvStack;
  }

  private multTop(m: Float32Array) {
    const stack = this.currentStack();
    stack[stack.length - 1] = mat4Multiply(stack[stack.length - 1], m);
  }

  private setCap(cap: number, enabled: boolean) {
    if (cap >= GL_LIGHT0 && cap <= GL_LIGHT7) {
      this.lights[cap - GL_LIGHT0].enabled = enabled;
      return;
    }
    switch (cap) {
      case GL_DEPTH_TEST: this.depthTest = enabled; break;
      case GL_CULL_FACE: this.cullFace = enabled; break;
      case GL_BLEND: this.blend = enabled; break;
      case GL_LIGHTING: this.lighting = enabled; break;
      case GL_COLOR_MATERIAL: this.colorMaterial = enabled; break;
      case GL_TEXTURE_2D: this.texture2D = enabled; break;
      case GL_SCISSOR_TEST: this.scissorTest = enabled; break;
      case GL_ALPHA_TEST: this.alphaTest = enabled; break;
      case GL_FOG: this.fog = enabled; break;
      case GL_STENCIL_TEST: this.stencilTest = enabled; break;
      case GL_NORMALIZE: this.normalize = enabled; break;
      case GL_RESCALE_NORMAL: this.rescaleNormal = enabled; break;
      case GL_POLYGON_OFFSET_FILL: this.polygonOffsetFill = enabled; break;
    }
  }

  private pushAttrib(mask: number) {
    if (this.attribStack.length >= 16) return;
    this.attribStack.push({
      mask,
      clearColor: [...this.clearColor],
      clearDepth: this.clearDepth,
      clearStencil: this.clearStencil,
      depthTest: this.depthTest,
      depthFunc: this.depthFunc,
      depthMask: this.depthMask,
      colorMask: [...this.colorMask],
      cullFace: this.cullFace,
      cullFaceMode: this.cullFaceMode,
      frontFace: this.frontFace,
      blend: this.blend,
      blendSrcRGB: this.blendSrcRGB,
      blendDstRGB: this.blendDstRGB,
      blendSrcAlpha: this.blendSrcAlpha,
      blendDstAlpha: this.blendDstAlpha,
      blendEq: this.blendEq,
      blendColor: [...this.blendColor],
      stencilTest: this.stencilTest,
      stencilFunc: this.stencilFunc,
      stencilRef: this.stencilRef,
      stencilValueMask: this.stencilValueMask,
      stencilMask: this.stencilMask,
      stencilFail: this.stencilFail,
      stencilZFail: this.stencilZFail,
      stencilZPass: this.stencilZPass,
      scissorTest: this.scissorTest,
      scissorBox: [...this.scissorBox],
      viewport: [...this.viewport],
      depthRange: [...this.depthRange],
      lighting: this.lighting,
      lights: cloneLights(this.lights),
      lightModelAmbient: [...this.lightModelAmbient],
      localViewer: this.localViewer,
      twoSide: this.twoSide,
      matAmbient: [...this.matAmbient],
      matDiffuse: [...this.matDiffuse],
      matSpecular: [...this.matSpecular],
      matEmission: [...this.matEmission],
      matShininess: this.matShininess,
      colorMaterial: this.colorMaterial,
      colorMaterialMode: this.colorMaterialMode,
      shadeModel: this.shadeModel,
      curColor: [...this.curColor],
      curNormal: [...this.curNormal],
      curTexCoord: [...this.curTexCoord],
      texture2D: this.texture2D,
      boundTexId: this.boundTexId,
      texEnvMode: this.texEnvMode,
      texEnvColor: [...this.texEnvColor],
      alphaTest: this.alphaTest,
      alphaTestFunc: this.alphaTestFunc,
      alphaTestRef: this.alphaTestRef,
      fog: this.fog,
      fogMode: this.fogMode,
      fogDensity: this.fogDensity,
      fogStart: this.fogStart,
      fogEnd: this.fogEnd,
      fogColor: [...this.fogColor],
      polygonOffsetFill: this.polygonOffsetFill,
      polygonOffsetFactor: this.polygonOffsetFactor,
      polygonOffsetUnits: this.polygonOffsetUnits,
      lineWidth: this.lineWidth,
      pointSize: this.pointSize,
      matrixMode: this.matrixMode,
      listBase: this.listBase,
    });
  }

  private popAttrib() {
    const s = this.attribStack.pop();
    if (!s) return;
    const m = s.mask;
    if (m & 0x00000001) { this.curColor = s.curColor; this.curNormal = s.curNormal; this.curTexCoord = s.curTexCoord; } // CURRENT_BIT
    if (m & 0x00000002) { this.pointSize = s.pointSize; } // POINT_BIT
    if (m & 0x00000004) { this.lineWidth = s.lineWidth; } // LINE_BIT
    if (m & 0x00000008) { this.cullFace = s.cullFace; this.cullFaceMode = s.cullFaceMode; this.frontFace = s.frontFace; this.polygonOffsetFill = s.polygonOffsetFill; this.polygonOffsetFactor = s.polygonOffsetFactor; this.polygonOffsetUnits = s.polygonOffsetUnits; } // POLYGON_BIT
    if (m & 0x00000040) { this.lighting = s.lighting; this.lights = s.lights; this.lightModelAmbient = s.lightModelAmbient; this.localViewer = s.localViewer; this.twoSide = s.twoSide; this.matAmbient = s.matAmbient; this.matDiffuse = s.matDiffuse; this.matSpecular = s.matSpecular; this.matEmission = s.matEmission; this.matShininess = s.matShininess; this.colorMaterial = s.colorMaterial; this.colorMaterialMode = s.colorMaterialMode; this.shadeModel = s.shadeModel; } // LIGHTING_BIT
    if (m & 0x00000080) { this.fog = s.fog; this.fogMode = s.fogMode; this.fogDensity = s.fogDensity; this.fogStart = s.fogStart; this.fogEnd = s.fogEnd; this.fogColor = s.fogColor; } // FOG_BIT
    if (m & 0x00000100) { this.depthTest = s.depthTest; this.depthFunc = s.depthFunc; this.depthMask = s.depthMask; this.clearDepth = s.clearDepth; } // DEPTH_BUFFER_BIT
    if (m & 0x00000400) { this.stencilTest = s.stencilTest; this.stencilFunc = s.stencilFunc; this.stencilRef = s.stencilRef; this.stencilValueMask = s.stencilValueMask; this.stencilMask = s.stencilMask; this.stencilFail = s.stencilFail; this.stencilZFail = s.stencilZFail; this.stencilZPass = s.stencilZPass; this.clearStencil = s.clearStencil; } // STENCIL_BUFFER_BIT
    if (m & 0x00000800) { this.viewport = s.viewport; this.depthRange = s.depthRange; } // VIEWPORT_BIT
    if (m & 0x00001000) { this.matrixMode = s.matrixMode; } // TRANSFORM_BIT
    if (m & 0x00002000) { // ENABLE_BIT
      this.depthTest = s.depthTest; this.cullFace = s.cullFace; this.blend = s.blend;
      this.lighting = s.lighting; this.colorMaterial = s.colorMaterial; this.texture2D = s.texture2D;
      this.scissorTest = s.scissorTest; this.alphaTest = s.alphaTest; this.fog = s.fog;
      this.stencilTest = s.stencilTest; this.polygonOffsetFill = s.polygonOffsetFill;
      for (let i = 0; i < MAX_LIGHTS; i++) this.lights[i].enabled = s.lights[i].enabled;
    }
    if (m & 0x00004000) { // COLOR_BUFFER_BIT
      this.alphaTest = s.alphaTest; this.alphaTestFunc = s.alphaTestFunc; this.alphaTestRef = s.alphaTestRef;
      this.blend = s.blend; this.blendSrcRGB = s.blendSrcRGB; this.blendDstRGB = s.blendDstRGB;
      this.blendSrcAlpha = s.blendSrcAlpha; this.blendDstAlpha = s.blendDstAlpha; this.blendEq = s.blendEq;
      this.blendColor = s.blendColor; this.colorMask = s.colorMask; this.clearColor = s.clearColor;
    }
    if (m & 0x00020000) { this.listBase = s.listBase; } // LIST_BIT
    if (m & 0x00040000) { this.texture2D = s.texture2D; this.boundTexId = s.boundTexId; this.texEnvMode = s.texEnvMode; this.texEnvColor = s.texEnvColor; } // TEXTURE_BIT
    if (m & 0x00080000) { this.scissorTest = s.scissorTest; this.scissorBox = s.scissorBox; } // SCISSOR_BIT
  }

  private pushVertex(x: number, y: number, z: number) {
    if (!this.inBegin) return;
    this.beginVerts.push({
      x, y, z,
      nx: this.curNormal[0], ny: this.curNormal[1], nz: this.curNormal[2],
      r: this.curColor[0], g: this.curColor[1], b: this.curColor[2], a: this.curColor[3],
      s: this.curTexCoord[0], t: this.curTexCoord[1],
    });
  }

  private emitBatch(mode: number, verts: Vertex[]) {
    if (verts.length === 0) return;
    const flat = this.shadeModel === GL_FLAT;
    const out: number[] = [];
    const pushV = (v: Vertex, nSource: Vertex) => {
      out.push(
        v.x, v.y, v.z,
        nSource.nx, nSource.ny, nSource.nz,
        nSource.r, nSource.g, nSource.b, nSource.a,
        v.s, v.t,
      );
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
    };

    if (this.recordingListId !== 0) {
      this.recordingItems.push({ kind: 'batch', batch });
      if (this.recordingExecute) {
        this.queueDraw(batch, false);
      }
    } else {
      this.queueDraw(batch, false);
    }
  }

  private snapshotRaster(): RasterSnapshot {
    return {
      viewport: [...this.viewport],
      depthRange: [...this.depthRange],
      scissorTest: this.scissorTest,
      scissorBox: [...this.scissorBox],
      depthTest: this.depthTest,
      depthFunc: this.depthFunc,
      depthMask: this.depthMask,
      colorMask: [...this.colorMask],
      cullFace: this.cullFace,
      cullFaceMode: this.cullFaceMode,
      frontFace: this.frontFace,
      blend: this.blend,
      blendSrcRGB: this.blendSrcRGB,
      blendDstRGB: this.blendDstRGB,
      blendSrcAlpha: this.blendSrcAlpha,
      blendDstAlpha: this.blendDstAlpha,
      blendEq: this.blendEq,
      blendColor: [...this.blendColor],
      stencilTest: this.stencilTest,
      stencilFunc: this.stencilFunc,
      stencilRef: this.stencilRef,
      stencilValueMask: this.stencilValueMask,
      stencilMask: this.stencilMask,
      stencilFail: this.stencilFail,
      stencilZFail: this.stencilZFail,
      stencilZPass: this.stencilZPass,
      polygonOffsetFill: this.polygonOffsetFill,
      polygonOffsetFactor: this.polygonOffsetFactor,
      polygonOffsetUnits: this.polygonOffsetUnits,
      lineWidth: this.lineWidth,
      pointSize: this.pointSize,
    };
  }

  private queueDraw(batch: DrawBatch, useCachedVbo: boolean) {
    let lightMask = 0;
    const lightPos = new Float32Array(MAX_LIGHTS * 4);
    const lightAmbient = new Float32Array(MAX_LIGHTS * 4);
    const lightDiffuse = new Float32Array(MAX_LIGHTS * 4);
    const lightSpecular = new Float32Array(MAX_LIGHTS * 4);
    const lightSpotDir = new Float32Array(MAX_LIGHTS * 3);
    const lightSpotParams = new Float32Array(MAX_LIGHTS * 2);
    const lightAtten = new Float32Array(MAX_LIGHTS * 3);

    for (let i = 0; i < MAX_LIGHTS; i++) {
      const l = this.lights[i];
      if (l.enabled) lightMask |= (1 << i);
      lightPos.set(l.position, i * 4);
      lightAmbient.set(l.ambient, i * 4);
      lightDiffuse.set(l.diffuse, i * 4);
      lightSpecular.set(l.specular, i * 4);
      lightSpotDir.set(l.spotDir, i * 3);
      lightSpotParams[i * 2] = l.spotCutoff >= 180 ? -1.0 : Math.cos((l.spotCutoff * Math.PI) / 180);
      lightSpotParams[i * 2 + 1] = l.spotExponent;
      lightAtten[i * 3] = l.constAtten;
      lightAtten[i * 3 + 1] = l.linearAtten;
      lightAtten[i * 3 + 2] = l.quadAtten;
    }

    this.pendingFrame.ops.push({
      kind: 'draw',
      batch,
      useCachedVbo,
      mv: new Float32Array(this.mvStack[this.mvStack.length - 1]),
      proj: new Float32Array(this.projStack[this.projStack.length - 1]),
      texMat: new Float32Array(this.texStack[this.texStack.length - 1]),
      raster: this.snapshotRaster(),
      lighting: this.lighting,
      lightMask,
      lightPos,
      lightAmbient,
      lightDiffuse,
      lightSpecular,
      lightSpotDir,
      lightSpotParams,
      lightAtten,
      lightModelAmbient: [...this.lightModelAmbient],
      localViewer: this.localViewer,
      twoSide: this.twoSide,
      matAmbient: [...this.matAmbient],
      matDiffuse: [...this.matDiffuse],
      matSpecular: [...this.matSpecular],
      matEmission: [...this.matEmission],
      matShininess: this.matShininess,
      colorMaterial: colorMaterialCode(this.colorMaterial, this.colorMaterialMode),
      texEnabled: this.texture2D,
      boundTexId: this.boundTexId,
      texEnvMode: texEnvModeCode(this.texEnvMode),
      texEnvColor: [...this.texEnvColor],
      alphaTestFunc: this.alphaTest ? this.alphaTestFunc : 0,
      alphaTestRef: this.alphaTestRef,
      fogMode: fogModeCode(this.fog, this.fogMode),
      fogColor: [...this.fogColor],
      fogParams: [this.fogDensity, this.fogStart, this.fogEnd],
    });
  }

  private applyRasterState(gl: WebGL2RenderingContext, r: RasterSnapshot) {
    gl.viewport(r.viewport[0], r.viewport[1], Math.max(1, r.viewport[2]), Math.max(1, r.viewport[3]));
    gl.depthRange(r.depthRange[0], r.depthRange[1]);

    if (r.scissorTest) {
      gl.enable(gl.SCISSOR_TEST);
      gl.scissor(r.scissorBox[0], r.scissorBox[1], Math.max(0, r.scissorBox[2]), Math.max(0, r.scissorBox[3]));
    } else {
      gl.disable(gl.SCISSOR_TEST);
    }

    if (r.depthTest) gl.enable(gl.DEPTH_TEST); else gl.disable(gl.DEPTH_TEST);
    gl.depthFunc(r.depthFunc);
    gl.depthMask(r.depthMask);
    gl.colorMask(r.colorMask[0], r.colorMask[1], r.colorMask[2], r.colorMask[3]);

    if (r.cullFace) gl.enable(gl.CULL_FACE); else gl.disable(gl.CULL_FACE);
    gl.cullFace(r.cullFaceMode);
    gl.frontFace(r.frontFace);

    if (r.blend) gl.enable(gl.BLEND); else gl.disable(gl.BLEND);
    gl.blendFuncSeparate(r.blendSrcRGB, r.blendDstRGB, r.blendSrcAlpha, r.blendDstAlpha);
    gl.blendEquation(r.blendEq);
    gl.blendColor(r.blendColor[0], r.blendColor[1], r.blendColor[2], r.blendColor[3]);

    if (r.stencilTest) gl.enable(gl.STENCIL_TEST); else gl.disable(gl.STENCIL_TEST);
    gl.stencilFunc(r.stencilFunc, r.stencilRef, r.stencilValueMask);
    gl.stencilMask(r.stencilMask);
    gl.stencilOp(r.stencilFail, r.stencilZFail, r.stencilZPass);

    if (r.polygonOffsetFill) {
      gl.enable(gl.POLYGON_OFFSET_FILL);
      gl.polygonOffset(r.polygonOffsetFactor, r.polygonOffsetUnits);
    } else {
      gl.disable(gl.POLYGON_OFFSET_FILL);
    }

    gl.lineWidth(Math.max(1, r.lineWidth));
  }

  private drawQueued(item: QueuedDraw) {
    const gl = this.gl;
    const { batch, useCachedVbo } = item;
    if (!gl || !this.program || batch.vertices.length === 0) return;

    this.applyRasterState(gl, item.raster);

    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);

    const u = (name: string) => this.uniforms.get(name) ?? null;
    gl.uniformMatrix4fv(u('uProjection'), false, item.proj);
    gl.uniformMatrix4fv(u('uModelView'), false, item.mv);
    gl.uniformMatrix3fv(u('uNormalMatrix'), false, mat4NormalMat3(item.mv));
    gl.uniformMatrix4fv(u('uTextureMatrix'), false, item.texMat);
    gl.uniform1f(u('uPointSize'), item.raster.pointSize);

    gl.uniform1i(u('uLighting'), item.lighting ? 1 : 0);
    gl.uniform1i(u('uLightMask'), item.lightMask);
    gl.uniform4fv(u('uLightPos'), item.lightPos);
    gl.uniform4fv(u('uLightAmbient'), item.lightAmbient);
    gl.uniform4fv(u('uLightDiffuse'), item.lightDiffuse);
    gl.uniform4fv(u('uLightSpecular'), item.lightSpecular);
    gl.uniform3fv(u('uLightSpotDir'), item.lightSpotDir);
    gl.uniform2fv(u('uLightSpotParams'), item.lightSpotParams);
    gl.uniform3fv(u('uLightAtten'), item.lightAtten);

    gl.uniform4fv(u('uLightModelAmbient'), item.lightModelAmbient);
    gl.uniform1i(u('uLocalViewer'), item.localViewer ? 1 : 0);
    gl.uniform1i(u('uTwoSide'), item.twoSide ? 1 : 0);

    gl.uniform4fv(u('uMatAmbient'), item.matAmbient);
    gl.uniform4fv(u('uMatDiffuse'), item.matDiffuse);
    gl.uniform4fv(u('uMatSpecular'), item.matSpecular);
    gl.uniform4fv(u('uMatEmission'), item.matEmission);
    gl.uniform1f(u('uMatShininess'), item.matShininess);
    gl.uniform1i(u('uColorMaterial'), item.colorMaterial);

    gl.uniform1i(u('uTexEnabled'), item.texEnabled ? 1 : 0);
    gl.uniform1i(u('uTexEnvMode'), item.texEnvMode);
    gl.uniform4fv(u('uTexEnvColor'), item.texEnvColor);
    gl.activeTexture(gl.TEXTURE0);
    const texObj = item.texEnabled ? this.textures.get(item.boundTexId) : null;
    gl.bindTexture(gl.TEXTURE_2D, texObj?.uploaded && texObj.tex ? texObj.tex : this.whiteTex);
    gl.uniform1i(u('uSampler'), 0);

    gl.uniform1i(u('uAlphaTestFunc'), item.alphaTestFunc);
    gl.uniform1f(u('uAlphaTestRef'), item.alphaTestRef);
    gl.uniform1i(u('uFogMode'), item.fogMode);
    gl.uniform4fv(u('uFogColor'), item.fogColor);
    gl.uniform3fv(u('uFogParams'), item.fogParams);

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

    const stride = 12 * 4;
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, stride, 3 * 4);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 4, gl.FLOAT, false, stride, 6 * 4);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 2, gl.FLOAT, false, stride, 10 * 4);

    gl.drawArrays(batch.glMode, 0, batch.vertices.length / 12);
  }

  private executeFrameOnGL(frame: QueuedFrame) {
    const gl = this.gl;
    if (!gl) return;
    for (const op of frame.ops) {
      if (op.kind === 'clear') {
        if (op.scissorTest) {
          gl.enable(gl.SCISSOR_TEST);
          gl.scissor(op.scissorBox[0], op.scissorBox[1], Math.max(0, op.scissorBox[2]), Math.max(0, op.scissorBox[3]));
        } else {
          gl.disable(gl.SCISSOR_TEST);
        }
        gl.depthMask(op.depthMask);
        gl.colorMask(op.colorMask[0], op.colorMask[1], op.colorMask[2], op.colorMask[3]);
        gl.stencilMask(op.stencilMask);
        let glMask = 0;
        if (op.mask & GL_COLOR_BUFFER_BIT) glMask |= gl.COLOR_BUFFER_BIT;
        if (op.mask & GL_DEPTH_BUFFER_BIT) glMask |= gl.DEPTH_BUFFER_BIT;
        if (op.mask & GL_STENCIL_BUFFER_BIT) glMask |= gl.STENCIL_BUFFER_BIT;
        gl.clearColor(op.clearColor[0], op.clearColor[1], op.clearColor[2], op.clearColor[3]);
        gl.clearDepth(op.clearDepth);
        gl.clearStencil(op.clearStencil);
        if (glMask) gl.clear(glMask);
      } else {
        this.drawQueued(op);
      }
    }
    gl.flush();
  }

  private renderFrameToWindow(frame: QueuedFrame, win: X11Window) {
    if (!this.gl || !this.canvas || !win.ctx) return;
    this.ensureSize(win.width, win.height);
    this.executeFrameOnGL(frame);
    win.ctx.clearRect(0, 0, win.width, win.height);
    win.ctx.drawImage(this.canvas, 0, 0, win.width, win.height);
  }

  // --- GLX RenderLarge & Render Streams ---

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
      // RenderLarge carries a single command with 8-byte header: CARD32 length, CARD32 opcode
      if (merged.byteLength >= 8) {
        const dv = new DataView(merged.buffer, merged.byteOffset, merged.byteLength);
        const cmdLen = dv.getUint32(0, isLE);
        const cmdOp = dv.getUint32(4, isLE);
        const effectiveLen = Math.min(cmdLen, merged.byteLength);
        if (effectiveLen >= 8) {
          this.executeRenderCommand(cmdOp, dv, merged, 8, effectiveLen - 8, isLE, 0);
        }
      }
    }
  }

  public executeRenderStream(data: Uint8Array, isLE: boolean, listDepth = 0) {
    const r = new BinaryReader(data, 0, isLE);
    const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);

    while (r.remaining() >= 4) {
      const cmdStart = r.offset;
      const cmdLen = r.readCard16();
      const cmdOp = r.readCard16();
      if (cmdLen < 4 || cmdStart + cmdLen > data.byteLength) break;

      const argOff = cmdStart + 4;
      const argLen = cmdLen - 4;

      // While compiling a display list (GL_COMPILE), record non-immediate state commands verbatim
      // and compile Begin/End geometry into cached GPU batches.
      if (this.recordingListId !== 0 && listDepth === 0) {
        const isImmediateVertCmd =
          cmdOp === 4 || cmdOp === 23 ||
          (cmdOp >= 6 && cmdOp <= 21) ||
          (cmdOp >= 28 && cmdOp <= 32) ||
          (cmdOp >= 49 && cmdOp <= 76) ||
          (cmdOp >= 202 && cmdOp <= 205);

        if (!isImmediateVertCmd) {
          this.recordingItems.push({ kind: 'cmd', bytes: data.slice(cmdStart, cmdStart + cmdLen) });
          // ShadeModel affects provoking-vertex flattening during Begin/End batch compilation
          if (this.recordingExecute || cmdOp === 104) {
            this.executeRenderCommand(cmdOp, dv, data, argOff, argLen, isLE, listDepth);
          }
          r.offset = cmdStart + cmdLen;
          continue;
        }
      }

      this.executeRenderCommand(cmdOp, dv, data, argOff, argLen, isLE, listDepth);
      r.offset = cmdStart + cmdLen;
    }
  }

  private handleDrawArrays(dv: DataView, argOff: number, argLen: number, isLE: boolean) {
    if (argLen < 12) return;
    const numVertexes = dv.getUint32(argOff, isLE);
    const numComponents = dv.getUint32(argOff + 4, isLE);
    const primType = dv.getUint32(argOff + 8, isLE);
    const headerEnd = argOff + 12 + numComponents * 12;
    if (numVertexes === 0 || numComponents === 0 || headerEnd > argOff + argLen) return;

    interface CompDesc {
      datatype: number;
      numVals: number;
      component: number;
      elemSize: number;
      paddedBytes: number;
    }
    const comps: CompDesc[] = [];
    let vertexStride = 0;
    for (let c = 0; c < numComponents; c++) {
      const off = argOff + 12 + c * 12;
      const datatype = dv.getUint32(off, isLE);
      const numVals = dv.getInt32(off + 4, isLE);
      const component = dv.getUint32(off + 8, isLE);
      const elemSize = glTypeSize(datatype);
      const paddedBytes = (Math.max(0, numVals) * elemSize + 3) & ~3;
      comps.push({ datatype, numVals, component, elemSize, paddedBytes });
      vertexStride += paddedBytes;
    }
    if (vertexStride === 0 || headerEnd + numVertexes * vertexStride > argOff + argLen) return;

    const readVal = (off: number, dtype: number, normalize: boolean): number => {
      switch (dtype) {
        case GL_FLOAT: return dv.getFloat32(off, isLE);
        case GL_DOUBLE: return dv.getFloat64(off, isLE);
        case GL_BYTE: return normalize ? dv.getInt8(off) / 127 : dv.getInt8(off);
        case GL_UNSIGNED_BYTE: return normalize ? dv.getUint8(off) / 255 : dv.getUint8(off);
        case GL_SHORT: return normalize ? dv.getInt16(off, isLE) / 32767 : dv.getInt16(off, isLE);
        case GL_UNSIGNED_SHORT: return normalize ? dv.getUint16(off, isLE) / 65535 : dv.getUint16(off, isLE);
        case GL_INT: return normalize ? dv.getInt32(off, isLE) / 2147483647 : dv.getInt32(off, isLE);
        case GL_UNSIGNED_INT: return normalize ? dv.getUint32(off, isLE) / 4294967295 : dv.getUint32(off, isLE);
        default: return 0;
      }
    };

    const verts: Vertex[] = [];
    let curOff = headerEnd;
    for (let v = 0; v < numVertexes; v++) {
      let x = 0, y = 0, z = 0;
      let nx = this.curNormal[0], ny = this.curNormal[1], nz = this.curNormal[2];
      let r = this.curColor[0], g = this.curColor[1], b = this.curColor[2], a = this.curColor[3];
      let s = this.curTexCoord[0], t = this.curTexCoord[1];

      for (const comp of comps) {
        const es = comp.elemSize;
        if (comp.component === GL_VERTEX_ARRAY) {
          x = comp.numVals >= 1 ? readVal(curOff, comp.datatype, false) : 0;
          y = comp.numVals >= 2 ? readVal(curOff + es, comp.datatype, false) : 0;
          z = comp.numVals >= 3 ? readVal(curOff + es * 2, comp.datatype, false) : 0;
        } else if (comp.component === GL_NORMAL_ARRAY) {
          nx = readVal(curOff, comp.datatype, true);
          ny = readVal(curOff + es, comp.datatype, true);
          nz = readVal(curOff + es * 2, comp.datatype, true);
        } else if (comp.component === GL_COLOR_ARRAY) {
          r = comp.numVals >= 1 ? readVal(curOff, comp.datatype, true) : 1;
          g = comp.numVals >= 2 ? readVal(curOff + es, comp.datatype, true) : 1;
          b = comp.numVals >= 3 ? readVal(curOff + es * 2, comp.datatype, true) : 1;
          a = comp.numVals >= 4 ? readVal(curOff + es * 3, comp.datatype, true) : 1;
        } else if (comp.component === GL_TEXTURE_COORD_ARRAY) {
          s = comp.numVals >= 1 ? readVal(curOff, comp.datatype, false) : 0;
          t = comp.numVals >= 2 ? readVal(curOff + es, comp.datatype, false) : 0;
        }
        curOff += comp.paddedBytes;
      }
      verts.push({ x, y, z, nx, ny, nz, r, g, b, a, s, t });
    }
    this.emitBatch(primType, verts);
  }

  private executeRenderCommand(
    cmdOp: number,
    dv: DataView,
    data: Uint8Array,
    argOff: number,
    argLen: number,
    isLE: boolean,
    listDepth: number,
  ) {
    const f32 = (i: number) => dv.getFloat32(argOff + i * 4, isLE);
    const f64 = (i: number) => dv.getFloat64(argOff + i * 8, isLE);
    const u32 = (i: number) => dv.getUint32(argOff + i * 4, isLE);
    const i32 = (i: number) => dv.getInt32(argOff + i * 4, isLE);
    const i16 = (i: number) => dv.getInt16(argOff + i * 2, isLE);
    const u16 = (i: number) => dv.getUint16(argOff + i * 2, isLE);
    const i8 = (i: number) => dv.getInt8(argOff + i);
    const u8 = (i: number) => dv.getUint8(argOff + i);

    switch (cmdOp) {
      case 1: // CallList
        this.replayList(u32(0), isLE, listDepth);
        break;
      case 2: {
        // CallLists: n(i32), type(u32), lists[]
        const n = i32(0);
        const type = u32(1);
        const baseOff = argOff + 8;
        const es = glTypeSize(type);
        for (let i = 0; i < n && baseOff + (i + 1) * es <= argOff + argLen; i++) {
          let offset = 0;
          if (type === GL_UNSIGNED_BYTE) offset = dv.getUint8(baseOff + i);
          else if (type === GL_BYTE) offset = dv.getInt8(baseOff + i);
          else if (type === GL_UNSIGNED_SHORT) offset = dv.getUint16(baseOff + i * 2, isLE);
          else if (type === GL_SHORT) offset = dv.getInt16(baseOff + i * 2, isLE);
          else if (type === GL_UNSIGNED_INT) offset = dv.getUint32(baseOff + i * 4, isLE);
          else if (type === GL_INT) offset = dv.getInt32(baseOff + i * 4, isLE);
          this.replayList(this.listBase + offset, isLE, listDepth);
        }
        break;
      }
      case 3: // ListBase
        this.listBase = u32(0);
        break;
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

      // Color3*
      case 6: this.curColor = [i8(0) / 127, i8(1) / 127, i8(2) / 127, 1]; break;
      case 7: this.curColor = [f64(0), f64(1), f64(2), 1]; break;
      case 8: this.curColor = [f32(0), f32(1), f32(2), 1]; break;
      case 9: this.curColor = [i32(0) / 2147483647, i32(1) / 2147483647, i32(2) / 2147483647, 1]; break;
      case 10: this.curColor = [i16(0) / 32767, i16(1) / 32767, i16(2) / 32767, 1]; break;
      case 11: this.curColor = [u8(0) / 255, u8(1) / 255, u8(2) / 255, 1]; break;
      case 12: this.curColor = [u32(0) / 4294967295, u32(1) / 4294967295, u32(2) / 4294967295, 1]; break;
      case 13: this.curColor = [u16(0) / 65535, u16(1) / 65535, u16(2) / 65535, 1]; break;

      // Color4*
      case 14: this.curColor = [i8(0) / 127, i8(1) / 127, i8(2) / 127, i8(3) / 127]; break;
      case 15: this.curColor = [f64(0), f64(1), f64(2), f64(3)]; break;
      case 16: this.curColor = [f32(0), f32(1), f32(2), f32(3)]; break;
      case 17: this.curColor = [i32(0) / 2147483647, i32(1) / 2147483647, i32(2) / 2147483647, i32(3) / 2147483647]; break;
      case 18: this.curColor = [i16(0) / 32767, i16(1) / 32767, i16(2) / 32767, i16(3) / 32767]; break;
      case 19: this.curColor = [u8(0) / 255, u8(1) / 255, u8(2) / 255, u8(3) / 255]; break;
      case 20: this.curColor = [u32(0) / 4294967295, u32(1) / 4294967295, u32(2) / 4294967295, u32(3) / 4294967295]; break;
      case 21: this.curColor = [u16(0) / 65535, u16(1) / 65535, u16(2) / 65535, u16(3) / 65535]; break;

      // Normal3*
      case 28: this.curNormal = [i8(0) / 127, i8(1) / 127, i8(2) / 127]; break;
      case 29: this.curNormal = [f64(0), f64(1), f64(2)]; break;
      case 30: this.curNormal = [f32(0), f32(1), f32(2)]; break;
      case 31: this.curNormal = [i32(0) / 2147483647, i32(1) / 2147483647, i32(2) / 2147483647]; break;
      case 32: this.curNormal = [i16(0) / 32767, i16(1) / 32767, i16(2) / 32767]; break;

      // TexCoord1..4*
      case 49: this.curTexCoord = [f64(0), 0]; break;
      case 50: this.curTexCoord = [f32(0), 0]; break;
      case 51: this.curTexCoord = [i32(0), 0]; break;
      case 52: this.curTexCoord = [i16(0), 0]; break;
      case 53: this.curTexCoord = [f64(0), f64(1)]; break;
      case 54: this.curTexCoord = [f32(0), f32(1)]; break;
      case 55: this.curTexCoord = [i32(0), i32(1)]; break;
      case 56: this.curTexCoord = [i16(0), i16(1)]; break;
      case 57: this.curTexCoord = [f64(0), f64(1)]; break;
      case 58: this.curTexCoord = [f32(0), f32(1)]; break;
      case 59: this.curTexCoord = [i32(0), i32(1)]; break;
      case 60: this.curTexCoord = [i16(0), i16(1)]; break;
      case 61: { const q = f64(3) || 1; this.curTexCoord = [f64(0) / q, f64(1) / q]; break; }
      case 62: { const q = f32(3) || 1; this.curTexCoord = [f32(0) / q, f32(1) / q]; break; }
      case 63: { const q = i32(3) || 1; this.curTexCoord = [i32(0) / q, i32(1) / q]; break; }
      case 64: { const q = i16(3) || 1; this.curTexCoord = [i16(0) / q, i16(1) / q]; break; }

      // MultiTexCoord2*ARB: target(u32), s, t
      case 202: if (u32(0) === GL_TEXTURE0) this.curTexCoord = [dv.getFloat64(argOff + 4, isLE), dv.getFloat64(argOff + 12, isLE)]; break;
      case 203: if (u32(0) === GL_TEXTURE0) this.curTexCoord = [f32(1), f32(2)]; break;
      case 204: if (u32(0) === GL_TEXTURE0) this.curTexCoord = [i32(1), i32(2)]; break;
      case 205: if (u32(0) === GL_TEXTURE0) this.curTexCoord = [dv.getInt16(argOff + 4, isLE), dv.getInt16(argOff + 6, isLE)]; break;

      // Vertex2..4*
      case 65: this.pushVertex(f64(0), f64(1), 0); break;
      case 66: this.pushVertex(f32(0), f32(1), 0); break;
      case 67: this.pushVertex(i32(0), i32(1), 0); break;
      case 68: this.pushVertex(i16(0), i16(1), 0); break;
      case 69: this.pushVertex(f64(0), f64(1), f64(2)); break;
      case 70: this.pushVertex(f32(0), f32(1), f32(2)); break;
      case 71: this.pushVertex(i32(0), i32(1), i32(2)); break;
      case 72: this.pushVertex(i16(0), i16(1), i16(2)); break;
      case 73: { const w = f64(3) || 1; this.pushVertex(f64(0) / w, f64(1) / w, f64(2) / w); break; }
      case 74: { const w = f32(3) || 1; this.pushVertex(f32(0) / w, f32(1) / w, f32(2) / w); break; }
      case 75: { const w = i32(3) || 1; this.pushVertex(i32(0) / w, i32(1) / w, i32(2) / w); break; }
      case 76: { const w = i16(3) || 1; this.pushVertex(i16(0) / w, i16(1) / w, i16(2) / w); break; }

      // ColorMaterial & CullFace & FrontFace
      case 78: // ColorMaterial: face(u32), mode(u32)
        this.colorMaterialMode = u32(1);
        break;
      case 79: // CullFace: mode(u32)
        this.cullFaceMode = u32(0);
        break;
      case 84: // FrontFace: mode(u32)
        if (u32(0) === GL_CW || u32(0) === GL_CCW) this.frontFace = u32(0);
        break;

      // Fog
      case 80: // Fogf
      case 81: // Fogfv
      case 82: // Fogi
      case 83: { // Fogiv
        const pname = u32(0);
        const isInt = cmdOp === 82 || cmdOp === 83;
        const val = isInt ? i32(1) : f32(1);
        if (pname === GL_FOG_MODE) this.fogMode = Math.round(val);
        else if (pname === GL_FOG_DENSITY) this.fogDensity = val;
        else if (pname === GL_FOG_START) this.fogStart = val;
        else if (pname === GL_FOG_END) this.fogEnd = val;
        else if (pname === GL_FOG_COLOR && argLen >= 20) {
          this.fogColor = isInt
            ? [i32(1) / 2147483647, i32(2) / 2147483647, i32(3) / 2147483647, i32(4) / 2147483647]
            : [f32(1), f32(2), f32(3), f32(4)];
        }
        break;
      }

      // Light*
      case 86: // Lightf
      case 87: // Lightfv
      case 88: // Lighti
      case 89: { // Lightiv
        const idx = u32(0) - GL_LIGHT0;
        const pname = u32(1);
        if (idx < 0 || idx >= MAX_LIGHTS) break;
        const l = this.lights[idx];
        const isInt = cmdOp === 88 || cmdOp === 89;
        const val = (k: number) => (isInt ? i32(2 + k) : f32(2 + k));
        if (pname === GL_POSITION && argLen >= 24) {
          const mv = this.mvStack[this.mvStack.length - 1];
          l.position = mat4TransformVec4(mv, val(0), val(1), val(2), val(3));
        } else if (pname === GL_AMBIENT && argLen >= 24) {
          l.ambient = [val(0), val(1), val(2), val(3)];
        } else if (pname === GL_DIFFUSE && argLen >= 24) {
          l.diffuse = [val(0), val(1), val(2), val(3)];
        } else if (pname === GL_SPECULAR && argLen >= 24) {
          l.specular = [val(0), val(1), val(2), val(3)];
        } else if (pname === GL_SPOT_DIRECTION && argLen >= 20) {
          const mv = this.mvStack[this.mvStack.length - 1];
          const d = mat4TransformVec4(mv, val(0), val(1), val(2), 0);
          l.spotDir = [d[0], d[1], d[2]];
        } else if (pname === GL_SPOT_EXPONENT) {
          l.spotExponent = val(0);
        } else if (pname === GL_SPOT_CUTOFF) {
          l.spotCutoff = val(0);
        } else if (pname === GL_CONSTANT_ATTENUATION) {
          l.constAtten = val(0);
        } else if (pname === GL_LINEAR_ATTENUATION) {
          l.linearAtten = val(0);
        } else if (pname === GL_QUADRATIC_ATTENUATION) {
          l.quadAtten = val(0);
        }
        break;
      }

      // LightModel*
      case 90: // LightModelf
      case 91: // LightModelfv
      case 92: // LightModeli
      case 93: { // LightModeliv
        const pname = u32(0);
        const isInt = cmdOp === 92 || cmdOp === 93;
        const val = (k: number) => (isInt ? i32(1 + k) : f32(1 + k));
        if (pname === GL_LIGHT_MODEL_AMBIENT && argLen >= 20) {
          this.lightModelAmbient = [val(0), val(1), val(2), val(3)];
        } else if (pname === GL_LIGHT_MODEL_LOCAL_VIEWER) {
          this.localViewer = val(0) !== 0;
        } else if (pname === GL_LIGHT_MODEL_TWO_SIDE) {
          this.twoSide = val(0) !== 0;
        }
        break;
      }

      case 95: // LineWidth
        this.lineWidth = Math.max(1, f32(0));
        break;

      // Material*
      case 96: // Materialf
      case 97: // Materialfv
      case 98: // Materiali
      case 99: { // Materialiv
        const pname = u32(1);
        const isInt = cmdOp === 98 || cmdOp === 99;
        const val = (k: number) => (isInt ? i32(2 + k) : f32(2 + k));
        if (pname === GL_SHININESS) {
          this.matShininess = Math.max(0, Math.min(128, val(0)));
        } else if (argLen >= 24) {
          const c: [number, number, number, number] = [val(0), val(1), val(2), val(3)];
          if (pname === GL_AMBIENT_AND_DIFFUSE) {
            this.matAmbient = [...c];
            this.matDiffuse = [...c];
          } else if (pname === GL_DIFFUSE) {
            this.matDiffuse = c;
          } else if (pname === GL_AMBIENT) {
            this.matAmbient = c;
          } else if (pname === GL_SPECULAR) {
            this.matSpecular = c;
          } else if (pname === GL_EMISSION) {
            this.matEmission = c;
          }
        }
        break;
      }

      case 100: // PointSize
        this.pointSize = Math.max(1, f32(0));
        break;
      case 101: // PolygonMode (no wireframe polygonMode in WebGL2; accept cleanly)
        break;
      case 103: // Scissor
        this.scissorBox = [i32(0), i32(1), i32(2), i32(3)];
        break;
      case 104: // ShadeModel
        this.shadeModel = u32(0);
        break;

      // TexParameter*
      case 105: // TexParameterf
      case 106: // TexParameterfv
        this.handleTexParameter(u32(0), u32(1), Math.round(f32(2)));
        break;
      case 107: // TexParameteri
      case 108: // TexParameteriv
        this.handleTexParameter(u32(0), u32(1), i32(2));
        break;

      case 110: // TexImage2D
        this.handleTexImage2D(dv, data, argOff, argLen, isLE);
        break;

      // TexEnv*
      case 111: // TexEnvf
      case 112: // TexEnvfv
      case 113: // TexEnvi
      case 114: { // TexEnviv
        const target = u32(0);
        const pname = u32(1);
        if (target !== GL_TEXTURE_ENV) break;
        const isInt = cmdOp === 113 || cmdOp === 114;
        if (pname === GL_TEXTURE_ENV_MODE) {
          this.texEnvMode = isInt ? i32(2) : Math.round(f32(2));
        } else if (pname === GL_TEXTURE_ENV_COLOR && argLen >= 24) {
          this.texEnvColor = isInt
            ? [i32(2) / 2147483647, i32(3) / 2147483647, i32(4) / 2147483647, i32(5) / 2147483647]
            : [f32(2), f32(3), f32(4), f32(5)];
        }
        break;
      }

      case 127: {
        // Clear — drop superseded unpresented ops only on full-screen color clear
        const mask = u32(0);
        if ((mask & GL_COLOR_BUFFER_BIT) && !this.scissorTest) {
          this.pendingFrame = { ops: [] };
        }
        this.pendingFrame.ops.push({
          kind: 'clear',
          mask,
          clearColor: [...this.clearColor],
          clearDepth: this.clearDepth,
          clearStencil: this.clearStencil,
          scissorTest: this.scissorTest,
          scissorBox: [...this.scissorBox],
          depthMask: this.depthMask,
          colorMask: [...this.colorMask],
          stencilMask: this.stencilMask,
        });
        break;
      }
      case 130: // ClearColor
        this.clearColor = [f32(0), f32(1), f32(2), f32(3)];
        break;
      case 131: // ClearStencil
        this.clearStencil = i32(0);
        break;
      case 132: // ClearDepth
        this.clearDepth = f64(0);
        break;
      case 133: // StencilMask
        this.stencilMask = u32(0);
        break;
      case 134: // ColorMask (4 CARD8 booleans)
        this.colorMask = [u8(0) !== 0, u8(1) !== 0, u8(2) !== 0, u8(3) !== 0];
        break;
      case 135: // DepthMask (CARD8 boolean)
        this.depthMask = u8(0) !== 0;
        break;
      case 138: // Disable
        this.setCap(u32(0), false);
        break;
      case 139: // Enable
        this.setCap(u32(0), true);
        break;
      case 141: // PopAttrib
        this.popAttrib();
        break;
      case 142: // PushAttrib
        this.pushAttrib(u32(0));
        break;
      case 159: // AlphaFunc: func(u32), ref(f32)
        this.alphaTestFunc = u32(0);
        this.alphaTestRef = f32(1);
        break;
      case 160: // BlendFunc: sfactor(u32), dfactor(u32)
        this.blendSrcRGB = u32(0);
        this.blendDstRGB = u32(1);
        this.blendSrcAlpha = this.blendSrcRGB;
        this.blendDstAlpha = this.blendDstRGB;
        break;
      case 162: // StencilFunc: func(u32), ref(i32), mask(u32)
        this.stencilFunc = u32(0);
        this.stencilRef = i32(1);
        this.stencilValueMask = u32(2);
        break;
      case 163: // StencilOp: fail(u32), zfail(u32), zpass(u32)
        this.stencilFail = u32(0);
        this.stencilZFail = u32(1);
        this.stencilZPass = u32(2);
        break;
      case 164: // DepthFunc: func(u32)
        this.depthFunc = u32(0);
        break;
      case 174: // DepthRange: zNear(f64), zFar(f64)
        this.depthRange = [f64(0), f64(1)];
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
      case 177: {
        // LoadMatrixf (16 float32)
        const m = new Float32Array(16);
        for (let i = 0; i < 16; i++) m[i] = f32(i);
        const stack = this.currentStack();
        stack[stack.length - 1] = m;
        break;
      }
      case 178: {
        // LoadMatrixd (16 float64)
        const m = new Float32Array(16);
        for (let i = 0; i < 16; i++) m[i] = f64(i);
        const stack = this.currentStack();
        stack[stack.length - 1] = m;
        break;
      }
      case 179: // MatrixMode
        this.matrixMode = u32(0);
        break;
      case 180: {
        // MultMatrixf (16 float32)
        const m = new Float32Array(16);
        for (let i = 0; i < 16; i++) m[i] = f32(i);
        this.multTop(m);
        break;
      }
      case 181: {
        // MultMatrixd (16 float64)
        const m = new Float32Array(16);
        for (let i = 0; i < 16; i++) m[i] = f64(i);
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
      case 191: {
        // Viewport
        const x = i32(0), y = i32(1), w = i32(2), h = i32(3);
        this.viewport = [x, y, Math.max(1, w), Math.max(1, h)];
        this.ensureSize(x + w, y + h);
        break;
      }
      case 192: // PolygonOffset
        this.polygonOffsetFactor = f32(0);
        this.polygonOffsetUnits = f32(1);
        break;
      case 193: // DrawArrays
        this.handleDrawArrays(dv, argOff, argLen, isLE);
        break;
      case 197: // ActiveTextureARB
        this.activeTextureUnit = Math.max(0, u32(0) - GL_TEXTURE0);
        break;
      case 4096: // BlendColor
        this.blendColor = [f32(0), f32(1), f32(2), f32(3)];
        break;
      case 4097: // BlendEquation
        this.blendEq = u32(0);
        break;
      case 4100: // TexSubImage2D
        this.handleTexSubImage2D(dv, data, argOff, argLen, isLE);
        break;
      case 4117: // BindTexture: target(u32), texture(u32)
        if (u32(0) === GL_TEXTURE_2D) {
          this.boundTexId = u32(1);
          if (this.boundTexId !== 0) this.getOrCreateTexture(this.boundTexId);
        }
        break;
      case 4134: // BlendFuncSeparate: srcRGB, dstRGB, srcAlpha, dstAlpha
        this.blendSrcRGB = u32(0);
        this.blendDstRGB = u32(1);
        this.blendSrcAlpha = u32(2);
        this.blendDstAlpha = u32(3);
        break;
    }
  }

  public swapTo(win: X11Window) {
    if (!this.gl || !this.canvas || !win.ctx) return;
    // Snapshot latest completed frame and present once per browser display refresh (60Hz)
    this.readyFrame = this.pendingFrame;
    this.pendingFrame = { ops: [] };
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
