#!/usr/bin/env bash
# Stops the self-hosted gate runner (docs/ci-self-hosted.md) so the machine is yours: the service is stopped and stays
# off, also after a restart, until scripts/runner-start.sh. Asks first when a job is running on it right now: stopping
# then cancels that job (GitHub shows the run as failed or cancelled).
#
#   scripts/runner-stop.sh [--wait | --force] [--dry-run]
#     --wait     wait until the running job has finished, then stop
#     --force    stop at once, also during a job, without asking
#     --dry-run  print what would be done
#
# While the runner is off, a push to dev or master leaves the job waiting (up to 24 hours); runner-start.sh picks it up.
set -euo pipefail
unit="w3proj-gate-runner.service"
unit_file="/etc/systemd/system/$unit"
WAIT=0; FORCE=0; DRY=0
while (( $# )); do
  case "$1" in
    --wait) WAIT=1 ;;
    --force) FORCE=1 ;;
    --dry-run) DRY=1 ;;
    -h|--help) sed -n '2,12p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "runner-stop: unknown option $1" >&2; exit 2 ;;
  esac
  shift
done
[[ -f "$unit_file" ]] || { echo "runner-stop: $unit is not installed (scripts/setup-runner-user.sh)" >&2; exit 1; }
user="$(sed -n 's/^User=//p' "$unit_file" | head -n1)"
# A job in progress is a Runner.Worker process of the runner's user; the listener alone means it is idle.
busy() { [[ -n "$user" ]] && pgrep -u "$user" -f 'Runner\.Worker' >/dev/null 2>&1; }
run() { if (( DRY )); then printf 'would run:'; printf ' %q' "$@"; printf '\n'; else "$@"; fi; }

if ! systemctl is-active --quiet "$unit"; then
  echo "the runner is not running"
  systemctl is-enabled --quiet "$unit" 2>/dev/null && run sudo systemctl disable "$unit"
  exit 0
fi
if busy; then
  if (( WAIT )); then
    echo "a job is running on the runner: waiting for it to finish (Ctrl+C gives up, the runner stays on)"
    while busy; do sleep 10; done
  elif (( ! FORCE )); then
    read -r -p "A job is running on the runner right now. Stop anyway and cancel it? [y/N] " answer
    case "$answer" in y|Y|yes|Yes|j|J|ja|Ja) ;; *) echo "left running (--wait stops it once the job is done)"; exit 1 ;; esac
  fi
else
  echo "the runner is idle"
fi
run sudo systemctl disable --now "$unit"
(( DRY )) || echo "stopped; it stays off until scripts/runner-start.sh"
