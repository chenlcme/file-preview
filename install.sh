#!/bin/sh
set -eu

REPO="chenlcme/file-preview"
INSTALL_DIR="${INSTALL_DIR:-$HOME/.local/bin}"

detect_os() {
  case "$(uname -s)" in
    Darwin) echo "darwin" ;;
    Linux) echo "linux" ;;
    *)
      echo "Unsupported OS: $(uname -s). Download binaries directly from https://github.com/${REPO}/releases" >&2
      exit 1
      ;;
  esac
}

detect_arch() {
  case "$(uname -m)" in
    x86_64|amd64) echo "amd64" ;;
    arm64|aarch64) echo "arm64" ;;
    *)
      echo "Unsupported architecture: $(uname -m). Download binaries directly from https://github.com/${REPO}/releases" >&2
      exit 1
      ;;
  esac
}

verify_checksum() {
  checksums_file="$1"
  archive_name="$2"
  archive_dir="$3"
  expected_line=$(grep " ${archive_name}\$" "$checksums_file" || true)
  if [ -z "$expected_line" ]; then
    echo "Warning: checksum entry for ${archive_name} not found; skipping verification." >&2
    return 0
  fi

  if command -v sha256sum >/dev/null 2>&1; then
    (cd "$archive_dir" && printf '%s\n' "$expected_line" | sha256sum -c - >/dev/null)
  elif command -v shasum >/dev/null 2>&1; then
    (cd "$archive_dir" && printf '%s\n' "$expected_line" | shasum -a 256 -c - >/dev/null)
  else
    echo "Warning: sha256sum/shasum not found; skipping checksum verification." >&2
  fi
}

OS=$(detect_os)
ARCH=$(detect_arch)

if [ -z "${VERSION:-}" ]; then
  LATEST_URL=$(curl -fsSLI -o /dev/null -w '%{url_effective}' "https://github.com/${REPO}/releases/latest")
  TAG="${LATEST_URL##*/}"
else
  case "$VERSION" in
    v*) TAG="$VERSION" ;;
    *) TAG="v${VERSION}" ;;
  esac
fi

if [ -z "$TAG" ] || [ "$TAG" = "latest" ] || [ "$TAG" = "releases" ]; then
  echo "Failed to resolve release tag for ${REPO}." >&2
  exit 1
fi

VER="${TAG#v}"
ARCHIVE="fp_${VER}_${OS}_${ARCH}.tar.gz"
BASE_URL="https://github.com/${REPO}/releases/download/${TAG}"

TMPDIR=$(mktemp -d)
trap 'rm -rf "$TMPDIR"' EXIT INT TERM

echo "Downloading fp ${TAG} (${OS}/${ARCH})..."
curl -fsSL "${BASE_URL}/${ARCHIVE}" -o "${TMPDIR}/${ARCHIVE}"
curl -fsSL "${BASE_URL}/checksums.txt" -o "${TMPDIR}/checksums.txt"

verify_checksum "${TMPDIR}/checksums.txt" "$ARCHIVE" "$TMPDIR"

tar -xzf "${TMPDIR}/${ARCHIVE}" -C "$TMPDIR"
mkdir -p "$INSTALL_DIR"
install -m 755 "${TMPDIR}/fp" "${INSTALL_DIR}/fp"

echo "Installed fp to ${INSTALL_DIR}/fp ($("${INSTALL_DIR}/fp" --version))"
case ":${PATH}:" in
  *":${INSTALL_DIR}:"*) ;;
  *)
    echo ""
    echo "Add ${INSTALL_DIR} to your PATH to run 'fp' anywhere:"
    echo "  export PATH=\"${INSTALL_DIR}:\$PATH\""
    ;;
esac
