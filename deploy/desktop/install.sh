#!/usr/bin/env bash
# Light desktop install for Skilld — native binary + Node agent daemon.
# No Docker, no Electron: the UI is the embedded web panel in a browser.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
MODE="all"
PREFIX="${HOME}/.local"
SKILLD_HOME="${SKILLD_HOME:-${HOME}/.skilld}"
SERVER_DATA="${SKILLD_HOME}/server"
SKIP_BUILD=0
START_SERVICES=1

usage() {
  cat <<'EOF'
Usage: deploy/desktop/install.sh [options]

Install Skilld on a Mac or Linux desktop without containers or a heavy GUI app.

Options:
  --mode <all|server|agent>   What to install (default: all)
  --prefix <dir>              Binary prefix (default: ~/.local)
  --home <dir>                Skilld home (default: ~/.skilld)
  --skip-build                Reuse existing bin/skilld-server
  --no-start                  Install files only; do not enable/start services
  -h, --help                  Show this help

Modes:
  server  Control plane binary + user service (browser UI at http://127.0.0.1:3737)
  agent   Device sync CLI + user service (points at a remote or local server)
  all     Both (typical single-machine desktop setup)
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --mode) MODE="$2"; shift 2 ;;
    --prefix) PREFIX="$2"; shift 2 ;;
    --home) SKILLD_HOME="$2"; SERVER_DATA="${SKILLD_HOME}/server"; shift 2 ;;
    --skip-build) SKIP_BUILD=1; shift ;;
    --no-start) START_SERVICES=0; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage >&2; exit 1 ;;
  esac
done

case "$MODE" in
  all|server|agent) ;;
  *) echo "Invalid --mode: $MODE" >&2; exit 1 ;;
esac

need_cmd() {
  command -v "$1" >/dev/null 2>&1 || {
    echo "Missing required command: $1" >&2
    exit 1
  }
}

BIN_DIR="${PREFIX}/bin"
SHARE_DIR="${PREFIX}/share/skilld"
mkdir -p "${BIN_DIR}" "${SHARE_DIR}" "${SKILLD_HOME}"
chmod 0700 "${SKILLD_HOME}"

install_server() {
  need_cmd go
  need_cmd make

  if [[ "$SKIP_BUILD" -eq 0 ]]; then
    echo "==> Building skilld-server"
    make -C "${ROOT_DIR}" build
  fi

  if [[ ! -x "${ROOT_DIR}/bin/skilld-server" ]]; then
    echo "bin/skilld-server not found; run without --skip-build or make build first" >&2
    exit 1
  fi

  echo "==> Installing skilld-server -> ${BIN_DIR}/skilld-server"
  install -m 0755 "${ROOT_DIR}/bin/skilld-server" "${BIN_DIR}/skilld-server"

  mkdir -p "${SERVER_DATA}/logs"
  chmod 0700 "${SKILLD_HOME}" "${SERVER_DATA}" "${SERVER_DATA}/logs"
  if [[ ! -f "${SERVER_DATA}/env" ]]; then
    sed "s|^HOST=.*|HOST=127.0.0.1|" "${ROOT_DIR}/deploy/desktop/env.example" > "${SERVER_DATA}/env"
    chmod 0600 "${SERVER_DATA}/env"
  fi

  local uname_s
  uname_s="$(uname -s)"
  if [[ "$uname_s" == "Darwin" ]]; then
    local plist_src="${ROOT_DIR}/deploy/desktop/skilld-server.plist"
    local plist_dst="${HOME}/Library/LaunchAgents/dev.skilld.server.plist"
    mkdir -p "${HOME}/Library/LaunchAgents"
    sed \
      -e "s|__SKILLD_SERVER_BIN__|${BIN_DIR}/skilld-server|g" \
      -e "s|__SKILLD_SERVER_DATA__|${SERVER_DATA}|g" \
      "${plist_src}" > "${plist_dst}"
    if [[ "$START_SERVICES" -eq 1 ]]; then
      launchctl bootout "gui/$(id -u)/dev.skilld.server" 2>/dev/null || true
      launchctl bootstrap "gui/$(id -u)" "${plist_dst}"
      launchctl enable "gui/$(id -u)/dev.skilld.server" 2>/dev/null || true
      launchctl kickstart -k "gui/$(id -u)/dev.skilld.server" 2>/dev/null || launchctl load -w "${plist_dst}"
    fi
    echo "Installed LaunchAgent: ${plist_dst}"
  else
    need_cmd systemctl
    local unit_dst="${HOME}/.config/systemd/user/skilld-server.service"
    mkdir -p "${HOME}/.config/systemd/user"
    cat > "${unit_dst}" <<EOF
[Unit]
Description=Skilld control plane (desktop, no container)
Documentation=https://github.com/SimpleMaxR/Skilld
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
UMask=0077
EnvironmentFile=-${SERVER_DATA}/env
Environment=DATA_DIR=${SERVER_DATA}
ExecStart=${BIN_DIR}/skilld-server --data-dir ${SERVER_DATA}
Restart=on-failure
RestartSec=5s

[Install]
WantedBy=default.target
EOF
    if [[ "$START_SERVICES" -eq 1 ]]; then
      systemctl --user daemon-reload
      systemctl --user enable --now skilld-server.service
    fi
    echo "Installed user unit: ${unit_dst}"
  fi

  echo "Server data dir: ${SERVER_DATA}"
  echo "Open UI: http://127.0.0.1:3737"
}

install_agent() {
  need_cmd node
  local node_major
  node_major="$(node -p "process.versions.node.split('.')[0]")"
  if [[ "${node_major}" -lt 22 ]]; then
    echo "Node.js >= 22.5 is required (found $(node -v))" >&2
    exit 1
  fi

  echo "==> Installing agent sources -> ${SHARE_DIR}"
  rm -rf "${SHARE_DIR}/agent" "${SHARE_DIR}/shared"
  mkdir -p "${SHARE_DIR}"
  cp -R "${ROOT_DIR}/agent" "${SHARE_DIR}/agent"
  cp -R "${ROOT_DIR}/shared" "${SHARE_DIR}/shared"

  cat > "${BIN_DIR}/skilld" <<EOF
#!/usr/bin/env bash
exec "$(command -v node)" "${SHARE_DIR}/agent/bin/skilld.mjs" "\$@"
EOF
  chmod 0755 "${BIN_DIR}/skilld"

  if [[ "$START_SERVICES" -eq 1 ]]; then
    if [[ -f "${SKILLD_HOME}/config.json" ]]; then
      echo "==> Installing agent user service"
      "${BIN_DIR}/skilld" service install --home "${SKILLD_HOME}" || true
    else
      cat <<EOF
Agent CLI installed as: ${BIN_DIR}/skilld
Next:
  skilld init --server http://127.0.0.1:3737 --token "<token>" --name "\$(hostname -s)"
  skilld service install
EOF
    fi
  else
    echo "Agent CLI installed as: ${BIN_DIR}/skilld"
  fi
}

case "$MODE" in
  server) install_server ;;
  agent) install_agent ;;
  all)
    install_server
    install_agent
    ;;
esac

case ":${PATH}:" in
  *":${BIN_DIR}:"*) ;;
  *)
    echo
    echo "Add ${BIN_DIR} to PATH, e.g.:"
    echo "  export PATH=\"${BIN_DIR}:\$PATH\""
    ;;
esac

echo
echo "Desktop install complete (mode=${MODE}). No containers were used."
