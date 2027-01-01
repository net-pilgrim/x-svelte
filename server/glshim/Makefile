CC ?= gcc
CFLAGS ?= -O2 -Wall -Wextra -fPIC

all: libEGL.so.1 libGLESv2.so.2 libwayland-egl.so.1 libEGL.so libGLESv2.so libwayland-egl.so

libEGL.so.1: egl_shim.c protocol.h
	$(CC) $(CFLAGS) -shared -Wl,-soname,libEGL.so.1 -Wl,-rpath,'$$ORIGIN' -o $@ egl_shim.c -ldl -lpthread

libGLESv2.so.2: gles_shim.c protocol.h libEGL.so
	$(CC) $(CFLAGS) -shared -Wl,-soname,libGLESv2.so.2 -Wl,-rpath,'$$ORIGIN' -L. -o $@ gles_shim.c -lEGL -lpthread

libwayland-egl.so.1: wayland_egl_shim.c protocol.h libEGL.so
	$(CC) $(CFLAGS) -shared -Wl,-soname,libwayland-egl.so.1 -Wl,-rpath,'$$ORIGIN' -L. -o $@ wayland_egl_shim.c -lEGL -ldl -lpthread

libEGL.so: libEGL.so.1
	ln -sf libEGL.so.1 $@

libGLESv2.so: libGLESv2.so.2
	ln -sf libGLESv2.so.2 $@

libwayland-egl.so: libwayland-egl.so.1
	ln -sf libwayland-egl.so.1 $@

clean:
	rm -f libEGL.so.1 libEGL.so libGLESv2.so.2 libGLESv2.so libwayland-egl.so.1 libwayland-egl.so

.PHONY: all clean
