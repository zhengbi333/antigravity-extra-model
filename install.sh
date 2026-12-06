#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TARGET="${HOME}/.gemini/config/plugins/extra-model"

if [[ ! -f "${ROOT}/dist/server.mjs" || ! -f "${ROOT}/dist/app.html" ]]; then
  echo "[extra-model] dist/ not found; installing dependencies and building..."
  (cd "${ROOT}" && npm install && npm run build)
fi

mkdir -p "${TARGET}"

for file in plugin.json mcp_config.json README.md README.zh-CN.md LICENSE; do
  if [[ -f "${ROOT}/${file}" ]]; then
    cp -f "${ROOT}/${file}" "${TARGET}/${file}"
  fi
done

for dir in dist assets skills rules agents; do
  if [[ -d "${ROOT}/${dir}" ]]; then
    rm -rf "${TARGET:?}/${dir}"
    cp -R "${ROOT}/${dir}" "${TARGET}/${dir}"
  fi
done

echo "[extra-model] Installed successfully to: ${TARGET}"
echo "[extra-model] Open 'Extra Model' from the Antigravity left sidebar or side-pane '+' menu."
