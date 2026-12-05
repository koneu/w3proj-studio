#!/usr/bin/env bash
# Sets up (or removes) a GitHub Actions self-hosted runner for the "self-hosted-gate" job of .github/workflows/ci.yml.
# What the job runs, how it is gated and what is unsafe about it: docs/ci-self-hosted.md. Read that first.
#
#   scripts/setup-runner.sh --dir DIR [--repo OWNER/NAME] [--game PATH] [--corpus PATH] [--name NAME] [--no-service] [--dry-run]
#   scripts/setup-runner.sh --dir DIR --uninstall [--dry-run]
#
#   --dir DIR      where the runner lives. Required, and never inside (or above) this repository: the job checks the
#                  repository out into DIR/_work, and a runner inside a checkout would be wiped by it.
#   --repo         OWNER/NAME of the GitHub repository (default: from `git remote get-url origin`).
#   --game PATH    Warcraft III folder the gate reads (written to DIR/.env as W3PROJ_GAME).
#   --corpus PATH  map corpus (smoketest_maps) the gate reads (DIR/.env, W3PROJ_CORPUS). The job's checkout has none.
#   --env N=V      one more line for DIR/.env (repeatable).
#   --name NAME    the runner's name on GitHub (default: w3proj-gate-<host>).
#   --no-service   don't install the systemd user service; print the command that starts the runner instead.
#   --uninstall    stop and remove the service, unregister the runner (needs a removal token, below) and delete DIR
#                  (only when this script made it).
#   --dry-run      print what would happen; change nothing.
#
# The token is never an argument (it would show in `ps`): it comes from the environment, once per run.
#   install:    RUNNER_TOKEN=$(gh api -X POST repos/OWNER/NAME/actions/runners/registration-token --jq .token)
#   uninstall:  RUNNER_TOKEN=$(gh api -X POST repos/OWNER/NAME/actions/runners/remove-token --jq .token)
# Safe to run again: a downloaded and a configured runner are kept.

set -euo pipefail

# Pinned runner release and the checksums GitHub lists in its release notes (https://github.com/actions/runner/releases).
RUNNER_VERSION="2.338.2"
SHA_X64="baebf204307bac6193480852732f0aba2ae97b6c5597c244f4d5558390147c40"
SHA_ARM64="670adb2f268fe21dcbb58b3db0e0aa9d5b3bddfe2c651481336e561ff86de945"
LABEL="w3proj-gate"
UNIT="w3proj-gate-runner.service"
MARKER=".w3proj-runner"

EXTRA_ENV=""; DIR=""; REPO=""; GAME=""; CORPUS=""; NAME=""; SERVICE=1; UNINSTALL=0; DRY=0
while (( $# )); do
  case "$1" in
    --dir) DIR="${2:?--dir needs a folder}"; shift ;;
    --repo) REPO="${2:?--repo needs OWNER/NAME}"; shift ;;
    --game) GAME="${2:?--game needs a folder}"; shift ;;
    --corpus) CORPUS="${2:?--corpus needs a folder}"; shift ;;
    --env) EXTRA_ENV+="${2:?--env needs NAME=VALUE}"$'\n'; shift ;;
    --name) NAME="${2:?--name needs a name}"; shift ;;
    --no-service) SERVICE=0 ;;
    --uninstall) UNINSTALL=1 ;;
    --dry-run) DRY=1 ;;
    -h|--help) sed -n '2,24p' "$0"; exit 0 ;;
    *) echo "unknown option: $1 (see --help)" >&2; exit 2 ;;
  esac
  shift
done

die() { echo "setup-runner: $*" >&2; exit 1; }
# Runs a command, or only shows it with --dry-run.
run() { if (( DRY )); then printf 'would run:'; printf ' %q' "$@"; printf '\n'; else "$@"; fi; }

[[ -n "$DIR" ]] || die "--dir is required (a folder outside the repository)"
[[ "$(uname -s)" == Linux ]] || die "Linux only"

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
repo_root="$(cd "$here/.." && pwd -P)"
# A worktree's folder sits inside the main checkout; both count as "the repository".
main_root="$repo_root"
if common="$(git -C "$repo_root" rev-parse --path-format=absolute --git-common-dir 2>/dev/null)"; then
  main_root="$(dirname "$common")"
fi
dir="$(realpath -m -- "$DIR")"
for root in "$repo_root" "$main_root"; do
  case "$dir/" in "$root"/*) die "$dir is inside the repository ($root): choose a folder outside it" ;; esac
  case "$root/" in "$dir"/*) die "$dir contains the repository ($root): choose a folder outside it" ;; esac
done
[[ "$dir" != / && "$dir" != "$HOME" ]] || die "$dir is too broad for a runner folder"

unit_dir="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
unit_file="$unit_dir/$UNIT"

if (( UNINSTALL )); then
  echo "uninstall: runner folder $dir, service $unit_file"
  if command -v systemctl >/dev/null && [[ -f "$unit_file" ]]; then
    run systemctl --user disable --now "$UNIT" || true
    run rm -f -- "$unit_file"
    run systemctl --user daemon-reload || true
  fi
  if [[ -x "$dir/config.sh" && -f "$dir/.runner" ]]; then
    if [[ -n "${RUNNER_TOKEN:-}" ]]; then
      if (( DRY )); then echo "would run: $dir/config.sh remove --token <RUNNER_TOKEN>"; else (cd "$dir" && ./config.sh remove --token "$RUNNER_TOKEN"); fi
    else
      echo "no RUNNER_TOKEN: the runner stays listed on GitHub; delete it under Settings > Actions > Runners (or set RUNNER_TOKEN from the remove-token call in --help)"
    fi
  fi
  if [[ -f "$dir/$MARKER" ]]; then
    run rm -rf -- "$dir"
  else
    echo "$dir has no $MARKER (not made by this script): left alone"
  fi
  exit 0
fi

if [[ -z "$REPO" ]]; then
  url="$(git -C "$repo_root" remote get-url origin 2>/dev/null || true)"
  REPO="$(printf '%s' "$url" | sed -E 's#^(https?://[^/]+/|git@[^:]+:|ssh://[^/]+/)##; s#\.git$##')"
fi
[[ "$REPO" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || die "--repo OWNER/NAME needed (got '$REPO')"
[[ -n "$NAME" ]] || NAME="w3proj-gate-$(hostname -s)"

case "$(uname -m)" in
  x86_64) arch=x64; sha="$SHA_X64" ;;
  aarch64|arm64) arch=arm64; sha="$SHA_ARM64" ;;
  *) die "no runner build for $(uname -m)" ;;
esac
tarball="actions-runner-linux-$arch-$RUNNER_VERSION.tar.gz"
url="https://github.com/actions/runner/releases/download/v$RUNNER_VERSION/$tarball"

echo "runner $RUNNER_VERSION ($arch) for $REPO, folder $dir, label $LABEL, name $NAME"

# 1. download and unpack (kept when this version is already there)
if [[ -f "$dir/$MARKER" && "$(cat "$dir/$MARKER")" == "$RUNNER_VERSION" && -x "$dir/run.sh" ]]; then
  echo "runner $RUNNER_VERSION already unpacked"
else
  if [[ -e "$dir" && -n "$(ls -A "$dir" 2>/dev/null)" && ! -f "$dir/$MARKER" ]]; then
    die "$dir exists, is not empty and was not made by this script"
  fi
  run mkdir -p -- "$dir"
  if (( DRY )); then
    echo "would download $url and check sha256 $sha"
  else
    tmp="$(mktemp -d)"
    trap 'rm -rf -- "$tmp"' EXIT
    curl -fsSL -o "$tmp/$tarball" "$url"
    echo "$sha  $tmp/$tarball" | sha256sum -c - >/dev/null || die "checksum of $tarball does not match: nothing unpacked"
    tar -xzf "$tmp/$tarball" -C "$dir"
    echo "$RUNNER_VERSION" > "$dir/$MARKER"
  fi
fi

# 2. what the gate reads on this machine (the runner loads DIR/.env into every job)
if [[ -n "$GAME" || -n "$CORPUS" || -n "$EXTRA_ENV" ]]; then
  env_text="$EXTRA_ENV"
  [[ -n "$GAME" ]] && env_text+="W3PROJ_GAME=$(realpath -m -- "$GAME")"$'\n'
  [[ -n "$CORPUS" ]] && env_text+="W3PROJ_CORPUS=$(realpath -m -- "$CORPUS")"$'\n'
  if (( DRY )); then printf 'would write %s/.env:\n%s' "$dir" "$env_text"; else printf '%s' "$env_text" > "$dir/.env"; fi
fi

# 3. register (kept when already configured)
if [[ -f "$dir/.runner" ]]; then
  echo "already configured (.runner exists)"
else
  if [[ -z "${RUNNER_TOKEN:-}" ]]; then
    (( DRY )) || die "RUNNER_TOKEN is not set; see --help for the gh command that makes one"
    echo "RUNNER_TOKEN is not set (a real run needs it)"
  fi
  if (( DRY )); then
    echo "would run: $dir/config.sh --unattended --url https://github.com/$REPO --token <RUNNER_TOKEN> --labels $LABEL --name $NAME --replace"
  else
    (cd "$dir" && ./config.sh --unattended --url "https://github.com/$REPO" --token "$RUNNER_TOKEN" --labels "$LABEL" --name "$NAME" --replace)
  fi
fi

# 4. start it: a systemd user service (no root), or the command
if (( SERVICE )); then
  command -v systemctl >/dev/null || die "no systemctl; use --no-service"
  unit_text="[Unit]
Description=GitHub Actions runner for $REPO ($LABEL)
After=network-online.target

[Service]
ExecStart=$dir/run.sh
WorkingDirectory=$dir
Restart=on-failure
KillMode=process
KillSignal=SIGTERM
TimeoutStopSec=5min

[Install]
WantedBy=default.target
"
  if (( DRY )); then
    printf 'would write %s:\n%s' "$unit_file" "$unit_text"
    echo "would run: systemctl --user enable --now $UNIT"
  else
    mkdir -p -- "$unit_dir"
    printf '%s' "$unit_text" > "$unit_file"
    systemctl --user daemon-reload
    systemctl --user enable --now "$UNIT"
  fi
  echo "To keep it running when you are logged out: loginctl enable-linger \$USER (needs root once)."
else
  echo "Start it with: $dir/run.sh"
fi
