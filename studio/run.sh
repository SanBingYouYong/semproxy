#!/usr/bin/env bash
# Start the studio's dev server on 127.0.0.1.
#
#   ./run.sh            port 8100 (or $PORT)
#   ./run.sh 8200       another port
#
# The port is strict: if it is taken the server exits rather than moving to the
# next free one, which an SSH tunnel to a fixed port would not follow.
set -euo pipefail

studio_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
port="${1:-${PORT:-8100}}"

if [[ ! "${port}" =~ ^[0-9]+$ ]] || (( port < 1 || port > 65535 )); then
  echo "Usage: $0 [port]   (got \"${port}\")" >&2
  exit 2
fi

if [[ ! -d "${studio_dir}/node_modules" ]]; then
  echo "Dependencies are missing. Run: cd \"${studio_dir}\" && npm install" >&2
  exit 1
fi
if [[ ! -x "${studio_dir}/.venv/bin/python" ]]; then
  echo "The Python env is missing (bbox.blend needs it). Run: cd \"${studio_dir}\" && uv sync" >&2
  exit 1
fi

cd "${studio_dir}"
exec npm run dev -- --host 127.0.0.1 --port "${port}" --strictPort
