# Phase 4, slice 1: co-op gym battles over the network — design

**Status:** proposed, 2026-12-04. Product decisions by the owner in conversation; approach chosen by the owner (turn-aware lockstep).

**Builds on:**

- [ADR 0001](../../adr/0001-coop-battle-mechanism.md): tag battle by memory writes; two-window lockstep with 0 desyncs.
- [`battle-spike.md`](../../research/battle-spike.md);
- system design §6–7: battle messages and the server-owned state machine;
- the full gym recipes (PR #16).

## Intent

The owner and their brother, on different networks, fight a gym leader together. Each brings 3 Pokémon and controls their own side, and a win is recorded for both.

This is the project's core promise. Today it exists only between two windows on one machine. This slice makes it work over the internet, from the leader's first line to the badge, and makes it honest: a win counts only when the server can check it.

**First slice: gym leaders only.** These come later:

- the Elite Four, Champion, rival and admins;
- route trainers;
- each player bringing their own bag;
- parallel choosing.

## Decided by the owner

- **Guest EXP from the start.** The guest's Pokémon earn EXP, level up, learn moves and evolve as they would in their own game.
- **By the guest's own rules (owner, after the builder check).** The guest's Pokémon get exactly the EXP the guest's own game would give:
  - no "traded Pokémon" bonus, which CFRU's `IsTradedMon` would give them in the host's game because their OT isn't the host;
  - the guest's own level cap (`IsAffectedByHardLevelCap`, which follows that player's progress);
  - ~~the guest's own Exp. Share setting~~. **Changed by the owner, 2026-12-05:** the guest's Pokémon follow the host's Exp. Share setting, because the engine runs the Exp. Share step only when the host's is on (E7).
    The host's Pokémon get what the host's game would give them in a tag battle.
- **A healthy Pokémon stays home (owner, after the builder check).** The picker always leaves the guest at least one healthy Pokémon out of the battle, so the guest never comes home with no Pokémon able to fight. A guest with only one healthy Pokémon can't join, and the prompt says why.
- **Only wins together are shared.** When the partner is online, talking to a gym leader offers "Fight together?". If they decline, are offline or don't answer, the host fights alone as normal, and that win is the host's only.
- **Loss: the guest keeps their spot.** The host whites out as normal, in their own game. The guest's Pokémon come home as the battle left them (fainted), and the guest stays where they were with no money lost.
- **Shared host bag.** Items used by either player come from the host's bag, which is what the engine already does. The battle banner says so.
- **Approach: turn-aware lockstep** (below).
- **Already decided earlier:**
  - NPC trainer battles only, 3 + 3 tag format;
  - a trainer with one team fields two Pokémon at a time;
  - no story changes;
  - rollout order: gyms first;
  - story battles with an NPC ally stay individual.

## My calls in this design (the owner agreed to the summary; listed so they can be checked)

- **Host:** whoever talks to the leader.
- **The guest can be anywhere in their own game.** No proximity or story requirement: their badge comes through the gym recipe, which waits until they reach that gym in their story.
- **Host's 3 Pokémon:** the first 3 in party order; the host arranges them in the game menu beforehand.
- **Guest's 3 Pokémon:** chosen in a picker, from 1 to 3, always leaving one healthy Pokémon at home (owner).
- **Difficulty:** the host's game settings, since it's the host's game.
- **Turn banner:** the lab's "Your turn / Waiting for…" banner, now also naming whose bag is in use.
- **Disconnects:** after a grace period without the partner, the battle is called off. Both games return to just before it, and nothing counts.
- **The guest's badge:** the slice's own test fight produces the gym 1 before and after states, and the slice includes using them to verify the gym 1 recipe. The guest's badge then really arrives outside dev builds. Gyms 2–8 stay `candidate`: 2–3 need their own fixtures, and 4–8 their ready checks.
- **No rollback after the outcome.** Once `gBattleOutcome` is set, the host's game is the host's own: it is never rolled back. If the server can't confirm the result (`FAILED`, or the guest gone before reporting), the battle counts as the host's solo battle: nothing shared, and the guest writes nothing back. Only a disconnect or mismatch before the outcome rolls the host back to its pre-conversion state. This avoids undoing a battery save the host may make right after.
- **Speed checkpoint:** if spike 6 shows the iPhones can't run stepped battles at about full speed, the measurements go to the owner with the choice (accept a slower battle, or a new emulator patch that runs lockstep frames inside the core) before either is built.
- **Prize money:** the host gets it, as in any tag battle; the guest gets none.
- **Guest name and back sprite in battle:** a spike looks for a safe way. If none is found, slice 1 shows whatever partner the host's save names, and the fix moves to a later slice.

## Goals, non-goals, anti-goals

**Goals:**

- a gym leader battle, host and guest on different networks (Tailscale per `docs/testing/remote-play.md`), from prompt to badge;
- guest EXP, level-ups, move learning and evolution;
- the server checks every shared win;
- a disconnect or a mismatch leaves both saves exactly as they were before the battle.

**Non-goals:**

- non-gym trainers;
- the guest's own bag;
- parallel choosing;
- spectators;
- more than two players;
- a hosted server (Phase 5).

**Anti-goals:**

- the host's save keeping any guest data, or the guest's save any host data;
- a shared win the server didn't see both phones agree on;
- a battle that leaves either game in a state its own play couldn't reach: half-written parties, evolutions on the wrong Pokémon;
- network delay felt on every frame.

## Approaches (owner chose B)

- **A. Fixed-delay lockstep**, the lab made adaptive.
  - Every frame waits for both players' keys.
  - It's proven, but the whole battle runs at the slower link's pace. Today's 4-frame delay is about 67 ms, and any longer round trip means growing button lag and stalls for both.
- **B. Turn-aware lockstep. Chosen.**
  - The lab's routing rule already means only one player's keys count on any frame, and both phones compute whose from memory.
  - That player plays without delay and streams their keys. The other phone replays them, trailing.
  - Delay is felt only when control passes between players: about half a round trip, a few times a turn.
  - A slower phone trails instead of stalling the other.
  - It keeps two independent emulators, so the server can compare results.
- **C. Host emulates alone and streams the screen.**
  - No desync, but only one phone computes the result, so the server would have to trust it, against the owner's "only verified wins are shared".
  - Heavy on cellular data, and audio would need streaming too.
  - Rejected.

## Design

### 1. The flow

```
host talks to a gym leader
  └ host's client sees trainer setup (TRAINER set in gBattleTypeFlags) for a leader in the gym table
     ├ partner offline, or not in the room ──▶ battle proceeds solo (no conversion)
     └ partner online ──▶ host's emulator pauses; server: BattleRequest
          guest sees "<host> wants to fight Leader X together — Join / Not now"
          ├ decline / 30 s timeout ──▶ host resumes solo
          └ join (at the guest's next safe point) ──▶ guest picks 1–3 Pokémon, one healthy stays home
               ──▶ BattlePrepare (their structs, plus the guest's level cap and game-clear flag)
               host validates the structs, converts (DOUBLE|INGAME_PARTNER), injects slots 3–5,
               runs to the first frame bank 2 is handed over, saves state ──▶ BattleStart{state}
               guest saves its own state (the stash), loads the host's, sets the same clock
               ── turn-aware lockstep until gBattleOutcome ≠ 0 ──
               both read slots 3–5 + outcome at that frame ──▶ BattleResult (each)
               server compares ──▶ COMPLETED / FAILED
               host: continues in its own game (badge script on a win, whiteout on a loss); never rolled back from here
               guest: restores the stash, writes back its Pokémon (win or loss), handles evolution
               server, on a COMPLETED win: campaign event gym-N for the room
```

Every pause, wait and failure has a visible line of text, on the host's screen and the guest's. Neither game is ever silently frozen.

### 2. Turn-aware lockstep

- **Frame owner.** At the start of frame _n_, each phone computes `owner(n)` from its own memory with the lab's rule (`routing.ts`): the guest iff bank 2 has a pending controller command and bank 0 does not; otherwise the host. Both phones hold identical memory, so they always agree.
- **The owner plays at once.**
  - The owner of frame _n_ samples its keys, runs the frame with them, and appends `(n, keys)` to its outgoing stream.
  - No input delay: the owner sees its own button press immediately.
- **The other phone replays.**
  - A phone that reaches a frame it doesn't own waits until it has the owner's keys for that frame, then runs it.
  - Frames the owner has already sent are run as soon as they arrive, so the trailing phone catches up as fast as it can emulate.
- **Hand-offs.**
  - When control passes from one player to the other, the new owner usually has to wait for the frames before it: about half a round trip.
  - Typical turn: the host chooses (host owns), then the guest chooses (guest owns), then the turn plays out (host owns).
- **Catching up.** A phone more than a few frames behind runs extra frames per display frame, as its budget allows. Stepped mode cost 12–16 ms a frame on desktop; the builder measures the phones and sets the cap.
- **Messages:** `BattleInput{first_frame, keys[]}`.
  - Batches from the frame owner only: a contiguous run, so the receiver can check there are no gaps and no overlaps.
  - Flushed at least every display frame while the phone owns frames.
- **Checks.**
  - Each phone hashes memory every `HASH_EVERY` (60) frames and sends `BattleChecksum{frame, hash}`.
  - The first mismatch stops both phones.
  - The server compares too, so a phone that never sends checksums is caught.
- **Keys from the non-owner** are never sent and never needed.
- **The lab's `Lockstep` and `CoopSession`** are reworked for this. Their stop rules carry over: stops are final, the end frame is hashed, and passing the partner's end frame is a desync.

### 3. Server

- **Battle state machine:** system design §7, owned by the server, one active battle per room.
  - Tracks host, guest, trainer ID, gym number and state (`REQUESTED → ACCEPTED → PREPARING → ACTIVE → RESOLVING → COMPLETED`, or `CANCELLED` / `FAILED` / `DISCONNECTED`).
  - Timeouts on every state before `ACTIVE`.
- **Relay.**
  - Inputs and checksums go only between the two players of that battle.
  - The server keeps the battle's full input log and checksums in memory until the battle ends. Run-length keys are small; even the lab's 88,021-frame manual battle is a few KB.
  - A phone that reconnects within the grace period resumes from its last frame. The server replays the battle from its own log: `SessionResume`'s replay buffer (256 messages) is too short for a battle.
  - The start state is larger than one WebSocket message (64 KiB limit), so `BattleStart` is sent in chunks with a total size and hash, which the guest checks before loading.
- **Validation: never trust a client.**
  - Messages must match the battle's state and the sender's role, within the size limits (the start state's known size, 1–3 Pokémon structs of the known length).
  - Inputs must be contiguous and come from the owner whose frames they are. The server can't compute owners, but each frame may be sent by only one side, and both phones' replays catch a lie through the checksums.
  - Battle inputs are capped at 240 msg/s.
- **Results.**
  - Both phones send `BattleResult{outcome, trainer_id, end_frame, slots_hash}`.
  - `COMPLETED` only if both reports match exactly, and their checksums agreed up to the end frame. Otherwise `FAILED`, and nothing is applied.
- **Campaign event.**
  - On `COMPLETED` with outcome "won" against a trainer in the server's gym table, the server appends `gym-N` to the room's campaign: the existing log and `Emit`, now called by the battle machine.
  - The event id is derived from the battle id, so a retry is a no-op.
  - The dev-only emitter stays dev-only.
- **Persistence:** a `battles` table (system design §8) records each battle's participants, trainer, state, outcome and times. It is not used for resuming: an unfinished battle doesn't survive a server restart, and both phones restore.

### 4. Host and guest clients

- **Detection.**
  - The host's client watches for trainer setup on every frame (the lab's `tryConvertToTag` moment).
  - It reads the trainer ID and offers co-op only for trainers in the gym table and only while the partner is online.
  - In every other case nothing changes.
- **Host pause.**
  - The host's emulator stops at that frame while the request is open.
  - The host sees "Waiting for <partner>… (Fight alone)", and can choose to fight alone at any time.
- **Guest prompt and picker.**
  - The prompt appears wherever the guest is. Join takes effect at the guest's next safe point (`isSafePoint`), so the stash is never taken mid-script.
  - Join stashes the guest's game first: a save state in memory, plus a backup in the existing backup ring.
  - The guest then picks 1–3 healthy Pokémon from their party.
- **Host validates the guest's structs** before injecting them: length; non-zero personality; species, level and moves in range for this ROM. Also the guest's level cap and game-clear flag: in range, and used only for the guest's slots. The host recomputes what it can rather than trusting the guest's numbers.
- **During the battle:**
  - the turn banner;
  - "Items come from <host>'s bag";
  - a waiting indicator when the partner is behind;
  - "<partner> disconnected — waiting (12 s)…" during a grace period.
- **End.**
  - Both phones read slots 3–5 and `gBattleOutcome` on the first frame the outcome is non-zero, as the lab does. The guest phone stops there.
  - **The host continues** in its own game. Before the engine's post-battle evolution check, the host clears bits 3–5 of `gLeveledUpInBattle`, so that a guest Pokémon's level-up can't evolve the host's own restored slot 3–5 Pokémon. This is a host-only write after the guest has stopped, so it can't desync. _Spike result: the address is verified, and in the tested path the engine already drops bit 3 when it restores the host's slots (E8). The clear stays as a defence._
  - **The guest,** after `COMPLETED`: restores the stash, writes back its Pokémon with the existing personality + OT ID matching (whole structs, so EXP, level, moves and HP come along), then handles evolution (§5). _Spike result: the guest's client starts the evolution scene itself with the E8 trigger, for each of its Pokémon that levelled up and can evolve._
  - **After `FAILED` or `DISCONNECTED`:** the guest restores the stash and writes nothing. The host restores its pre-conversion state only if the battle hadn't reached its outcome; after the outcome it keeps its own result as a solo battle.
- **Safe-point rules (ADR 0005):** everything that decides or writes uses `readBytes`, and nothing cosmetic runs during the battle.

### 5. Research spikes, done first

Each spike ends with evidence rows in `address-verification.md` or `battle-spike.md`, or a written fallback.

1. **Guest EXP (owner: from the start, by the guest's own rules).**
   - For slots 3–5 the amounts must follow the guest's rules (see "Decided by the owner"): no trade bonus, the guest's level cap, and the guest's Exp. Share setting. The host's own Pokémon must get the same EXP as in a tag battle without the change; a test compares against a recorded tag battle.
   - Make CFRU's EXP loop also serve slots 3–5 under `INGAME_PARTNER` (`src/exp.c` `GetExp_PrepareLoop`, which stops at `PARTY_SIZE / 2`). The guest's Pokémon must count as participants, and the engine's level-up message and move-learn prompt must go to the guest's keys.
   - **First try memory writes only,** e.g. keeping the loop's state going past slot 2: the same kind of sticky write as the bank 2 hand-over.
   - **If that fails:** a minimal code patch applied in the browser to the user's ROM. That needs an ADR and the owner's agreement before it is built.
2. **Guest evolution.**
   - A guest Pokémon that levels up in the host's game must evolve in the guest's own game, as it would have after its own battle, with the evolution scene and the chance to cancel.
   - Find a safe trigger in the guest's game after write-back, e.g. the engine's post-battle evolution path driven by `gLeveledUpInBattle`.
   - **If there isn't one,** say so to the owner before choosing a fallback (for example, evolving at the next level-up), because that changes gameplay.
3. **Gym leader table.** The trainer ID of each of the 8 leaders, from the gym scripts' battle call (`call 0x09E707ED` for gym 2 and its siblings), each with evidence. The client and the server share this table, and the server's copy decides.
4. **Party edge cases (open since the spike):**
   - a host with 4–6 Pokémon (do its slots 3–5 come back after injection?);
   - a guest with 2–3 Pokémon, switching from bank 2;
   - a loss: does the engine restore slots 3–5 after a whiteout, and is the outcome value right?
   - Needs new fixtures from the owner's and their brother's saves.
5. **Guest identity in battle.** Can the partner's name and back sprite show the guest's, by memory only, without touching the host's save? If not, slice 1 ships with the host's save's partner, and the fix is backlogged.
6. **Phone performance.**
   - Stepped mode on the iPhones, and the cause of the lab's 24 fps manual battle.
   - These set the catch-up cap and confirm a turn's hand-offs feel fine over Tailscale on cellular.

### 6. Protocol

New messages in `packages/protocol/proto/unbound/v1/battle.proto`, all reliable and ordered: `BattleRequest`, `BattleAccept`, `BattleDecline`, `BattleCancel`, `BattlePrepare`, `BattleStart`, `BattleInput`, `BattleChecksum`, `BattleResult`, `BattleAbort`, `BattleStatus` (server → clients). The fields follow §2–4. The builder fixes the exact shapes, and the generated TS and Go are committed as usual.

## Spike results (2026-12-05)

The evidence is in `docs/research/battle-spike.md` (E7–E11), `guest-exp.md`, `gym-leaders.md` and `address-verification.md`. **The writes these answers need are collected in [ADR 0006](../../adr/0006-coop-battle-memory-writes.md), accepted by the owner on 2026-12-05. No spike so far needs a ROM patch, but most answers were seen once, on lab stand-ins. Each item says what it was seen on.** The memory writes below go beyond ADR 0001's, so per Constraints they need an ADR and the owner's agreement before slice 1 builds them.

1. **Guest EXP: works on 1 battle (E7: Kelly, 1 guest Pokémon in slot 3, guest rules identical to the host's).**
   - Each frame, the client keeps CFRU's EXP loop running past slot 2 and replaces the amount for each guest slot with `guestExpGain`, the guest's own rules: no trade bonus, the guest's cap, Exp. Share and game-clear bonuses. It also rewrites the number in the "gained N Exp. Points" message.
   - Only the trade bonus was really tested: the stand-in guest's cap, Exp. Share and game-clear flag were the host's.
   - **The Exp. Share pass runs only if the host's Exp. Share is on.** **Owner decision (2026-12-05):** the guest's Pokémon follow the host's setting. `guestExpGain` no longer takes the guest's flag, so a pass that runs always pays out.
   - Spotting each award relies on the loop's state changing between frames; seen for slot 3 only. Slots 4–5 need a rerun with 3 guest Pokémon.
   - Host gains: one host Pokémon's matched the formula; a with/without comparison is still to do. There's no battery write.
   - A two-window run had 0 desyncs, and the guest's Pokémon levelled up.
   - **Open:**
     - the move-learn prompt (needs `guest-levelup.state`);
     - the "could have evolved" bonus (the evolution reader from spike 2);
     - the Lucky Egg item ID.
2. **Guest evolution: works on 1 species (E8: Gible → Gabite, forced from `overworld.state`).**
   - In the guest's own game after write-back, the client adds the evolution scene's start task (`Task_BeginEvolutionScene`), sets the after-scene callback to `CB2_ReturnToField`, and switches callback2.
   - The scene, cancelling with B, walking, saving and reloading all pass.
   - **Open:** a port of `GetEvolutionTargetSpecies` for evolution methods other than level (friendship, items, time). No fallback such as "evolve at the next level-up" is needed.
3. **Gym leader table: done, from the ROM only** (`lib/campaign/gym-leaders.ts`). Each leader has 4 trainer IDs, picked by difficulty (var 0x50DF). All 8 are static-only so far. Gym 1's runtime check waits for `gym1-before.state`.
4. **Party edge cases: E9, on lab stand-ins** because the fixtures don't exist yet.
   - Passes, once each:
     - a 6-Pokémon host (made of copies, so the order check is weak);
     - a 3-Pokémon guest's write-back;
     - a loss with a 2-Pokémon host (outcome 2, normal whiteout, fainted guest Pokémon written back);
     - gym 1 can be a two-on-two (ROM).
   - **Owner decision: who picks the guest's replacement** when its active Pokémon faints. On the player controller the party menu refuses the guest's own Pokémon, which is a softlock.
     - (a) Unbound's partner AI picks. Works today.
     - (b) The guest picks, and the client writes the answer. Untried.
     - (c) A ROM patch.
     - **Owner decision (2026-12-05): (b).** Spiked in E9b. The client gives bank 2 back to Unbound's partner controller after the faint and writes the guest's pick to `gBattleStruct->switchoutIndex[0]`, which that controller already honours. It worked in 3 solo runs and 1 two-window run (4,507 frames, 0 desyncs). Mid-turn requests (U-turn, Baton Pass, Eject Button) are handled by routing bank 2's commands (E9c; faint, U-turn and Baton Pass run, the rest by source), under ADR 0006 amendment 1. **Owner (2026-12-05):** accepted; the guest also picks mid-turn replacements.
5. **Guest identity: the name works on 1 battle, the back sprite doesn't (E10).**
   - The name is rewritten in the battle text buffer, with no save write. The host's vars are byte-identical afterwards. Solo run only, not two-window.
   - Where Unbound keeps its partner's identity is unknown: CFRU's `VAR_PARTNER` (0x5011) is Unbound's story var. The name was found by matching the host's rival name, which is what was printed.
   - The back sprite has no RAM-only way yet; recheck once the partner's source is found. Slice 1 shows the host's save's partner sprite, as planned, and the fix is backlogged.
6. **Phone speed: desktop done, phones pending (E11).**
   - Mac Chrome: per step p95 6.8–7.0 ms (two runs).
   - The 24 fps didn't come back in three scripted two-window runs.
   - **Owner:** run `/dev/bench` on both iPhones. If either p95 per step is over 16.7 ms, choose between a slower battle and a core patch.

## Constraints

- **Repo rules (CLAUDE.md):**
  - no claims without evidence: every new address, trainer ID and struct offset gets an `address-verification.md` row;
  - memory writes beyond ADR 0001's need an ADR and the owner's agreement: the EXP loop, evolution and identity spikes, and a ROM patch if one is needed;
  - receivers validate everything.
- **Privacy:**
  - ROMs never leave a device.
  - The host's start state, which contains the host's save data, goes to the guest's phone through the server's memory and is not stored. The guest deletes it when the battle ends.
- **Fixtures** stay in `~/.unbound-fixtures`, never committed.
- **Phones:** iPhone Safari, iOS background suspension (a phone locking mid-battle is a disconnect with the grace period), and audio from each phone's own emulator.

## Left to the builder

- Exact message fields, timeouts (prompt 30 s; grace on the order of 20–30 s) and the catch-up cap, measured on the phones.
- How the lab's session, lockstep and routing code is split and reworked.
- UI copy and layout for the prompt, picker and banners, following the existing look.
- Task order, with one constraint: spikes 1–3 come before any code that depends on them.
- Tests: TDD for the owner rule and input streaming (gaps, overlaps, hand-offs, catch-up), result comparison, state machine transitions, and struct validation. A two-window desktop run over the real server, then two phones over Tailscale, recorded in `docs/testing/iphone.md`.

## Exit criteria for the slice

- **Over Tailscale, owner and brother on different networks:** gym 1's leader beaten together; 0 desyncs; both games correct afterwards.
  - Host: badge from its own script.
  - Guest: Pokémon with their new EXP (by the guest's rules) and levels; badge arriving through the gym 1 recipe, verified with this fight's before and after states, in a production build.
- **A loss:** the host whites out; the guest's Pokémon come home fainted, the guest stays put, and still has the healthy Pokémon it left home.
- **A disconnect past the grace period:** both games back to just before the battle, nothing recorded.
- **Checksums:** a forced mismatch (dev flag) is caught by both phones and the server.
