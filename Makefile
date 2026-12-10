VERSION ?= 0.3.1
HOME_DIR := $(if $(HOME),$(HOME),$(USERPROFILE))
INSTALL_DIR ?= $(HOME_DIR)/.local/bin

ifeq ($(OS),Windows_NT)
BIN_EXT := .exe
else
BIN_EXT :=
endif
BIN := bin/fp$(BIN_EXT)

.PHONY: build build-web test install uninstall

build: build-web
	go build -ldflags="-s -w -X main.version=$(VERSION)" -o $(BIN) ./cmd/fp

build-web:
	cd web && bun run build

test:
	go test -v ./...

install:
	install -d "$(INSTALL_DIR)"
	install -m 755 $(BIN) "$(INSTALL_DIR)/fp$(BIN_EXT)"

uninstall:
	rm -f "$(INSTALL_DIR)/fp$(BIN_EXT)"
