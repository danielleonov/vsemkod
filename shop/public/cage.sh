#!/bin/bash
set -euo pipefail

VERSION="cage-v0.4.0"
BASE_URL="https://github.com/danielleonov/vsemkod/releases/download/${VERSION}"
INSTALL_DIR="$HOME/Library/Application Support/vsemkod-cage"
BIN_PATH="${INSTALL_DIR}/vsemkod-cage"

ARCH="$(uname -m)"
if [ "$ARCH" = "arm64" ]; then
  ASSET="vsemkod-cage-macos-arm64"
else
  ASSET="vsemkod-cage-macos-amd64"
fi

echo "==> Установка vsemkod-cage (${VERSION}, ${ARCH})..."
mkdir -p "$INSTALL_DIR"
curl -fL --progress-bar "${BASE_URL}/${ASSET}" -o "${BIN_PATH}.tmp"
chmod +x "${BIN_PATH}.tmp"
mv -f "${BIN_PATH}.tmp" "${BIN_PATH}"
xattr -dr com.apple.quarantine "${BIN_PATH}" 2>/dev/null || true

echo "==> Создаём ярлыки Claude, Antigravity, ChatGPT и Браузер на Рабочем столе..."
"${BIN_PATH}" --install-shortcuts

echo "==> Готово! Открываем панель vsemkod-cage..."
nohup "${BIN_PATH}" >/dev/null 2>&1 &
sleep 1
echo "Если браузер не открылся сам — запустите ярлык «vsemkod-cage Панель» на Рабочем столе."
