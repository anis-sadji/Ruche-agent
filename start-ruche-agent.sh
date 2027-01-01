#!/usr/bin/env bash
# Starts Ruche Agent on Linux and macOS. The first run installs what is missing (light
# install). Close with Ctrl+C.
set -e
cd "$(dirname "$0")"

if ! command -v node >/dev/null || [ "$(node -p 'Number(process.versions.node.split(".")[0])')" -lt 22 ]; then
  echo "Node.js 22 or later is required: https://nodejs.org"
  exit 1
fi

for part in backend-node frontend-svelte; do
  if [ ! -f "$part/.env" ] && [ -f "$part/.env.example" ]; then cp "$part/.env.example" "$part/.env"; fi
done
[ -d backend-node/node_modules ] || (cd backend-node && npm run install:light)
[ -d frontend-svelte/node_modules ] || (cd frontend-svelte && npm install)

(
  for _ in $(seq 1 300); do
    if curl -s -o /dev/null --max-time 2 http://127.0.0.1:3010/health; then
      if command -v open >/dev/null && [ "$(uname)" = Darwin ]; then open http://localhost:3010
      elif command -v xdg-open >/dev/null; then xdg-open http://localhost:3010 >/dev/null 2>&1
      fi
      break
    fi
    sleep 1
  done
) &

cd backend-node
exec npm run app
