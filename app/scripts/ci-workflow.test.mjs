import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The tests start in app/ (npm test; it runs a copy of this file, so not its own folder) or at the repository's root
// (`node --test app/scripts/ci-workflow.test.mjs`).
const repo = existsSync(join(process.cwd(), ".github")) ? process.cwd() : join(process.cwd(), "..");
const workflows = join(repo, ".github", "workflows");
// Line ends as in the repository: a Windows checkout may give \r\n, which the patterns below don't expect.
const read = (path) => readFileSync(path, "utf8").replace(/\r\n/g, "\n");
const ci = read(join(workflows, "ci.yml"));

/** The text of one job of ci.yml: from its two-space key to the next job (no YAML parser in the repository). */
function job(name) {
  const m = new RegExp(`^  ${name}:\\n([\\s\\S]*?)(?=^  [A-Za-z0-9_-]+:\\n|(?![\\s\\S]))`, "m").exec(ci);
  assert.ok(m, `job ${name} in ci.yml`);
  return m[1];
}

test("the self-hosted job is gated: needs, event, branch, repository, variable, environment", () => {
  const j = job("self-hosted-gate");
  assert.match(j, /^ {4}needs: \[windows, linux\]$/m);
  assert.match(j, /^ {4}runs-on: \[self-hosted, linux, w3proj-gate\]$/m);
  // Two environments: the owner's own runs go to the one without a reviewer, everybody else's to the reviewed one.
  assert.ok(j.includes("    environment: ${{ (github.actor == github.repository_owner && github.triggering_actor == github.repository_owner) && 'self-hosted-gate-owner' || 'self-hosted-gate' }}\n"), "the environment is chosen by who started the run");
  assert.match(j, /^ {6}contents: read$/m);
  assert.match(j, /cancel-in-progress: true/);
  assert.match(j, /^ {4}timeout-minutes: \d+$/m);
  const cond = j.slice(j.indexOf("if:"), j.indexOf("runs-on:"));
  for (const part of ["github.repository == 'koneu/w3proj-studio'", "vars.SELF_HOSTED_GATE == 'on'", "(github.ref == 'refs/heads/dev' || (github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/master'))"]) {
    assert.ok(cond.includes(part), `the if: has ${part}`);
  }
  // Pull requests: only those into master, and only through the environments (the runner's job guard keeps a pull
  // request from changing ci.yml to leave them out).
  assert.ok(cond.includes("(github.event_name == 'pull_request' && github.base_ref == 'master')"), "pull requests into master");
  assert.equal(cond.match(/pull_request/g)?.length, 1, "no other pull request event in the if:");
  assert.ok(!/pull_request_target/.test(cond));
  assert.match(j, /^ {6}group: self-hosted-gate-\$\{\{ github\.event\.pull_request\.number \|\| github\.ref \}\}$/m, "one run per pull request or branch");
  assert.match(j, /persist-credentials: false/);
  assert.ok(!/secrets\./.test(j), "no secret reaches the job");
});

test("nothing else in the workflows may run on a self-hosted runner, and none on pull_request_target", () => {
  for (const f of readdirSync(workflows).filter((n) => /\.ya?ml$/.test(n))) {
    const text = read(join(workflows, f));
    assert.ok(!/pull_request_target/.test(text), `${f}: no pull_request_target`);
    const hits = text.match(/self-hosted/g)?.length ?? 0;
    if (f !== "ci.yml") assert.equal(hits, 0, `${f}: no self-hosted runner`);
  }
  // Control: the hosted jobs of ci.yml run on GitHub's machines.
  assert.ok(!/self-hosted/.test((job("windows") + job("linux")).replace(/^\s*#.*$/gm, "")));
});

test("the self-hosted job runs a tier gate.mjs has, and the hosted Linux job doesn't run it", () => {
  const j = job("self-hosted-gate");
  const tier = /node tests\/gate\.mjs (\w+)/.exec(j)?.[1];
  assert.ok(tier, "the job runs the gate with a tier");
  const gate = read(join(repo, "tests", "gate.mjs"));
  assert.match(gate, new RegExp(`^  ${tier}: \\["${tier}"\\],$`, "m"));
  assert.match(job("linux"), /node tests\/gate\.mjs\s*$/m, "hosted Linux runs the commit tier");
});

test("pinned actions in the self-hosted job are the ones the hosted jobs use", () => {
  const pins = (t) => new Set(t.match(/uses: [^\s]+@[0-9a-f]{40}/g));
  const hosted = pins(job("linux") + job("windows"));
  const self = pins(job("self-hosted-gate"));
  assert.ok(self.size > 0);
  for (const p of self) assert.ok(hosted.has(p) || p.includes("upload-artifact"), `${p} is pinned like elsewhere`);
  assert.ok(!/uses: [^\s@]+@(?![0-9a-f]{40})/.test(job("self-hosted-gate")), "no unpinned action");
});

test("setup-runner.sh refuses a runner folder inside the repository, and --dry-run changes nothing", { skip: process.platform === "win32" }, () => {
  const script = join(repo, "scripts", "setup-runner.sh");
  const inside = spawnSync("bash", [script, "--dir", join(repo, "runner-inside"), "--dry-run"], { encoding: "utf8" });
  assert.equal(inside.status, 1);
  assert.match(inside.stderr, /inside the repository/);
  const above = spawnSync("bash", [script, "--dir", join(repo, ".."), "--dry-run"], { encoding: "utf8" });
  assert.equal(above.status, 1);
  assert.match(above.stderr, /contains the repository|too broad/);
  // Control: a folder elsewhere passes, and says what it would do.
  const outside = spawnSync("bash", [script, "--dir", join("/", "tmp", "w3proj-runner-dry-run-test"), "--repo", "o/r", "--dry-run"], { encoding: "utf8", env: { ...process.env, RUNNER_TOKEN: "t" } });
  assert.equal(outside.status, 0, outside.stderr);
  assert.match(outside.stdout, /would download .*actions-runner-linux-.*sha256/);
  assert.match(outside.stdout, /--labels w3proj-gate/);
  assert.ok(!outside.stdout.includes("RUNNER_TOKEN=t") && !/ t( |$)/m.test(outside.stdout.replace("<RUNNER_TOKEN>", "")), "the token is not printed");
});

// A user name no machine has: the dry run's text depends on whether the user exists (on the machine that runs the real
// runner, w3runner does).
const NOBODY = "w3runner-dry-test";

test("setup-runner-user.sh refuses a runner folder inside the owner's home (the runner must list every folder above its own)", { skip: process.platform === "win32" || !process.env.HOME || !process.env.USER }, () => {
  const user = join(repo, "scripts", "setup-runner-user.sh");
  const r = spawnSync("bash", [user, "--user", NOBODY, "--dir", join(process.env.HOME, "w3proj-runner-in-home"), "--owner", process.env.USER, "--dry-run"], { encoding: "utf8", env: { ...process.env, RUNNER_TOKEN: "t" } });
  assert.notEqual(r.status, 0, "refused");
  assert.match(r.stdout + r.stderr, /is inside .*: the runner must be able to list every folder above its own/);
});

test("setup-runner-user.sh and approve-gate.sh only print with --dry-run, and the user script keeps its guards", { skip: process.platform === "win32" }, () => {
  const user = join(repo, "scripts", "setup-runner-user.sh");
  const dry = spawnSync("bash", [user, "--user", NOBODY, "--dir", join("/", "tmp", "w3proj-runner-user-dry"), "--owner", "root", "--close-home", "--dry-run"], { encoding: "utf8", env: { ...process.env, RUNNER_TOKEN: "secret-token" } });
  assert.equal(dry.status, 0, dry.stderr);
  for (const part of ["useradd --system", `--home-dir /var/lib/${NOBODY}`, "--shell /usr/sbin/nologin", "chmod o-rwx", `User=${NOBODY}`, "NoNewPrivileges=yes", "ProtectSystem=strict", "PrivateTmp=yes", "W3_GATE_SKIP_PREFIX=1", "systemctl enable --now"]) {
    assert.ok(dry.stdout.includes(part), `the dry run shows ${part}`);
  }
  assert.ok(!dry.stdout.includes("secret-token"), "the token is not printed");
  // Control: without --close-home the home folder is left alone; inside the repository it refuses; --user can't be root.
  const open = spawnSync("bash", [user, "--user", NOBODY, "--dir", join("/", "tmp", "w3proj-runner-user-dry"), "--owner", "root", "--dry-run"], { encoding: "utf8", env: { ...process.env, RUNNER_TOKEN: "t" } });
  assert.ok(!open.stdout.includes("chmod o-rwx"));
  const inside = spawnSync("bash", [user, "--user", NOBODY, "--dir", join(repo, "r"), "--owner", "root", "--dry-run"], { encoding: "utf8" });
  assert.equal(inside.status, 1);
  assert.match(inside.stderr, /inside the repository/);
  const asRoot = spawnSync("bash", [user, "--user", "root", "--dir", join("/", "tmp", "x"), "--owner", "root", "--dry-run"], { encoding: "utf8" });
  assert.equal(asRoot.status, 1);
  const approve = spawnSync("bash", [join(repo, "scripts", "approve-gate.sh"), "--run", "123", "--repo", "o/r", "--dry-run"], { encoding: "utf8" });
  assert.equal(approve.status, 0, approve.stderr);
  assert.match(approve.stdout, /actions\/runs\/123\/pending_deployments/);
});

test("runner-stop, runner-start and runner-uninstall parse, explain themselves and refuse what they don't know", { skip: process.platform === "win32" }, () => {
  for (const name of ["runner-stop.sh", "runner-start.sh", "runner-uninstall.sh", "setup-runner-user.sh"]) {
    const script = join(repo, "scripts", name);
    assert.equal(spawnSync("bash", ["-n", script]).status, 0, `${name} parses`);
    const help = spawnSync("bash", [script, "--help"], { encoding: "utf8" });
    assert.equal(help.status, 0, `${name} --help`);
    assert.match(help.stdout, /--dry-run/, `${name} has a dry run`);
    assert.equal(spawnSync("bash", [script, "--no-such-option"], { encoding: "utf8" }).status, 2, `${name} refuses an unknown option`);
  }
  // Stopping asks before it cancels a running job, and the uninstall asks before it removes anything.
  assert.match(read(join(repo, "scripts", "runner-stop.sh")), /A job is running on the runner right now\. Stop anyway and cancel it\? \[y\/N\]/);
  assert.match(read(join(repo, "scripts", "runner-uninstall.sh")), /read -r -p "Remove \$what\? \[y\/N\] "/);
});

test("documentation-only changes skip the heavy jobs: windows and linux wait for `changes`, `docs` runs instead", () => {
  for (const name of ["windows", "linux"]) {
    const j = job(name);
    assert.match(j, /^ {4}needs: changes$/m, `${name} needs changes`);
    assert.match(j, /^ {4}if: needs\.changes\.outputs\.code == 'true'$/m, `${name} runs on code changes only`);
  }
  assert.match(job("docs"), /^ {4}if: needs\.changes\.outputs\.code != 'true'$/m);
  assert.match(job("docs"), /npm test -- scripts\/docs-links\.test\.mjs/);
  const c = job("changes");
  // What it can't tell counts as code: the default is true, and only a readable, short file list of documentation turns it off.
  assert.match(c, /code=true\n/);
  assert.ok(c.includes("grep -qvE '^docs/|^LICENSE$|\\.md$'"), "the documentation paths");
  assert.ok(!/secrets\./.test(c), "no secret");
});

// ---- the runner's job-started hook (guard_hook in scripts/setup-runner-user.sh), offline -----------------------------------
// The hook lives inside setup-runner-user.sh (guard_hook, a quoted here-document); the tests run that text.
const guardScript = (() => {
  const text = read(join(repo, "scripts", "setup-runner-user.sh"));
  const m = /^  cat <<'GUARD_HOOK'\n([\s\S]*?)\nGUARD_HOOK$/m.exec(text);
  assert.ok(m, "setup-runner-user.sh holds the hook between cat <<'GUARD_HOOK' and GUARD_HOOK");
  const file = join(mkdtempSync(join(tmpdir(), "w3-guard-hook-")), "runner-job-guard.sh");
  writeFileSync(file, `${m[1]}\n`);
  return file;
})();
const noBash = process.platform === "win32";
const SHA = "0123456789abcdef0123456789abcdef01234567";
const sha256 = (text) => createHash("sha256").update(text).digest("hex");

/** A fresh guard: its config, an empty state folder, and a way to run it in --decide mode with a workflow's content. */
function guardSetup() {
  const root = mkdtempSync(join(tmpdir(), "w3-job-guard-"));
  const state = join(root, "state");
  const conf = join(root, "runner-job-guard.conf");
  // CRLF and a comment line in the config: the hook must parse the values, not source the file.
  writeFileSync(conf, `# test\r\nREPO=koneu/w3proj-studio\r\nOWNER=koneu\r\nSTATE_DIR=${state}\r\n`);
  spawnSync("mkdir", ["-p", state]);
  // Only PATH from this process: CI sets GITHUB_* of its own, which must not reach the hook under test.
  const envOf = (vars) => ({ PATH: process.env.PATH, ...vars });
  const decide = (vars, content) => {
    const file = join(root, `content-${Math.random().toString(36).slice(2)}.yml`);
    writeFileSync(file, content);
    return spawnSync("bash", [guardScript, "--decide", file, "--conf", conf], { encoding: "utf8", env: envOf(vars) });
  };
  const trusted = () => (existsSync(join(state, "trusted-ci.sha256")) ? read(join(state, "trusted-ci.sha256")).trim() : null);
  const log = () => (existsSync(join(state, "decisions.log")) ? read(join(state, "decisions.log")).trim().split("\n") : []);
  return { root, state, conf, envOf, decide, trusted, log, done: () => rmSync(root, { recursive: true, force: true }) };
}

/** The variables the runner gives the hook for a run of `workflow` at SHA. */
function runEnv({ actor = "koneu", triggering = actor, event = "push", ref = "refs/heads/dev", repository = "koneu/w3proj-studio", workflow = ".github/workflows/ci.yml" } = {}) {
  return { GITHUB_REPOSITORY: repository, GITHUB_ACTOR: actor, GITHUB_TRIGGERING_ACTOR: triggering, GITHUB_EVENT_NAME: event, GITHUB_REF: ref, GITHUB_WORKFLOW_REF: `${repository}/${workflow}@${ref}`, GITHUB_WORKFLOW_SHA: SHA };
}

test("job guard: the owner's push to dev is allowed and records ci.yml's hash; others then need that exact ci.yml", { skip: noBash }, () => {
  const g = guardSetup();
  try {
    const trustedCi = "name: CI\njobs: {}\n";
    // Before any owner run there is no trusted hash: everybody else is refused.
    const early = g.decide(runEnv({ actor: "someone" }), trustedCi);
    assert.equal(early.status, 1);
    assert.match(early.stderr, /refused: no trusted ci\.yml hash yet/);

    const owner = g.decide(runEnv(), trustedCi);
    assert.equal(owner.status, 0, owner.stderr);
    assert.match(owner.stdout, /allowed: the owner's push on refs\/heads\/dev/);
    assert.equal(g.trusted(), sha256(trustedCi), "the owner's ci.yml is the trusted one");

    // GitHub logins compare without case, as the workflow's own expressions do.
    assert.equal(g.decide(runEnv({ actor: "KoNeu", repository: "KoNeu/w3proj-studio" }), trustedCi).status, 0);

    const same = g.decide(runEnv({ actor: "someone" }), trustedCi);
    assert.equal(same.status, 0, same.stderr);
    assert.match(same.stdout, /allowed: ci\.yml matches the trusted hash/);

    const edited = g.decide(runEnv({ actor: "someone" }), trustedCi.replace("{}", "{ x: 1 }"));
    assert.equal(edited.status, 1);
    assert.match(edited.stderr, /refused: ci\.yml at [0-9a-f]{40} differs from the one the owner last ran/);
    assert.equal(edited.stderr.trim().split("\n").length, 1, "one line says why");

    const other = g.decide(runEnv({ actor: "someone", workflow: ".github/workflows/mine.yml" }), trustedCi);
    assert.equal(other.status, 1);
    assert.match(other.stderr, /refused: \.github\/workflows\/mine\.yml is not \.github\/workflows\/ci\.yml/);
    // Not even the owner's push runs another workflow (one added in a pull request and merged unnoticed), and it
    // leaves the trusted hash alone.
    const ownerOther = g.decide(runEnv({ workflow: ".github/workflows/mine.yml" }), "name: mine\n");
    assert.equal(ownerOther.status, 1);
    assert.match(ownerOther.stderr, /refused: \.github\/workflows\/mine\.yml is not \.github\/workflows\/ci\.yml \(no other workflow runs on this runner\)/);
    assert.equal(g.trusted(), sha256(trustedCi));

    // A fork's pull request: the trusted ci.yml, but the run belongs to another repository.
    const fork = g.decide(runEnv({ actor: "someone", event: "pull_request", ref: "refs/pull/7/merge", repository: "someone/w3proj-studio" }), trustedCi);
    assert.equal(fork.status, 1);
    assert.match(fork.stderr, /refused: repository someone\/w3proj-studio is not koneu\/w3proj-studio/);

    // Somebody's pull request into master (GitHub names the base repository for it): the trusted ci.yml runs (the
    // reviewer environment still waits for the owner), a changed one doesn't.
    const pr = g.decide(runEnv({ actor: "someone", event: "pull_request", ref: "refs/pull/9/merge" }), trustedCi);
    assert.equal(pr.status, 0, pr.stderr);
    assert.match(pr.stdout, /allowed: ci\.yml matches the trusted hash/);
    assert.equal(g.decide(runEnv({ actor: "someone", event: "pull_request", ref: "refs/pull/9/merge" }), trustedCi.replace("{}", "{ x: 1 }")).status, 1, "a pull request that changes ci.yml");

    // The owner on a pull_request (or a re-run somebody else started) gets the rule for everybody else.
    const ownerPr = g.decide(runEnv({ event: "pull_request", ref: "refs/pull/8/merge" }), "name: CI\nchanged: true\n");
    assert.equal(ownerPr.status, 1);
    assert.match(ownerPr.stderr, /differs from the one the owner last ran/);
    assert.equal(g.decide(runEnv({ triggering: "someone" }), "name: CI\nchanged: true\n").status, 1, "an owner's push re-run by somebody else");
    assert.equal(g.decide(runEnv({ ref: "refs/heads/feature" }), "name: CI\nchanged: true\n").status, 1, "the owner's push to another branch");
    assert.equal(g.trusted(), sha256(trustedCi), "none of these moved the trusted hash");
    // Control: the owner's manual start on master moves it.
    assert.equal(g.decide(runEnv({ event: "workflow_dispatch", ref: "refs/heads/master" }), "name: CI\nv: 2\n").status, 0);
    assert.equal(g.trusted(), sha256("name: CI\nv: 2\n"));

    // Every decision is logged, one line each, with the verdict.
    const log = g.log();
    assert.equal(log.length, 14);
    assert.match(log[0], /^time=\S+ repo=koneu\/w3proj-studio event=push ref=refs\/heads\/dev actor=someone triggering_actor=someone workflow=\.github\/workflows\/ci\.yml sha=[0-9a-f]{40} sha256=[0-9a-f]{64} verdict=refused reason=\S+$/);
    assert.match(log[1], /verdict=allowed/);
    assert.match(log[1], new RegExp(`sha256=${sha256(trustedCi)}`));
  } finally {
    g.done();
  }
});

test("job guard: an unreadable trusted hash and a bad config refuse; values from the job can't break the log line", { skip: noBash }, () => {
  const g = guardSetup();
  try {
    writeFileSync(join(g.state, "trusted-ci.sha256"), "not a hash\n");
    const r = g.decide(runEnv({ actor: "someone" }), "x");
    assert.equal(r.status, 1);
    assert.match(r.stderr, /refused: the trusted hash file .* is unreadable/);
    // A trusted hash written with CRLF (edited by hand on Windows) still counts.
    writeFileSync(join(g.state, "trusted-ci.sha256"), `${sha256("x")}\r\n`);
    assert.equal(g.decide(runEnv({ actor: "someone" }), "x").status, 0);
    const injected = g.decide({ ...runEnv({ actor: "someone" }), GITHUB_REF: "refs/heads/dev\nverdict=allowed" }, "y");
    assert.equal(injected.status, 1);
    assert.equal(g.log().length, 3, "the line break became part of one log line");
    writeFileSync(g.conf, "REPO=koneu/w3proj-studio\n");
    const bad = g.decide(runEnv(), "x");
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /refused: config .* lacks REPO, OWNER or STATE_DIR/);
    // Hook mode reads only the config next to the script.
    assert.equal(spawnSync("bash", [guardScript, "--conf", g.conf], { encoding: "utf8", env: g.envOf(runEnv()) }).status, 2);
  } finally {
    g.done();
  }
});

test("job guard, hook mode: fetches the workflow at GITHUB_WORKFLOW_SHA, and a failed fetch refuses", { skip: noBash }, () => {
  const g = guardSetup();
  try {
    // The hook as installed: the script with its config next to it, and a fake curl that answers or fails.
    const hookDir = join(g.root, "job-guard");
    spawnSync("mkdir", ["-p", hookDir, join(g.root, "bin")]);
    copyFileSync(guardScript, join(hookDir, "runner-job-guard.sh"));
    copyFileSync(g.conf, join(hookDir, "runner-job-guard.conf"));
    const served = join(g.root, "served.yml");
    const urls = join(g.root, "urls");
    const curl = join(g.root, "bin", "curl");
    writeFileSync(curl, `#!/usr/bin/env bash\nout=""; url=""\nwhile (( $# )); do case "$1" in -o) out="$2"; shift ;; https://*) url="$1" ;; esac; shift; done\nprintf '%s\\n' "$url" >> "${urls}"\n[[ -f "${served}" ]] || exit 22\ncp "${served}" "$out"\n`);
    chmodSync(curl, 0o755);
    const hook = (vars) => spawnSync("bash", [join(hookDir, "runner-job-guard.sh")], { encoding: "utf8", env: { ...g.envOf(vars), PATH: `${join(g.root, "bin")}:${process.env.PATH}` } });

    const failed = hook(runEnv());
    assert.equal(failed.status, 1);
    assert.match(failed.stderr, /refused: couldn't fetch \.github\/workflows\/ci\.yml at [0-9a-f]{40} from GitHub/);
    assert.equal(g.trusted(), null, "a failed fetch records nothing, not even for the owner");

    writeFileSync(served, "name: CI\r\non: push\r\n");
    const ok = hook(runEnv());
    assert.equal(ok.status, 0, ok.stderr);
    assert.equal(g.trusted(), sha256("name: CI\r\non: push\r\n"), "the hash is of the fetched bytes as they are");
    assert.deepEqual(read(urls).trim().split("\n").at(-1), `https://raw.githubusercontent.com/koneu/w3proj-studio/${SHA}/.github/workflows/ci.yml`);
    assert.equal(hook(runEnv({ actor: "someone" })).status, 0, "somebody else's run of the same file");
  } finally {
    g.done();
  }
});

test("setup-runner-user.sh --guard-only puts the hook in a root-owned folder, its state in the runner user's, and the .env line", { skip: noBash }, () => {
  const script = join(repo, "scripts", "setup-runner-user.sh");
  // w3runner may exist on this machine (the real runner's): --dry-run doesn't look the user up.
  const dry = spawnSync("bash", [script, "--guard-only", "--dir", "/srv/w3-guard-dry", "--user", "w3runner", "--repo", "koneu/w3proj-studio", "--no-restart", "--dry-run"], { encoding: "utf8" });
  assert.equal(dry.status, 0, dry.stderr);
  const out = dry.stdout.replace(/\r\n/g, "\n");
  assert.match(out, /would run: install -d -o root -g root -m 755 -- \/srv\/w3-guard-dry\/job-guard\n/);
  assert.match(out, /would write \/srv\/w3-guard-dry\/job-guard\/runner-job-guard\.sh\.new:\n\s+\| #!\/usr\/bin\/env bash\n/);
  assert.match(out, /would run: chown root:root -- \/srv\/w3-guard-dry\/job-guard\/runner-job-guard\.sh\.new\nwould run: chmod 755 -- \S+\nwould run: mv -f -- \S+runner-job-guard\.sh\.new \/srv\/w3-guard-dry\/job-guard\/runner-job-guard\.sh\n/);
  assert.match(out, /\| REPO=koneu\/w3proj-studio\n\s+\| OWNER=koneu\n\s+\| STATE_DIR=\/srv\/w3-guard-dry\/job-guard-state\n/);
  assert.match(out, /would run: install -d -o w3runner -g w3runner -m 755 -- \/srv\/w3-guard-dry\/job-guard-state\n/);
  assert.match(out, /would set in \/srv\/w3-guard-dry\/\.env: ACTIONS_RUNNER_HOOK_JOB_STARTED=\/srv\/w3-guard-dry\/job-guard\/runner-job-guard\.sh\n/);
  assert.ok(!/systemctl restart/.test(out), "--no-restart");
  assert.ok(!/useradd|config\.sh|systemctl enable/.test(out), "--guard-only touches nothing but the guard");
  const remove = spawnSync("bash", [script, "--guard-only", "--uninstall", "--dir", "/srv/w3-guard-dry", "--user", "w3runner", "--no-restart", "--dry-run"], { encoding: "utf8" });
  assert.equal(remove.status, 0, remove.stderr);
  assert.match(remove.stdout, /would take ACTIONS_RUNNER_HOOK_JOB_STARTED out of/);
  assert.match(remove.stdout, /rm -rf -- \/srv\/w3-guard-dry\/job-guard \/srv\/w3-guard-dry\/job-guard-state/);
  assert.ok(!/userdel|systemctl disable/.test(remove.stdout), "removing the guard leaves the runner");
  // The full setup installs it too.
  const setup = spawnSync("bash", [script, "--user", NOBODY, "--dir", join("/", "tmp", "w3proj-runner-user-dry"), "--owner", "root", "--repo", "koneu/w3proj-studio", "--dry-run"], { encoding: "utf8", env: { ...process.env, RUNNER_TOKEN: "t" } });
  assert.equal(setup.status, 0, setup.stderr);
  assert.match(setup.stdout, /ACTIONS_RUNNER_HOOK_JOB_STARTED=\/tmp\/w3proj-runner-user-dry\/job-guard\/runner-job-guard\.sh/);
});

test("setup-runner-user.sh --corpus-copy gives the runner its own copy of the corpus and points W3PROJ_CORPUS at it", { skip: noBash }, () => {
  const script = join(repo, "scripts", "setup-runner-user.sh");
  const root = mkdtempSync(join(tmpdir(), "w3-corpus-copy-"));
  try {
    const corpus = join(root, "corpus"), copy = join(root, "copy"), runner = join(root, "runner");
    mkdirSync(corpus); mkdirSync(runner);
    writeFileSync(join(corpus, "a.w3x"), "map");
    // The user may not exist here (NOBODY): a dry run doesn't look it up, and no job of it can be running.
    const args = ["--corpus-copy", "--corpus", corpus, "--copy-to", copy, "--dir", runner, "--user", NOBODY, "--no-restart"];
    const dry = spawnSync("bash", [script, ...args, "--dry-run"], { encoding: "utf8" });
    assert.equal(dry.status, 0, dry.stderr);
    const out = dry.stdout.replace(/\r\n/g, "\n");
    assert.ok(out.includes(`install -d -o`) && out.includes(`-m 755 -- ${copy}\n`), out);
    assert.ok(out.includes(`rsync -a --delete --chmod=D755\\,F644 -- ${corpus}/ ${copy}/`), "copies with --delete, world-readable");
    assert.ok(out.includes(`would set in ${join(runner, ".env")}: W3PROJ_CORPUS=${copy}`));
    assert.ok(!/systemctl restart/.test(out), "--no-restart");
    assert.ok(!existsSync(copy), "a dry run copies nothing");
    // The copy can't sit inside the corpus, nor be the corpus.
    const inside = spawnSync("bash", [script, "--corpus-copy", "--corpus", corpus, "--copy-to", join(corpus, "x"), "--dir", runner, "--user", NOBODY, "--dry-run"], { encoding: "utf8" });
    assert.equal(inside.status, 1);
    assert.match(inside.stderr, /inside the corpus/);
    // The first time needs sudo (unless this test runs as root).
    if (process.getuid?.() !== 0) {
      const plain = spawnSync("bash", [script, ...args], { encoding: "utf8" });
      assert.equal(plain.status, 1);
      assert.match(plain.stderr, /the first time needs sudo/);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
