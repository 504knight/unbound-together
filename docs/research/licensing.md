# Licensing & Legal Notes

Not legal advice. This is an unofficial, non-commercial fan project.

## Hard rules

- Never commit, host, download, or transmit ROMs, BIOS files, or save states containing them. `.gitignore` blocks `*.gba`, `*.sav`, `*.ss*`, `*.ups`, etc.
- ROMs stay on the user's device. Hash checks run locally (WebCrypto). The server never receives ROM bytes.
- No Pokémon/Nintendo/Unbound graphics, audio, or text bundled. Anything shown in-game comes from the user's own ROM at runtime.
- No monetization of any kind (CFRU author terms prohibit paywalls *and* donations for games built on CFRU; Unbound is one).

## Third-party code

| Source | License | How we may use it |
|---|---|---|
| mGBA / thenick775 mgba `feature/wasm` | MPL-2.0 | May use and modify. Modified MPL files must stay MPL and their source must be published (our patch set + submodule pin). Keep license headers. Our own code can be any license |
| AdishAZ/Unbound | **No license** (all rights reserved) | **Reference only.** No copying of code, schemas, or assets. Re-implement independently |
| CFRU | **No license** + author terms | Reference only: read for facts (struct layouts, symbol addresses, behavior). Do not copy code. Any ROM-code patch we write must be our own work. ⚖ consider asking Skeli for permission before shipping a ROM patch |
| DPE | WTFPL | Data tables may be reused (not graphics) |
| Link Cable | Proprietary | Behavioral reference only |
| REA | see its repo | Tool; not shipped |

## Open items

- ⚖ Choose a license for this repo (suggest MPL-2.0 for consistency with mGBA, or MIT for our own code with MPL third_party).
- Add a `THIRD_PARTY_NOTICES.md` when the mGBA submodule lands (Phase 1).
- Add an in-app disclaimer: not affiliated with Nintendo, Game Freak, The Pokémon Company, or Unbound's authors.
