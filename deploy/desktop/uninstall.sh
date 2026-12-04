#!/usr/bin/env bash
# Remove a desktop (non-container) Skilld install created by install.sh.
set -euo pipefail

PREFIX="${HOME}/.local"
SKILLD_HOME="${SKILLD_HOME:-${HOME}/.skilld}"
PURGE_DATA=0

usage() {
  cat <<'EOF'
Usage: deploy/desktop/uninstall.sh [options]

Options:
  --prefix <dir>   Binary prefix (default: ~/.local)
  --home <dir>     Skilld home (default: ~/.skilld)
  --purge-data     Also delete ~/.skilld (config, DB, token, backups)
  -h, --help       Show this help
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --prefix) PREFIX="$2"; shift 2 ;;
    --home) SKILLD_HOME="$2"; shift 2 ;;
    --purge-data) PURGE_DATA=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage >&2; exit 1 ;;
  esac
done

BIN_DIR="${PREFIX}/bin"
SHARE_DIR="${PREFIX}/share/skilld"

echo "==> Stopping desktop services"
if [[ "$(uname -s)" == "Darwin" ]]; then
  launchctl bootout "gui/$(id -u)/dev.skilld.server" 2>/dev/null || true
  launchctl bootout "gui/$(id -u)/dev.skilld.agent" 2>/dev/null || true
  rm -f "${HOME}/Library/LaunchAgents/dev.skilld.server.plist"
  rm -f "${HOME}/Library/LaunchAgents/dev.skilld.agent.plist"
else
  if command -v systemctl >/dev/null 2>&1; then
    systemctl --user disable --now skilld-server.service 2>/dev/null || true
    systemctl --user disable --now skilld-agent.service 2>/dev/null || true
    systemctl --user daemon-reload 2>/dev/null || true
  fi
  rm -f "${HOME}/.config/systemd/user/skilld-server.service"
  rm -f "${HOME}/.config/systemd/user/skilld-agent.service"
fi

echo "==> Removing binaries and shared files"
rm -f "${BIN_DIR}/skilld-server" "${BIN_DIR}/skilld"
rm -rf "${SHARE_DIR}"

if [[ "$PURGE_DATA" -eq 1 ]]; then
  echo "==> Purging ${SKILLD_HOME}"
  rm -rf "${SKILLD_HOME}"
else
  echo "Kept data at ${SKILLD_HOME} (pass --purge-data to delete)"
fi

echo "Desktop uninstall complete."
