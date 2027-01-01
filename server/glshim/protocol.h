#ifndef X_SVELTE_GL_PROTOCOL_H
#define X_SVELTE_GL_PROTOCOL_H

#include <stdint.h>
#include <stddef.h>

/* Default Unix socket path shared with Go x11-bridge (-gl-socket) */
#define XSGL_DEFAULT_SOCKET "/tmp/x-svelte-gl.sock"
#define XSGL_ENV_SOCKET     "X_SVELTE_GL_SOCKET"

/* Reserved internal buffer IDs for client-side vertex/index array uploads */
#define XSGL_CLIENT_VBO_BASE 0x7f000000u
#define XSGL_CLIENT_EBO_ID   0x7f0000ffu

/* Wire command opcodes (little-endian: [u16 op][u32 argLen][args...]) */
enum {
    /* Lifecycle / EGL */
    XSGL_OP_CREATE_SURFACE       = 0x0001,
    XSGL_OP_RESIZE_SURFACE       = 0x0002,
    XSGL_OP_DESTROY_SURFACE      = 0x0003,
    XSGL_OP_MAKE_CURRENT         = 0x0004,
    XSGL_OP_SWAP_BUFFERS         = 0x0005,
    XSGL_OP_DESTROY_CONTEXT      = 0x0006,
    XSGL_OP_CREATE_WL_SURFACE    = 0x0007,

    /* Core state & viewport */
    XSGL_OP_VIEWPORT             = 0x0010,
    XSGL_OP_SCISSOR              = 0x0011,
    XSGL_OP_CLEAR_COLOR          = 0x0012,
    XSGL_OP_CLEAR_DEPTH          = 0x0013,
    XSGL_OP_CLEAR_STENCIL        = 0x0014,
    XSGL_OP_CLEAR                = 0x0015,
    XSGL_OP_ENABLE               = 0x0016,
    XSGL_OP_DISABLE              = 0x0017,
    XSGL_OP_DEPTH_FUNC           = 0x0018,
    XSGL_OP_DEPTH_MASK           = 0x0019,
    XSGL_OP_DEPTH_RANGE          = 0x001a,
    XSGL_OP_COLOR_MASK           = 0x001b,
    XSGL_OP_CULL_FACE            = 0x001c,
    XSGL_OP_FRONT_FACE           = 0x001d,
    XSGL_OP_BLEND_FUNC           = 0x001e,
    XSGL_OP_BLEND_FUNC_SEP       = 0x001f,
    XSGL_OP_BLEND_EQ             = 0x0020,
    XSGL_OP_BLEND_EQ_SEP         = 0x0021,
    XSGL_OP_BLEND_COLOR          = 0x0022,
    XSGL_OP_STENCIL_FUNC_SEP     = 0x0023,
    XSGL_OP_STENCIL_OP_SEP       = 0x0024,
    XSGL_OP_STENCIL_MASK_SEP     = 0x0025,
    XSGL_OP_POLYGON_OFFSET       = 0x0026,
    XSGL_OP_LINE_WIDTH           = 0x0027,
    XSGL_OP_PIXEL_STOREI         = 0x0028,
    XSGL_OP_HINT                 = 0x0029,
    XSGL_OP_FLUSH                = 0x002a,

    /* Buffers & VAOs */
    XSGL_OP_BIND_BUFFER          = 0x0030,
    XSGL_OP_DELETE_BUFFERS       = 0x0031,
    XSGL_OP_BUFFER_DATA          = 0x0032,
    XSGL_OP_BUFFER_SUB_DATA      = 0x0033,
    XSGL_OP_BIND_VAO             = 0x0034,
    XSGL_OP_DELETE_VAOS          = 0x0035,
    XSGL_OP_BIND_BUFFER_BASE     = 0x0036,
    XSGL_OP_BIND_BUFFER_RANGE    = 0x0037,

    /* Shaders & Programs */
    XSGL_OP_CREATE_SHADER        = 0x0040,
    XSGL_OP_DELETE_SHADER        = 0x0041,
    XSGL_OP_SHADER_SOURCE        = 0x0042,
    XSGL_OP_COMPILE_SHADER       = 0x0043,
    XSGL_OP_CREATE_PROGRAM       = 0x0044,
    XSGL_OP_DELETE_PROGRAM       = 0x0045,
    XSGL_OP_ATTACH_SHADER        = 0x0046,
    XSGL_OP_DETACH_SHADER        = 0x0047,
    XSGL_OP_BIND_ATTRIB_LOC      = 0x0048,
    XSGL_OP_LINK_PROGRAM         = 0x0049,
    XSGL_OP_USE_PROGRAM          = 0x004a,
    XSGL_OP_UNIFORM_1FV          = 0x004b,
    XSGL_OP_UNIFORM_2FV          = 0x004c,
    XSGL_OP_UNIFORM_3FV          = 0x004d,
    XSGL_OP_UNIFORM_4FV          = 0x004e,
    XSGL_OP_UNIFORM_1IV          = 0x004f,
    XSGL_OP_UNIFORM_2IV          = 0x0050,
    XSGL_OP_UNIFORM_3IV          = 0x0051,
    XSGL_OP_UNIFORM_4IV          = 0x0052,
    XSGL_OP_UNIFORM_MAT2FV       = 0x0053,
    XSGL_OP_UNIFORM_MAT3FV       = 0x0054,
    XSGL_OP_UNIFORM_MAT4FV       = 0x0055,
    XSGL_OP_UNIFORM_BLOCK_BIND   = 0x0056,

    /* Vertex attributes & drawing */
    XSGL_OP_ENABLE_VAA           = 0x0060,
    XSGL_OP_DISABLE_VAA          = 0x0061,
    XSGL_OP_VERTEX_ATTRIB_PTR    = 0x0062,
    XSGL_OP_VERTEX_ATTRIB_IPTR   = 0x0063,
    XSGL_OP_VERTEX_ATTRIB_DIV    = 0x0064,
    XSGL_OP_VERTEX_ATTRIB_4F     = 0x0065,
    XSGL_OP_DRAW_ARRAYS          = 0x0066,
    XSGL_OP_DRAW_ELEMENTS        = 0x0067,
    XSGL_OP_DRAW_ARRAYS_INST     = 0x0068,
    XSGL_OP_DRAW_ELEMENTS_INST   = 0x0069,

    /* Textures */
    XSGL_OP_ACTIVE_TEXTURE       = 0x0070,
    XSGL_OP_BIND_TEXTURE         = 0x0071,
    XSGL_OP_DELETE_TEXTURES      = 0x0072,
    XSGL_OP_TEX_PARAM_I          = 0x0073,
    XSGL_OP_TEX_PARAM_F          = 0x0074,
    XSGL_OP_TEX_IMAGE_2D         = 0x0075,
    XSGL_OP_TEX_SUB_IMAGE_2D     = 0x0076,
    XSGL_OP_TEX_STORAGE_2D       = 0x0077,
    XSGL_OP_GENERATE_MIPMAP      = 0x0078,
    XSGL_OP_COPY_TEX_SUB_2D      = 0x0079,

    /* Framebuffers & Renderbuffers */
    XSGL_OP_BIND_FRAMEBUFFER     = 0x0080,
    XSGL_OP_DELETE_FRAMEBUFFERS  = 0x0081,
    XSGL_OP_BIND_RENDERBUFFER    = 0x0082,
    XSGL_OP_DELETE_RENDERBUFFERS = 0x0083,
    XSGL_OP_RB_STORAGE           = 0x0084,
    XSGL_OP_FB_TEXTURE_2D        = 0x0085,
    XSGL_OP_FB_RENDERBUFFER      = 0x0086,
    XSGL_OP_BLIT_FRAMEBUFFER     = 0x0087,
    XSGL_OP_DRAW_BUFFERS         = 0x0088,
    XSGL_OP_READ_BUFFER          = 0x0089,

    /* Synchronous queries (wait for [u32 reqId][u32 status][payload...]) */
    XSGL_OP_FINISH               = 0x00f0,
    XSGL_OP_GET_ERROR            = 0x00f1,
    XSGL_OP_GET_UNIFORM_LOC      = 0x00f2,
    XSGL_OP_GET_ATTRIB_LOC       = 0x00f3,
    XSGL_OP_GET_UNIFORM_BLK_IDX  = 0x00f4,
    XSGL_OP_GET_SHADER_IV        = 0x00f5,
    XSGL_OP_GET_SHADER_LOG       = 0x00f6,
    XSGL_OP_GET_PROGRAM_IV       = 0x00f7,
    XSGL_OP_GET_PROGRAM_LOG      = 0x00f8,
    XSGL_OP_CHECK_FB_STATUS      = 0x00f9,
    XSGL_OP_READ_PIXELS          = 0x00fa,
    XSGL_OP_GET_INTEGER          = 0x00fb,
    XSGL_OP_GET_STRING           = 0x00fc,
};

#define XSGL_WL_EGL_MAGIC 0x5853574Cu

typedef struct XsglWlEglWindow {
    uint32_t                magic;
    void                   *wl_surface;
    uint32_t                wl_surface_id;
    int32_t                 width;
    int32_t                 height;
    int32_t                 attached_width;
    int32_t                 attached_height;
    uint32_t                egl_surface_id;
    struct XsglWlEglWindow *next;
} XsglWlEglWindow;

/* Internal transport API exported by libEGL.so.1 for libGLESv2.so.2 & libwayland-egl.so.1 */
void             xsgl_lock(void);
void             xsgl_unlock(void);
int              xsgl_ensure_connected(void);
void             xsgl_cmd_begin(uint16_t op, uint32_t arg_len);
void             xsgl_cmd_write(const void *data, size_t len);
void             xsgl_cmd_u8(uint8_t v);
void             xsgl_cmd_u32(uint32_t v);
void             xsgl_cmd_i32(int32_t v);
void             xsgl_cmd_f32(float v);
int              xsgl_flush_locked(void);
uint32_t         xsgl_next_id(void);
int              xsgl_sync_reply_locked(uint32_t req_id, uint8_t **out_buf, uint32_t *out_len);
void             xsgl_wl_register(XsglWlEglWindow *win);
void             xsgl_wl_unregister(XsglWlEglWindow *win);
void             xsgl_wl_resize(XsglWlEglWindow *win, int32_t width, int32_t height);

#endif /* X_SVELTE_GL_PROTOCOL_H */
