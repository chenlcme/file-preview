VERSION ?= 0.1.0

.PHONY: build build-web test install

build: build-web
	go build -ldflags="-s -w -X main.version=$(VERSION)" -o bin/fp ./cmd/fp

build-web:
	cd web && bun run build

test:
	go test -v ./...

install:
	install -d "$(shell go env GOPATH)/bin"
	install -m 755 bin/fp "$(shell go env GOPATH)/bin/fp"
