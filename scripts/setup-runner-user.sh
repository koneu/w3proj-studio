#!/usr/bin/env bash
# Sets up the self-hosted gate runner as a DEDICATED Unix user, as a systemd system service (starts at boot, no login,
# no linger). Needs root once. What it changes and why: docs/ci-self-hosted.md ("Dedicated user").
#
#   sudo --preserve-env=RUNNER_TOKEN scripts/setup-runner-user.sh --user w3runner --dir DIR --owner LOGIN \
#        --game GAMEFOLDER --corpus MAPFOLDER [--close-home] [--dry-run]
#   sudo --preserve-env=RUNNER_TOKEN scripts/setup-runner-user.sh --user w3runner --dir DIR --owner LOGIN --uninstall \
#        [--remove-user] [--dry-run]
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
#   --dry-run      print every command; change nothing (and no root needed).
# RUNNER_TOKEN: see scripts/setup-runner.sh (registration-token to install, remove-token to uninstall).
# Safe to run again. System packages are only checked, never installed (scripts/setup-linux.sh does that).

set -euo pipefail

USER_NAME=""; DIR=""; OWNER=""; GAME=""; CORPUS=""; REPO=""; CLOSE_HOME=0; UNINSTALL=0; REMOVE_USER=0; DRY=0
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
    --dry-run) DRY=1 ;;
    -h|--help) sed -n '2,25p' "$0"; exit 0 ;;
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
unit="w3proj-gate-runner.service"
unit_file="/etc/systemd/system/$unit"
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
guard_args=(--dir "$dir" --user "$USER_NAME")
[[ -f "$unit_file" ]] || guard_args+=(--no-restart)
[[ -z "$REPO" ]] || guard_args+=(--repo "$REPO")
(( ! DRY )) || guard_args+=(--dry-run)
"$here/runner-install-guard.sh" "${guard_args[@]}"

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
