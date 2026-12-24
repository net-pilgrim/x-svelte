#include "protocol.h"

#include <stdlib.h>
#include <string.h>

/* Minimal OpenGL ES 3.0 typedefs (zero external header dependency) */
typedef unsigned int   GLenum;
typedef unsigned char  GLboolean;
typedef unsigned int   GLbitfield;
typedef signed char    GLbyte;
typedef short          GLshort;
typedef int            GLint;
typedef int            GLsizei;
typedef unsigned char  GLubyte;
typedef unsigned short GLushort;
typedef unsigned int   GLuint;
typedef float          GLfloat;
typedef float          GLclampf;
typedef char           GLchar;
typedef intptr_t       GLintptr;
typedef ptrdiff_t      GLsizeiptr;

#define GL_FALSE 0
#define GL_TRUE  1

#define GL_ARRAY_BUFFER         0x8892
#define GL_ELEMENT_ARRAY_BUFFER 0x8893
#define GL_STREAM_DRAW          0x88E0
#define GL_FRONT_AND_BACK       0x0408

#define GL_BYTE                 0x1400
#define GL_UNSIGNED_BYTE        0x1401
#define GL_SHORT                0x1402
#define GL_UNSIGNED_SHORT       0x1403
#define GL_INT                  0x1404
#define GL_UNSIGNED_INT         0x1405
#define GL_FLOAT                0x1406
#define GL_HALF_FLOAT           0x140B
#define GL_UNSIGNED_SHORT_4_4_4_4 0x8033
#define GL_UNSIGNED_SHORT_5_5_5_1 0x8034
#define GL_UNSIGNED_SHORT_5_6_5 0x8363

#define GL_ALPHA                0x1906
#define GL_RGB                  0x1907
#define GL_RGBA                 0x1908
#define GL_LUMINANCE            0x1909
#define GL_LUMINANCE_ALPHA      0x190A
#define GL_RED                  0x1903
#define GL_RG                   0x8227
#define GL_DEPTH_COMPONENT      0x1902
#define GL_DEPTH_STENCIL        0x84F9

#define GL_VENDOR                   0x1F00
#define GL_RENDERER                 0x1F01
#define GL_VERSION                  0x1F02
#define GL_EXTENSIONS               0x1F03
#define GL_SHADING_LANGUAGE_VERSION 0x8B8C
#define GL_MAJOR_VERSION            0x821B
#define GL_MINOR_VERSION            0x821C
#define GL_NUM_EXTENSIONS           0x821D
#define GL_MAX_TEXTURE_SIZE         0x0D33
#define GL_MAX_RENDERBUFFER_SIZE    0x84E8
#define GL_MAX_VERTEX_ATTRIBS       0x8869
#define GL_MAX_TEXTURE_IMAGE_UNITS  0x8872
#define GL_MAX_COMBINED_TEXTURE_IMAGE_UNITS 0x8B4D
#define GL_MAX_COLOR_ATTACHMENTS    0x8CDF
#define GL_UNPACK_ALIGNMENT         0x0CF5
#define GL_PACK_ALIGNMENT           0x0D05

#define MAX_CLIENT_ATTRIBS 16

typedef struct {
    int        enabled;
    int        is_client_ptr;
    GLint      size;
    GLenum     type;
    GLboolean  normalized;
    GLsizei    stride;
    const void *ptr;
} ClientAttrib;

static GLuint       g_bound_array_buf = 0;
static GLuint       g_bound_elem_buf  = 0;
static GLint        g_unpack_align    = 4;
static GLint        g_pack_align      = 4;
static ClientAttrib g_attribs[MAX_CLIENT_ATTRIBS];

static uint32_t gl_type_bytes(GLenum t) {
    switch (t) {
        case GL_BYTE:
        case GL_UNSIGNED_BYTE: return 1;
        case GL_SHORT:
        case GL_UNSIGNED_SHORT:
        case GL_HALF_FLOAT:
        case GL_UNSIGNED_SHORT_4_4_4_4:
        case GL_UNSIGNED_SHORT_5_5_5_1:
        case GL_UNSIGNED_SHORT_5_6_5: return 2;
        case GL_INT:
        case GL_UNSIGNED_INT:
        case GL_FLOAT: return 4;
        default: return 1;
    }
}

static uint32_t gl_format_comps(GLenum f) {
    switch (f) {
        case GL_ALPHA:
        case GL_LUMINANCE:
        case GL_RED:
        case GL_DEPTH_COMPONENT: return 1;
        case GL_LUMINANCE_ALPHA:
        case GL_RG: return 2;
        case GL_RGB: return 3;
        case GL_RGBA:
        case GL_DEPTH_STENCIL: return 4;
        default: return 4;
    }
}

static uint32_t calc_pixel_bytes(GLsizei w, GLsizei h, GLenum format, GLenum type, GLint align) {
    if (w <= 0 || h <= 0) return 0;
    int packed16 = (type == GL_UNSIGNED_SHORT_5_6_5 ||
                    type == GL_UNSIGNED_SHORT_4_4_4_4 ||
                    type == GL_UNSIGNED_SHORT_5_5_5_1);
    uint32_t bpp = packed16 ? 2 : gl_format_comps(format) * gl_type_bytes(type);
    uint32_t row = (uint32_t)w * bpp;
    uint32_t a = (align == 1 || align == 2 || align == 4 || align == 8) ? (uint32_t)align : 4;
    uint32_t stride = (row + a - 1) & ~(a - 1);
    return stride * (uint32_t)h;
}

static void upload_client_attribs_locked(uint32_t max_vert_count) {
    if (max_vert_count == 0) return;
    int touched = 0;
    for (int i = 0; i < MAX_CLIENT_ATTRIBS; i++) {
        ClientAttrib *a = &g_attribs[i];
        if (!a->enabled || !a->is_client_ptr || !a->ptr) continue;
        uint32_t elem = (uint32_t)a->size * gl_type_bytes(a->type);
        uint32_t stride = a->stride > 0 ? (uint32_t)a->stride : elem;
        uint32_t bytes = (max_vert_count - 1) * stride + elem;
        uint32_t buf_id = XSGL_CLIENT_VBO_BASE + (uint32_t)i;

        xsgl_cmd_begin(XSGL_OP_BIND_BUFFER, 8);
        xsgl_cmd_u32(GL_ARRAY_BUFFER);
        xsgl_cmd_u32(buf_id);

        xsgl_cmd_begin(XSGL_OP_BUFFER_DATA, 13 + bytes);
        xsgl_cmd_u32(GL_ARRAY_BUFFER);
        xsgl_cmd_u32(bytes);
        xsgl_cmd_u32(GL_STREAM_DRAW);
        xsgl_cmd_u8(1);
        xsgl_cmd_write(a->ptr, bytes);

        xsgl_cmd_begin(XSGL_OP_VERTEX_ATTRIB_PTR, 21);
        xsgl_cmd_u32((uint32_t)i);
        xsgl_cmd_i32(a->size);
        xsgl_cmd_u32(a->type);
        xsgl_cmd_u8(a->normalized);
        xsgl_cmd_i32(a->stride);
        xsgl_cmd_u32(0);
        touched = 1;
    }
    if (touched) {
        xsgl_cmd_begin(XSGL_OP_BIND_BUFFER, 8);
        xsgl_cmd_u32(GL_ARRAY_BUFFER);
        xsgl_cmd_u32(g_bound_array_buf);
    }
}

/* ==================== Core State & Viewport ==================== */

void glViewport(GLint x, GLint y, GLsizei w, GLsizei h) {
    xsgl_lock();
    xsgl_cmd_begin(XSGL_OP_VIEWPORT, 16);
    xsgl_cmd_i32(x); xsgl_cmd_i32(y); xsgl_cmd_i32(w); xsgl_cmd_i32(h);
    xsgl_unlock();
}

void glScissor(GLint x, GLint y, GLsizei w, GLsizei h) {
    xsgl_lock();
    xsgl_cmd_begin(XSGL_OP_SCISSOR, 16);
    xsgl_cmd_i32(x); xsgl_cmd_i32(y); xsgl_cmd_i32(w); xsgl_cmd_i32(h);
    xsgl_unlock();
}

void glClearColor(GLfloat r, GLfloat g, GLfloat b, GLfloat a) {
    xsgl_lock();
    xsgl_cmd_begin(XSGL_OP_CLEAR_COLOR, 16);
    xsgl_cmd_f32(r); xsgl_cmd_f32(g); xsgl_cmd_f32(b); xsgl_cmd_f32(a);
    xsgl_unlock();
}

void glClearDepthf(GLfloat d) {
    xsgl_lock();
    xsgl_cmd_begin(XSGL_OP_CLEAR_DEPTH, 4);
    xsgl_cmd_f32(d);
    xsgl_unlock();
}

void glClearStencil(GLint s) {
    xsgl_lock();
    xsgl_cmd_begin(XSGL_OP_CLEAR_STENCIL, 4);
    xsgl_cmd_i32(s);
    xsgl_unlock();
}

void glClear(GLbitfield mask) {
    xsgl_lock();
    xsgl_cmd_begin(XSGL_OP_CLEAR, 4);
    xsgl_cmd_u32(mask);
    xsgl_unlock();
}

void glEnable(GLenum cap) {
    xsgl_lock();
    xsgl_cmd_begin(XSGL_OP_ENABLE, 4);
    xsgl_cmd_u32(cap);
    xsgl_unlock();
}

void glDisable(GLenum cap) {
    xsgl_lock();
    xsgl_cmd_begin(XSGL_OP_DISABLE, 4);
    xsgl_cmd_u32(cap);
    xsgl_unlock();
}

void glDepthFunc(GLenum func) {
    xsgl_lock();
    xsgl_cmd_begin(XSGL_OP_DEPTH_FUNC, 4);
    xsgl_cmd_u32(func);
    xsgl_unlock();
}

void glDepthMask(GLboolean flag) {
    xsgl_lock();
    xsgl_cmd_begin(XSGL_OP_DEPTH_MASK, 1);
    xsgl_cmd_u8(flag ? 1 : 0);
    xsgl_unlock();
}

void glDepthRangef(GLfloat n, GLfloat f) {
    xsgl_lock();
    xsgl_cmd_begin(XSGL_OP_DEPTH_RANGE, 8);
    xsgl_cmd_f32(n); xsgl_cmd_f32(f);
    xsgl_unlock();
}

void glColorMask(GLboolean r, GLboolean g, GLboolean b, GLboolean a) {
    xsgl_lock();
    xsgl_cmd_begin(XSGL_OP_COLOR_MASK, 4);
    xsgl_cmd_u8(r ? 1 : 0); xsgl_cmd_u8(g ? 1 : 0);
    xsgl_cmd_u8(b ? 1 : 0); xsgl_cmd_u8(a ? 1 : 0);
    xsgl_unlock();
}

void glCullFace(GLenum mode) {
    xsgl_lock();
    xsgl_cmd_begin(XSGL_OP_CULL_FACE, 4);
    xsgl_cmd_u32(mode);
    xsgl_unlock();
}

void glFrontFace(GLenum mode) {
    xsgl_lock();
    xsgl_cmd_begin(XSGL_OP_FRONT_FACE, 4);
    xsgl_cmd_u32(mode);
    xsgl_unlock();
}

void glBlendFunc(GLenum sfactor, GLenum dfactor) {
    xsgl_lock();
    xsgl_cmd_begin(XSGL_OP_BLEND_FUNC, 8);
    xsgl_cmd_u32(sfactor); xsgl_cmd_u32(dfactor);
    xsgl_unlock();
}

void glBlendFuncSeparate(GLenum sRGB, GLenum dRGB, GLenum sA, GLenum dA) {
    xsgl_lock();
    xsgl_cmd_begin(XSGL_OP_BLEND_FUNC_SEP, 16);
    xsgl_cmd_u32(sRGB); xsgl_cmd_u32(dRGB); xsgl_cmd_u32(sA); xsgl_cmd_u32(dA);
    xsgl_unlock();
}

void glBlendEquation(GLenum mode) {
    xsgl_lock();
    xsgl_cmd_begin(XSGL_OP_BLEND_EQ, 4);
    xsgl_cmd_u32(mode);
    xsgl_unlock();
}

void glBlendEquationSeparate(GLenum modeRGB, GLenum modeA) {
    xsgl_lock();
    xsgl_cmd_begin(XSGL_OP_BLEND_EQ_SEP, 8);
    xsgl_cmd_u32(modeRGB); xsgl_cmd_u32(modeA);
    xsgl_unlock();
}

void glBlendColor(GLfloat r, GLfloat g, GLfloat b, GLfloat a) {
    xsgl_lock();
    xsgl_cmd_begin(XSGL_OP_BLEND_COLOR, 16);
    xsgl_cmd_f32(r); xsgl_cmd_f32(g); xsgl_cmd_f32(b); xsgl_cmd_f32(a);
    xsgl_unlock();
}

void glStencilFuncSeparate(GLenum face, GLenum func, GLint ref, GLuint mask) {
    xsgl_lock();
    xsgl_cmd_begin(XSGL_OP_STENCIL_FUNC_SEP, 16);
    xsgl_cmd_u32(face); xsgl_cmd_u32(func); xsgl_cmd_i32(ref); xsgl_cmd_u32(mask);
    xsgl_unlock();
}

void glStencilFunc(GLenum func, GLint ref, GLuint mask) {
    glStencilFuncSeparate(GL_FRONT_AND_BACK, func, ref, mask);
}

void glStencilOpSeparate(GLenum face, GLenum sfail, GLenum dpfail, GLenum dppass) {
    xsgl_lock();
    xsgl_cmd_begin(XSGL_OP_STENCIL_OP_SEP, 16);
    xsgl_cmd_u32(face); xsgl_cmd_u32(sfail); xsgl_cmd_u32(dpfail); xsgl_cmd_u32(dppass);
    xsgl_unlock();
}

void glStencilOp(GLenum fail, GLenum zfail, GLenum zpass) {
    glStencilOpSeparate(GL_FRONT_AND_BACK, fail, zfail, zpass);
}

void glStencilMaskSeparate(GLenum face, GLuint mask) {
    xsgl_lock();
    xsgl_cmd_begin(XSGL_OP_STENCIL_MASK_SEP, 8);
    xsgl_cmd_u32(face); xsgl_cmd_u32(mask);
    xsgl_unlock();
}

void glStencilMask(GLuint mask) {
    glStencilMaskSeparate(GL_FRONT_AND_BACK, mask);
}

void glPolygonOffset(GLfloat factor, GLfloat units) {
    xsgl_lock();
    xsgl_cmd_begin(XSGL_OP_POLYGON_OFFSET, 8);
    xsgl_cmd_f32(factor); xsgl_cmd_f32(units);
    xsgl_unlock();
}

void glLineWidth(GLfloat width) {
    xsgl_lock();
    xsgl_cmd_begin(XSGL_OP_LINE_WIDTH, 4);
    xsgl_cmd_f32(width);
    xsgl_unlock();
}

void glPixelStorei(GLenum pname, GLint param) {
    xsgl_lock();
    if (pname == GL_UNPACK_ALIGNMENT) g_unpack_align = param;
    if (pname == GL_PACK_ALIGNMENT)   g_pack_align = param;
    xsgl_cmd_begin(XSGL_OP_PIXEL_STOREI, 8);
    xsgl_cmd_u32(pname); xsgl_cmd_i32(param);
    xsgl_unlock();
}

void glHint(GLenum target, GLenum mode) {
    xsgl_lock();
    xsgl_cmd_begin(XSGL_OP_HINT, 8);
    xsgl_cmd_u32(target); xsgl_cmd_u32(mode);
    xsgl_unlock();
}

void glFlush(void) {
    xsgl_lock();
    xsgl_cmd_begin(XSGL_OP_FLUSH, 0);
    xsgl_flush_locked();
    xsgl_unlock();
}

void glFinish(void) {
    xsgl_lock();
    uint32_t req = xsgl_next_id();
    xsgl_cmd_begin(XSGL_OP_FINISH, 4);
    xsgl_cmd_u32(req);
    uint8_t *rep = NULL; uint32_t rlen = 0;
    if (xsgl_sync_reply_locked(req, &rep, &rlen) == 0) free(rep);
    xsgl_unlock();
}

/* ==================== Buffers & VAOs ==================== */

void glGenBuffers(GLsizei n, GLuint *buffers) {
    if (!buffers || n <= 0) return;
    for (GLsizei i = 0; i < n; i++) buffers[i] = xsgl_next_id();
}

void glDeleteBuffers(GLsizei n, const GLuint *buffers) {
    if (!buffers || n <= 0) return;
    xsgl_lock();
    xsgl_cmd_begin(XSGL_OP_DELETE_BUFFERS, 4 + (uint32_t)n * 4);
    xsgl_cmd_u32((uint32_t)n);
    xsgl_cmd_write(buffers, (size_t)n * 4);
    xsgl_unlock();
}

void glBindBuffer(GLenum target, GLuint buffer) {
    xsgl_lock();
    if (target == GL_ARRAY_BUFFER) g_bound_array_buf = buffer;
    else if (target == GL_ELEMENT_ARRAY_BUFFER) g_bound_elem_buf = buffer;
    xsgl_cmd_begin(XSGL_OP_BIND_BUFFER, 8);
    xsgl_cmd_u32(target); xsgl_cmd_u32(buffer);
    xsgl_unlock();
}

void glBufferData(GLenum target, GLsizeiptr size, const void *data, GLenum usage) {
    if (size < 0) return;
    uint32_t sz = (uint32_t)size;
    uint8_t has_data = (data != NULL && sz > 0) ? 1 : 0;
    xsgl_lock();
    xsgl_cmd_begin(XSGL_OP_BUFFER_DATA, 13 + (has_data ? sz : 0));
    xsgl_cmd_u32(target); xsgl_cmd_u32(sz); xsgl_cmd_u32(usage); xsgl_cmd_u8(has_data);
    if (has_data) xsgl_cmd_write(data, sz);
    xsgl_unlock();
}

void glBufferSubData(GLenum target, GLintptr offset, GLsizeiptr size, const void *data) {
    if (!data || size <= 0 || offset < 0) return;
    uint32_t sz = (uint32_t)size;
    xsgl_lock();
    xsgl_cmd_begin(XSGL_OP_BUFFER_SUB_DATA, 12 + sz);
    xsgl_cmd_u32(target); xsgl_cmd_u32((uint32_t)offset); xsgl_cmd_u32(sz);
    xsgl_cmd_write(data, sz);
    xsgl_unlock();
}

void glGenVertexArrays(GLsizei n, GLuint *arrays) {
    if (!arrays || n <= 0) return;
    for (GLsizei i = 0; i < n; i++) arrays[i] = xsgl_next_id();
}

void glDeleteVertexArrays(GLsizei n, const GLuint *arrays) {
    if (!arrays || n <= 0) return;
    xsgl_lock();
    xsgl_cmd_begin(XSGL_OP_DELETE_VAOS, 4 + (uint32_t)n * 4);
    xsgl_cmd_u32((uint32_t)n);
    xsgl_cmd_write(arrays, (size_t)n * 4);
    xsgl_unlock();
}

void glBindVertexArray(GLuint array) {
    xsgl_lock();
    xsgl_cmd_begin(XSGL_OP_BIND_VAO, 4);
    xsgl_cmd_u32(array);
    xsgl_unlock();
}

void glBindBufferBase(GLenum target, GLuint index, GLuint buffer) {
    xsgl_lock();
    xsgl_cmd_begin(XSGL_OP_BIND_BUFFER_BASE, 12);
    xsgl_cmd_u32(target); xsgl_cmd_u32(index); xsgl_cmd_u32(buffer);
    xsgl_unlock();
}

void glBindBufferRange(GLenum target, GLuint index, GLuint buffer, GLintptr offset, GLsizeiptr size) {
    xsgl_lock();
    xsgl_cmd_begin(XSGL_OP_BIND_BUFFER_RANGE, 20);
    xsgl_cmd_u32(target); xsgl_cmd_u32(index); xsgl_cmd_u32(buffer);
    xsgl_cmd_u32((uint32_t)offset); xsgl_cmd_u32((uint32_t)size);
    xsgl_unlock();
}

/* ==================== Shaders & Programs ==================== */

GLuint glCreateShader(GLenum type) {
    GLuint id = xsgl_next_id();
    xsgl_lock();
    xsgl_cmd_begin(XSGL_OP_CREATE_SHADER, 8);
    xsgl_cmd_u32(id); xsgl_cmd_u32(type);
    xsgl_unlock();
    return id;
}

void glDeleteShader(GLuint shader) {
    xsgl_lock();
    xsgl_cmd_begin(XSGL_OP_DELETE_SHADER, 4);
    xsgl_cmd_u32(shader);
    xsgl_unlock();
}

void glShaderSource(GLuint shader, GLsizei count, const GLchar *const *string, const GLint *length) {
    if (!string || count <= 0) return;
    size_t total = 0;
    for (GLsizei i = 0; i < count; i++) {
        if (!string[i]) continue;
        total += (length && length[i] >= 0) ? (size_t)length[i] : strlen(string[i]);
    }
    xsgl_lock();
    xsgl_cmd_begin(XSGL_OP_SHADER_SOURCE, 8 + (uint32_t)total);
    xsgl_cmd_u32(shader);
    xsgl_cmd_u32((uint32_t)total);
    for (GLsizei i = 0; i < count; i++) {
        if (!string[i]) continue;
        size_t l = (length && length[i] >= 0) ? (size_t)length[i] : strlen(string[i]);
        xsgl_cmd_write(string[i], l);
    }
    xsgl_unlock();
}

void glCompileShader(GLuint shader) {
    xsgl_lock();
    xsgl_cmd_begin(XSGL_OP_COMPILE_SHADER, 4);
    xsgl_cmd_u32(shader);
    xsgl_unlock();
}

GLuint glCreateProgram(void) {
    GLuint id = xsgl_next_id();
    xsgl_lock();
    xsgl_cmd_begin(XSGL_OP_CREATE_PROGRAM, 4);
    xsgl_cmd_u32(id);
    xsgl_unlock();
    return id;
}

void glDeleteProgram(GLuint program) {
    xsgl_lock();
    xsgl_cmd_begin(XSGL_OP_DELETE_PROGRAM, 4);
    xsgl_cmd_u32(program);
    xsgl_unlock();
}

void glAttachShader(GLuint program, GLuint shader) {
    xsgl_lock();
    xsgl_cmd_begin(XSGL_OP_ATTACH_SHADER, 8);
    xsgl_cmd_u32(program); xsgl_cmd_u32(shader);
    xsgl_unlock();
}

void glDetachShader(GLuint program, GLuint shader) {
    xsgl_lock();
    xsgl_cmd_begin(XSGL_OP_DETACH_SHADER, 8);
    xsgl_cmd_u32(program); xsgl_cmd_u32(shader);
    xsgl_unlock();
}

void glBindAttribLocation(GLuint program, GLuint index, const GLchar *name) {
    if (!name) return;
    uint32_t len = (uint32_t)strlen(name);
    xsgl_lock();
    xsgl_cmd_begin(XSGL_OP_BIND_ATTRIB_LOC, 12 + len);
    xsgl_cmd_u32(program); xsgl_cmd_u32(index); xsgl_cmd_u32(len);
    xsgl_cmd_write(name, len);
    xsgl_unlock();
}

void glLinkProgram(GLuint program) {
    xsgl_lock();
    xsgl_cmd_begin(XSGL_OP_LINK_PROGRAM, 4);
    xsgl_cmd_u32(program);
    xsgl_unlock();
}

void glUseProgram(GLuint program) {
    xsgl_lock();
    xsgl_cmd_begin(XSGL_OP_USE_PROGRAM, 4);
    xsgl_cmd_u32(program);
    xsgl_unlock();
}

static void send_uniform_vec(uint16_t op, GLint loc, GLsizei count, uint32_t comps, const void *val) {
    if (loc < 0 || count <= 0 || !val) return;
    uint32_t bytes = (uint32_t)count * comps * 4;
    xsgl_lock();
    xsgl_cmd_begin(op, 8 + bytes);
    xsgl_cmd_i32(loc); xsgl_cmd_i32(count);
    xsgl_cmd_write(val, bytes);
    xsgl_unlock();
}

static void send_uniform_mat(uint16_t op, GLint loc, GLsizei count, GLboolean transpose, uint32_t elems, const GLfloat *val) {
    if (loc < 0 || count <= 0 || !val) return;
    uint32_t bytes = (uint32_t)count * elems * 4;
    xsgl_lock();
    xsgl_cmd_begin(op, 9 + bytes);
    xsgl_cmd_i32(loc); xsgl_cmd_i32(count); xsgl_cmd_u8(transpose ? 1 : 0);
    xsgl_cmd_write(val, bytes);
    xsgl_unlock();
}

void glUniform1f(GLint l, GLfloat v0) { send_uniform_vec(XSGL_OP_UNIFORM_1FV, l, 1, 1, &v0); }
void glUniform2f(GLint l, GLfloat v0, GLfloat v1) { GLfloat v[2] = {v0, v1}; send_uniform_vec(XSGL_OP_UNIFORM_2FV, l, 1, 2, v); }
void glUniform3f(GLint l, GLfloat v0, GLfloat v1, GLfloat v2) { GLfloat v[3] = {v0, v1, v2}; send_uniform_vec(XSGL_OP_UNIFORM_3FV, l, 1, 3, v); }
void glUniform4f(GLint l, GLfloat v0, GLfloat v1, GLfloat v2, GLfloat v3) { GLfloat v[4] = {v0, v1, v2, v3}; send_uniform_vec(XSGL_OP_UNIFORM_4FV, l, 1, 4, v); }
void glUniform1fv(GLint l, GLsizei c, const GLfloat *v) { send_uniform_vec(XSGL_OP_UNIFORM_1FV, l, c, 1, v); }
void glUniform2fv(GLint l, GLsizei c, const GLfloat *v) { send_uniform_vec(XSGL_OP_UNIFORM_2FV, l, c, 2, v); }
void glUniform3fv(GLint l, GLsizei c, const GLfloat *v) { send_uniform_vec(XSGL_OP_UNIFORM_3FV, l, c, 3, v); }
void glUniform4fv(GLint l, GLsizei c, const GLfloat *v) { send_uniform_vec(XSGL_OP_UNIFORM_4FV, l, c, 4, v); }

void glUniform1i(GLint l, GLint v0) { send_uniform_vec(XSGL_OP_UNIFORM_1IV, l, 1, 1, &v0); }
void glUniform2i(GLint l, GLint v0, GLint v1) { GLint v[2] = {v0, v1}; send_uniform_vec(XSGL_OP_UNIFORM_2IV, l, 1, 2, v); }
void glUniform3i(GLint l, GLint v0, GLint v1, GLint v2) { GLint v[3] = {v0, v1, v2}; send_uniform_vec(XSGL_OP_UNIFORM_3IV, l, 1, 3, v); }
void glUniform4i(GLint l, GLint v0, GLint v1, GLint v2, GLint v3) { GLint v[4] = {v0, v1, v2, v3}; send_uniform_vec(XSGL_OP_UNIFORM_4IV, l, 1, 4, v); }
void glUniform1iv(GLint l, GLsizei c, const GLint *v) { send_uniform_vec(XSGL_OP_UNIFORM_1IV, l, c, 1, v); }
void glUniform2iv(GLint l, GLsizei c, const GLint *v) { send_uniform_vec(XSGL_OP_UNIFORM_2IV, l, c, 2, v); }
void glUniform3iv(GLint l, GLsizei c, const GLint *v) { send_uniform_vec(XSGL_OP_UNIFORM_3IV, l, c, 3, v); }
void glUniform4iv(GLint l, GLsizei c, const GLint *v) { send_uniform_vec(XSGL_OP_UNIFORM_4IV, l, c, 4, v); }

void glUniformMatrix2fv(GLint l, GLsizei c, GLboolean t, const GLfloat *v) { send_uniform_mat(XSGL_OP_UNIFORM_MAT2FV, l, c, t, 4, v); }
void glUniformMatrix3fv(GLint l, GLsizei c, GLboolean t, const GLfloat *v) { send_uniform_mat(XSGL_OP_UNIFORM_MAT3FV, l, c, t, 9, v); }
void glUniformMatrix4fv(GLint l, GLsizei c, GLboolean t, const GLfloat *v) { send_uniform_mat(XSGL_OP_UNIFORM_MAT4FV, l, c, t, 16, v); }

void glUniformBlockBinding(GLuint program, GLuint blockIndex, GLuint binding) {
    xsgl_lock();
    xsgl_cmd_begin(XSGL_OP_UNIFORM_BLOCK_BIND, 12);
    xsgl_cmd_u32(program); xsgl_cmd_u32(blockIndex); xsgl_cmd_u32(binding);
    xsgl_unlock();
}

/* ==================== Vertex Attributes & Drawing ==================== */

void glEnableVertexAttribArray(GLuint index) {
    xsgl_lock();
    if (index < MAX_CLIENT_ATTRIBS) g_attribs[index].enabled = 1;
    xsgl_cmd_begin(XSGL_OP_ENABLE_VAA, 4);
    xsgl_cmd_u32(index);
    xsgl_unlock();
}

void glDisableVertexAttribArray(GLuint index) {
    xsgl_lock();
    if (index < MAX_CLIENT_ATTRIBS) g_attribs[index].enabled = 0;
    xsgl_cmd_begin(XSGL_OP_DISABLE_VAA, 4);
    xsgl_cmd_u32(index);
    xsgl_unlock();
}

void glVertexAttribPointer(GLuint index, GLint size, GLenum type, GLboolean normalized, GLsizei stride, const void *pointer) {
    xsgl_lock();
    if (index < MAX_CLIENT_ATTRIBS) {
        g_attribs[index].is_client_ptr = (g_bound_array_buf == 0 && pointer != NULL);
        g_attribs[index].size = size;
        g_attribs[index].type = type;
        g_attribs[index].normalized = normalized;
        g_attribs[index].stride = stride;
        g_attribs[index].ptr = pointer;
    }
    if (g_bound_array_buf != 0 || pointer == NULL) {
        xsgl_cmd_begin(XSGL_OP_VERTEX_ATTRIB_PTR, 21);
        xsgl_cmd_u32(index); xsgl_cmd_i32(size); xsgl_cmd_u32(type);
        xsgl_cmd_u8(normalized ? 1 : 0); xsgl_cmd_i32(stride);
        xsgl_cmd_u32((uint32_t)(uintptr_t)pointer);
    }
    xsgl_unlock();
}

void glVertexAttribIPointer(GLuint index, GLint size, GLenum type, GLsizei stride, const void *pointer) {
    xsgl_lock();
    xsgl_cmd_begin(XSGL_OP_VERTEX_ATTRIB_IPTR, 20);
    xsgl_cmd_u32(index); xsgl_cmd_i32(size); xsgl_cmd_u32(type);
    xsgl_cmd_i32(stride); xsgl_cmd_u32((uint32_t)(uintptr_t)pointer);
    xsgl_unlock();
}

void glVertexAttribDivisor(GLuint index, GLuint divisor) {
    xsgl_lock();
    xsgl_cmd_begin(XSGL_OP_VERTEX_ATTRIB_DIV, 8);
    xsgl_cmd_u32(index); xsgl_cmd_u32(divisor);
    xsgl_unlock();
}

void glVertexAttrib4f(GLuint index, GLfloat x, GLfloat y, GLfloat z, GLfloat w) {
    xsgl_lock();
    xsgl_cmd_begin(XSGL_OP_VERTEX_ATTRIB_4F, 20);
    xsgl_cmd_u32(index); xsgl_cmd_f32(x); xsgl_cmd_f32(y); xsgl_cmd_f32(z); xsgl_cmd_f32(w);
    xsgl_unlock();
}

void glVertexAttrib3f(GLuint i, GLfloat x, GLfloat y, GLfloat z) { glVertexAttrib4f(i, x, y, z, 1.0f); }
void glVertexAttrib2f(GLuint i, GLfloat x, GLfloat y) { glVertexAttrib4f(i, x, y, 0.0f, 1.0f); }
void glVertexAttrib1f(GLuint i, GLfloat x) { glVertexAttrib4f(i, x, 0.0f, 0.0f, 1.0f); }

void glDrawArrays(GLenum mode, GLint first, GLsizei count) {
    if (count <= 0) return;
    xsgl_lock();
    upload_client_attribs_locked((uint32_t)(first + count));
    xsgl_cmd_begin(XSGL_OP_DRAW_ARRAYS, 12);
    xsgl_cmd_u32(mode); xsgl_cmd_i32(first); xsgl_cmd_i32(count);
    xsgl_unlock();
}

void glDrawElements(GLenum mode, GLsizei count, GLenum type, const void *indices) {
    if (count <= 0) return;
    xsgl_lock();
    uint32_t offset = (uint32_t)(uintptr_t)indices;
    int used_client_ebo = 0;
    if (g_bound_elem_buf == 0 && indices != NULL) {
        uint32_t es = gl_type_bytes(type);
        uint32_t bytes = (uint32_t)count * es;
        /* Scan max index so client vertex arrays upload enough vertices */
        uint32_t max_idx = 0;
        for (GLsizei i = 0; i < count; i++) {
            uint32_t idx = 0;
            if (type == GL_UNSIGNED_BYTE) idx = ((const uint8_t *)indices)[i];
            else if (type == GL_UNSIGNED_SHORT) idx = ((const uint16_t *)indices)[i];
            else if (type == GL_UNSIGNED_INT) idx = ((const uint32_t *)indices)[i];
            if (idx > max_idx) max_idx = idx;
        }
        upload_client_attribs_locked(max_idx + 1);

        xsgl_cmd_begin(XSGL_OP_BIND_BUFFER, 8);
        xsgl_cmd_u32(GL_ELEMENT_ARRAY_BUFFER); xsgl_cmd_u32(XSGL_CLIENT_EBO_ID);
        xsgl_cmd_begin(XSGL_OP_BUFFER_DATA, 13 + bytes);
        xsgl_cmd_u32(GL_ELEMENT_ARRAY_BUFFER); xsgl_cmd_u32(bytes);
        xsgl_cmd_u32(GL_STREAM_DRAW); xsgl_cmd_u8(1);
        xsgl_cmd_write(indices, bytes);
        offset = 0;
        used_client_ebo = 1;
    }
    xsgl_cmd_begin(XSGL_OP_DRAW_ELEMENTS, 16);
    xsgl_cmd_u32(mode); xsgl_cmd_i32(count); xsgl_cmd_u32(type); xsgl_cmd_u32(offset);
    if (used_client_ebo) {
        xsgl_cmd_begin(XSGL_OP_BIND_BUFFER, 8);
        xsgl_cmd_u32(GL_ELEMENT_ARRAY_BUFFER); xsgl_cmd_u32(0);
    }
    xsgl_unlock();
}

void glDrawArraysInstanced(GLenum mode, GLint first, GLsizei count, GLsizei instancecount) {
    if (count <= 0 || instancecount <= 0) return;
    xsgl_lock();
    xsgl_cmd_begin(XSGL_OP_DRAW_ARRAYS_INST, 16);
    xsgl_cmd_u32(mode); xsgl_cmd_i32(first); xsgl_cmd_i32(count); xsgl_cmd_i32(instancecount);
    xsgl_unlock();
}

void glDrawElementsInstanced(GLenum mode, GLsizei count, GLenum type, const void *indices, GLsizei instancecount) {
    if (count <= 0 || instancecount <= 0) return;
    xsgl_lock();
    xsgl_cmd_begin(XSGL_OP_DRAW_ELEMENTS_INST, 20);
    xsgl_cmd_u32(mode); xsgl_cmd_i32(count); xsgl_cmd_u32(type);
    xsgl_cmd_u32((uint32_t)(uintptr_t)indices); xsgl_cmd_i32(instancecount);
    xsgl_unlock();
}

/* ==================== Textures ==================== */

void glActiveTexture(GLenum texture) {
    xsgl_lock();
    xsgl_cmd_begin(XSGL_OP_ACTIVE_TEXTURE, 4);
    xsgl_cmd_u32(texture);
    xsgl_unlock();
}

void glGenTextures(GLsizei n, GLuint *textures) {
    if (!textures || n <= 0) return;
    for (GLsizei i = 0; i < n; i++) textures[i] = xsgl_next_id();
}

void glDeleteTextures(GLsizei n, const GLuint *textures) {
    if (!textures || n <= 0) return;
    xsgl_lock();
    xsgl_cmd_begin(XSGL_OP_DELETE_TEXTURES, 4 + (uint32_t)n * 4);
    xsgl_cmd_u32((uint32_t)n);
    xsgl_cmd_write(textures, (size_t)n * 4);
    xsgl_unlock();
}

void glBindTexture(GLenum target, GLuint texture) {
    xsgl_lock();
    xsgl_cmd_begin(XSGL_OP_BIND_TEXTURE, 8);
    xsgl_cmd_u32(target); xsgl_cmd_u32(texture);
    xsgl_unlock();
}

void glTexParameteri(GLenum target, GLenum pname, GLint param) {
    xsgl_lock();
    xsgl_cmd_begin(XSGL_OP_TEX_PARAM_I, 12);
    xsgl_cmd_u32(target); xsgl_cmd_u32(pname); xsgl_cmd_i32(param);
    xsgl_unlock();
}

void glTexParameterf(GLenum target, GLenum pname, GLfloat param) {
    xsgl_lock();
    xsgl_cmd_begin(XSGL_OP_TEX_PARAM_F, 12);
    xsgl_cmd_u32(target); xsgl_cmd_u32(pname); xsgl_cmd_f32(param);
    xsgl_unlock();
}

void glTexParameteriv(GLenum target, GLenum pname, const GLint *params) {
    if (params) glTexParameteri(target, pname, params[0]);
}

void glTexParameterfv(GLenum target, GLenum pname, const GLfloat *params) {
    if (params) glTexParameterf(target, pname, params[0]);
}

void glTexImage2D(GLenum target, GLint level, GLint internalformat, GLsizei width, GLsizei height,
                  GLint border, GLenum format, GLenum type, const void *pixels) {
    xsgl_lock();
    uint32_t data_len = pixels ? calc_pixel_bytes(width, height, format, type, g_unpack_align) : 0;
    xsgl_cmd_begin(XSGL_OP_TEX_IMAGE_2D, 36 + data_len);
    xsgl_cmd_u32(target); xsgl_cmd_i32(level); xsgl_cmd_i32(internalformat);
    xsgl_cmd_i32(width); xsgl_cmd_i32(height); xsgl_cmd_i32(border);
    xsgl_cmd_u32(format); xsgl_cmd_u32(type); xsgl_cmd_u32(data_len);
    if (data_len > 0) xsgl_cmd_write(pixels, data_len);
    xsgl_unlock();
}

void glTexSubImage2D(GLenum target, GLint level, GLint xoffset, GLint yoffset, GLsizei width, GLsizei height,
                     GLenum format, GLenum type, const void *pixels) {
    if (!pixels) return;
    xsgl_lock();
    uint32_t data_len = calc_pixel_bytes(width, height, format, type, g_unpack_align);
    xsgl_cmd_begin(XSGL_OP_TEX_SUB_IMAGE_2D, 36 + data_len);
    xsgl_cmd_u32(target); xsgl_cmd_i32(level); xsgl_cmd_i32(xoffset); xsgl_cmd_i32(yoffset);
    xsgl_cmd_i32(width); xsgl_cmd_i32(height);
    xsgl_cmd_u32(format); xsgl_cmd_u32(type); xsgl_cmd_u32(data_len);
    if (data_len > 0) xsgl_cmd_write(pixels, data_len);
    xsgl_unlock();
}

void glTexStorage2D(GLenum target, GLsizei levels, GLenum internalformat, GLsizei width, GLsizei height) {
    xsgl_lock();
    xsgl_cmd_begin(XSGL_OP_TEX_STORAGE_2D, 20);
    xsgl_cmd_u32(target); xsgl_cmd_i32(levels); xsgl_cmd_u32(internalformat);
    xsgl_cmd_i32(width); xsgl_cmd_i32(height);
    xsgl_unlock();
}

void glGenerateMipmap(GLenum target) {
    xsgl_lock();
    xsgl_cmd_begin(XSGL_OP_GENERATE_MIPMAP, 4);
    xsgl_cmd_u32(target);
    xsgl_unlock();
}

void glCopyTexSubImage2D(GLenum target, GLint level, GLint xoff, GLint yoff, GLint x, GLint y, GLsizei w, GLsizei h) {
    xsgl_lock();
    xsgl_cmd_begin(XSGL_OP_COPY_TEX_SUB_2D, 32);
    xsgl_cmd_u32(target); xsgl_cmd_i32(level); xsgl_cmd_i32(xoff); xsgl_cmd_i32(yoff);
    xsgl_cmd_i32(x); xsgl_cmd_i32(y); xsgl_cmd_i32(w); xsgl_cmd_i32(h);
    xsgl_unlock();
}

/* ==================== Framebuffers & Renderbuffers ==================== */

void glGenFramebuffers(GLsizei n, GLuint *ids) {
    if (!ids || n <= 0) return;
    for (GLsizei i = 0; i < n; i++) ids[i] = xsgl_next_id();
}

void glDeleteFramebuffers(GLsizei n, const GLuint *ids) {
    if (!ids || n <= 0) return;
    xsgl_lock();
    xsgl_cmd_begin(XSGL_OP_DELETE_FRAMEBUFFERS, 4 + (uint32_t)n * 4);
    xsgl_cmd_u32((uint32_t)n);
    xsgl_cmd_write(ids, (size_t)n * 4);
    xsgl_unlock();
}

void glBindFramebuffer(GLenum target, GLuint fb) {
    xsgl_lock();
    xsgl_cmd_begin(XSGL_OP_BIND_FRAMEBUFFER, 8);
    xsgl_cmd_u32(target); xsgl_cmd_u32(fb);
    xsgl_unlock();
}

void glGenRenderbuffers(GLsizei n, GLuint *ids) {
    if (!ids || n <= 0) return;
    for (GLsizei i = 0; i < n; i++) ids[i] = xsgl_next_id();
}

void glDeleteRenderbuffers(GLsizei n, const GLuint *ids) {
    if (!ids || n <= 0) return;
    xsgl_lock();
    xsgl_cmd_begin(XSGL_OP_DELETE_RENDERBUFFERS, 4 + (uint32_t)n * 4);
    xsgl_cmd_u32((uint32_t)n);
    xsgl_cmd_write(ids, (size_t)n * 4);
    xsgl_unlock();
}

void glBindRenderbuffer(GLenum target, GLuint rb) {
    xsgl_lock();
    xsgl_cmd_begin(XSGL_OP_BIND_RENDERBUFFER, 8);
    xsgl_cmd_u32(target); xsgl_cmd_u32(rb);
    xsgl_unlock();
}

void glRenderbufferStorage(GLenum target, GLenum internalformat, GLsizei width, GLsizei height) {
    xsgl_lock();
    xsgl_cmd_begin(XSGL_OP_RB_STORAGE, 16);
    xsgl_cmd_u32(target); xsgl_cmd_u32(internalformat); xsgl_cmd_i32(width); xsgl_cmd_i32(height);
    xsgl_unlock();
}

void glFramebufferTexture2D(GLenum target, GLenum attachment, GLenum textarget, GLuint texture, GLint level) {
    xsgl_lock();
    xsgl_cmd_begin(XSGL_OP_FB_TEXTURE_2D, 20);
    xsgl_cmd_u32(target); xsgl_cmd_u32(attachment); xsgl_cmd_u32(textarget);
    xsgl_cmd_u32(texture); xsgl_cmd_i32(level);
    xsgl_unlock();
}

void glFramebufferRenderbuffer(GLenum target, GLenum attachment, GLenum rbtarget, GLuint rb) {
    xsgl_lock();
    xsgl_cmd_begin(XSGL_OP_FB_RENDERBUFFER, 16);
    xsgl_cmd_u32(target); xsgl_cmd_u32(attachment); xsgl_cmd_u32(rbtarget); xsgl_cmd_u32(rb);
    xsgl_unlock();
}

void glBlitFramebuffer(GLint sx0, GLint sy0, GLint sx1, GLint sy1,
                       GLint dx0, GLint dy0, GLint dx1, GLint dy1, GLbitfield mask, GLenum filter) {
    xsgl_lock();
    xsgl_cmd_begin(XSGL_OP_BLIT_FRAMEBUFFER, 40);
    xsgl_cmd_i32(sx0); xsgl_cmd_i32(sy0); xsgl_cmd_i32(sx1); xsgl_cmd_i32(sy1);
    xsgl_cmd_i32(dx0); xsgl_cmd_i32(dy0); xsgl_cmd_i32(dx1); xsgl_cmd_i32(dy1);
    xsgl_cmd_u32(mask); xsgl_cmd_u32(filter);
    xsgl_unlock();
}

void glDrawBuffers(GLsizei n, const GLenum *bufs) {
    if (!bufs || n <= 0) return;
    xsgl_lock();
    xsgl_cmd_begin(XSGL_OP_DRAW_BUFFERS, 4 + (uint32_t)n * 4);
    xsgl_cmd_u32((uint32_t)n);
    xsgl_cmd_write(bufs, (size_t)n * 4);
    xsgl_unlock();
}

void glReadBuffer(GLenum mode) {
    xsgl_lock();
    xsgl_cmd_begin(XSGL_OP_READ_BUFFER, 4);
    xsgl_cmd_u32(mode);
    xsgl_unlock();
}

/* ==================== Synchronous Queries ==================== */

GLenum glGetError(void) {
    xsgl_lock();
    uint32_t req = xsgl_next_id();
    xsgl_cmd_begin(XSGL_OP_GET_ERROR, 4);
    xsgl_cmd_u32(req);
    uint8_t *rep = NULL; uint32_t rlen = 0;
    GLenum err = 0;
    if (xsgl_sync_reply_locked(req, &rep, &rlen) == 0 && rlen >= 4) {
        memcpy(&err, rep, 4);
    }
    free(rep);
    xsgl_unlock();
    return err;
}

GLint glGetUniformLocation(GLuint program, const GLchar *name) {
    if (!name) return -1;
    uint32_t len = (uint32_t)strlen(name);
    xsgl_lock();
    uint32_t req = xsgl_next_id();
    xsgl_cmd_begin(XSGL_OP_GET_UNIFORM_LOC, 12 + len);
    xsgl_cmd_u32(req); xsgl_cmd_u32(program); xsgl_cmd_u32(len);
    xsgl_cmd_write(name, len);
    uint8_t *rep = NULL; uint32_t rlen = 0;
    GLint loc = -1;
    if (xsgl_sync_reply_locked(req, &rep, &rlen) == 0 && rlen >= 4) {
        memcpy(&loc, rep, 4);
    }
    free(rep);
    xsgl_unlock();
    return loc;
}

GLint glGetAttribLocation(GLuint program, const GLchar *name) {
    if (!name) return -1;
    uint32_t len = (uint32_t)strlen(name);
    xsgl_lock();
    uint32_t req = xsgl_next_id();
    xsgl_cmd_begin(XSGL_OP_GET_ATTRIB_LOC, 12 + len);
    xsgl_cmd_u32(req); xsgl_cmd_u32(program); xsgl_cmd_u32(len);
    xsgl_cmd_write(name, len);
    uint8_t *rep = NULL; uint32_t rlen = 0;
    GLint loc = -1;
    if (xsgl_sync_reply_locked(req, &rep, &rlen) == 0 && rlen >= 4) {
        memcpy(&loc, rep, 4);
    }
    free(rep);
    xsgl_unlock();
    return loc;
}

GLuint glGetUniformBlockIndex(GLuint program, const GLchar *name) {
    if (!name) return 0xFFFFFFFFu;
    uint32_t len = (uint32_t)strlen(name);
    xsgl_lock();
    uint32_t req = xsgl_next_id();
    xsgl_cmd_begin(XSGL_OP_GET_UNIFORM_BLK_IDX, 12 + len);
    xsgl_cmd_u32(req); xsgl_cmd_u32(program); xsgl_cmd_u32(len);
    xsgl_cmd_write(name, len);
    uint8_t *rep = NULL; uint32_t rlen = 0;
    GLuint idx = 0xFFFFFFFFu;
    if (xsgl_sync_reply_locked(req, &rep, &rlen) == 0 && rlen >= 4) {
        memcpy(&idx, rep, 4);
    }
    free(rep);
    xsgl_unlock();
    return idx;
}

void glGetShaderiv(GLuint shader, GLenum pname, GLint *params) {
    if (!params) return;
    xsgl_lock();
    uint32_t req = xsgl_next_id();
    xsgl_cmd_begin(XSGL_OP_GET_SHADER_IV, 12);
    xsgl_cmd_u32(req); xsgl_cmd_u32(shader); xsgl_cmd_u32(pname);
    uint8_t *rep = NULL; uint32_t rlen = 0;
    *params = 0;
    if (xsgl_sync_reply_locked(req, &rep, &rlen) == 0 && rlen >= 4) {
        memcpy(params, rep, 4);
    }
    free(rep);
    xsgl_unlock();
}

void glGetShaderInfoLog(GLuint shader, GLsizei maxLength, GLsizei *length, GLchar *infoLog) {
    xsgl_lock();
    uint32_t req = xsgl_next_id();
    xsgl_cmd_begin(XSGL_OP_GET_SHADER_LOG, 8);
    xsgl_cmd_u32(req); xsgl_cmd_u32(shader);
    uint8_t *rep = NULL; uint32_t rlen = 0;
    GLsizei written = 0;
    if (xsgl_sync_reply_locked(req, &rep, &rlen) == 0 && rlen >= 4) {
        uint32_t slen = 0;
        memcpy(&slen, rep, 4);
        if (slen > rlen - 4) slen = rlen - 4;
        if (infoLog && maxLength > 0) {
            uint32_t copy = slen < (uint32_t)(maxLength - 1) ? slen : (uint32_t)(maxLength - 1);
            memcpy(infoLog, rep + 4, copy);
            infoLog[copy] = '\0';
            written = (GLsizei)copy;
        }
    } else if (infoLog && maxLength > 0) {
        infoLog[0] = '\0';
    }
    if (length) *length = written;
    free(rep);
    xsgl_unlock();
}

void glGetProgramiv(GLuint program, GLenum pname, GLint *params) {
    if (!params) return;
    xsgl_lock();
    uint32_t req = xsgl_next_id();
    xsgl_cmd_begin(XSGL_OP_GET_PROGRAM_IV, 12);
    xsgl_cmd_u32(req); xsgl_cmd_u32(program); xsgl_cmd_u32(pname);
    uint8_t *rep = NULL; uint32_t rlen = 0;
    *params = 0;
    if (xsgl_sync_reply_locked(req, &rep, &rlen) == 0 && rlen >= 4) {
        memcpy(params, rep, 4);
    }
    free(rep);
    xsgl_unlock();
}

void glGetProgramInfoLog(GLuint program, GLsizei maxLength, GLsizei *length, GLchar *infoLog) {
    xsgl_lock();
    uint32_t req = xsgl_next_id();
    xsgl_cmd_begin(XSGL_OP_GET_PROGRAM_LOG, 8);
    xsgl_cmd_u32(req); xsgl_cmd_u32(program);
    uint8_t *rep = NULL; uint32_t rlen = 0;
    GLsizei written = 0;
    if (xsgl_sync_reply_locked(req, &rep, &rlen) == 0 && rlen >= 4) {
        uint32_t slen = 0;
        memcpy(&slen, rep, 4);
        if (slen > rlen - 4) slen = rlen - 4;
        if (infoLog && maxLength > 0) {
            uint32_t copy = slen < (uint32_t)(maxLength - 1) ? slen : (uint32_t)(maxLength - 1);
            memcpy(infoLog, rep + 4, copy);
            infoLog[copy] = '\0';
            written = (GLsizei)copy;
        }
    } else if (infoLog && maxLength > 0) {
        infoLog[0] = '\0';
    }
    if (length) *length = written;
    free(rep);
    xsgl_unlock();
}

GLenum glCheckFramebufferStatus(GLenum target) {
    xsgl_lock();
    uint32_t req = xsgl_next_id();
    xsgl_cmd_begin(XSGL_OP_CHECK_FB_STATUS, 8);
    xsgl_cmd_u32(req); xsgl_cmd_u32(target);
    uint8_t *rep = NULL; uint32_t rlen = 0;
    GLenum status = 0x8CD5; /* GL_FRAMEBUFFER_COMPLETE */
    if (xsgl_sync_reply_locked(req, &rep, &rlen) == 0 && rlen >= 4) {
        memcpy(&status, rep, 4);
    }
    free(rep);
    xsgl_unlock();
    return status;
}

void glReadPixels(GLint x, GLint y, GLsizei width, GLsizei height, GLenum format, GLenum type, void *pixels) {
    if (!pixels || width <= 0 || height <= 0) return;
    xsgl_lock();
    uint32_t req = xsgl_next_id();
    xsgl_cmd_begin(XSGL_OP_READ_PIXELS, 28);
    xsgl_cmd_u32(req); xsgl_cmd_i32(x); xsgl_cmd_i32(y);
    xsgl_cmd_i32(width); xsgl_cmd_i32(height);
    xsgl_cmd_u32(format); xsgl_cmd_u32(type);
    uint8_t *rep = NULL; uint32_t rlen = 0;
    uint32_t expect = calc_pixel_bytes(width, height, format, type, g_pack_align);
    if (xsgl_sync_reply_locked(req, &rep, &rlen) == 0) {
        uint32_t copy = rlen < expect ? rlen : expect;
        memcpy(pixels, rep, copy);
    }
    free(rep);
    xsgl_unlock();
}

void glGetIntegerv(GLenum pname, GLint *data) {
    if (!data) return;
    /* Answer static capabilities locally with zero network stall */
    switch (pname) {
        case GL_MAJOR_VERSION: *data = 3; return;
        case GL_MINOR_VERSION: *data = 0; return;
        case GL_NUM_EXTENSIONS: *data = 0; return;
        case GL_MAX_TEXTURE_SIZE: *data = 4096; return;
        case GL_MAX_RENDERBUFFER_SIZE: *data = 4096; return;
        case GL_MAX_VERTEX_ATTRIBS: *data = 16; return;
        case GL_MAX_TEXTURE_IMAGE_UNITS: *data = 16; return;
        case GL_MAX_COMBINED_TEXTURE_IMAGE_UNITS: *data = 32; return;
        case GL_MAX_COLOR_ATTACHMENTS: *data = 4; return;
        default: break;
    }
    xsgl_lock();
    uint32_t req = xsgl_next_id();
    xsgl_cmd_begin(XSGL_OP_GET_INTEGER, 8);
    xsgl_cmd_u32(req); xsgl_cmd_u32(pname);
    uint8_t *rep = NULL; uint32_t rlen = 0;
    if (xsgl_sync_reply_locked(req, &rep, &rlen) == 0 && rlen >= 4) {
        uint32_t count = 0;
        memcpy(&count, rep, 4);
        if (count * 4 <= rlen - 4) {
            memcpy(data, rep + 4, count * 4);
        }
    } else {
        *data = 0;
    }
    free(rep);
    xsgl_unlock();
}

const GLubyte *glGetString(GLenum name) {
    switch (name) {
        case GL_VENDOR:                   return (const GLubyte *)"X-Svelte";
        case GL_RENDERER:                 return (const GLubyte *)"X-Svelte Browser WebGL2 (OpenGL ES 3.0)";
        case GL_VERSION:                  return (const GLubyte *)"OpenGL ES 3.0 X-Svelte WebGL2";
        case GL_SHADING_LANGUAGE_VERSION: return (const GLubyte *)"OpenGL ES GLSL ES 3.00";
        case GL_EXTENSIONS:               return (const GLubyte *)"";
        default:                          return (const GLubyte *)"";
    }
}

const GLubyte *glGetStringi(GLenum name, GLuint index) {
    (void)name; (void)index;
    return NULL;
}
