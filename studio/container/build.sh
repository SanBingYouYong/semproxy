#!/usr/bin/env bash
# Build the agent image (container/Containerfile) as localhost/proxy-studio-agent.
#
#   container/build.sh            build, tagged :latest and :<YYYYMMDD>
#
# Each agent CLI is pinned on its own, apart from the host's copy: the UI lists
# what the image's versions can run (server/agentDiscovery.ts), reading
# them from the labels at the end of the Containerfile.
set -euo pipefail

here="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
image="${PROXY_AGENT_IMAGE:-localhost/proxy-studio-agent}"

pinned() { sed -nE "s/^ARG $1=(.*)$/\1/p" "$here/Containerfile"; }
echo "CLI versions: claude $(pinned CLAUDE_VERSION), codex $(pinned CODEX_VERSION), opencode $(pinned OPENCODE_VERSION), dsh $(pinned DSH_VERSION)"

stamp="$(date +%Y%m%d)"
podman build --layers -t "$image:latest" -t "$image:$stamp" -f "$here/Containerfile" "$here"
podman image inspect --format '{{.Id}}' "$image:latest"
