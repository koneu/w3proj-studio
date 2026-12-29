# Contributing to W3Proj Studio

Contributions are welcome: fixes, features, tests and documentation. You don't need write access to the repository;
changes come in as pull requests from a fork.

## The short version

1. Fork the repository on GitHub and clone your fork.
2. Create a branch from `master`: `git switch -c my-change origin/master`.
3. Set up the tools and make your change (see below).
4. Run `node tests/gate.mjs` until it passes.
5. Push the branch to your fork and open a pull request against `master`.

A pull request is merged once all checks on it are green, the full tests included (see below).

## Setting up

You need Node 26 or newer and a Rust toolchain; the app is a Tauri application (Rust backend, TypeScript frontend in
`app/`). The README's [Build & run](README.md#build--run) section has the details for Windows and Linux, and each
platform has a setup script:

- Linux: `scripts/setup-linux.sh`
- Windows: `scripts\setup-windows.bat` (it starts the `.ps1` beside it, which Windows' execution policy may block when run directly)

Then run `npm ci` in `app/`.

A Warcraft III installation is only needed for the tests that read the game's files and for running the app on real
maps. Without it those tests are skipped, and the checks a pull request must pass still run.

## Before you open a pull request

Run the commit checks:

```
node tests/gate.mjs
```

That is types, the TypeScript unit tests, the Rust tests, clippy and a headless UI smoke test, the same checks GitHub
runs on your pull request. [TESTING.md](TESTING.md) describes the test process and how to run a single test.

A change should come with its proof: a unit test for logic, a round-trip test for anything that reads or writes a map
file. A bug fix should have a test that fails without the fix.

## What happens to your pull request

- **Hosted checks.** The CI runs on GitHub's Linux and Windows machines. For a contributor from outside the
  repository a maintainer starts it with "Approve and run", so it may wait until someone has looked at the pull
  request. If your change touches `.github/workflows/`, expect that look to take longer.
- **Review.** A maintainer reads the change and may ask for adjustments.
- **Full tests on your pull request.** The tests that need the game's files and real maps (map round trips, the real
  app's smoke test, generated scripts against the World Editor's) can't run on GitHub's machines. They run on the
  maintainer's own machine, after a maintainer has read your change and approved the run, so expect them to start
  later than the hosted checks ([docs/ci-self-hosted.md](docs/ci-self-hosted.md) says why). A pull request that
  changes `.github/workflows/ci.yml` can't run them; such a change needs to come from the maintainer.

## Rules for the code

- **No code and no files from Warcraft III.** Everything is written from scratch: nothing is copied from, linked
  against or read out of the original programs' libraries. Maps, models, textures, sounds and pictures from the game
  or from Blizzard's maps don't go into the repository, not as test fixtures either. A test builds its own small
  fixture, or states measured values as numbers.
- **Windows and Linux both.** No hard-coded drive letters, `%APPDATA%` or home folders. A path on disk is joined with
  `joinPath` from `app/src/lib/paths.ts`, never with a hand-written `\`; paths inside a map keep their `\`. Tests
  compare paths after normalising them, since CI runs them on Windows too.
- **A map must survive.** Opening a map and saving it without a change gives the same bytes. A change to a parser,
  codec or save path needs a round-trip test, and says in the pull request which map files it affects.
- **Same functions as the World Editor, not the same layout.** Outside the terrain view the app follows VS Code's
  ways (side bar, tabs, command palette). Inside the terrain view the World Editor's keys and mouse behaviour count.
- **Keep a pull request to one topic.** Unrelated clean-ups go into their own pull request.

## Reporting bugs and ideas

Open an issue; the forms ask for what is needed: a bug report, a difference from the World Editor, a feature
suggestion, or feedback on a session with an AI assistant through the MCP server (that form has a prompt for asking
the AI for its own feedback before the session ends). For a bug, say what you did, what you expected and what happened, the platform (Windows or Linux),
and the app's version. If a map shows the problem, describe how to make such a map, or attach one you made yourself;
please don't attach maps you don't have the right to share.

## License

By contributing you agree that your contribution is published under the repository's [license](LICENSE).
