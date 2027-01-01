#define _GNU_SOURCE
#include "protocol.h"

#include <dlfcn.h>
#include <stdlib.h>

typedef uint32_t (*wl_proxy_get_id_fn)(void *proxy);

static uint32_t resolve_wl_surface_id(void *surface) {
    if (!surface) return 0;
    static wl_proxy_get_id_fn get_id = NULL;
    static int looked_up = 0;
    if (!looked_up) {
        looked_up = 1;
        get_id = (wl_proxy_get_id_fn)dlsym(RTLD_DEFAULT, "wl_proxy_get_id");
    }
    if (get_id) {
        return get_id(surface);
    }
    /* Fallback when libwayland-client is not loaded (e.g. standalone unit tests) */
    return (uint32_t)(uintptr_t)surface;
}

XsglWlEglWindow *wl_egl_window_create(void *surface, int width, int height) {
    XsglWlEglWindow *w = (XsglWlEglWindow *)calloc(1, sizeof(XsglWlEglWindow));
    if (!w) return NULL;
    w->magic = XSGL_WL_EGL_MAGIC;
    w->wl_surface = surface;
    w->wl_surface_id = resolve_wl_surface_id(surface);
    w->width = width > 0 ? width : 1;
    w->height = height > 0 ? height : 1;
    w->attached_width = w->width;
    w->attached_height = w->height;
    xsgl_wl_register(w);
    return w;
}

void wl_egl_window_destroy(XsglWlEglWindow *egl_window) {
    if (!egl_window) return;
    xsgl_wl_unregister(egl_window);
    egl_window->magic = 0;
    free(egl_window);
}

void wl_egl_window_resize(XsglWlEglWindow *egl_window, int width, int height, int dx, int dy) {
    (void)dx;
    (void)dy;
    if (!egl_window) return;
    xsgl_wl_resize(egl_window, width, height);
}

void wl_egl_window_get_attached_size(XsglWlEglWindow *egl_window, int *width, int *height) {
    if (!egl_window) return;
    if (width) *width = egl_window->attached_width;
    if (height) *height = egl_window->attached_height;
}
