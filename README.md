# Unbound Together

iPhone-first, browser-based cooperative play for Pokémon Unbound: separate saves and parties, shared campaign progression, co-op trainer battles.

**Status:** Phase 1 (single-player in the browser): Unbound boots, touch controls, save export/import and backups, installable PWA. Co-op starts in Phase 2.

## Run it

Requires Node 22+, pnpm 10, Go 1.26.

```sh
pnpm install
pnpm dev                      # http://localhost:5173
pnpm test                     # web unit tests + Go tests
pnpm check                    # svelte-check / TypeScript
```

Production-like (one image, static app + Go server):

```sh
docker compose up --build     # http://localhost:8080
```

Or run the server outside Docker. It still needs Postgres, and it exits if `DATABASE_URL` is not set:

```sh
docker compose up -d db
pnpm build
cd apps/server
DATABASE_URL='postgres://ut:ut@127.0.0.1:5433/ut?sslmode=disable' WEB_DIR=../web/build go run ./cmd/server
```

To test on an iPhone you need HTTPS: see [docs/testing/iphone.md](docs/testing/iphone.md).

### Dev-only helpers

`vite dev` serves your own local files on loopback only, for automated browser checks without a file picker:

```sh
UT_ROM_PATH=/path/to/unbound.gba UT_SAVE_PATH=/path/to/game.sav pnpm dev
```

In the browser console: `await __utDevBoot()` installs and starts the ROM. These hooks are not in production builds.

## Checks

CI (`.github/workflows/ci.yml`) runs on every pull request and every push to `main`. It has two jobs:

- **web**:
  - prettier and eslint (`pnpm lint`);
  - svelte-check (`pnpm check`);
  - vitest;
  - committed protobuf code matches a fresh `gen` (`pnpm ci:generated`);
  - `packages/mgba-wasm/dist` was built from the current patches (`pnpm ci:wasm`).
- **server**: gofmt and go vet (`pnpm lint:go`), then `go test -race ./...` against a Postgres service.

To run the same locally: `pnpm lint && pnpm lint:go && pnpm check && pnpm test && pnpm ci:generated && pnpm ci:wasm`. The Go DB tests need `docker compose up -d db` and `UT_TEST_DATABASE_URL`; without it they skip.

Claude Code sessions in this repo use the hooks in `.claude/settings.json`:

- **After each edit:** prettier or gofmt formats the edited file.
- **When the agent stops:** eslint, gofmt and go vet run on the files that session edited, whether committed or not. svelte-check runs on the whole app. Errors go back to the agent to fix.
  - Your own uncommitted files are left alone.
  - The hooks don't run tests.
  - Review or turn them off with `/hooks`.
  - Test the hooks themselves with `scripts/hooks/test-hooks.sh`.

Owner setup, once: in GitHub, go to Settings → Branches, protect `main`, and make the **web** and **server** checks required.

## Layout

| Path | What |
|---|---|
| `apps/web` | SvelteKit SPA: ROM intake (hash check + UPS patcher), mGBA WASM wrapper, touch UI, save backups, service worker |
| `apps/server` | Go server: static hosting with cross-origin isolation headers. Rooms, campaign state, and battles come later |
| `docs` | Research, architecture, testing notes |

## Docs

- [Repository audit + reuse matrix](docs/research/repository-audit.md)
- [Technical feasibility](docs/research/technical-feasibility.md)
- [Link Cable functional reference](docs/research/link-cable-reference.md)
- [Licensing notes](docs/research/licensing.md)
- [System design (proposal)](docs/architecture/system-design.md)
- [Major risks](docs/architecture/major-risks.md)
- [Roadmap + decisions needed](docs/architecture/implementation-roadmap.md)
- [Testing on iPhone](docs/testing/iphone.md)

## Supported game

Pokémon Unbound **2.1.1.1** (English), patched onto Pokémon FireRed USA 1.0.

| File | SHA-1 |
|---|---|
| FireRed USA 1.0 (base) | `41cb23d8dccc8ebd7c649cd8fbb58eeace6e2fdc` |
| Unbound 2.1.1.1 (patched) | `b4776b82a4c7915d0fadeaa27e013523f99dfd94` |

You must supply your own legally obtained files. This project never distributes, uploads, or stores ROMs, BIOS files, or game assets.

Not affiliated with Nintendo, Game Freak, The Pokémon Company, or the authors of Pokémon Unbound.

## License

This repository's own code is under the [MIT License](LICENSE).

That license doesn't cover two things:
- **mGBA**, in `packages/mgba-wasm/vendor` and the build in `packages/mgba-wasm/dist`. It stays under the Mozilla Public License 2.0; the source is the submodule plus `packages/mgba-wasm/patches`.
- **The game.** No Pokémon or Unbound game files or assets are included. Players supply their own legally obtained copies.
