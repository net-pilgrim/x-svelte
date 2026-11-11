.PHONY: all build build-client build-zig build-go run-zig run-go test docker

all: build

build: build-client build-zig build-go

build-client:
	cd client && npm install && npm run build

build-zig:
	cd server/zig && zig build -Doptimize=ReleaseFast

build-go:
	cd server/go && go build -o x11-bridge main.go

run-zig: build-client build-zig
	cd server/zig && ./zig-out/bin/x11-bridge-zig

run-go: build-client build-go
	cd server/go && ./x11-bridge -static ../../client/dist

test: build-client build-zig build-go
	cd client && npx tsx ../test/protocol.test.ts
	node test/e2e.test.mjs
	node test/zig.test.mjs

docker:
	docker compose build
