#!/usr/bin/env bash
# Approves the waiting "self-hosted-gate" run of the CI workflow from the shell (the environment's required reviewer is you).
# Read the commit first: approving lets its code run on the runner's machine (docs/ci-self-hosted.md "Approving").
#
#   scripts/approve-gate.sh [--run ID] [--repo OWNER/NAME] [--reject] [--dry-run]
#
#   --run ID     the workflow run (default: the newest run of ci.yml that is waiting for approval).
#   --reject     reject instead of approve.
#   --dry-run    only print the calls; with --run and --repo nothing is asked of GitHub, without them the lookups still are.
# Needs `gh`, logged in as the reviewer.

set -euo pipefail

RUN_GIVEN=""; RUN=""; REPO=""; STATE=approved; DRY=0
while (( $# )); do
  case "$1" in
    --run) RUN="${2:?--run needs an id}"; RUN_GIVEN=1; shift ;;
    --repo) REPO="${2:?--repo needs OWNER/NAME}"; shift ;;
    --reject) STATE=rejected ;;
    --dry-run) DRY=1 ;;
    -h|--help) sed -n '2,12p' "$0"; exit 0 ;;
    *) echo "unknown option: $1 (see --help)" >&2; exit 2 ;;
  esac
  shift
done

die() { echo "approve-gate: $*" >&2; exit 1; }
if [[ -z "$REPO" ]]; then
  (( ! DRY )) || [[ -z "$RUN_GIVEN" ]] || die "--dry-run with --run needs --repo too"
  command -v gh >/dev/null || die "gh is missing; give --repo and --run with --dry-run to look at the call"
  REPO="$(gh repo view --json nameWithOwner --jq .nameWithOwner)"
fi
[[ "$REPO" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || die "--repo OWNER/NAME needed"
if [[ -z "$RUN" ]]; then
  RUN="$(gh run list --repo "$REPO" --workflow ci.yml --status waiting --limit 1 --json databaseId --jq '.[0].databaseId // empty')"
  [[ -n "$RUN" ]] || die "no run of ci.yml is waiting for approval"
fi
[[ "$RUN" =~ ^[0-9]+$ ]] || die "--run takes a number"
path="repos/$REPO/actions/runs/$RUN/pending_deployments"

if (( DRY )) && [[ -n "$RUN_GIVEN" ]]; then
  echo "would run: gh api $path (the environments waiting), then"
  echo "would run: gh api -X POST $path with {\"environment_ids\":[<ids>],\"state\":\"$STATE\",\"comment\":\"...\"}"
  exit 0
fi
command -v gh >/dev/null || die "gh is missing"

# The environments of this run that wait for a reviewer, and that this user may approve.
ids="$(gh api "$path" --jq '[.[] | select(.current_user_can_approve) | .environment.id] | join(",")')"
[[ -n "$ids" ]] || die "run $RUN has no environment waiting for you (already approved, or you aren't a reviewer)"
body="{\"environment_ids\":[$ids],\"state\":\"$STATE\",\"comment\":\"$STATE from scripts/approve-gate.sh\"}"
if (( DRY )); then
  echo "would run: gh api -X POST $path --input - <<< $body"
else
  printf '%s' "$body" | gh api -X POST "$path" --input - --jq '.[].environment.name' | sed "s/^/$STATE: /"
fi
