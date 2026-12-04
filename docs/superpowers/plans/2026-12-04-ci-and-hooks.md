# CI and Agent Hooks Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every PR is checked for format, lint, types and tests by GitHub Actions, and every Claude Code session formats what it edits and is told about lint/type errors before it finishes.

**Architecture:** One workflow with two parallel jobs (web, server) plus two small repo scripts that CI and humans both run. Claude Code hooks in the committed `.claude/settings.json` call two scripts in `scripts/hooks/`: a fast per-file formatter after each edit and a changed-files check when the agent stops.

**Tech Stack:** GitHub Actions (`actions/checkout`, `pnpm/action-setup`, `actions/setup-node`, `actions/setup-go`, a `postgres:17-alpine` service), bash, Claude Code hooks (`PostToolUse`, `Stop`).

**Spec:** the owner-approved proposal (2026-12-04), recorded in project memory `ci-and-hooks-plan`:
1. Clean lint drift first: a prettier-only commit, then fix the eslint errors.
2. CI on PRs and pushes to `main`:
   - a web job: prettier, eslint, svelte-check, vitest;
   - a server job: gofmt, vet, `test -race` with Postgres;
   - generated code must be fresh, and the wasm `BUILD_INFO` must match the patches.
   - The owner makes the check required in GitHub.
3. Claude Code hooks:
   - format each edited file;
   - check changed files on Stop, exiting 2 on failure, with a loop guard;
   - no tests in hooks.
4. No git pre-commit hook.

## Global Constraints

- CI must be green on its first run. No check is added that the current tree fails.
- Never print or use secrets. The workflow needs no secrets; the Postgres password is the local `ut` default and lives only in the CI service.
- Generated code (`apps/web/src/lib/net/gen/`, `apps/server/internal/pb/unbound/v1/`) and `packages/mgba-wasm/vendor`, `dist` are never reformatted by hooks.
- Hooks must be fast. The per-edit hook must take under 2 s, and the Stop hook should take under ~30 s on a typical change.
- Hooks must never block on a problem the agent can't fix. When the Stop hook sees `stop_hook_active`, it reports but exits 0.
- No ROM, save or BIOS file is ever needed by CI. Tests that need fixtures already skip without them.

## Review Focus

1. **A fork PR or a PR from a branch with only docs changes:** CI still runs both jobs and passes; no secret is required.
2. **A Stop hook on a session that touched only Markdown, or nothing:** it exits 0 quickly and runs nothing heavy.
3. **An edit to a generated file or a vendored file:** the format hook leaves it untouched.
4. **The Stop hook finds an error the agent can't fix** (e.g. pre-existing): the second stop passes (`stop_hook_active`), so the session can end.
5. **A machine without Go or pnpm on PATH** (e.g. a docs-only contributor running Claude Code): the hooks skip that part instead of failing the session.

---

### Task 1: Lint baseline

**Files:** `.gitignore`, `apps/web/.prettierignore`, `pnpm-lock.yaml` (commit it), every file `prettier --write` touches, and the files with eslint errors: `src/lib/coop/session.spec.ts`, `src/lib/emulator/mgba.ts`, `src/lib/rom/intake.spec.ts`, `src/lib/saves/store.ts`, `src/routes/+page.svelte`, `src/routes/dev/coop/+page.svelte`, `src/routes/dev/probe/+page.svelte`, `src/service-worker.ts`. Also `docs/backlog.md` (delete the "Lint drift" line).

- [ ] **Step 1:** Stop ignoring `pnpm-lock.yaml` in `.gitignore` (keep it in `.prettierignore`). Commit the lockfile: `chore: commit the pnpm lockfile for reproducible installs`.
- [ ] **Step 2:** Run `cd apps/web && npx prettier --write .`, then `git diff --stat`. Expect formatting only. Commit by itself: `style(web): apply prettier to older files`.
- [ ] **Step 3:** Fix each eslint error without changing behaviour:
  - `require-await`: drop `async` and return `Promise.resolve`, or `await` the real work;
  - `no-misused-promises`: wrap in `void`;
  - unsafe `any` in `svelte:window` handlers: type the event;
  - `prefer-promise-reject-errors`: reject with `Error`.
- [ ] **Step 4:** Run `pnpm lint && pnpm check && pnpm test`. Expected: all exit 0. Commit `fix(web): clear the eslint errors from earlier phases`.

### Task 2: GitHub Actions

**Files:**
- Create: `.github/workflows/ci.yml`, `scripts/ci/check-generated.sh`, `scripts/ci/check-wasm-build-info.sh`.
- Modify: `package.json` (`"lint:go"`, `"ci:generated"`, `"ci:wasm"` scripts).

- [ ] **Step 1: `scripts/ci/check-wasm-build-info.sh`.** It exits 1 unless `packages/mgba-wasm/dist/BUILD_INFO.json` lists exactly the files in `packages/mgba-wasm/patches/*.patch`, in order, each with its current sha256. Run it: expected exit 0. Then append a byte to a patch copy in the scratchpad (not the repo) to see it fail: point the script at a directory via `PKG_DIR` for that check.
- [ ] **Step 2: `scripts/ci/check-generated.sh`.** It runs `pnpm --filter @unbound/protocol gen`, then fails if `git status --porcelain` shows changes under the two generated directories. Run it: expected exit 0 on a clean tree.
- [ ] **Step 3: `ci.yml`.**
  - Triggers: `pull_request`, and `push` to `main`. `permissions: contents: read`, plus `concurrency` to cancel superseded runs.
  - Job `web` (ubuntu-latest):
    1. checkout;
    2. `pnpm/action-setup` (version from `packageManager`);
    3. `actions/setup-node` 22 with pnpm cache;
    4. `actions/setup-go` (`go-version-file: apps/server/go.mod`), because protocol gen builds `protoc-gen-go`;
    5. `pnpm install --frozen-lockfile`;
    6. `pnpm lint`, `pnpm check`, `pnpm --filter web test`;
    7. `scripts/ci/check-generated.sh`;
    8. `scripts/ci/check-wasm-build-info.sh`.
  - Job `server` (ubuntu-latest):
    1. service `postgres:17-alpine` with `POSTGRES_USER/PASSWORD/DB=ut`, port 5432 and a health check;
    2. setup-go with cache;
    3. `test -z "$(gofmt -l .)"` (print the list on failure);
    4. `go vet ./...`;
    5. `UT_TEST_DATABASE_URL=postgres://ut:ut@localhost:5432/ut?sslmode=disable go test -race ./...`.
- [ ] **Step 4:** Validate locally that the YAML parses (`python3 -c 'import yaml…'` or `ruby -ryaml`). Commit `ci: check format, lint, types and tests on every PR`.

### Task 3: Claude Code hooks

**Files:** Create `.claude/settings.json`, `scripts/hooks/format-file.sh`, and `scripts/hooks/check-changed.sh`.

- [ ] **Step 1: `format-file.sh`** (PostToolUse, matcher `Edit|Write|MultiEdit`).
  - Reads the hook JSON from stdin and takes `tool_input.file_path` with `python3 -c` (no `jq` dependency).
  - Skips the generated and vendored paths, and files outside the repo.
  - Formatting:
    - `*.go`: `gofmt -w`, if `gofmt` is on PATH;
    - files under `apps/web/` with extension ts, js, svelte, json, css, html or md: `apps/web/node_modules/.bin/prettier --write --log-level warn`, if that binary exists.
  - Always exits 0.
- [ ] **Step 2: `check-changed.sh`** (Stop).
  - Reads stdin. If `stop_hook_active` is true, it runs nothing and exits 0.
  - Changed files are `git diff --name-only HEAD` plus untracked files, minus deleted, generated and vendored files.
  - Web:
    - changed web ts, js or svelte files: `eslint` on those files;
    - any `.ts` or `.svelte` changed: `svelte-check` (`pnpm --filter web check`).
  - Go:
    - changed `.go` files: `gofmt -l` on them;
    - `go vet` on their packages.
  - Output and exit code:
    - collect the failures;
    - if any, print them to stderr (trimmed to about 60 lines) with a one-line instruction to fix them, and exit 2;
    - otherwise exit 0.
- [ ] **Step 3: `.claude/settings.json`.** Wire PostToolUse to `format-file.sh` (timeout 15 s) and Stop to `check-changed.sh` (timeout 120 s), using `$CLAUDE_PROJECT_DIR` paths.
- [ ] **Step 4: Verify with sample payloads.**
  - A `.ts` file with bad formatting: it gets formatted.
  - A generated file: untouched.
  - Stop with a deliberate eslint error in an untracked scratch file inside `apps/web/src`: exit 2 and the message names the file.
  - The same with `stop_hook_active: true`: exit 0.
  - A docs-only change: exit 0 in under 1 s.
  - Delete the scratch file afterwards.
- [ ] **Step 5:** Commit `chore(claude): format edits and check changed files when an agent stops`.

### Task 4: Docs, push, PR

**Files:** `README.md` (a short "Checks" section: what CI runs, what the hooks do, how to run the same locally) and `docs/backlog.md`.

- [ ] **Step 1:** Write the README section. Name the one owner action: add the `web` and `server` checks as required in branch protection.
- [ ] **Step 2:** Run `pnpm lint && pnpm check && pnpm test`, `scripts/ci/*.sh`, and Go with `-race`. All must exit 0.
- [ ] **Step 3:** Push, open the PR, and watch the first CI run with `gh pr checks --watch`. If it fails, fix it on the branch (one ruling per fix) until it is green.
