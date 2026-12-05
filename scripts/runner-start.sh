#!/usr/bin/env bash
# Starts the self-hosted gate runner again after scripts/runner-stop.sh (docs/ci-self-hosted.md): the service runs in
# the background and starts with the machine again. A job that waited meanwhile is picked up.
#
#   scripts/runner-start.sh [--dry-run]
set -euo pipefail
unit="w3proj-gate-runner.service"
DRY=0
while (( $# )); do
  case "$1" in
    --dry-run) DRY=1 ;;
    -h|--help) sed -n '2,5p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "runner-start: unknown option $1" >&2; exit 2 ;;
  esac
  shift
done
[[ -f "/etc/systemd/system/$unit" ]] || { echo "runner-start: $unit is not installed (scripts/setup-runner-user.sh)" >&2; exit 1; }
run() { if (( DRY )); then printf 'would run:'; printf ' %q' "$@"; printf '\n'; else "$@"; fi; }
if systemctl is-active --quiet "$unit" && systemctl is-enabled --quiet "$unit" 2>/dev/null; then echo "the runner is running already"; exit 0; fi
run sudo systemctl enable --now "$unit"
(( DRY )) || systemctl --no-pager --lines=3 status "$unit" || true
