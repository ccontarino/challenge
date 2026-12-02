#!/usr/bin/env bash
# Corre los procesos del backend sin Docker (para desarrollo, o para
# make chaos en una máquina donde Postgres y Redis corren nativos).
#   scripts/local.sh start api|worker|monitor|fleet
#   scripts/local.sh stop  api|worker|monitor|fleet
#   scripts/local.sh up | down
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
RUN="$ROOT/.run"; mkdir -p "$RUN"
cmd="${1:-}"; svc="${2:-}"

start() {
  local s="$1"
  if [[ -f "$RUN/$s.pid" ]] && kill -0 "$(cat "$RUN/$s.pid")" 2>/dev/null; then echo "$s ya corre"; return; fi
  (cd "$ROOT/backend" && nohup npx tsx "src/$(entry "$s")" >"$RUN/$s.log" 2>&1 & echo $! >"$RUN/$s.pid")
  echo "$s iniciado (log: .run/$s.log)"
}
stop() {
  local s="$1"
  if [[ -f "$RUN/$s.pid" ]]; then
    local pid; pid="$(cat "$RUN/$s.pid")"
    pkill -TERM -P "$pid" 2>/dev/null || true; kill -TERM "$pid" 2>/dev/null || true
    rm -f "$RUN/$s.pid"; echo "$s detenido"
  fi
}
entry() {
  case "$1" in
    api) echo api/main.ts ;; worker) echo workers/worker-main.ts ;;
    monitor) echo workers/monitor-main.ts ;; fleet) echo sim/fleet.ts ;;
    *) echo "servicio desconocido: $1" >&2; exit 1 ;;
  esac
}
case "$cmd" in
  start) start "$svc" ;;
  stop) stop "$svc" ;;
  up) for s in api worker monitor fleet; do start "$s"; done ;;
  down) for s in fleet monitor worker api; do stop "$s"; done ;;
  *) echo "uso: $0 start|stop <servicio> | up | down"; exit 1 ;;
esac
