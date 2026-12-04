# Unbound Together

Cooperative play for Pokémon Unbound 2.1.1.1 in the browser (iPhone first): SvelteKit + TypeScript web app (`apps/web`), mGBA compiled to WebAssembly with our patches (`packages/mgba-wasm`), a Go WebSocket server (`apps/server`), Postgres. Design records are in `docs/adr/`; research and evidence in `docs/research/`.

## Hard rules

- **This repo is public.** Never commit, host or download ROMs, BIOS files, saves, save states, fixtures, certificates, or screenshots of game graphics. Users bring their own files; ROMs stay on their device and never reach the server. See `docs/research/licensing.md`.
- **No claims without evidence.** Every memory address, struct offset or game behaviour the code relies on gets a row in `docs/research/address-verification.md` saying how it was checked (runtime, ROM, or reference source at a pinned commit). Unverified candidates say so.
- **Never trust client-submitted data.** The server validates everything; receivers validate everything a partner sends and fall back safely.
- **Don't silently change the game.** Anything that writes to emulator memory or alters gameplay needs an ADR and the owner's agreement. Ask before major architecture decisions.

## Working practices

- Feature branch per change, small commits, TDD for logic (no test bloat). When a branch is done, push it and open a PR; the owner merges.
- Plans live in `docs/superpowers/plans/`. Phone checks to record are in `docs/testing/iphone.md`.
- Checks before a PR: `pnpm lint && pnpm lint:go && pnpm check && pnpm test && pnpm ci:generated`.
- Protobuf: edit `packages/protocol/proto/`, run `pnpm --filter @unbound/protocol gen`, and commit the generated TS and Go files.
- The WASM core is rebuilt with `packages/mgba-wasm/build.sh` (Docker); `dist/` is committed. New core changes are new numbered patches in `packages/mgba-wasm/patches/`, never edits to the submodule.

## Emulator memory

- `readBytes` pauses the core thread for a consistent copy, which blocks the page (and its audio) for up to ~5 ms. Use it for anything that decides or writes: shared progress, the co-op battle session, probes.
- `peekBytes` reads straight from the heap without pausing and may see a frame in progress. Use it for cosmetic readers that run every frame (presence, the partner overlay). See ADR 0005.
- Presence only reads memory (ADR 0002). Partner sprites are ROM addresses plus 16 colours, drawn from the receiver's own ROM (ADR 0003).

## Reference repos and their knowledge graph

The upstream projects this one learns from (CFRU, thenick775's mGBA WASM fork, and others) are cloned **outside** this repo, at the commits listed in `docs/research/repository-audit.md`. Never copy them in: some carry no license, and one contains a ROM.

If `~/Projects/unbound-research/graphify-out/graph.json` exists, it is a graphify knowledge graph of CFRU and the mGBA WASM fork. Query it before searching those repos by hand:

```bash
graphify query "<question>" --graph ~/Projects/unbound-research/graphify-out/graph.json
graphify explain "<symbol>" --graph ~/Projects/unbound-research/graphify-out/graph.json
```

If it doesn't exist, skip this, or rebuild it as `repository-audit.md` describes. Never write a `graphify-out/` folder inside this repo.
