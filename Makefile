.PHONY: all build build-client build-go run-go test docker

all: build

build: build-client build-go

build-client:
	cd client && npm install && npm run build

build-go:
	cd server/go && go build -o x11-bridge main.go

run-go: build-client build-go
	cd server/go && ./x11-bridge -static ../../client/dist

test: build-client build-go
	cd server/go && go test -race ./...
	cd client && npx tsx ../test/protocol.test.ts
	node test/e2e.test.mjs

docker:
	docker compose build
