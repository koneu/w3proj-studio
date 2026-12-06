#!/usr/bin/env bash
# Sets up the self-hosted gate runner as a DEDICATED Unix user, as a systemd system service (starts at boot, no login,
# no linger). Needs root once. What it changes and why: docs/ci-self-hosted.md ("Dedicated user").
#
#   sudo --preserve-env=RUNNER_TOKEN scripts/setup-runner-user.sh --user w3runner --dir DIR --owner LOGIN \
#        --game GAMEFOLDER --corpus MAPFOLDER [--close-home] [--dry-run]
#   sudo --preserve-env=RUNNER_TOKEN scripts/setup-runner-user.sh --user w3runner --dir DIR --owner LOGIN --uninstall \
#        [--remove-user] [--dry-run]
#   sudo scripts/setup-runner-user.sh --guard-only [--uninstall] [--dir DIR] [--user NAME] [--repo OWNER/NAME] \
#        [--no-restart] [--dry-run]
#   [sudo] scripts/setup-runner-user.sh --corpus-copy [--corpus MAPFOLDER] [--copy-to FOLDER] [--dir DIR] [--user NAME] \
#        [--no-restart] [--dry-run]
#
#   --user NAME    the system user that runs the runner (made when missing; home /var/lib/NAME, shell nologin).
#   --dir DIR      the runner folder (outside the repository), owned by that user.
#   --owner LOGIN  you: the login user whose folders are opened for NAME, and who keeps read/write access to DIR.
#   --game, --corpus  folders NAME may read (ACL, also for files made there later). Their parent folders get the
#                  traverse (x) bit for NAME, nothing more. Both are optional, but the corpus tier needs both.
#   --repo OWNER/NAME  the GitHub repository (default: from the origin remote).
#   --close-home   chmod o-rwx on LOGIN's home folder (it is 755 on most systems: any local user can read it). Records
#                  the old mode; --uninstall restores it. Off by default.
#   --uninstall    stop and remove the service, unregister the runner (RUNNER_TOKEN from the remove-token call), delete DIR
#                  (only one made by setup-runner.sh), take the ACL entries off again.
#   --remove-user  with --uninstall: also delete the user and its home (Node, Rust, caches).
#   --guard-only   only install (or with --uninstall: remove) the job guard on a runner that exists; --dir and --user
#                  default to the service's WorkingDirectory= and User=, --owner isn't needed. The guard is the
#                  job-started hook below (guard_hook), docs/ci-self-hosted.md "Job guard". A full setup installs it too.
#   --corpus-copy  give the runner its own copy of the map corpus (default /srv/w3proj-gate-corpus, from --corpus or the
#                  main checkout's smoketest_maps), so what you open there doesn't change it during a run. The first time
#                  needs sudo (makes the folder, points W3PROJ_CORPUS in the runner's .env at it, restarts the service);
#                  run again WITHOUT sudo to refresh the copy after you changed the corpus (not while a job runs).
#   --copy-to DIR  with --corpus-copy: where the copy goes.
#   --no-restart   with --guard-only or --corpus-copy: don't restart the service (the runner reads .env when it starts).
#   --dry-run      print every command; change nothing (and no root needed).
# RUNNER_TOKEN: see scripts/setup-runner.sh (registration-token to install, remove-token to uninstall).
# Safe to run again. System packages are only checked, never installed (scripts/setup-linux.sh does that).

set -euo pipefail

USER_NAME=""; DIR=""; OWNER=""; GAME=""; CORPUS=""; REPO=""; CLOSE_HOME=0; UNINSTALL=0; REMOVE_USER=0; DRY=0
GUARD_ONLY=0; RESTART=1; CORPUS_COPY=0; COPY_TO="/srv/w3proj-gate-corpus"
while (( $# )); do
  case "$1" in
    --user) USER_NAME="${2:?--user needs a name}"; shift ;;
    --dir) DIR="${2:?--dir needs a folder}"; shift ;;
    --owner) OWNER="${2:?--owner needs a login name}"; shift ;;
    --game) GAME="${2:?--game needs a folder}"; shift ;;
    --corpus) CORPUS="${2:?--corpus needs a folder}"; shift ;;
    --repo) REPO="${2:?--repo needs OWNER/NAME}"; shift ;;
    --close-home) CLOSE_HOME=1 ;;
    --uninstall) UNINSTALL=1 ;;
    --remove-user) REMOVE_USER=1 ;;
    --guard-only) GUARD_ONLY=1 ;;
    --corpus-copy) CORPUS_COPY=1 ;;
    --copy-to) COPY_TO="${2:?--copy-to needs a folder}"; shift ;;
    --no-restart) RESTART=0 ;;
    --dry-run) DRY=1 ;;
    -h|--help) awk 'NR > 1 && /^#/ { print; next } NR > 1 { exit }' "$0"; exit 0 ;;
    *) echo "unknown option: $1 (see --help)" >&2; exit 2 ;;
  esac
  shift
done

die() { echo "setup-runner-user: $*" >&2; exit 1; }
say() { printf '\n== %s\n' "$*"; }
# Runs a command, or only shows it with --dry-run.
run() { if (( DRY )); then printf 'would run:'; printf ' %q' "$@"; printf '\n'; else "$@"; fi; }
# Writes stdin to a file, or shows it with --dry-run.
put() { if (( DRY )); then echo "would write $1:"; sed 's/^/    | /'; else cat > "$1"; fi; }

# ---- the job guard (also alone: --guard-only) -------------------------------------------------------------------
# The job-started hook, installed as DIR/job-guard/runner-job-guard.sh. Kept here, not as its own file, so the setup is
# one script; app/scripts/ci-workflow.test.mjs runs it from this text.
guard_hook() {
  cat <<'GUARD_HOOK'
#!/usr/bin/env bash
# Job-started hook of the self-hosted gate runner (docs/ci-self-hosted.md "Job guard"). The runner runs it before any
# step of a job (ACTIONS_RUNNER_HOOK_JOB_STARTED in its .env); a non-zero exit fails the job. It allows a job only if
#   - the repository is the configured one, and
#   - the workflow is .github/workflows/ci.yml, for everybody (no other workflow may run on the runner), and
#   - the job was started by the owner (push to refs/heads/dev, or workflow_dispatch on refs/heads/master): allowed, and
#     the hash of .github/workflows/ci.yml at that commit becomes the trusted one; or
#   - anything else: its SHA-256 equals the trusted hash.
# So an approved job of somebody else can't run a workflow of its own on the runner, nor a changed ci.yml (which could
# drop the reviewer environment). Every decision goes to the log.
#
#   runner-job-guard.sh                         hook mode: reads runner-job-guard.conf next to this script, fetches the
#                                               workflow file at GITHUB_WORKFLOW_SHA (no token; the repository is public)
#   runner-job-guard.sh --decide FILE --conf CONF
#                                               decides with FILE as the workflow's content (no network; for the tests)
#
# The config (written by scripts/setup-runner-user.sh) holds lines KEY=VALUE: REPO=owner/name, OWNER=login,
# STATE_DIR=the folder for the trusted hash and the log (writable by the runner's user; this script's folder isn't).
# Uses only bash, curl and sha256sum.
set -euo pipefail

me="runner-job-guard"
refuse() { echo "$me: refused: $*" >&2; log_decision refused "$*"; exit 1; }
allow() { echo "$me: allowed: $*"; log_decision allowed "$*"; exit 0; }

# One config value; the file is parsed, never sourced.
conf_value() { sed -n "s/^$1=//p" "$2" | tr -d '\r' | tail -n 1; }
# GitHub logins and repository names compare without case, as GitHub's own expressions do.
lower() { printf '%s' "$1" | tr '[:upper:]' '[:lower:]'; }
# What goes into the one-line log: no spaces, tabs or line breaks from the job's values.
clean() { printf '%s' "$1" | tr -c 'A-Za-z0-9._/@:+=-' '_'; }

STATE_DIR=""; HASH="-"; WF_PATH="-"
log_decision() {
  [[ -n "$STATE_DIR" ]] || return 0
  local line
  line="time=$(date -u +%Y-%m-%dT%H:%M:%SZ) repo=$(clean "${GITHUB_REPOSITORY:-}") event=$(clean "${GITHUB_EVENT_NAME:-}") ref=$(clean "${GITHUB_REF:-}") actor=$(clean "${GITHUB_ACTOR:-}") triggering_actor=$(clean "${GITHUB_TRIGGERING_ACTOR:-}") workflow=$(clean "$WF_PATH") sha=$(clean "${GITHUB_WORKFLOW_SHA:-}") sha256=$HASH verdict=$1 reason=$(clean "$2")"
  printf '%s\n' "$line" >> "$STATE_DIR/decisions.log" 2>/dev/null || echo "$me: warning: couldn't write $STATE_DIR/decisions.log" >&2
}

MODE=hook; CONTENT=""; CONF=""
while (( $# )); do
  case "$1" in
    --decide) MODE=decide; CONTENT="${2:?--decide needs a file}"; shift ;;
    --conf) CONF="${2:?--conf needs a file}"; shift ;;
    -h|--help) sed -n '2,19p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "$me: unknown option $1" >&2; exit 2 ;;
  esac
  shift
done
# Hook mode takes the config next to the script only: nothing a job can set picks another one.
if [[ "$MODE" == hook ]]; then
  [[ -z "$CONF" ]] || { echo "$me: --conf only goes with --decide" >&2; exit 2; }
  CONF="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)/runner-job-guard.conf"
fi
[[ -n "$CONF" ]] || { echo "$me: --decide needs --conf" >&2; exit 2; }
[[ -f "$CONF" && -r "$CONF" ]] || refuse "no readable config $CONF"
REPO="$(conf_value REPO "$CONF")"; OWNER="$(conf_value OWNER "$CONF")"; STATE_DIR="$(conf_value STATE_DIR "$CONF")"
[[ "$REPO" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ && "$OWNER" =~ ^[A-Za-z0-9-]+$ && "$STATE_DIR" == /* ]] || { STATE_DIR=""; refuse "config $CONF lacks REPO, OWNER or STATE_DIR"; }
trusted_file="$STATE_DIR/trusted-ci.sha256"

# 1. the repository
[[ "$(lower "${GITHUB_REPOSITORY:-}")" == "$(lower "$REPO")" ]] || refuse "repository ${GITHUB_REPOSITORY:-(unset)} is not $REPO"

# 2. the workflow file and commit the job runs: GITHUB_WORKFLOW_REF = owner/repo/.github/workflows/x.yml@ref
wref="${GITHUB_WORKFLOW_REF:-}"; wsha="${GITHUB_WORKFLOW_SHA:-}"
[[ "$wref" =~ ^([A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+)/(\.github/workflows/[A-Za-z0-9_.-]+\.ya?ml)@ ]] || refuse "can't read GITHUB_WORKFLOW_REF '${wref}'"
wrepo="${BASH_REMATCH[1]}"; WF_PATH="${BASH_REMATCH[2]}"
[[ "$(lower "$wrepo")" == "$(lower "$REPO")" ]] || refuse "the workflow comes from $wrepo, not $REPO"
[[ "$wsha" =~ ^[0-9a-f]{40}$ ]] || refuse "GITHUB_WORKFLOW_SHA '${wsha}' is not a commit hash"

if [[ "$MODE" == hook ]]; then
  tmp="$(mktemp)"; trap 'rm -f -- "$tmp"' EXIT
  if ! curl -fsSL --proto '=https' --max-time 30 --retry 2 --max-filesize 2000000 -o "$tmp" \
      "https://raw.githubusercontent.com/$REPO/$wsha/$WF_PATH" 2>/dev/null; then
    refuse "couldn't fetch $WF_PATH at $wsha from GitHub"
  fi
  CONTENT="$tmp"
fi
[[ -f "$CONTENT" && -r "$CONTENT" ]] || refuse "no workflow content to check ($CONTENT)"
HASH="$(sha256sum < "$CONTENT" | cut -d' ' -f1)"
[[ "$HASH" =~ ^[0-9a-f]{64}$ ]] || { HASH="-"; refuse "couldn't hash the workflow file"; }

# 3. only ci.yml runs here, the owner's runs included: a workflow file added in a pull request and merged unnoticed
#    must not reach the runner either
[[ "$WF_PATH" == .github/workflows/ci.yml ]] || refuse "$WF_PATH is not .github/workflows/ci.yml (no other workflow runs on this runner)"

# 4. the owner's own start: push to dev, or a manual start on master
owner="$(lower "$OWNER")"
if [[ "$(lower "${GITHUB_ACTOR:-}")" == "$owner" && "$(lower "${GITHUB_TRIGGERING_ACTOR:-}")" == "$owner" ]] &&
   { [[ "${GITHUB_EVENT_NAME:-}" == push && "${GITHUB_REF:-}" == refs/heads/dev ]] ||
     [[ "${GITHUB_EVENT_NAME:-}" == workflow_dispatch && "${GITHUB_REF:-}" == refs/heads/master ]]; }; then
  # Written next to the old one and renamed over it: a reader sees the old hash or the new one, never half of one.
  new="$(mktemp "$STATE_DIR/.trusted-ci.XXXXXX" 2>/dev/null)" && printf '%s\n' "$HASH" > "$new" && chmod 644 "$new" && mv -f -- "$new" "$trusted_file" \
    || { rm -f -- "${new:-}" 2>/dev/null; echo "$me: warning: couldn't store the trusted hash in $trusted_file" >&2; }
  allow "the owner's ${GITHUB_EVENT_NAME} on ${GITHUB_REF}; ci.yml $HASH is now the trusted one"
fi

# 5. anybody else, or any other event: only the trusted ci.yml
[[ -e "$trusted_file" ]] || refuse "no trusted ci.yml hash yet: the owner's push to dev records it"
trusted="$(tr -d '\r\n' < "$trusted_file" 2>/dev/null || true)"
[[ "$trusted" =~ ^[0-9a-f]{64}$ ]] || refuse "the trusted hash file $trusted_file is unreadable"
[[ "$HASH" == "$trusted" ]] || refuse "ci.yml at $wsha differs from the one the owner last ran (sha256 $HASH, trusted $trusted)"
allow "ci.yml matches the trusted hash ($HASH)"
GUARD_HOOK
}

unit="w3proj-gate-runner.service"
unit_file="/etc/systemd/system/$unit"
guard_key="ACTIONS_RUNNER_HOOK_JOB_STARTED"

# Installs (or with $1 = remove takes out) the guard in runner folder $dir for user $USER_NAME, repository $REPO.
guard_install() {
  local guard="$dir/job-guard" gstate="$dir/job-guard-state" env_file="$dir/.env" key="$guard_key"
  local hook="$guard/runner-job-guard.sh"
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
  if [[ "${1:-}" == remove ]]; then
    set_env_line ""
    run rm -rf -- "$guard" "$gstate"
    restart
    echo "job guard removed"
    return
  fi
  [[ "$REPO" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || die "can't tell the repository: name --repo OWNER/NAME"
  echo "job guard for $REPO (owner ${REPO%%/*}) in $guard, state in $gstate, user $USER_NAME"
  # The guard's own folder: root's, so a job (running as USER_NAME) can't change the hook or its config.
  run install -d -o root -g root -m 755 -- "$guard"
  guard_hook | put "$hook.new"
  run chown root:root -- "$hook.new"
  run chmod 755 -- "$hook.new"
  run mv -f -- "$hook.new" "$hook"
  put "$guard/runner-job-guard.conf.new" <<GUARD_CONF
REPO=$REPO
OWNER=${REPO%%/*}
STATE_DIR=$gstate
GUARD_CONF
  run chown root:root -- "$guard/runner-job-guard.conf.new"
  run chmod 644 -- "$guard/runner-job-guard.conf.new"
  run mv -f -- "$guard/runner-job-guard.conf.new" "$guard/runner-job-guard.conf"
  # The state folder: the runner's user writes the trusted hash and the log there.
  run install -d -o "$USER_NAME" -g "$USER_NAME" -m 755 -- "$gstate"
  set_env_line "$key=$hook"
  restart
  echo "job guard installed. Decisions: $gstate/decisions.log"
}

# The runner folder and user of the installed service, where --dir / --user don't name them.
from_service() {
  if [[ -z "$DIR" || -z "$USER_NAME" ]]; then
    [[ -f "$unit_file" ]] || die "$unit is not installed: name --dir and --user"
    [[ -n "$DIR" ]] || DIR="$(sed -n 's/^WorkingDirectory=//p' "$unit_file" | head -n1)"
    [[ -n "$USER_NAME" ]] || USER_NAME="$(sed -n 's/^User=//p' "$unit_file" | head -n1)"
  fi
  [[ -n "$DIR" && "$DIR" == /* && "$DIR" != / ]] || die "the runner folder must be an absolute path (got '$DIR')"
  [[ "$USER_NAME" =~ ^[a-z_][a-z0-9_-]{0,30}$ ]] || die "--user NAME needed (or an installed $unit)"
  dir="$DIR"
}

# ---- the runner's own copy of the map corpus (--corpus-copy) ------------------------------------------------------
# The gate fails when the corpus changes during a run (it is read-only for the tests). Pointing the runner at the main
# checkout's smoketest_maps meant that opening one of its projects in Studio broke CI; the copy is the runner's alone.
if (( CORPUS_COPY )); then
  from_service
  src="${CORPUS:-}"
  if [[ -z "$src" ]]; then
    root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
    if common="$(git -C "$root" rev-parse --path-format=absolute --git-common-dir 2>/dev/null)"; then root="$(dirname "$common")"; fi
    src="$root/smoketest_maps"
  fi
  src="$(realpath -m -- "$src")"; copy="$(realpath -m -- "$COPY_TO")"
  [[ -d "$src" ]] || die "no corpus folder $src (name it with --corpus)"
  [[ "$copy" == /* && "$copy" != / && "$copy" != "$src" ]] || die "--copy-to must be an absolute folder other than the corpus"
  case "$copy/" in "$src"/*) die "the copy can't be inside the corpus ($src)" ;; esac
  case "$src/" in "$copy"/*) die "the copy can't contain the corpus ($src)" ;; esac
  who="${SUDO_USER:-$(id -un)}"
  [[ "$who" != root ]] || die "run it from your own login (with sudo the first time), not as root"
  env_file="$dir/.env"
  current="$( { sed -n 's/^W3PROJ_CORPUS=//p' "$env_file" 2>/dev/null || true; } | tr -d '\r' | tail -n1)"
  # A copy changed during a run fails that run, as the corpus did.
  if [[ -n "$USER_NAME" ]] && pgrep -u "$USER_NAME" -f 'Runner\.Worker' >/dev/null 2>&1; then
    die "a job is running on the runner: refresh the copy when it's done (scripts/runner-stop.sh --wait stops it after the job)"
  fi
  first=0
  [[ "$current" == "$copy" && -d "$copy" ]] || first=1
  if (( first )); then
    (( DRY )) || [[ $EUID -eq 0 ]] || die "the first time needs sudo (it makes $copy and changes $env_file); look first with --dry-run"
    say "the runner's own corpus: $src -> $copy (owned by $who, readable for $USER_NAME)"
    run install -d -o "$who" -g "$(id -gn "$who")" -m 755 -- "$copy"
  else
    say "refreshing the runner's corpus: $src -> $copy"
  fi
  # As you, so you can refresh it later without sudo; world-readable, so the runner's user reads it without ACLs.
  sync=(rsync -a --delete --chmod=D755,F644 -- "$src/" "$copy/")
  if [[ $EUID -eq 0 ]]; then run sudo -u "$who" -- "${sync[@]}"; else run "${sync[@]}"; fi
  if (( first )); then
    if (( DRY )); then
      echo "would set in $env_file: W3PROJ_CORPUS=$copy"
    else
      [[ -f "$env_file" ]] || die "no $env_file: is $dir a runner folder made by scripts/setup-runner.sh?"
      { grep -v '^W3PROJ_CORPUS=' "$env_file" || true; printf 'W3PROJ_CORPUS=%s\n' "$copy"; } > "$env_file.corpus-new"
      chown --reference="$env_file" -- "$env_file.corpus-new"; chmod --reference="$env_file" -- "$env_file.corpus-new"
      mv -f -- "$env_file.corpus-new" "$env_file"
    fi
    if (( RESTART )) && { [[ -f "$unit_file" ]] || (( DRY )); }; then
      # A job that started while the copy ran keeps its old corpus: no restart under it.
      if pgrep -u "$USER_NAME" -f 'Runner\.Worker' >/dev/null 2>&1; then
        echo "a job started meanwhile: not restarting now. When it's done: sudo systemctl restart $unit"
      else
        run systemctl restart "$unit"
      fi
    fi
  fi
  echo "the runner reads the corpus from $copy. After changing $src, refresh it: scripts/setup-runner-user.sh --corpus-copy"
  exit 0
fi

if (( GUARD_ONLY )); then
  (( DRY )) || [[ $EUID -eq 0 ]] || die "run it with sudo (or look first with --dry-run)"
  from_service
  if (( UNINSTALL )); then guard_install remove; exit 0; fi
  (( DRY )) || id -u "$USER_NAME" >/dev/null 2>&1 || die "no user $USER_NAME"
  (( DRY )) || [[ -d "$dir" ]] || die "no runner folder $dir"
  [[ -n "$REPO" ]] || REPO="$(sed -n 's/.*"gitHubUrl": *"https:\/\/github\.com\/\([^"]*\)".*/\1/p' "$dir/.runner" 2>/dev/null | head -n1 || true)"
  if [[ -z "$REPO" ]]; then
    url="$(git -C "$(dirname "${BASH_SOURCE[0]}")/.." remote get-url origin 2>/dev/null || true)"
    REPO="$(printf '%s' "$url" | sed -E 's#^(https?://[^/]+/|git@[^:]+:|ssh://[^/]+/)##; s#\.git$##')"
  fi
  guard_install
  exit 0
fi

[[ "$USER_NAME" =~ ^[a-z_][a-z0-9_-]{0,30}$ ]] || die "--user NAME needed (lower case letters, digits, - and _)"
[[ -n "$DIR" && -n "$OWNER" ]] || die "--dir and --owner are required"
[[ "$(uname -s)" == Linux ]] || die "Linux only"
(( DRY )) || [[ $EUID -eq 0 ]] || die "run it with sudo (or look first with --dry-run)"
id -u "$OWNER" >/dev/null 2>&1 || die "no user $OWNER"
[[ "$USER_NAME" != "$OWNER" && "$USER_NAME" != root ]] || die "--user must be another user than you and root"
command -v setfacl >/dev/null || die "setfacl is missing (apt install acl)"
command -v systemctl >/dev/null || die "no systemctl"

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
repo_root="$(dirname "$here")"
main_root="$repo_root"
if common="$(git -C "$repo_root" rev-parse --path-format=absolute --git-common-dir 2>/dev/null)"; then main_root="$(dirname "$common")"; fi
dir="$(realpath -m -- "$DIR")"
for root in "$repo_root" "$main_root"; do
  case "$dir/" in "$root"/*) die "$dir is inside the repository ($root)" ;; esac
  case "$root/" in "$dir"/*) die "$dir contains the repository ($root)" ;; esac
done
[[ "$dir" != / ]] || die "$dir is too broad"
home="/var/lib/$USER_NAME"
owner_home="$(getent passwd "$OWNER" | cut -d: -f6)"
state="$home/.w3proj-runner-acl"        # what this script opened, for --uninstall
as_user() { run sudo -u "$USER_NAME" -H -- "$@"; }

# Every folder above `path` (not / itself), outermost first.
ancestors() { local p; p="$(realpath -m -- "$1")"; local out=(); while [[ "$p" != / ]]; do p="$(dirname "$p")"; [[ "$p" == / ]] || out=("$p" "${out[@]}"); done; printf '%s\n' "${out[@]}"; }

if (( UNINSTALL )); then
  say "uninstall"
  if [[ -f "$unit_file" ]] || (( DRY )); then
    run systemctl disable --now "$unit" || true
    run rm -f -- "$unit_file"
    run systemctl daemon-reload
  fi
  if id -u "$USER_NAME" >/dev/null 2>&1 && [[ -f "$dir/.w3proj-runner" ]]; then
    if [[ -x "$dir/config.sh" && -f "$dir/.runner" && -n "${RUNNER_TOKEN:-}" ]]; then
      if (( DRY )); then echo "would run: sudo -u $USER_NAME ... config.sh remove --token <RUNNER_TOKEN>"; else (cd "$dir" && sudo -u "$USER_NAME" -H ./config.sh remove --token "$RUNNER_TOKEN"); fi
    else
      echo "the runner stays listed on GitHub unless RUNNER_TOKEN (remove-token) is set: delete it under Settings > Actions > Runners"
    fi
    run rm -rf -- "$dir"
  elif [[ -d "$dir/job-guard" || -d "$dir/job-guard-state" ]]; then
    run rm -rf -- "$dir/job-guard" "$dir/job-guard-state"
  fi
  if [[ -f "$state" ]]; then
    while IFS=$'\t' read -r kind path; do
      case "$kind" in
        tree) run setfacl -R -x "u:$USER_NAME" -- "$path"; run setfacl -R -d -x "u:$USER_NAME" -- "$path" ;;   # -d: the default entry
        traverse) run setfacl -x "u:$USER_NAME" -- "$path" ;;
        homemode) run chmod "$path" -- "$owner_home" ;;
      esac
    done < "$state"
  else
    echo "no $state: no ACL entries to take off (or this script never ran)"
  fi
  if (( REMOVE_USER )); then run userdel -r "$USER_NAME" || true; else echo "user $USER_NAME kept (--remove-user deletes it and $home)"; fi
  exit 0
fi

# ---- checks -------------------------------------------------------------------------------------------------
say "system packages (checked, not installed)"
read -ra packages <<< "$("$here/setup-linux.sh" --apt-packages)"
missing=()
for p in "${packages[@]}"; do dpkg-query -W -f='${Status}' "$p" 2>/dev/null | grep -q "install ok installed" || missing+=("$p"); done
if (( ${#missing[@]} )); then
  echo "missing: ${missing[*]}  (run scripts/setup-linux.sh as $OWNER, or: sudo apt-get install ${missing[*]})"
  (( DRY )) || die "install the missing packages first"
else
  echo "all there"
fi
[[ -z "$GAME" || -d "$GAME" ]] || die "$GAME is not a folder"
[[ -z "$CORPUS" || -d "$CORPUS" ]] || die "$CORPUS is not a folder"
# GitHub's runner refuses to configure itself unless it can LIST every folder above its own ("Permission to read the
# directory contents is required for ... and each directory up the hierarchy"). Under the owner's home that would mean
# showing NAME the names of everything in the home: refused here; a folder under /srv or /opt has open parents.
if (( ! UNINSTALL )) && [[ -n "${owner_home:-}" && ( "$dir" == "$owner_home" || "$dir" == "$owner_home"/* ) ]]; then
  die "$dir is inside $owner_home: the runner must be able to list every folder above its own, and $USER_NAME must not list your home. Take a folder outside it, for example --dir /srv/w3proj-gate-runner"
fi
if [[ -z "${RUNNER_TOKEN:-}" && ! -f "$dir/.runner" ]]; then
  (( DRY )) || die "RUNNER_TOKEN is not set (sudo --preserve-env=RUNNER_TOKEN ...); see scripts/setup-runner.sh --help"
fi

# ---- the user -----------------------------------------------------------------------------------------------
say "user $USER_NAME"
if id -u "$USER_NAME" >/dev/null 2>&1; then echo "exists"; else
  run useradd --system --create-home --home-dir "$home" --shell /usr/sbin/nologin --user-group "$USER_NAME"
fi

# ---- the runner folder and ACLs -------------------------------------------------------------------------------
say "folders"
traverse=(); trees=()
add_traverse() { local p; while IFS= read -r p; do [[ -n "$p" ]] && traverse+=("$p"); done < <(ancestors "$1"); }
add_traverse "$dir"
[[ -z "$GAME" ]] || { add_traverse "$GAME"; trees+=("$(realpath -m -- "$GAME")"); }
[[ -z "$CORPUS" ]] || { add_traverse "$CORPUS"; trees+=("$(realpath -m -- "$CORPUS")"); }
run sudo -u "$OWNER" mkdir -p -- "$(dirname "$dir")"
run install -d -o "$USER_NAME" -g "$USER_NAME" -- "$dir"
# You keep read/write access to the runner folder (what the runner makes there, also later).
run setfacl -R -m "u:$OWNER:rwX" -- "$dir"
run setfacl -R -d -m "u:$OWNER:rwX" -- "$dir"
mapfile -t uniq_traverse < <(printf '%s\n' "${traverse[@]}" | awk '!seen[$0]++')
# Whether everybody may already walk through a folder (then it needs no entry), except that your home folder always gets one:
# --close-home takes the others' x away.
open_to_all() { [[ "$1" != "$owner_home" && "$1" != "$owner_home"/* ]] && (( 8#$(stat -c %a "$1") & 1 )); }
kept=()
for p in "${uniq_traverse[@]}"; do
  # Only the traverse (x) bit, on the folder itself: NAME can walk through it, not list it or read what is in it.
  if open_to_all "$p"; then echo "$p: everybody can enter it already"; continue; fi
  run setfacl -m "u:$USER_NAME:x" -- "$p"; kept+=("$p")
done
uniq_traverse=("${kept[@]}")
for t in "${trees[@]}"; do
  # Read and enter, on everything there and (default ACL) on what is made there later.
  run setfacl -R -m "u:$USER_NAME:rX" -- "$t"
  run setfacl -R -d -m "u:$USER_NAME:rX" -- "$t"
done
# The Steam prefix's config_info and the Proton build it names (proton.rs proton_for): read-only, for we-drive and Proton.
if [[ -n "$GAME" && "$GAME" == */compatdata/*/pfx/* ]]; then
  compat="${GAME%%/pfx/*}"
  echo "game is in a Steam prefix: $compat (config_info, Proton build)"
  if [[ -f "$compat/config_info" ]]; then
    tool="$(grep -m1 -oE '^.*/(files|dist)/' "$compat/config_info" | sed -E 's#/(files|dist)/$##' || true)"
    if [[ -n "$tool" && -d "$tool" ]]; then
      while IFS= read -r p; do run setfacl -m "u:$USER_NAME:x" -- "$p"; traverse+=("$p"); done < <(ancestors "$tool")
      run setfacl -R -m "u:$USER_NAME:rX" -- "$tool"; trees+=("$tool")
    fi
    run setfacl -m "u:$USER_NAME:r" -- "$compat/config_info"
  fi
fi
home_mode=""
if (( CLOSE_HOME )); then
  home_mode="$(stat -c %a "$owner_home")"
  echo "closing $owner_home: mode $home_mode -> o-rwx (other local users can no longer read it; services of other users that read it break; $USER_NAME gets in only through the ACLs above)"
  run chmod o-rwx -- "$owner_home"
fi
if (( ! DRY )); then
  # Merged with an earlier run's list; the first recorded home mode is the original one.
  {
    [[ ! -f "$state" ]] || cat "$state"
    for p in "${uniq_traverse[@]}"; do printf 'traverse\t%s\n' "$p"; done
    for t in "${trees[@]}"; do printf 'tree\t%s\n' "$t"; done
    [[ -z "$home_mode" ]] || grep -q '^homemode' "$state" 2>/dev/null || printf 'homemode\t%s\n' "$home_mode"
  } | awk '!seen[$0]++' > "$state.new"
  mv -- "$state.new" "$state"
else
  echo "would record what was opened in $state (for --uninstall)"
fi

# ---- toolchain (own home) --------------------------------------------------------------------------------------
say "Node and Rust for $USER_NAME (pins from scripts/setup-linux.sh and rust-toolchain.toml)"
pin() { grep -m1 -E "^$1=" "$here/setup-linux.sh" | sed -E "s/^$1=([^ #]*).*/\1/"; }
NODE_MAJOR="$(pin NODE_MAJOR)"; NVM_VERSION="$(pin NVM_VERSION)"; NVM_SHA="$(pin NVM_INSTALL_SHA256)"
RUST_CHANNEL="$(sed -nE 's/^channel *= *"([^"]+)".*/\1/p' "$repo_root/rust-toolchain.toml" | head -1)"
[[ -n "$NODE_MAJOR" && -n "$NVM_VERSION" && -n "$NVM_SHA" && -n "$RUST_CHANNEL" ]] || die "couldn't read the pins (setup-linux.sh, rust-toolchain.toml)"
# nvm's installer of exactly that version, checksum compared first, as scripts/setup-linux.sh does; no shell profile is edited.
as_user bash -c 'set -euo pipefail; export NVM_DIR="$HOME/.nvm"
  if [ ! -s "$NVM_DIR/nvm.sh" ]; then tmp=$(mktemp -d); curl -fsSL -o "$tmp/install.sh" "https://raw.githubusercontent.com/nvm-sh/nvm/$1/install.sh"
    echo "$2  $tmp/install.sh" | sha256sum -c --quiet -; PROFILE=/dev/null bash "$tmp/install.sh"; rm -rf "$tmp"; fi
  . "$NVM_DIR/nvm.sh"; nvm install "$3"; nvm alias default "$3"' _ "$NVM_VERSION" "$NVM_SHA" "$NODE_MAJOR"
# rustup-init itself, its checksum compared with the one rustup publishes next to it, then the pinned toolchain and tauri-driver.
as_user bash -c 'set -euo pipefail
  if [ ! -x "$HOME/.cargo/bin/rustup" ]; then tmp=$(mktemp -d); url="https://static.rust-lang.org/rustup/dist/$(uname -m)-unknown-linux-gnu"
    curl --proto "=https" --tlsv1.2 -sSfL -o "$tmp/rustup-init" "$url/rustup-init"; curl --proto "=https" --tlsv1.2 -sSfL -o "$tmp/rustup-init.sha256" "$url/rustup-init.sha256"
    (cd "$tmp" && echo "$(cut -d" " -f1 rustup-init.sha256)  rustup-init" | sha256sum -c --quiet -)
    chmod +x "$tmp/rustup-init"; "$tmp/rustup-init" -y --default-toolchain none --profile minimal --no-modify-path; rm -rf "$tmp"; fi
  . "$HOME/.cargo/env"; rustup toolchain install "$1" --profile minimal -c clippy -c rustfmt; rustup default "$1"
  command -v tauri-driver >/dev/null || cargo install tauri-driver --locked' _ "$RUST_CHANNEL"

# ---- the runner, as that user ---------------------------------------------------------------------------------
say "runner"
# A copy of setup-runner.sh in the user's home: the repository folder isn't readable for it.
run install -d -o "$USER_NAME" -g "$USER_NAME" -- "$home/bin"
run install -m 755 -o "$USER_NAME" -g "$USER_NAME" -- "$here/setup-runner.sh" "$home/bin/setup-runner.sh"
args=(--dir "$dir" --no-service --env W3_GATE_SKIP_PREFIX=1)
[[ -n "$REPO" ]] || { url="$(git -C "$repo_root" remote get-url origin 2>/dev/null || true)"; [[ -z "$url" ]] || REPO="$(printf '%s' "$url" | sed -E 's#^(https?://[^/]+/|git@[^:]+:|ssh://[^/]+/)##; s#\.git$##')"; }
[[ -z "$REPO" ]] || args+=(--repo "$REPO")
[[ -z "$GAME" ]] || args+=(--game "$GAME")
[[ -z "$CORPUS" ]] || args+=(--corpus "$CORPUS")
if (( DRY )); then
  echo "would run: sudo -u $USER_NAME -H env RUNNER_TOKEN=<RUNNER_TOKEN> $home/bin/setup-runner.sh ${args[*]}"
else
  sudo -u "$USER_NAME" -H env "RUNNER_TOKEN=${RUNNER_TOKEN:-}" "$home/bin/setup-runner.sh" "${args[@]}"
fi

# ---- the job guard ---------------------------------------------------------------------------------------------
say "job guard (refuses jobs that don't run the trusted ci.yml; docs/ci-self-hosted.md \"Job guard\")"
# A service that runs already (setup run again) restarts to read the new .env; a new one starts below.
[[ -f "$unit_file" ]] || RESTART=0
guard_install

# ---- the service ----------------------------------------------------------------------------------------------
say "systemd system service $unit"
# ProtectHome stays off: the runner folder and the game folder are usually under /home, and ProtectHome=read-only or
# tmpfs would hide or freeze them. ProtectSystem=strict makes everything else read-only except the paths named.
put "$unit_file" <<EOF
[Unit]
Description=GitHub Actions runner (w3proj-gate) as $USER_NAME
After=network-online.target
Wants=network-online.target

[Service]
User=$USER_NAME
Group=$USER_NAME
WorkingDirectory=$dir
ExecStart=$dir/run.sh
Restart=on-failure
TimeoutStopSec=5min
NoNewPrivileges=yes
ProtectSystem=strict
ReadWritePaths=$dir $home
PrivateTmp=yes
ProtectHome=no
RuntimeDirectory=w3proj-gate-runner
Environment=XDG_RUNTIME_DIR=/run/w3proj-gate-runner

[Install]
WantedBy=multi-user.target
EOF
run systemctl daemon-reload
run systemctl enable --now "$unit"
echo
echo "Done. Status: systemctl status $unit   Logs: journalctl -u $unit -f"
echo "Switch the job on: gh variable set SELF_HOSTED_GATE --body on"
