# CI on your own machine (self-hosted gate)

GitHub's hosted runners have no Warcraft III, no map corpus and no Proton. So `.github/workflows/ci.yml` has two kinds of jobs:

| Job | Runs on | What |
|---|---|---|
| `windows`, `linux` | GitHub's machines, every push and pull request | the commit gate: types, unit tests, clippy, UI smoke, demo |
| `self-hosted-gate` | your Linux machine, label `w3proj-gate` | `node tests/gate.mjs corpus`: corpus round trip, hostile input, scripts against the World Editor's, `.wts` check, Rust and TS tests with nothing skipped, the app smoke test in Xvfb |

The self-hosted job is only the corpus tier, so nothing the hosted jobs do is repeated (the commit tier stays hosted).

## How the job is gated

All of these must hold, or the job doesn't run:

- `needs: [windows, linux]`: the hosted jobs have to pass first. This protects nothing; it only saves your machine's time.
- Event `push` or `workflow_dispatch`, or `pull_request` into `master` (never `pull_request_target`). A pull request of anybody but the owner waits for the owner's approval, and the job guard keeps it from changing `ci.yml` to skip that (see "Pull requests into master").
- Who started it decides the environment: the repository owner's own push runs at once, anybody else's push or re-run waits for the owner's approval (see "Approving").
- Pushes to `dev` only (only people with write access can push there); on `master` by a manual start only, or as a pull request into it. `master` is moved to a commit the job passed on `dev`: a second run for the same commit would only cancel the first, since one runner takes one job at a time.
- `github.repository == 'koneu/w3proj-studio'`: forks (which copy the workflow) never queue it.
- Repository variable `SELF_HOSTED_GATE == 'on'`: off until you switch it on.
- `environment:` `self-hosted-gate-owner` for the owner's own runs, `self-hosted-gate` (required reviewer) for everybody else's (see "Approving").
- `permissions: contents: read`, no secrets, `persist-credentials: false` (the checkout leaves no token on the machine), a 120-minute timeout, `concurrency` (a newer push cancels the older run of the same branch or pull request), and the workspace is reset at the start (`git clean`, only `target/` stays so cargo doesn't rebuild everything).

`app/scripts/ci-workflow.test.mjs` checks the gating text of the workflow and the scripts' `--dry-run`.

## Dedicated user (what the setup does)

The runner runs as its own Unix user (below: `w3runner`), as a systemd system service: it starts at boot, needs no login and no linger, and `systemctl status w3proj-gate-runner` works for the admin. `scripts/setup-runner-user.sh` does all of it in one root run (`--dry-run` prints every command first):

| Part | What changes on the machine |
|---|---|
| user | `useradd --system`, home `/var/lib/w3runner`, shell `nologin` (`sudo -u` still works) |
| runner folder | made for `--owner` (you), owned by `w3runner`; you keep read/write by ACL. Outside the repository: the script refuses otherwise |
| ACLs, traverse | `setfacl -m u:w3runner:x` on every parent folder of the runner, game and corpus folders that everybody can't enter already: the user can walk through, not list or read. The example path below (`/srv/…`) needs none; for the game, each folder of its path (under Steam: `…/steamapps/compatdata/<id>/pfx/drive_c/…`) |
| ACLs, read | `setfacl -R -m u:w3runner:rX` plus a default ACL (new files stay readable) on the game folder and the corpus. If the game is in a Steam prefix: also the Proton build named in `compatdata/<id>/config_info`, and that file. Read only: the user can't change your game or Steam |
| toolchain | Node 26 (nvm), Rust (rustup, the version of `rust-toolchain.toml`) and `tauri-driver`, all in `/var/lib/w3runner`, downloaded as that user; nvm's installer and rustup-init checksum-checked, the pins read from `scripts/setup-linux.sh`. No shell profile is edited; the job loads them itself. System packages (WebKitGTK, Xvfb, build tools) are only checked and listed (`scripts/setup-linux.sh` installs them) |
| runner | `scripts/setup-runner.sh` as that user: download (checksum), registration with label `w3proj-gate`, `.env` with `W3PROJ_GAME`, `W3PROJ_CORPUS`, `W3_GATE_SKIP_PREFIX=1` |
| job guard | `scripts/setup-runner-user.sh` (also alone: `--guard-only`): the job-started hook in a root-owned `job-guard/` in the runner folder, its state in `job-guard-state/`, the `.env` line (see "Job guard") |
| service | `/etc/systemd/system/w3proj-gate-runner.service`: `User=w3runner`, `NoNewPrivileges=yes`, `ProtectSystem=strict` with `ReadWritePaths=` the runner folder and the user's home, `PrivateTmp=yes`, its own `XDG_RUNTIME_DIR`. `ProtectHome` is off: the runner folder and the game are under `/home`, and `read-only`/`tmpfs` would freeze or hide them |

What it opened is recorded in `/var/lib/w3runner/.w3proj-runner-acl`; `--uninstall` takes it all off again (service, ACL entries, your home's old mode, the runner folder; the user itself only with `--remove-user`).

### Your home folder is probably open

On most systems `/home/<you>` is `drwxr-xr-x`: every local user, `w3runner` too, can already read your home. Without closing it a dedicated user **only protects against writes** to your files, not against reading your SSH keys, browser profiles and the like. `--close-home` runs `chmod o-rwx` on your home (the old mode is recorded and restored by `--uninstall`); `w3runner` then gets in only through the ACLs above. It is off by default because it can break other things: other local users and services that read your home (a web server serving from it, another account's backup, a file share) lose access. It uses `o-rwx`, not mode 700: `chmod 700` would also zero the ACL mask and with it the entries above.

### What the corpus tier needs of your session, and what the dedicated user gets

| Needs | How `w3runner` gets it |
|---|---|
| the game folder | `W3PROJ_GAME` in the runner's `.env` (`tests/gamepath.mjs` honours the variable before `.game-path`, so the job needs no file in the workspace); read access by ACL |
| the map corpus | `W3PROJ_CORPUS` in `.env` (the gate and `app-smoke` honour it; the default, `smoketest_maps` of the main checkout, isn't in the job's checkout); read access by ACL, or the runner's own copy (see "The runner's own corpus") |
| Proton build and prefix | `crates/backend/src/proton.rs` takes the prefix from the game's path (`compatdata/<id>/pfx`, Steam's, yours) and starts programs with `runinprefix` in it, which writes there (registry, Wine server). **`w3runner` can't write there, and there is no variable for an own prefix.** So the two smoke checks that run JassHelper through Proton, `vjassCheck` and `scriptGenerated`, can't run as another user. `W3_GATE_SKIP_PREFIX=1` (set by the setup) makes the gate leave exactly those two out and print a line saying so; run them by hand as yourself. Not changed in `proton.rs`: whether a fresh own prefix works without Steam was not verified |
| World Editor (we-drive) | not part of the corpus tier (`worldEditorReal` runs only with `--only`); it hardlinks the install, which needs write access, so it can't run as `w3runner` either |
| `script` step (generated scripts against the World Editor's) | reads the game's files through the CLI, no Proton: works with read access |
| Steam running | not needed |
| sccache | its `.cargo/config.toml` is local and git-ignored, so the job's checkout builds with plain rustc; `target/` stays between runs, so only the first run is slow |
| Xvfb and the GPU | the smoke test starts its own Xvfb and WebKitGTK renders in software there: no `video`/`render` group expected. Not verified until the first run |

## One-time steps

1. GitHub: the environments `self-hosted-gate` (you as required reviewer) and `self-hosted-gate-owner` (no reviewer, branches `dev` and `master`) exist (see "Approving"). Settings > Actions: require approval for all external contributors.
2. Machine: `scripts/setup-linux.sh` once as yourself (apt packages; the game started once from Steam). Then a registration token (valid an hour):

   ```sh
   export RUNNER_TOKEN=$(gh api -X POST repos/koneu/w3proj-studio/actions/runners/registration-token --jq .token)
   ```
3. One root command. Look first with `--dry-run`, then run it without:

   ```sh
   sudo --preserve-env=RUNNER_TOKEN scripts/setup-runner-user.sh --user w3runner \
     --dir /srv/w3proj-gate-runner --owner koneu \
     --game "<the Warcraft III folder>" --corpus "<smoketest_maps>" --dry-run
   ```

   Add `--close-home` to close your home (see above).

   The runner folder can't be inside your home: GitHub's runner must be able to list every folder above its own, and the runner's user must not list your home. The script refuses such a folder.
4. Switch the job on: `gh variable set SELF_HOSTED_GATE --body on`.

Without a dedicated user (not recommended): `scripts/setup-runner.sh --dir <folder outside the repository> --game … --corpus …` installs a systemd user service as yourself; `loginctl enable-linger $USER` keeps it running logged out. The Proton checks then run in your own prefix (leave `W3_GATE_SKIP_PREFIX` unset), but the job runs as you.

## Approving

Two environments decide who waits for a click. The job picks one by who started the run:

| Who started it | Environment | What happens |
|---|---|---|
| the repository owner: a push to `dev`, a manual start on `master`, an own pull request into `master` | `self-hosted-gate-owner`: no reviewer | runs at once |
| anybody else: a push to `dev` (write access), a pull request into `master`, or a run somebody else started again | `self-hosted-gate`: the owner as required reviewer | waits for the owner's approval |

Neither environment has a deployment branch rule: the job's `if:` decides the branches (a pull request runs on `refs/pull/<n>/merge`).

Approve a waiting run in the browser, or from the shell after reading the commit: `scripts/approve-gate.sh` (the newest waiting run of `ci.yml`; `--run <id>`, `--reject`, `--dry-run`).

### Pull requests into master

Contributors open pull requests against `master` (CONTRIBUTING.md). The hosted jobs run first (a fork's first pull requests also wait for "Approve and run", see below); then the self-hosted job waits in `self-hosted-gate` for you. **Approving runs the pull request's code on this machine** as the runner's user: its build scripts, tests and `npm` scripts, not only the workflow. Read the whole diff before you approve, as you would before merging. What it leaves behind (in `target/`, in the runner user's home) is there for the next runs. The job guard only guarantees that the approval can't be skipped: a pull request whose `ci.yml` differs from the one you last ran is refused before any step.

`master` requires the three checks before a merge (branch protection; a skipped job, such as on a documentation-only change or with the variable off, counts as passed):

```sh
gh api -X POST repos/<owner>/<repo>/branches/master/protection/required_status_checks/contexts -f 'contexts[]=self-hosted-gate'
```

Your own batches keep going over `dev`; `master` is moved to a commit that passed there (its checks are the commit's, so the push satisfies the protection). Two pull requests that each passed can still clash once both are merged: run the gate of the later one again after the first is merged, or merge them through `dev`.

What the environments alone don't close: a pull request or a pushed branch runs its **own** workflow file. Once approved (a fork's pull request) or pushed (somebody with write access), it could name the runner in a job without the reviewer environment, or change `ci.yml` itself. A personal repository has no runner groups to forbid that. The job guard below closes it.

## Job guard

The runner's job-started hook (the function `guard_hook` in `scripts/setup-runner-user.sh`, installed as `job-guard/runner-job-guard.sh`, set as `ACTIONS_RUNNER_HOOK_JOB_STARTED` in the runner's `.env`): the runner runs it before any step of a job, and a refusal fails the job before anything of it ran. It checks:

1. The repository is the configured one (`koneu/w3proj-studio`; a run in a fork, which copies the workflow, is refused. A pull request from a fork into this repository runs in this repository's name and goes on to the next checks).
2. It fetches the workflow file the job runs (`GITHUB_WORKFLOW_REF`, at the commit `GITHUB_WORKFLOW_SHA`) from `raw.githubusercontent.com`, without a token (no checkout exists yet), and takes its SHA-256. A failed fetch refuses.
3. The workflow is `.github/workflows/ci.yml`, for everybody, the owner included: no other workflow runs on the runner (a workflow file added in a pull request, even one merged unnoticed, never reaches it). The other workflows don't use the runner (`ci-workflow.test.mjs` checks that).
4. Started by the owner (`GITHUB_ACTOR` and `GITHUB_TRIGGERING_ACTOR` both the owner), as a push to `dev` or a manual start on `master`: allowed, and the hash of `ci.yml` becomes the **trusted hash**.
5. Anything else (somebody else, the owner on a pull request, a re-run by somebody else): allowed only with exactly the trusted hash. No trusted hash yet: refused.

So the reviewer environment can't be bypassed: a run of somebody else can only use the `ci.yml` the owner last ran, which picks the reviewed environment for them. A change to `ci.yml` from somebody else is refused until the owner pushes it to `dev` themselves. The trusted hash follows the owner's **last started** job, not the last green one: the hook runs before the job and can't see how a run ends.

The guard checks which workflow runs, not what the commit's code does: an approved run of somebody else's push runs their `npm` scripts, build scripts and tests on the machine. Read a non-owner's changes before approving, as before. An allowed job runs as the runner's user, which owns the runner folder (its `.env`, the runner itself): the guard protects against jobs it refuses, not against code you let run.

Each refusal prints one line saying why (in the job's "Set up runner" log). Every decision is appended to `job-guard-state/decisions.log` in the runner folder: time, repository, event, ref, actor, triggering actor, workflow, commit, hash, verdict and reason.

| Path in the runner folder | Owner | What |
|---|---|---|
| `job-guard/runner-job-guard.sh`, `job-guard/runner-job-guard.conf` | root, not writable by the runner's user | the hook, and its config (`REPO`, `OWNER`, `STATE_DIR`; parsed, never sourced) |
| `job-guard-state/trusted-ci.sha256`, `job-guard-state/decisions.log` | the runner's user | the trusted hash (written to a temporary file and renamed) and the log |

`scripts/setup-runner-user.sh` installs it. On a runner set up before the guard existed, or to install a changed hook, run (`--dry-run` prints the steps first):

```sh
sudo scripts/setup-runner-user.sh --guard-only --dry-run
sudo scripts/setup-runner-user.sh --guard-only
```

It reads the folder and user from the service, the repository from the runner's registration, writes the hook and writes the config, makes the state folder, sets the `.env` line and restarts the service (not while a job runs; then it says so). After that, push to `dev` once yourself to record the first trusted hash: until then every run but the owner's is refused. `scripts/runner-uninstall.sh --guard-only` (or `sudo scripts/setup-runner-user.sh --guard-only --uninstall`) takes it out again; the full uninstall deletes it with the runner folder. `app/scripts/ci-workflow.test.mjs` runs the hook's decisions offline (`--decide FILE --conf CONF`, and hook mode with a fake `curl`).

Still open:

- **A stolen login of the owner** pushes and runs like the owner, and moves the trusted hash.
- **An approved pull request's code** runs on the machine (see "Pull requests into master"): read it first. Also set Settings > Actions > General > "Require approval for all external contributors" (`gh api -X PUT repos/<owner>/<repo>/actions/permissions/fork-pr-contributor-approval -f approval_policy=all_external_contributors`) for the hosted jobs anyway.

The dedicated user and a closed home limit what any of these can reach.

## The runner's own corpus

The gate treats the map corpus as read-only and fails when anything in it changes during a run. With `W3PROJ_CORPUS` pointing at the main checkout's `smoketest_maps`, opening one of its projects in Studio (checkpoints, unsaved changes, caches) broke CI. So the runner reads its own copy:

```sh
sudo scripts/setup-runner-user.sh --corpus-copy --dry-run   # what it will do
sudo scripts/setup-runner-user.sh --corpus-copy             # the first time
scripts/setup-runner-user.sh --corpus-copy                  # later, without sudo: refresh after you changed smoketest_maps
```

The first run makes `/srv/w3proj-gate-corpus` (`--copy-to` for another place), owned by you and readable for everybody (no ACLs needed), copies `smoketest_maps` into it with `rsync --delete` (`--corpus` for another source), sets `W3PROJ_CORPUS` in the runner's `.env` to it and restarts the service. A refresh only copies again. Both refuse while a job runs, since a copy changed during a run fails it the same way. A gate started by hand reads the default copy too (`tests/corpuspath.mjs`; `W3PROJ_CORPUS` overrides it), and the script doesn't look for one: don't refresh while it runs. Nothing removes the copy for you: `rm -rf /srv/w3proj-gate-corpus` after uninstalling the runner.

## Stop, start, remove

Three scripts, run as yourself (they call sudo where needed; each has `--dry-run`):

| | |
|---|---|
| `scripts/runner-stop.sh` | The machine is yours: stops the runner and keeps it off, also after a restart. If a job is running on it right now it asks first (stopping cancels that job); `--wait` stops once the job is done, `--force` doesn't ask. |
| `scripts/runner-start.sh` | Starts it again; it runs in the background and with the machine. A job that waited meanwhile (up to 24 hours) is picked up. |
| `scripts/runner-uninstall.sh` | Removes it: the service, the registration on GitHub, the runner folder, the access it was given (ACLs, your home's old mode), and deletes the variable `SELF_HOSTED_GATE` so the CI job is skipped again. `--remove-user` also deletes the runner's user and its home (Node, Rust, caches). |

To only skip the job and leave the runner alone: `gh variable delete SELF_HOSTED_GATE`.

By hand, what the uninstall script runs:

```sh
export RUNNER_TOKEN=$(gh api -X POST repos/koneu/w3proj-studio/actions/runners/remove-token --jq .token)
sudo --preserve-env=RUNNER_TOKEN scripts/setup-runner-user.sh --user w3runner \
  --dir /srv/w3proj-gate-runner --owner koneu --uninstall
```

## No runner online

A queued job with no matching runner waits up to 24 hours, then fails; the workflow run stays "in progress" meanwhile. The hosted jobs stay green, but the run isn't finished. That's why the job is off until `SELF_HOSTED_GATE` is `on`: a skipped job counts as passing. Switch it off when the machine is away.

## How unsafe is it ungated

Ungated means: a self-hosted job that also runs for pull requests, or without these checks.

On a public repository anyone can open a pull request. A self-hosted job that runs for pull requests executes their code (their workflow file, their `npm` scripts, their build scripts, their tests) on your machine, as the runner's user. That user's files are theirs for the taking: your home folder, SSH keys, browser sessions, the game account's files, the local network (router, printers, other machines). The runner isn't a fresh VM: what a job leaves behind (a planted line in `~/.bashrc`, a background process, a changed `target/`) is still there for the next run, and the next legitimate run executes with it. GitHub's own advice is not to use self-hosted runners with public repositories for this reason.

What each gate closes:

- **Pull requests only after your approval:** strangers' code reaches the machine only through the reviewer environment, after you read it. Pushes to `dev` need write access. This is the one that matters.
- **Two environments:** the owner's push runs at once; a collaborator's push waits for the owner's approval. On their own they don't stop a collaborator's own workflow file (see "Approving").
- **The job guard** (see "Job guard"): anything but the owner's own runs must use the `ci.yml` the owner last ran, so the environments can't be left out.
- **Environment with a required reviewer:** even a pushed commit waits for a click, so a pushed commit from a stolen token can't start it unseen (unless that token can also approve).
- **`needs:`:** no protection by itself (a pull request can change the hosted jobs too); it only saves time.
- **"Require approval for fork pull request workflows":** a fork's pull request runs nothing at all, not even the hosted jobs, until you click "Approve and run": a first look before the reviewer environment.
- **`github.repository` check:** keeps forks from queueing the job (they can't use your runner anyway; a second lock).
- **A dedicated Unix user** (see above): limits the damage if something does run, to writes (always) and to reads (only with your home closed, `--close-home`). The cost: the ACLs, its own Node and Rust, and no JassHelper checks. A different machine or a VM is stronger still.

What stays open whatever you do:

- **Anyone with push rights** to `dev`/`master` (or who can merge a pull request) runs code on the machine: a merged pull request's code runs on the next owner push. Review before merging.
- **A compromised dependency** in `npm ci` or cargo runs on the machine in the job. This is the same as running the gate by hand today, only automatic.
- With a required reviewer, you are the last gate: the click approves the commit's code, so read the diff first.

Recommendation: the two environments, the job guard, approval for all external contributors' pull requests, a dedicated user with your home closed, the variable off whenever you don't expect the gate.
