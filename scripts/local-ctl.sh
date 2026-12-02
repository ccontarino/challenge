#!/usr/bin/env bash
# Control de servicios para make chaos fuera de Docker (CHAOS_CTL=local).
#   scripts/local-ctl.sh stop|start redis|monitor
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
case "$2" in
  redis)
    if [[ "$1" == stop ]]; then redis-cli -p "${REDIS_PORT:-6379}" shutdown save >/dev/null 2>&1 || true
    else redis-server --port "${REDIS_PORT:-6379}" --daemonize yes --dir "$ROOT/.run" >/dev/null; fi ;;
  monitor) "$ROOT/scripts/local.sh" "$1" monitor ;;
  *) echo "servicio desconocido: $2" >&2; exit 1 ;;
esac
