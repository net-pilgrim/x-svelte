#define _GNU_SOURCE
#include "protocol.h"

#include <dlfcn.h>
#include <errno.h>
#include <pthread.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <unistd.h>

/* Minimal Khronos EGL 1.4/1.5 types & constants (zero external header dependency) */
typedef unsigned int   EGLBoolean;
typedef int32_t        EGLint;
typedef unsigned int   EGLenum;
typedef void          *EGLDisplay;
typedef void          *EGLConfig;
typedef void          *EGLSurface;
typedef void          *EGLContext;
typedef void          *EGLClientBuffer;
typedef uintptr_t      EGLNativeDisplayType;
typedef uintptr_t      EGLNativeWindowType;
typedef uintptr_t      EGLNativePixmapType;
typedef void         (*__eglMustCastToProperFunctionPointerType)(void);

#define EGL_FALSE                       0
#define EGL_TRUE                        1
#define EGL_NO_DISPLAY                  ((EGLDisplay)0)
#define EGL_NO_SURFACE                  ((EGLSurface)0)
#define EGL_NO_CONTEXT                  ((EGLContext)0)
#define EGL_SUCCESS                     0x3000
#define EGL_BAD_ATTRIBUTE               0x3004
#define EGL_BAD_CONFIG                  0x3005
#define EGL_BAD_DISPLAY                 0x3008
#define EGL_BAD_SURFACE                 0x300D
#define EGL_NONE                        0x3038
#define EGL_BUFFER_SIZE                 0x3020
#define EGL_ALPHA_SIZE                  0x3021
#define EGL_BLUE_SIZE                   0x3022
#define EGL_GREEN_SIZE                  0x3023
#define EGL_RED_SIZE                    0x3024
#define EGL_DEPTH_SIZE                  0x3025
#define EGL_STENCIL_SIZE                0x3026
#define EGL_CONFIG_CAVEAT               0x3027
#define EGL_CONFIG_ID                   0x3028
#define EGL_LEVEL                       0x3029
#define EGL_MAX_PBUFFER_HEIGHT          0x302A
#define EGL_MAX_PBUFFER_PIXELS          0x302B
#define EGL_MAX_PBUFFER_WIDTH           0x302C
#define EGL_NATIVE_RENDERABLE           0x302D
#define EGL_NATIVE_VISUAL_ID            0x302E
#define EGL_NATIVE_VISUAL_TYPE          0x302F
#define EGL_SAMPLES                     0x3031
#define EGL_SAMPLE_BUFFERS              0x3032
#define EGL_SURFACE_TYPE                0x3033
#define EGL_TRANSPARENT_TYPE            0x3034
#define EGL_RENDERABLE_TYPE             0x3040
#define EGL_CONFORMANT                  0x3042
#define EGL_VENDOR                      0x3053
#define EGL_VERSION                     0x3054
#define EGL_EXTENSIONS                  0x3055
#define EGL_CLIENT_APIS                 0x308D
#define EGL_HEIGHT                      0x3056
#define EGL_WIDTH                       0x3057
#define EGL_LARGEST_PBUFFER             0x3058
#define EGL_TEXTURE_FORMAT              0x3080
#define EGL_TEXTURE_TARGET              0x3081
#define EGL_RENDER_BUFFER               0x3086
#define EGL_BACK_BUFFER                 0x3084
#define EGL_DRAW                        0x3059
#define EGL_READ                        0x305A
#define EGL_OPENGL_ES_API               0x30A0
#define EGL_OPENGL_API                  0x30A2
#define EGL_OPENGL_ES2_BIT              0x0004
#define EGL_OPENGL_ES3_BIT              0x0040
#define EGL_WINDOW_BIT                  0x0004
#define EGL_PBUFFER_BIT                 0x0001
#define EGL_PIXMAP_BIT                  0x0002
#define EGL_PLATFORM_WAYLAND_KHR        0x31D8
#define EGL_PLATFORM_X11_KHR            0x31D5

/* Connection & batch buffer state */
static pthread_mutex_t g_mu = PTHREAD_MUTEX_INITIALIZER;
static int             g_fd = -1;
static uint8_t        *g_buf = NULL;
static size_t          g_len = 0;
static size_t          g_cap = 0;
static uint32_t        g_next_id = 1;
static EGLint          g_last_err = EGL_SUCCESS;
static EGLenum         g_bound_api = EGL_OPENGL_ES_API;

typedef struct {
    uint32_t         id;
    uint32_t         x11_win;
    XsglWlEglWindow *wl_win;
    uint32_t         width;
    uint32_t         height;
    int              is_pbuffer;
} XsglSurface;

typedef struct {
    uint32_t id;
} XsglContext;

static XsglSurface     *g_cur_draw = NULL;
static XsglSurface     *g_cur_read = NULL;
static XsglContext     *g_cur_ctx  = NULL;
static int              g_fake_display = 1;
static int              g_fake_wl_display = 2;
static int              g_fake_config  = 1;
static XsglWlEglWindow *g_wl_windows = NULL;

static int write_all(int fd, const uint8_t *p, size_t n) {
    while (n > 0) {
        ssize_t w = send(fd, p, n, MSG_NOSIGNAL);
        if (w < 0) {
            if (errno == EINTR) continue;
            return -1;
        }
        p += (size_t)w;
        n -= (size_t)w;
    }
    return 0;
}

static int read_all(int fd, uint8_t *p, size_t n) {
    while (n > 0) {
        ssize_t r = recv(fd, p, n, 0);
        if (r < 0) {
            if (errno == EINTR) continue;
            return -1;
        }
        if (r == 0) return -1;
        p += (size_t)r;
        n -= (size_t)r;
    }
    return 0;
}

void xsgl_lock(void)   { pthread_mutex_lock(&g_mu); }
void xsgl_unlock(void) { pthread_mutex_unlock(&g_mu); }

uint32_t xsgl_next_id(void) {
    return __sync_fetch_and_add(&g_next_id, 1);
}

void xsgl_wl_register(XsglWlEglWindow *win) {
    if (!win) return;
    xsgl_lock();
    win->next = g_wl_windows;
    g_wl_windows = win;
    xsgl_unlock();
}

void xsgl_wl_unregister(XsglWlEglWindow *win) {
    if (!win) return;
    xsgl_lock();
    XsglWlEglWindow **pp = &g_wl_windows;
    while (*pp) {
        if (*pp == win) {
            *pp = win->next;
            win->next = NULL;
            break;
        }
        pp = &(*pp)->next;
    }
    xsgl_unlock();
}

static XsglWlEglWindow *xsgl_wl_find_locked(uintptr_t ptr) {
    for (XsglWlEglWindow *w = g_wl_windows; w; w = w->next) {
        if ((uintptr_t)w == ptr && w->magic == XSGL_WL_EGL_MAGIC) {
            return w;
        }
    }
    return NULL;
}

void xsgl_wl_resize(XsglWlEglWindow *win, int32_t width, int32_t height) {
    if (!win || width <= 0 || height <= 0) return;
    xsgl_lock();
    win->width = width;
    win->height = height;
    if (win->egl_surface_id != 0) {
        xsgl_cmd_begin(XSGL_OP_RESIZE_SURFACE, 12);
        xsgl_cmd_u32(win->egl_surface_id);
        xsgl_cmd_u32((uint32_t)width);
        xsgl_cmd_u32((uint32_t)height);
    }
    xsgl_unlock();
}

int xsgl_ensure_connected(void) {
    if (g_fd >= 0) return 0;
    const char *path = getenv(XSGL_ENV_SOCKET);
    if (!path || !*path) path = XSGL_DEFAULT_SOCKET;

    int fd = socket(AF_UNIX, SOCK_STREAM, 0);
    if (fd < 0) return -1;

    struct sockaddr_un addr;
    memset(&addr, 0, sizeof(addr));
    addr.sun_family = AF_UNIX;
    strncpy(addr.sun_path, path, sizeof(addr.sun_path) - 1);

    if (connect(fd, (struct sockaddr *)&addr, sizeof(addr)) < 0) {
        close(fd);
        return -1;
    }
    g_fd = fd;
    return 0;
}

static void ensure_buf(size_t extra) {
    if (g_len + extra <= g_cap) return;
    size_t ncap = g_cap ? g_cap * 2 : 262144;
    while (ncap < g_len + extra) ncap *= 2;
    uint8_t *nb = (uint8_t *)realloc(g_buf, ncap);
    if (!nb) return;
    g_buf = nb;
    g_cap = ncap;
}

void xsgl_cmd_begin(uint16_t op, uint32_t arg_len) {
    /* Auto-flush if batch exceeds 512KB so memory stays bounded */
    if (g_len > 524288) {
        xsgl_flush_locked();
    }
    ensure_buf(6 + arg_len);
    uint8_t hdr[6];
    hdr[0] = (uint8_t)(op & 0xff);
    hdr[1] = (uint8_t)((op >> 8) & 0xff);
    hdr[2] = (uint8_t)(arg_len & 0xff);
    hdr[3] = (uint8_t)((arg_len >> 8) & 0xff);
    hdr[4] = (uint8_t)((arg_len >> 16) & 0xff);
    hdr[5] = (uint8_t)((arg_len >> 24) & 0xff);
    xsgl_cmd_write(hdr, 6);
}

void xsgl_cmd_write(const void *data, size_t len) {
    if (len == 0) return;
    ensure_buf(len);
    if (!g_buf) return;
    memcpy(g_buf + g_len, data, len);
    g_len += len;
}

void xsgl_cmd_u8(uint8_t v)  { xsgl_cmd_write(&v, 1); }
void xsgl_cmd_u32(uint32_t v) { xsgl_cmd_write(&v, 4); }
void xsgl_cmd_i32(int32_t v)  { xsgl_cmd_write(&v, 4); }
void xsgl_cmd_f32(float v)    { xsgl_cmd_write(&v, 4); }

int xsgl_flush_locked(void) {
    if (g_len == 0) return 0;
    if (xsgl_ensure_connected() < 0) {
        g_len = 0;
        return -1;
    }
    uint32_t frame_len = (uint32_t)g_len;
    if (write_all(g_fd, (const uint8_t *)&frame_len, 4) < 0 ||
        write_all(g_fd, g_buf, g_len) < 0) {
        close(g_fd);
        g_fd = -1;
        g_len = 0;
        return -1;
    }
    g_len = 0;
    return 0;
}

int xsgl_sync_reply_locked(uint32_t req_id, uint8_t **out_buf, uint32_t *out_len) {
    *out_buf = NULL;
    *out_len = 0;
    if (xsgl_flush_locked() < 0) return -1;

    /* Read framed replies until matching req_id arrives */
    for (;;) {
        uint32_t frame_len = 0;
        if (read_all(g_fd, (uint8_t *)&frame_len, 4) < 0) {
            close(g_fd);
            g_fd = -1;
            return -1;
        }
        if (frame_len < 8 || frame_len > 64 * 1024 * 1024) {
            close(g_fd);
            g_fd = -1;
            return -1;
        }
        uint8_t *buf = (uint8_t *)malloc(frame_len);
        if (!buf) return -1;
        if (read_all(g_fd, buf, frame_len) < 0) {
            free(buf);
            close(g_fd);
            g_fd = -1;
            return -1;
        }
        uint32_t rid = 0;
        memcpy(&rid, buf, 4);
        if (rid == req_id) {
            uint32_t payload_len = frame_len - 8;
            if (payload_len > 0) {
                memmove(buf, buf + 8, payload_len);
            }
            *out_buf = buf;
            *out_len = payload_len;
            return 0;
        }
        free(buf);
    }
}

/* ==================== Public EGL 1.5 Entrypoints ==================== */

EGLint eglGetError(void) {
    EGLint e = g_last_err;
    g_last_err = EGL_SUCCESS;
    return e;
}

EGLDisplay eglGetDisplay(EGLNativeDisplayType display_id) {
    (void)display_id;
    return (EGLDisplay)&g_fake_display;
}

EGLDisplay eglGetPlatformDisplay(EGLenum platform, void *native_display, const EGLint *attrib_list) {
    (void)native_display; (void)attrib_list;
    if (platform == EGL_PLATFORM_WAYLAND_KHR) {
        return (EGLDisplay)&g_fake_wl_display;
    }
    return (EGLDisplay)&g_fake_display;
}

EGLDisplay eglGetPlatformDisplayEXT(EGLenum platform, void *native_display, const EGLint *attrib_list) {
    return eglGetPlatformDisplay(platform, native_display, attrib_list);
}

EGLBoolean eglInitialize(EGLDisplay dpy, EGLint *major, EGLint *minor) {
    if (!dpy) { g_last_err = EGL_BAD_DISPLAY; return EGL_FALSE; }
    xsgl_lock();
    xsgl_ensure_connected();
    xsgl_unlock();
    if (major) *major = 1;
    if (minor) *minor = 5;
    g_last_err = EGL_SUCCESS;
    return EGL_TRUE;
}

EGLBoolean eglTerminate(EGLDisplay dpy) {
    (void)dpy;
    xsgl_lock();
    xsgl_flush_locked();
    if (g_fd >= 0) { close(g_fd); g_fd = -1; }
    xsgl_unlock();
    g_last_err = EGL_SUCCESS;
    return EGL_TRUE;
}

const char *eglQueryString(EGLDisplay dpy, EGLint name) {
    (void)dpy;
    switch (name) {
        case EGL_VENDOR:      return "X-Svelte";
        case EGL_VERSION:     return "1.5 X-Svelte WebGL2";
        case EGL_CLIENT_APIS: return "OpenGL_ES";
        case EGL_EXTENSIONS:
            return "EGL_KHR_create_context EGL_KHR_surfaceless_context EGL_EXT_platform_base EGL_KHR_platform_x11 EGL_KHR_platform_wayland EGL_EXT_platform_wayland";
        default:
            return "";
    }
}

EGLBoolean eglGetConfigs(EGLDisplay dpy, EGLConfig *configs, EGLint config_size, EGLint *num_config) {
    if (!dpy || !num_config) { g_last_err = EGL_BAD_DISPLAY; return EGL_FALSE; }
    if (configs && config_size > 0) configs[0] = (EGLConfig)&g_fake_config;
    *num_config = 1;
    return EGL_TRUE;
}

EGLBoolean eglChooseConfig(EGLDisplay dpy, const EGLint *attrib_list, EGLConfig *configs, EGLint config_size, EGLint *num_config) {
    (void)attrib_list;
    return eglGetConfigs(dpy, configs, config_size, num_config);
}

EGLBoolean eglGetConfigAttrib(EGLDisplay dpy, EGLConfig config, EGLint attribute, EGLint *value) {
    (void)dpy; (void)config;
    if (!value) { g_last_err = EGL_BAD_ATTRIBUTE; return EGL_FALSE; }
    switch (attribute) {
        case EGL_BUFFER_SIZE:        *value = 32; break;
        case EGL_RED_SIZE:           *value = 8; break;
        case EGL_GREEN_SIZE:         *value = 8; break;
        case EGL_BLUE_SIZE:          *value = 8; break;
        case EGL_ALPHA_SIZE:         *value = 8; break;
        case EGL_DEPTH_SIZE:         *value = 24; break;
        case EGL_STENCIL_SIZE:       *value = 8; break;
        case EGL_CONFIG_ID:          *value = 1; break;
        case EGL_CONFIG_CAVEAT:      *value = EGL_NONE; break;
        case EGL_LEVEL:              *value = 0; break;
        case EGL_MAX_PBUFFER_WIDTH:  *value = 4096; break;
        case EGL_MAX_PBUFFER_HEIGHT: *value = 4096; break;
        case EGL_MAX_PBUFFER_PIXELS: *value = 4096 * 4096; break;
        case EGL_NATIVE_RENDERABLE:  *value = EGL_TRUE; break;
        case EGL_NATIVE_VISUAL_ID:   *value = 0x20; break;
        case EGL_NATIVE_VISUAL_TYPE: *value = 4; break; /* TrueColor */
        case EGL_SAMPLES:            *value = 0; break;
        case EGL_SAMPLE_BUFFERS:     *value = 0; break;
        case EGL_SURFACE_TYPE:       *value = EGL_WINDOW_BIT | EGL_PBUFFER_BIT | EGL_PIXMAP_BIT; break;
        case EGL_TRANSPARENT_TYPE:   *value = EGL_NONE; break;
        case EGL_RENDERABLE_TYPE:
        case EGL_CONFORMANT:         *value = EGL_OPENGL_ES2_BIT | EGL_OPENGL_ES3_BIT; break;
        default:                     *value = 0; break;
    }
    return EGL_TRUE;
}

EGLSurface eglCreateWindowSurface(EGLDisplay dpy, EGLConfig config, EGLNativeWindowType win, const EGLint *attrib_list) {
    (void)dpy; (void)config; (void)attrib_list;
    XsglSurface *s = (XsglSurface *)calloc(1, sizeof(XsglSurface));
    if (!s) return EGL_NO_SURFACE;
    s->id = xsgl_next_id();

    xsgl_lock();
    XsglWlEglWindow *wl = xsgl_wl_find_locked((uintptr_t)win);
    if (wl) {
        s->wl_win = wl;
        s->width = wl->width > 0 ? (uint32_t)wl->width : 0;
        s->height = wl->height > 0 ? (uint32_t)wl->height : 0;
        wl->egl_surface_id = s->id;
        xsgl_cmd_begin(XSGL_OP_CREATE_WL_SURFACE, 20);
        xsgl_cmd_u32(s->id);
        xsgl_cmd_u32((uint32_t)getpid());
        xsgl_cmd_u32(wl->wl_surface_id);
        xsgl_cmd_u32(s->width);
        xsgl_cmd_u32(s->height);
    } else {
        s->x11_win = (uint32_t)win;
        s->width = 0;  /* 0 = use browser X11Window's live dimensions */
        s->height = 0;
        xsgl_cmd_begin(XSGL_OP_CREATE_SURFACE, 16);
        xsgl_cmd_u32(s->id);
        xsgl_cmd_u32(s->x11_win);
        xsgl_cmd_u32(s->width);
        xsgl_cmd_u32(s->height);
    }
    xsgl_unlock();
    return (EGLSurface)s;
}

EGLSurface eglCreatePlatformWindowSurface(EGLDisplay dpy, EGLConfig config, void *native_window, const EGLint *attrib_list) {
    if (!native_window) {
        return eglCreateWindowSurface(dpy, config, 0, attrib_list);
    }
    /* On Wayland, native_window is directly struct wl_egl_window*, not a pointer-to-handle. */
    xsgl_lock();
    XsglWlEglWindow *wl = xsgl_wl_find_locked((uintptr_t)native_window);
    xsgl_unlock();
    if (wl || dpy == (EGLDisplay)&g_fake_wl_display) {
        return eglCreateWindowSurface(dpy, config, (EGLNativeWindowType)(uintptr_t)native_window, attrib_list);
    }
    EGLNativeWindowType win = *(EGLNativeWindowType *)native_window;
    return eglCreateWindowSurface(dpy, config, win, attrib_list);
}

EGLSurface eglCreatePlatformWindowSurfaceEXT(EGLDisplay dpy, EGLConfig config, void *native_window, const EGLint *attrib_list) {
    return eglCreatePlatformWindowSurface(dpy, config, native_window, attrib_list);
}

EGLSurface eglCreatePixmapSurface(EGLDisplay dpy, EGLConfig config, EGLNativePixmapType pixmap, const EGLint *attrib_list) {
    return eglCreateWindowSurface(dpy, config, (EGLNativeWindowType)pixmap, attrib_list);
}

EGLSurface eglCreatePlatformPixmapSurface(EGLDisplay dpy, EGLConfig config, void *native_pixmap, const EGLint *attrib_list) {
    EGLNativePixmapType pm = native_pixmap ? *(EGLNativePixmapType *)native_pixmap : 0;
    return eglCreatePixmapSurface(dpy, config, pm, attrib_list);
}

EGLSurface eglCreatePlatformPixmapSurfaceEXT(EGLDisplay dpy, EGLConfig config, void *native_pixmap, const EGLint *attrib_list) {
    return eglCreatePlatformPixmapSurface(dpy, config, native_pixmap, attrib_list);
}

EGLBoolean eglSurfaceAttrib(EGLDisplay dpy, EGLSurface surface, EGLint attribute, EGLint value) {
    (void)dpy; (void)surface; (void)attribute; (void)value;
    return EGL_TRUE;
}

EGLBoolean eglBindTexImage(EGLDisplay dpy, EGLSurface surface, EGLint buffer) {
    (void)dpy; (void)surface; (void)buffer;
    return EGL_TRUE;
}

EGLBoolean eglReleaseTexImage(EGLDisplay dpy, EGLSurface surface, EGLint buffer) {
    (void)dpy; (void)surface; (void)buffer;
    return EGL_TRUE;
}

EGLBoolean eglCopyBuffers(EGLDisplay dpy, EGLSurface surface, EGLNativePixmapType target) {
    (void)dpy; (void)surface; (void)target;
    return EGL_TRUE;
}

EGLSurface eglCreatePbufferSurface(EGLDisplay dpy, EGLConfig config, const EGLint *attrib_list) {
    (void)dpy; (void)config;
    uint32_t w = 1, h = 1;
    if (attrib_list) {
        for (int i = 0; attrib_list[i] != EGL_NONE; i += 2) {
            if (attrib_list[i] == EGL_WIDTH && attrib_list[i + 1] > 0)  w = (uint32_t)attrib_list[i + 1];
            if (attrib_list[i] == EGL_HEIGHT && attrib_list[i + 1] > 0) h = (uint32_t)attrib_list[i + 1];
        }
    }
    XsglSurface *s = (XsglSurface *)calloc(1, sizeof(XsglSurface));
    if (!s) return EGL_NO_SURFACE;
    s->id = xsgl_next_id();
    s->x11_win = 0;
    s->width = w;
    s->height = h;
    s->is_pbuffer = 1;

    xsgl_lock();
    xsgl_cmd_begin(XSGL_OP_CREATE_SURFACE, 16);
    xsgl_cmd_u32(s->id);
    xsgl_cmd_u32(0);
    xsgl_cmd_u32(w);
    xsgl_cmd_u32(h);
    xsgl_unlock();
    return (EGLSurface)s;
}

EGLBoolean eglDestroySurface(EGLDisplay dpy, EGLSurface surface) {
    (void)dpy;
    XsglSurface *s = (XsglSurface *)surface;
    if (!s) return EGL_FALSE;
    xsgl_lock();
    if (s->wl_win && s->wl_win->egl_surface_id == s->id) {
        s->wl_win->egl_surface_id = 0;
    }
    xsgl_cmd_begin(XSGL_OP_DESTROY_SURFACE, 4);
    xsgl_cmd_u32(s->id);
    if (g_cur_draw == s) g_cur_draw = NULL;
    if (g_cur_read == s) g_cur_read = NULL;
    xsgl_unlock();
    free(s);
    return EGL_TRUE;
}

EGLBoolean eglQuerySurface(EGLDisplay dpy, EGLSurface surface, EGLint attribute, EGLint *value) {
    (void)dpy;
    XsglSurface *s = (XsglSurface *)surface;
    if (!s || !value) { g_last_err = EGL_BAD_SURFACE; return EGL_FALSE; }
    switch (attribute) {
        case EGL_WIDTH:         *value = (EGLint)(s->width ? s->width : 640); break;
        case EGL_HEIGHT:        *value = (EGLint)(s->height ? s->height : 480); break;
        case EGL_CONFIG_ID:     *value = 1; break;
        case EGL_RENDER_BUFFER: *value = EGL_BACK_BUFFER; break;
        default:                *value = 0; break;
    }
    return EGL_TRUE;
}

EGLBoolean eglBindAPI(EGLenum api) {
    g_bound_api = api;
    return EGL_TRUE;
}

EGLenum eglQueryAPI(void) {
    return g_bound_api;
}

EGLContext eglCreateContext(EGLDisplay dpy, EGLConfig config, EGLContext share_context, const EGLint *attrib_list) {
    (void)dpy; (void)config; (void)share_context; (void)attrib_list;
    XsglContext *c = (XsglContext *)calloc(1, sizeof(XsglContext));
    if (!c) return EGL_NO_CONTEXT;
    c->id = xsgl_next_id();
    return (EGLContext)c;
}

EGLBoolean eglDestroyContext(EGLDisplay dpy, EGLContext ctx) {
    (void)dpy;
    XsglContext *c = (XsglContext *)ctx;
    if (!c) return EGL_FALSE;
    xsgl_lock();
    xsgl_cmd_begin(XSGL_OP_DESTROY_CONTEXT, 4);
    xsgl_cmd_u32(c->id);
    if (g_cur_ctx == c) g_cur_ctx = NULL;
    xsgl_unlock();
    free(c);
    return EGL_TRUE;
}

EGLBoolean eglMakeCurrent(EGLDisplay dpy, EGLSurface draw, EGLSurface read, EGLContext ctx) {
    (void)dpy;
    XsglSurface *ds = (XsglSurface *)draw;
    XsglSurface *rs = (XsglSurface *)read;
    XsglContext *c  = (XsglContext *)ctx;
    xsgl_lock();
    g_cur_draw = ds;
    g_cur_read = rs;
    g_cur_ctx  = c;
    xsgl_cmd_begin(XSGL_OP_MAKE_CURRENT, 12);
    xsgl_cmd_u32(ds ? ds->id : 0);
    xsgl_cmd_u32(rs ? rs->id : 0);
    xsgl_cmd_u32(c ? c->id : 0);
    xsgl_flush_locked();
    xsgl_unlock();
    return EGL_TRUE;
}

EGLContext eglGetCurrentContext(void) { return (EGLContext)g_cur_ctx; }
EGLDisplay eglGetCurrentDisplay(void) { return (EGLDisplay)&g_fake_display; }
EGLSurface eglGetCurrentSurface(EGLint readdraw) {
    return readdraw == EGL_READ ? (EGLSurface)g_cur_read : (EGLSurface)g_cur_draw;
}

EGLBoolean eglQueryContext(EGLDisplay dpy, EGLContext ctx, EGLint attribute, EGLint *value) {
    (void)dpy; (void)ctx;
    if (!value) return EGL_FALSE;
    if (attribute == EGL_CONFIG_ID) *value = 1;
    else if (attribute == EGL_RENDER_BUFFER) *value = EGL_BACK_BUFFER;
    else *value = 0;
    return EGL_TRUE;
}

EGLBoolean eglSwapInterval(EGLDisplay dpy, EGLint interval) {
    (void)dpy; (void)interval;
    return EGL_TRUE;
}

EGLBoolean eglSwapBuffers(EGLDisplay dpy, EGLSurface surface) {
    (void)dpy;
    XsglSurface *s = (XsglSurface *)surface;
    if (!s) { g_last_err = EGL_BAD_SURFACE; return EGL_FALSE; }
    xsgl_lock();
    if (s->wl_win) {
        if (s->wl_win->width > 0) s->width = (uint32_t)s->wl_win->width;
        if (s->wl_win->height > 0) s->height = (uint32_t)s->wl_win->height;
        s->wl_win->attached_width = (int32_t)s->width;
        s->wl_win->attached_height = (int32_t)s->height;
    }
    uint32_t req = xsgl_next_id();
    xsgl_cmd_begin(XSGL_OP_SWAP_BUFFERS, 16);
    xsgl_cmd_u32(s->id);
    xsgl_cmd_u32(s->width);
    xsgl_cmd_u32(s->height);
    xsgl_cmd_u32(req);
    /* Wait for GLHub vsync token ACK so the app never bursts dozens of identical-timestamp
     * frames into the kernel Unix socket buffer ahead of browser rAF presentation. */
    uint8_t *rep = NULL;
    uint32_t rlen = 0;
    if (xsgl_sync_reply_locked(req, &rep, &rlen) == 0) {
        free(rep);
    }
    xsgl_unlock();
    return EGL_TRUE;
}

EGLBoolean eglWaitClient(void) { return EGL_TRUE; }
EGLBoolean eglWaitGL(void)     { return EGL_TRUE; }
EGLBoolean eglWaitNative(EGLint engine) { (void)engine; return EGL_TRUE; }
EGLBoolean eglReleaseThread(void) { return EGL_TRUE; }

__eglMustCastToProperFunctionPointerType eglGetProcAddress(const char *procname) {
    if (!procname) return NULL;
    void *sym = dlsym(RTLD_DEFAULT, procname);
    if (!sym) {
        /* Try libGLESv2.so.2 if loaded lazily */
        void *h = dlopen("libGLESv2.so.2", RTLD_LAZY | RTLD_GLOBAL);
        if (h) sym = dlsym(h, procname);
    }
    return (__eglMustCastToProperFunctionPointerType)sym;
}
