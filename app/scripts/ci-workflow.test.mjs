import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// The tests start in app/ (npm test): the repository is one up.
const repo = join(process.cwd(), "..");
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
  assert.ok(!/pull_request/.test(cond), "pull requests are not in the if:");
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
  for (const name of ["runner-stop.sh", "runner-start.sh", "runner-uninstall.sh"]) {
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

