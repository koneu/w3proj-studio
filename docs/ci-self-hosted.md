# CI on your own machine (self-hosted gate)

GitHub's hosted runners have no Warcraft III, no map corpus and no Proton. So `.github/workflows/ci.yml` has two kinds of jobs:

| Job | Runs on | What |
|---|---|---|
| `windows`, `linux` | GitHub's machines, every push and pull request | the commit gate: types, unit tests, clippy, UI smoke, demo |
| `self-hosted-gate` | your Linux machine, label `w3proj-gate` | `node tests/gate.mjs corpus`: corpus round trip, hostile input, scripts against the World Editor's, `.wts` check, Rust and TS tests with nothing skipped, the app smoke test in Xvfb (incl. JassHelper through Proton) |

The self-hosted job is only the corpus tier, so nothing the hosted jobs do is repeated (the commit tier stays hosted).

## How the job is gated

All of these must hold, or the job doesn't run:

- `needs: [windows, linux]`: the hosted jobs have to pass first. This protects nothing; it only saves your machine's time.
- Event `push` or `workflow_dispatch`, never `pull_request` / `pull_request_target`. Code from a pull request never reaches the machine.
- Branch `dev` or `master` only (only people with write access can push there).
- `github.repository == 'koneu/w3proj-studio'`: forks (which copy the workflow) never queue it.
- Repository variable `SELF_HOSTED_GATE == 'on'`: off until you switch it on (see below).
- `environment: self-hosted-gate`: with a required reviewer, a run waits for your click.
- `permissions: contents: read`, no secrets, `persist-credentials: false` (the checkout leaves no token on the machine), a 120-minute timeout, `concurrency` (a newer push cancels the older run), and the workspace is reset at the start (`git clean`, only `target/` stays so cargo doesn't rebuild everything).

`app/scripts/ci-workflow.test.mjs` checks the gating text of the workflow.

## One-time steps

1. On GitHub: Settings > Environments > New environment `self-hosted-gate`. Optional: "Required reviewers" = you (every run then waits for an approval; without it the job starts by itself once the variable is on), and "Deployment branches" = `dev`, `master`.
2. Settings > Actions > General: "Approval for running fork pull request workflows" = require approval for all outside collaborators (useful anyway).
3. On the machine (as the user the runner should run as): `scripts/setup-linux.sh` (Node 26 via nvm, Rust, apt packages, game folder), and the game started once from Steam so the Proton prefix exists.
4. Make a registration token (it expires in an hour): `RUNNER_TOKEN=$(gh api -X POST repos/koneu/w3proj-studio/actions/runners/registration-token --jq .token)`
5. `scripts/setup-runner.sh --dir ~/w3proj-gate-runner --game /path/to/Warcraft\ III --corpus /path/to/smoketest_maps` (try `--dry-run` first). It refuses a folder inside the repository. It downloads the pinned runner (checksum checked), registers it with the label `w3proj-gate`, and installs a systemd user service. For it to run while you are logged out: `loginctl enable-linger $USER`.
6. Switch the job on: Settings > Secrets and variables > Actions > Variables > `SELF_HOSTED_GATE` = `on`. Or `gh variable set SELF_HOSTED_GATE --body on`.

## Stop and remove

- Pause: set `SELF_HOSTED_GATE` to anything else (`gh variable delete SELF_HOSTED_GATE`), or `systemctl --user stop w3proj-gate-runner`.
- Remove: `RUNNER_TOKEN=$(gh api -X POST repos/koneu/w3proj-studio/actions/runners/remove-token --jq .token) scripts/setup-runner.sh --dir ~/w3proj-gate-runner --uninstall`. It stops and deletes the service, unregisters the runner and deletes the folder (only one the script made).

## No runner online

A queued job with no matching runner waits up to 24 hours, then fails; the run stays "in progress" meanwhile. Because the hosted jobs are separate jobs, they stay green, but the workflow run as a whole isn't finished. That's why the job is off until `SELF_HOSTED_GATE` is `on`: a skipped job counts as passing. Switch it off when the machine is away.

## How unsafe is it ungated

Ungated means: a self-hosted job that also runs for pull requests, or without a reviewer.

On a public repository anyone can open a pull request. A self-hosted job that runs for pull requests executes their code (their workflow file, their `npm` scripts, their build scripts, their tests) on your machine, as the runner's user. That user's files are theirs for the taking: your home folder, SSH keys, browser sessions, the game account's files, the local network (router, printers, other machines). The runner isn't a fresh VM: what a job leaves behind (a planted file in `~/.bashrc`, a started background process, a changed `target/`) is still there for the next run, and the next legitimate run executes with it. GitHub's own advice is not to use self-hosted runners with public repositories for this reason.

What each gate closes:

- **No `pull_request` trigger:** strangers' code never reaches the machine. Only people with write access can push to `dev` or `master`. This is the one that matters.
- **Environment with a required reviewer:** even a pushed commit waits for your click, so a compromised collaborator account or a stolen token can't start it unseen.
- **`needs:`:** no protection by itself (a pull request can change the hosted jobs too); it only saves time.
- **"Require approval for fork pull request workflows":** irrelevant once `pull_request` isn't a trigger of the self-hosted job, but still worth setting for the hosted jobs.
- **`github.repository` check:** keeps forks from queueing the job on your runner (they can't use it anyway, as runners belong to one repository; it is a second lock).
- **A dedicated Unix user** (e.g. `w3gate`, no sudo, home folder not readable by your own user): limits the damage if something does run. The cost: that user needs read access to the game folder and the corpus, its own Proton prefix (the game started once from Steam as that user) and its own nvm/Rust. A different machine or a VM is stronger still.

What stays open whatever you do:

- **Anyone with push rights** to `dev`/`master` (or who can merge a pull request) runs code on the machine: a merged pull request's code runs on the next push. Review before merging.
- **A compromised dependency** in `npm ci` or cargo runs on the machine in the job. This is the same as running the gate by hand today, only automatic.
- With a required reviewer, you are the last gate: the click approves the commit's code, so read the diff first.

Recommendation: environment with yourself as reviewer, the variable off whenever you don't expect the gate, and a dedicated user if the machine holds anything you'd miss.
