CONTAINER_CLI  ?= $(shell command -v podman >/dev/null 2>&1 && echo podman || echo docker)
IMAGE          ?= x-svelte
CONTAINER_NAME ?= x-svelte-server
PORT           ?= 6080
PACK_DIR       ?= dist/containers
LAYERS         := base egl wine onlyoffice

.PHONY: help all build build-client build-go build-glshim \
        test test-go test-client test-glshim run-go \
        containers docker container-base container-egl container-wine container-onlyoffice \
        pack pack-base pack-egl pack-wine pack-onlyoffice \
        run-base run-egl run-wine run-onlyoffice stop clean

help:
	@echo "X-Svelte Build & Container Targets (CLI: $(CONTAINER_CLI), IMAGE: $(IMAGE))"
	@echo ""
	@echo "  Code:"
	@echo "    make build                Build Svelte client, Go bridge, and C EGL/GLES3 shim"
	@echo "    make build-client         Build Svelte 5 UI and Web Components"
	@echo "    make build-go             Build Go x11-bridge binary"
	@echo "    make build-glshim         Build libEGL.so.1 and libGLESv2.so.2"
	@echo "    make test                 Run Go, TypeScript protocol, and C shim checks"
	@echo ""
	@echo "  Layered Containers (pick where to start: base -> egl -> wine -> onlyoffice):"
	@echo "    make container-base       Layer 1: Lightweight Debian + X11 + Audio + IPP + X-Svelte ($(IMAGE):base)"
	@echo "    make container-egl        Layer 2: base + EGL/GLES3 -> Browser WebGL2 shim ($(IMAGE):egl)"
	@echo "    make container-wine       Layer 3: egl  + Wine 11 ($(IMAGE):wine)"
	@echo "    make container-onlyoffice Layer 4: wine + ONLYOFFICE Desktop Editors ($(IMAGE):onlyoffice, :latest)"
	@echo "    make containers           Build all 4 container layers"
	@echo "    make pack                 Build & export .tar.gz archives + SHA256SUMS to $(PACK_DIR)/"
	@echo "    make pack-<layer>         Build & export a single layer (base | egl | wine | onlyoffice)"
	@echo ""
	@echo "  Run:"
	@echo "    make run-base             Run $(IMAGE):base on http://127.0.0.1:$(PORT)"
	@echo "    make run-egl              Run $(IMAGE):egl on http://127.0.0.1:$(PORT)"
	@echo "    make run-wine             Run $(IMAGE):wine on http://127.0.0.1:$(PORT)"
	@echo "    make run-onlyoffice       Run $(IMAGE):onlyoffice on http://127.0.0.1:$(PORT)"
	@echo "    make stop                 Stop and remove $(CONTAINER_NAME)"

all: build containers

# ==============================================================================
# Native Code Builds
# ==============================================================================
build: build-client build-go build-glshim

build-client:
	cd client && npm ci && npm run build

build-go:
	cd server/go && CGO_ENABLED=0 go build -ldflags="-s -w" -o x11-bridge .

build-glshim:
	$(MAKE) -C server/glshim

run-go: build-client build-go
	cd server/go && ./x11-bridge -static ../../client/dist

# ==============================================================================
# Tests
# ==============================================================================
test: test-glshim test-go test-client

test-glshim:
	$(MAKE) -C server/glshim clean all

test-go:
	cd server/go && go test -race ./...

test-client:
	cd client && npm run check && npx tsx ../test/protocol.test.ts

# ==============================================================================
# Layered Container Builds (1. base -> 2. egl -> 3. wine -> 4. onlyoffice)
# ==============================================================================
containers: container-base container-egl container-wine container-onlyoffice

docker: containers

container-base:
	$(CONTAINER_CLI) build --target base -t $(IMAGE):base -f Dockerfile .

container-egl:
	$(CONTAINER_CLI) build --target egl -t $(IMAGE):egl -f Dockerfile .

container-wine:
	$(CONTAINER_CLI) build --target wine -t $(IMAGE):wine -f Dockerfile .

container-onlyoffice:
	$(CONTAINER_CLI) build --target onlyoffice -t $(IMAGE):onlyoffice -t $(IMAGE):latest -f Dockerfile .

# ==============================================================================
# Pack Containers to Portable Archives
# ==============================================================================
pack: pack-base pack-egl pack-wine pack-onlyoffice
	cd $(PACK_DIR) && sha256sum $(IMAGE)-base.tar.gz $(IMAGE)-egl.tar.gz $(IMAGE)-wine.tar.gz $(IMAGE)-onlyoffice.tar.gz > SHA256SUMS.txt
	ls -lh $(PACK_DIR)

pack-base: container-base
	@mkdir -p $(PACK_DIR)
	$(CONTAINER_CLI) save $(IMAGE):base | gzip -f > $(PACK_DIR)/$(IMAGE)-base.tar.gz

pack-egl: container-egl
	@mkdir -p $(PACK_DIR)
	$(CONTAINER_CLI) save $(IMAGE):egl | gzip -f > $(PACK_DIR)/$(IMAGE)-egl.tar.gz

pack-wine: container-wine
	@mkdir -p $(PACK_DIR)
	$(CONTAINER_CLI) save $(IMAGE):wine | gzip -f > $(PACK_DIR)/$(IMAGE)-wine.tar.gz

pack-onlyoffice: container-onlyoffice
	@mkdir -p $(PACK_DIR)
	$(CONTAINER_CLI) save $(IMAGE):onlyoffice | gzip -f > $(PACK_DIR)/$(IMAGE)-onlyoffice.tar.gz

# ==============================================================================
# Run Helpers
# ==============================================================================
run-base: container-base
	@$(CONTAINER_CLI) rm -f $(CONTAINER_NAME) 2>/dev/null || true
	$(CONTAINER_CLI) run -d --name $(CONTAINER_NAME) --shm-size=512m \
		-p 127.0.0.1:$(PORT):6080 -p 127.0.0.1:6010:6010 -p 127.0.0.1:6631:6631 \
		$(IMAGE):base

run-egl: container-egl
	@$(CONTAINER_CLI) rm -f $(CONTAINER_NAME) 2>/dev/null || true
	$(CONTAINER_CLI) run -d --name $(CONTAINER_NAME) --shm-size=512m \
		-p 127.0.0.1:$(PORT):6080 -p 127.0.0.1:6010:6010 -p 127.0.0.1:6631:6631 \
		$(IMAGE):egl

run-wine: container-wine
	@$(CONTAINER_CLI) rm -f $(CONTAINER_NAME) 2>/dev/null || true
	$(CONTAINER_CLI) run -d --name $(CONTAINER_NAME) --shm-size=512m \
		-p 127.0.0.1:$(PORT):6080 -p 127.0.0.1:6010:6010 -p 127.0.0.1:6631:6631 \
		$(IMAGE):wine

run-onlyoffice: container-onlyoffice
	@$(CONTAINER_CLI) rm -f $(CONTAINER_NAME) 2>/dev/null || true
	$(CONTAINER_CLI) run -d --name $(CONTAINER_NAME) --shm-size=512m \
		-p 127.0.0.1:$(PORT):6080 -p 127.0.0.1:6010:6010 -p 127.0.0.1:6631:6631 \
		$(IMAGE):onlyoffice

stop:
	$(CONTAINER_CLI) rm -f $(CONTAINER_NAME) 2>/dev/null || true

clean:
	$(MAKE) -C server/glshim clean
	rm -rf server/go/x11-bridge $(PACK_DIR)
