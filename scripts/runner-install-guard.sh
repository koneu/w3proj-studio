#!/usr/bin/env bash
# Installs the job guard (scripts/runner-job-guard.sh, docs/ci-self-hosted.md "Job guard") into the runner folder of
# the self-hosted gate runner, or removes it. Needs root (sudo); --dry-run prints every step instead.
#
#   sudo scripts/runner-install-guard.sh [--dir DIR] [--user NAME] [--repo OWNER/NAME] [--no-restart] [--dry-run]
#   sudo scripts/runner-install-guard.sh --remove [--dir DIR] [--no-restart] [--dry-run]
#     --dir, --user  the runner folder and its user (default: WorkingDirectory= and User= of the service)
#     --repo         the repository (default: the runner's own record in DIR/.runner, else the origin remote)
#     --no-restart   don't restart the service (the runner reads .env when it starts)
#     --remove       take the .env line out and delete the guard (DIR/job-guard) and its state (DIR/job-guard-state)
#     --dry-run      print what would be done
# What it puts there:
#   DIR/job-guard/            root-owned, not writable by the runner's user: runner-job-guard.sh and runner-job-guard.conf
#   DIR/job-guard-state/      owned by the runner's user: trusted-ci.sha256 and decisions.log
#   DIR/.env                  ACTIONS_RUNNER_HOOK_JOB_STARTED=DIR/job-guard/runner-job-guard.sh
set -euo pipefail
unit="w3proj-gate-runner.service"
unit_file="/etc/systemd/system/$unit"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
DIR=""; USER_NAME=""; REPO=""; RESTART=1; REMOVE=0; DRY=0
while (( $# )); do
  case "$1" in
    --dir) DIR="${2:?--dir needs a folder}"; shift ;;
    --user) USER_NAME="${2:?--user needs a name}"; shift ;;
    --repo) REPO="${2:?--repo needs OWNER/NAME}"; shift ;;
    --no-restart) RESTART=0 ;;
    --remove) REMOVE=1 ;;
    --dry-run) DRY=1 ;;
    -h|--help) sed -n '2,16p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "runner-install-guard: unknown option $1" >&2; exit 2 ;;
  esac
  shift
done
die() { echo "runner-install-guard: $*" >&2; exit 1; }
run() { if (( DRY )); then printf 'would run:'; printf ' %q' "$@"; printf '\n'; else "$@"; fi; }
put() { if (( DRY )); then echo "would write $1:"; sed 's/^/    | /'; else cat > "$1"; fi; }

(( DRY )) || [[ $EUID -eq 0 ]] || die "run it with sudo (or look first with --dry-run)"
if [[ -z "$DIR" || ( -z "$USER_NAME" && $REMOVE -eq 0 ) ]]; then
  [[ -f "$unit_file" ]] || die "$unit is not installed: name --dir and --user"
  [[ -n "$DIR" ]] || DIR="$(sed -n 's/^WorkingDirectory=//p' "$unit_file" | head -n1)"
  [[ -n "$USER_NAME" ]] || USER_NAME="$(sed -n 's/^User=//p' "$unit_file" | head -n1)"
fi
[[ -n "$DIR" && "$DIR" == /* && "$DIR" != / ]] || die "the runner folder must be an absolute path (got '$DIR')"
guard="$DIR/job-guard"; state="$DIR/job-guard-state"; hook="$guard/runner-job-guard.sh"
env_file="$DIR/.env"
key="ACTIONS_RUNNER_HOOK_JOB_STARTED"

# Rewrites .env without the hook line (and with `$1` appended, if given), keeping its owner and mode.
set_env_line() {
  if (( DRY )); then
    if [[ -n "$1" ]]; then echo "would set in $env_file: $1"; else echo "would take $key out of $env_file"; fi
    return
  fi
  [[ -f "$env_file" ]] || { [[ -z "$1" ]] && return; die "no $env_file: is $DIR a runner folder made by scripts/setup-runner.sh?"; }
  { grep -v "^$key=" "$env_file" || true; [[ -z "$1" ]] || printf '%s\n' "$1"; } > "$env_file.guard-new"
  chown --reference="$env_file" -- "$env_file.guard-new"; chmod --reference="$env_file" -- "$env_file.guard-new"
  mv -f -- "$env_file.guard-new" "$env_file"
}

restart() {
  (( RESTART )) || return 0
  if [[ -f "$unit_file" ]] || (( DRY )); then
    if [[ -n "$USER_NAME" ]] && pgrep -u "$USER_NAME" -f 'Runner\.Worker' >/dev/null 2>&1; then
      echo "a job is running on the runner: not restarting it now. Later: sudo systemctl restart $unit"
    else
      run systemctl restart "$unit"
    fi
  fi
}

if (( REMOVE )); then
  set_env_line ""
  run rm -rf -- "$guard" "$state"
  restart
  echo "job guard removed"
  exit 0
fi

[[ "$USER_NAME" =~ ^[a-z_][a-z0-9_-]{0,30}$ ]] || die "--user NAME needed (or an installed $unit)"
(( DRY )) || id -u "$USER_NAME" >/dev/null 2>&1 || die "no user $USER_NAME"
(( DRY )) || [[ -d "$DIR" ]] || die "no runner folder $DIR"
if [[ -z "$REPO" ]]; then
  REPO="$(sed -n 's/.*"gitHubUrl": *"https:\/\/github\.com\/\([^"]*\)".*/\1/p' "$DIR/.runner" 2>/dev/null | head -n1 || true)"
fi
if [[ -z "$REPO" ]]; then
  url="$(git -C "$here/.." remote get-url origin 2>/dev/null || true)"
  REPO="$(printf '%s' "$url" | sed -E 's#^(https?://[^/]+/|git@[^:]+:|ssh://[^/]+/)##; s#\.git$##')"
fi
[[ "$REPO" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || die "can't tell the repository: name --repo OWNER/NAME"

echo "job guard for $REPO (owner ${REPO%%/*}) in $guard, state in $state, user $USER_NAME"
# The guard's own folder: root's, so a job (running as USER_NAME) can't change the hook or its config.
run install -d -o root -g root -m 755 -- "$guard"
run install -o root -g root -m 755 -- "$here/runner-job-guard.sh" "$hook"
put "$guard/runner-job-guard.conf.new" <<EOF
REPO=$REPO
OWNER=${REPO%%/*}
STATE_DIR=$state
EOF
run chown root:root -- "$guard/runner-job-guard.conf.new"
run chmod 644 -- "$guard/runner-job-guard.conf.new"
run mv -f -- "$guard/runner-job-guard.conf.new" "$guard/runner-job-guard.conf"
# The state folder: the runner's user writes the trusted hash and the log there.
run install -d -o "$USER_NAME" -g "$USER_NAME" -m 755 -- "$state"
set_env_line "$key=$hook"
restart
echo "job guard installed. Decisions: $state/decisions.log"
