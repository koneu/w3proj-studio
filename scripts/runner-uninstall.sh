#!/usr/bin/env bash
# Removes the self-hosted gate runner (docs/ci-self-hosted.md): the service, the runner's registration on GitHub, its
# folder, the access it was given (ACLs; your home's old mode), and switches the CI job off. Run it as yourself, not
# with sudo: it asks GitHub for the remove token with your `gh` login and calls sudo for the rest.
#
#   scripts/runner-uninstall.sh [--remove-user] [--keep-variable] [--yes] [--dry-run]
#   scripts/runner-uninstall.sh --guard-only [--dry-run]
#     --remove-user    also delete the runner's Unix user and its home (Node, Rust, caches)
#     --keep-variable  leave the repository variable SELF_HOSTED_GATE as it is
#     --guard-only     only remove the job guard (setup-runner-user.sh --guard-only --uninstall); the runner stays
#     --yes            don't ask
#     --dry-run        print what would be done
# The full removal deletes the job guard with the runner folder.
set -euo pipefail
unit="w3proj-gate-runner.service"
unit_file="/etc/systemd/system/$unit"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REMOVE_USER=0; KEEP_VAR=0; YES=0; DRY=0; GUARD_ONLY=0
while (( $# )); do
  case "$1" in
    --remove-user) REMOVE_USER=1 ;;
    --keep-variable) KEEP_VAR=1 ;;
    --guard-only) GUARD_ONLY=1 ;;
    --yes) YES=1 ;;
    --dry-run) DRY=1 ;;
    -h|--help) sed -n '2,13p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "runner-uninstall: unknown option $1" >&2; exit 2 ;;
  esac
  shift
done
(( EUID != 0 )) || { echo "runner-uninstall: run it as yourself, not with sudo (it needs your gh login)" >&2; exit 2; }
[[ -f "$unit_file" ]] || { echo "runner-uninstall: $unit is not installed" >&2; exit 1; }
user="$(sed -n 's/^User=//p' "$unit_file" | head -n1)"
dir="$(sed -n 's/^WorkingDirectory=//p' "$unit_file" | head -n1)"
[[ -n "$user" && -n "$dir" ]] || { echo "runner-uninstall: can't read User= and WorkingDirectory= from $unit_file" >&2; exit 1; }
if (( GUARD_ONLY )); then
  guard_args=(--guard-only --uninstall --dir "$dir" --user "$user")
  if (( DRY )); then "$here/setup-runner-user.sh" "${guard_args[@]}" --dry-run; else sudo "$here/setup-runner-user.sh" "${guard_args[@]}"; fi
  exit 0
fi
# The repository the runner is registered for: its own record, else this checkout's.
repo="$(sed -n 's/.*"gitHubUrl": *"https:\/\/github\.com\/\([^"]*\)".*/\1/p' "$dir/.runner" 2>/dev/null | head -n1 || true)"
[[ -n "$repo" ]] || repo="$(gh repo view --json nameWithOwner --jq .nameWithOwner)"
echo "runner of $repo: service $unit, user $user, folder $dir"
if pgrep -u "$user" -f 'Runner\.Worker' >/dev/null 2>&1; then echo "note: a job is running on it right now and will be cancelled"; fi
if (( ! YES && ! DRY )); then
  what="the service, the registration, $dir and the access given to $user"
  (( REMOVE_USER )) && what="$what, and the user $user with its home"
  read -r -p "Remove $what? [y/N] " answer
  case "$answer" in y|Y|yes|Yes|j|J|ja|Ja) ;; *) echo "nothing removed"; exit 1 ;; esac
fi
args=(--user "$user" --dir "$dir" --owner "$(id -un)" --uninstall)
(( REMOVE_USER )) && args+=(--remove-user)
if (( DRY )); then
  echo "would run: gh api -X POST repos/$repo/actions/runners/remove-token --jq .token"
  printf 'would run: sudo --preserve-env=RUNNER_TOKEN %q' "$here/setup-runner-user.sh"; printf ' %q' "${args[@]}"; printf '\n'
  (( KEEP_VAR )) || echo "would run: gh variable delete SELF_HOSTED_GATE --repo $repo"
  exit 0
fi
RUNNER_TOKEN="$(gh api -X POST "repos/$repo/actions/runners/remove-token" --jq .token)"
export RUNNER_TOKEN
sudo --preserve-env=RUNNER_TOKEN "$here/setup-runner-user.sh" "${args[@]}"
if (( ! KEEP_VAR )); then gh variable delete SELF_HOSTED_GATE --repo "$repo" 2>/dev/null && echo "CI job switched off (variable SELF_HOSTED_GATE deleted)" || true; fi
echo "removed"
