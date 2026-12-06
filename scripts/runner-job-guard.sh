#!/usr/bin/env bash
# Job-started hook of the self-hosted gate runner (docs/ci-self-hosted.md "Job guard"). The runner runs it before any
# step of a job (ACTIONS_RUNNER_HOOK_JOB_STARTED in its .env); a non-zero exit fails the job. It allows a job only if
#   - the repository is the configured one, and
#   - the job was started by the owner (push to refs/heads/dev, or workflow_dispatch on refs/heads/master): allowed, and
#     the hash of .github/workflows/ci.yml at that commit becomes the trusted one; or
#   - anything else: the workflow is .github/workflows/ci.yml and its SHA-256 equals the trusted hash.
# So an approved job of somebody else can't run a workflow of its own on the runner, nor a changed ci.yml (which could
# drop the reviewer environment). Every decision goes to the log.
#
#   runner-job-guard.sh                         hook mode: reads runner-job-guard.conf next to this script, fetches the
#                                               workflow file at GITHUB_WORKFLOW_SHA (no token; the repository is public)
#   runner-job-guard.sh --decide FILE --conf CONF
#                                               decides with FILE as the workflow's content (no network; for the tests)
#
# The config (written by scripts/runner-install-guard.sh) holds lines KEY=VALUE: REPO=owner/name, OWNER=login,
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

# 3. the owner's own start: push to dev, or a manual start on master
owner="$(lower "$OWNER")"
if [[ "$(lower "${GITHUB_ACTOR:-}")" == "$owner" && "$(lower "${GITHUB_TRIGGERING_ACTOR:-}")" == "$owner" ]] &&
   { [[ "${GITHUB_EVENT_NAME:-}" == push && "${GITHUB_REF:-}" == refs/heads/dev ]] ||
     [[ "${GITHUB_EVENT_NAME:-}" == workflow_dispatch && "${GITHUB_REF:-}" == refs/heads/master ]]; }; then
  if [[ "$WF_PATH" == .github/workflows/ci.yml ]]; then
    # Written next to the old one and renamed over it: a reader sees the old hash or the new one, never half of one.
    new="$(mktemp "$STATE_DIR/.trusted-ci.XXXXXX" 2>/dev/null)" && printf '%s\n' "$HASH" > "$new" && chmod 644 "$new" && mv -f -- "$new" "$trusted_file" \
      || { rm -f -- "${new:-}" 2>/dev/null; echo "$me: warning: couldn't store the trusted hash in $trusted_file" >&2; }
    allow "the owner's ${GITHUB_EVENT_NAME} on ${GITHUB_REF}; ci.yml $HASH is now the trusted one"
  fi
  allow "the owner's ${GITHUB_EVENT_NAME} on ${GITHUB_REF} ($WF_PATH; the trusted ci.yml hash is unchanged)"
fi

# 4. anybody else, or any other event: only the trusted ci.yml
[[ "$WF_PATH" == .github/workflows/ci.yml ]] || refuse "$WF_PATH is not .github/workflows/ci.yml (only the owner's own runs may use another workflow)"
[[ -e "$trusted_file" ]] || refuse "no trusted ci.yml hash yet: the owner's push to dev records it"
trusted="$(tr -d '\r\n' < "$trusted_file" 2>/dev/null || true)"
[[ "$trusted" =~ ^[0-9a-f]{64}$ ]] || refuse "the trusted hash file $trusted_file is unreadable"
[[ "$HASH" == "$trusted" ]] || refuse "ci.yml at $wsha differs from the one the owner last ran (sha256 $HASH, trusted $trusted)"
allow "ci.yml matches the trusted hash ($HASH)"
