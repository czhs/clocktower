# Agent handoff — start here

_Last updated: 2026-12-15 (records refreshed after v3.5, the multi-script merge and Table mode; nothing deployed or
re-tested in this update)._ If you are a new agent (or a human) picking this repo up,
read this page first, then `CLAUDE.md` (binding rules), `docs/vision.md` (product principles) and
`docs/architecture.md` (contracts + secrecy model).

## What this is

Clocktower Town: a browser, gothic pixel-art town where up to 15 friends + a Storyteller play Blood on
the Clocktower with proximity / private voice (LiveKit). One-screen town square ringed by 15 houses
(homes at night, private voice rooms by day). Human-Storyteller games and (v2.1) automatic games.
Live at https://clocktower.chrisshi.com (Cloudflare Tunnel → <host>:3000).

- **Two renderers:** `/` = the v3 3D town (three.js + the vendored pixel3d engine, since v3.0); `/v2/` = the
  v2 "Classic" Phaser town. Same server, same rules.
- **Scripts (since 2026-10-21, PR #6):** Trouble Brewing, Bad Moon Rising, Sects & Violets, Travellers (exile),
  Fabled and homebrew characters, chosen per lobby; character behaviour is per-script hooks
  (`docs/scripts-and-characters.md`, `docs/homebrew.md`). A Rulebook Grimoire (rules + every character)
  opens from the toolbar, the waiting room and the home screen. Automatic games and storylines stay Trouble
  Brewing only.
- **Table mode (since 2026-12-08):** an in-person companion at `/table/<CODE>`. The Storyteller opens a table
  (home screen or the Create lobby dialog), players join on their phones with a 4-letter code / QR, claim a
  seat and flip a face-down character coin; the Storyteller gets a grimoire (notes, reminder tokens, dead /
  poisoned, bag, Travellers). No town, no voice.

## Ground rules you must not break

1. **Nothing runs on the editing machine.** Edit files locally; run everything on the host with
   `CT_AGENT=<your-name> scripts/remote.sh <cmd>` (rsyncs the tree into
   `~/clocktower/work/<your-name>/`, installs deps, runs in a resource-capped scope). Host details (SSH alias etc.) are in the
   gitignored `ops.local.env` / `CLAUDE.local.md` — never in tracked files (public repo).
   Contributors without host access (no `ops.local.env`) cannot use `remote.sh` or the deploy scripts:
   use the local preview in `README.md` (Docker on :3002, or Node 24 + pnpm 10.34.7), never bind 3000/3001.
   The Docker preview also starts a dev-mode LiveKit (127.0.0.1:7880-7882), so voice works locally.
   Leave deploys to the host owner.
2. **Ports:** 3000 = prod, 3001 = dev — never bind them. Use your range from `CLAUDE.md`; always
   `127.0.0.1`.
3. **One browser at a time on the host.** Any Playwright / headless-Chromium run must hold the host
   lock: `flock ~/clocktower/browser.lock <cmd>`. Do **not** put the words `playwright test` in a
   *waiting* command's own command line together with a `pgrep -f "playwright test"` loop — that
   deadlocked the queue once (the waiter matched itself).
4. **Secrecy is the core invariant.** The server never broadcasts game state; every client gets only
   its projection (`viewFor(pid)`, `snapshotFor(pid)` → `world:snap2` per viewer, per-pid voice grants,
   zone-scoped chat). Client-side features may only use data the client already legitimately received.
   Before merging anything that touches what a client receives, run `apps/server/test/world.leaks.test.ts`,
   the `playtest*` tests (secrecy scanner decodes `world:snap2`) and `tests/security/**`.
5. **Storyteller-first.** The rules engine is advisory; the ST can override anything; players walk (no
   auto-teleports except the documented ones).
6. **File ownership** is in `CLAUDE.md`. Several agents usually work in the same tree at once: keep edits
   surgical, put new logic in new modules, re-read a file right before editing it, never revert or
   reformat other people's changes, and never run tree-modifying git commands unless you are the lead.
7. **The GitHub repo is PUBLIC.** Never pull/fetch/merge from GitHub into the local tree; work on a
   local branch; every push goes through the secret scan (`scripts/install-hooks.sh` installs the
   pre-push hook; `scripts/secret-scan.sh` / gitleaks with `.gitleaks.toml`). Never commit real hosts,
   IPs, usernames, home paths, account ids or secrets. Security fixes are **deployed before they are
   pushed** (the deployed commit is visible on the host via `/internal/version`), and vulnerability write-ups stay local
   (`.git/info/exclude`) until fixed.
8. **The host is also production.** `scripts/remote.sh` runs everything in a capped low-priority
   slice; don't bypass it with plain `ssh … node/pnpm/playwright`. Prod deploys are done by the user
   or with their explicit go-ahead.
9. **Record every test command you actually ran** (and failures) in your report; the lead copies them
   into `docs/test-results.md`. Never claim a test passed that you did not run.

## Everyday commands (on the host via scripts/remote.sh)

| What | Command |
|---|---|
| Typecheck all | `pnpm -r run typecheck` |
| All unit / integration / security tests (~2000 at v3.1; more since) | `pnpm test` |
| Build client + server | `pnpm -r --if-present run build` |
| One e2e spec (hold the lock!) | `flock ~/clocktower/browser.lock pnpm exec playwright test -c tests/e2e/playwright.config.ts <spec>` (`CT_E2E_NO_BUILD=1` to reuse a build; `GAME_RUN=<tag>` names game-full/chaos step logs) |
| Regenerate art | `pnpm assets:generate` then `CT_AGENT=<you> scripts/pull.sh packages/assets/generated` |
| Perf budgets (release candidates) | `node scripts/perf/budgets.mjs` (inputs in its header; v3 keys incl. `town3dChunkBrKiB`); recipe in `docs/test-results.md` "v3.5 release gate" |
| Deploy | `scripts/deploy-hshi-u1.sh dev [<sha>]`, then `scripts/deploy-hshi-u1.sh prod <sha>` (prod refuses an uncommitted HEAD and an active game; rollback = deploy the previous sha) |
| Prod logs | `ssh <host> journalctl -u clocktower-prod -f` |

E2E suites and rough durations: `lobby` (≈3 min), `v21-clock` (≈3), `v2-social`, `v2-phone` (≈4),
`v2-look`, `v2-st-ui`, `ux-ready` (≈2), `ux-walkthrough` (≈7), `game-full` (≈11–15), `game-chaos`
(≈6–14). `voice-live` skips without real LiveKit credentials. v3 specs: `tests/e2e/v3-*.spec.ts` with
`E2E_V3=1 CT_GL=gpu|swiftshader E2E_PORT=<your range>` (`docs/progress.md` v3.5 handoff → "How to run / measure").
No e2e spec covers Table mode or the Rulebook yet.

## Map of the code

| Area | Where |
|---|---|
| Shared contract (zod schemas, message maps, snapshot codec) | `packages/protocol/src/**` (client imports `@ct/protocol/client`, zod-free); character catalogue per script in `characters/*.ts`; Table mode types in `table.ts` |
| Rules engine (all scripts) | `packages/rules/**`: engine + `rolekit.ts` (RoleDef contract), one hook module per script in `src/scripts/*`, `exile.ts` (Travellers), `customScript.ts`, `tableStories.ts` (Table mode stories / deals) |
| Server: Table mode | `apps/server/src/table/**` (`TableRoom` Colyseus room `'table'`, `http.ts` `POST /api/tables` + `/api/tables/:code/ticket`, in-memory `registry.ts`) |
| Server: rooms, directory, auth, admin | `apps/server/src/{rooms,directory,auth,admin}` |
| Server: game module / automatic Storyteller | `apps/server/src/game/**`, `apps/server/src/auto/**` (docs/auto-storyteller.md) |
| Server: world (movement, doors, escorts, visibility) | `apps/server/src/world/**` |
| Server: voice grants / zones | `apps/server/src/voice/**`, `packages/voice/**` |
| Talk modes (normal / whispering, 2026-12-15) | protocol `talk.ts` + `talkShared.ts`; server `apps/server/src/talk/index.ts` (chat routing, `chat:hidden`, `talk:state`, `talk:whisperers` with `talking[]` yellow + `heard[]` green, so viewers without voice see talkers too); client `apps/client/src/talk/index.ts` (`talkStore`, T key), whisper permissions in `voice/VoiceEngine.ts` `applyWhisper`, bubbles in `game/social/speech.ts` (+ `game/social/bubbles.ts`, `game3d/overlay/bubbles.ts`), outline colours in `game3d/TownGame3d.ts` `talkingRims` and `game/fx/talking.ts` |
| Waiting-room layout (2026-12-20) | `apps/client/src/ui/lobby/WaitingRoom.tsx` (sheet + Tab stripe `StripeArrow`, right-side `.ct-players` list + P, `LobbyModal` dialogs: Share, Lobby settings, Change character), `ui/lobby/lobbyUi.ts` (`lobbyDialog` store), toolbar buttons in `game/GameScreen.tsx`, the dock's character button in `ui/social/SocialPalette.tsx`, styles in `ui/lobby/lobby.css` |
| Online Grimoire (2026-12-21) | story in the lobby `apps/client/src/ui/storyteller/lobbyGrimoire.tsx` (button in `prepareSlot.tsx`), in-game `grimoire.tsx` (key G) + `swap.ts`; server `apps/server/src/game/index.ts` `resolveStory` + deal `'story'`, start rule in `rooms/memberUtil.ts` `startBlockers` (`storyPlayers`, env `REQUIRE_STORY`); shared table pieces `ui/table/parts.tsx`; docs/auto-storyteller.md |
| Tips at home (2026-12-21) | `apps/client/src/ui/hud/tips.ts` (pure list) + `HomeTips.tsx` (card in the inside panel, `game/GameScreen.tsx`) |
| Client shell + routing + lazy chunks | `apps/client/src/main.tsx`, `ui/common/{route,lazy}.ts(x)`, `ui/lobby/LobbyRoute.tsx` |
| Client town, v3 3D (default) | `apps/client/src/game3d/**` (`TownGame3d.ts` mount; `world/`, `avatars/`, `overlay/`, `input/`, `net/`; `vendor/` is the only code touching the read-only `v3/pixel3d/**`); build-time vendor patches `apps/client/build/pixel3dImports.ts`; contract `docs/v3/INTEGRATION.md` |
| Client town, v2 Classic (Phaser, `/v2/`) | `apps/client/src/game/**` (`TownScene.ts`, `fx/tier.ts` render tier, `social/**` pins/emotes; `game/rules/**` shared movement rules) |
| Client UI | `apps/client/src/ui/{auth,lobby,hud,clock,storyteller,voice,chat,notebook,story,social,admin,rulebook,table}` (`rulebook/` = Rulebook Grimoire, `table/TableRoute.tsx` = Table mode) |
| Client voice | `apps/client/src/voice/VoiceClient.ts` (static, tiny; `toggleMic` = V, `toggleSpeaker` = B, sends `voice:state` for the player-list icons) + `VoiceEngine.ts` (lazy, LiveKit); panel `ui/voice/index.tsx`, pixel icons `ui/voice/VoiceIcons.tsx` |
| Art (procedural pixel art, generated atlases) | `packages/assets/scripts/**` → `packages/assets/generated/*` (WebP + PNG; `generated/roles/` = 32×32 role icons for every character); URLs via `@ct/assets/runtime`; v3 town layout export `packages/assets/src/hollowmere/**` |
| Tests | package-local `*/test/*.test.ts`; `tests/{integration,security,e2e,perf,load}` |
| Deploy | `scripts/deploy-hshi-u1.sh`, `deploy/**`, docs/deployment.md, docs/security.md |

## Docs index

- `docs/vision.md`: product principles. Read it before changing behaviour.
- `docs/architecture.md`: topology, identity, lobby lifecycle, secrecy, voice privacy, and the **contract change log**. Append to the log when you change a contract.
- `docs/progress.md`: the status board. Its newest entry is "State after v3.5" in "v3 status", just above the v3.5 handoff.
- `docs/RELEASE-v3.md`: release notes for v3.0 to v3.5, plus the unreleased changes on `main`. `docs/RELEASE-v2.md` covers v2.0 to v2.4.
- `docs/v3/INTEGRATION.md`: the v3 contract, ownership, ports, vendor asks (§9.2) and decision log (§11).
- `docs/perf-v3/*.md`: v3 performance write-ups.
  - `laptop.md`: the real-laptop method.
  - `shaders.md`: v3.5 shaders.
  - `sprites.md`: v3.4 baked sprites.
  - `cpu.md`: the cpu tier.
  - `learnings.md`: the technique map.
  - The older v2 perf docs are `docs/perf-plan-v2.2.md` and `docs/perf-v2.2-results.md`.
- `docs/scripts-and-characters.md` and `docs/homebrew.md`: how characters and scripts are built and added.
- `docs/test-results.md`: every executed test command with its results, by date.
- `docs/deployment.md`, `docs/security.md`, `docs/security-review.md`: operations.
- Subsystem notes:
  - `docs/auto-storyteller.md`
  - `docs/game-records.md`
  - `docs/audio.md`
  - `docs/tutorial.md`
  - `docs/rules-audit.md`
  - `docs/world-audit.md`

## Current state and open work

- **Prod:** v3.5 (`a722b44`, tag `v3.5`) was deployed on 2026-10-18. Whether anything newer is deployed is **not recorded**.
  - Since v3.5, `main` gained the multi-script merge (PR #6, 2026-10-21), Table mode (2026-12-08 to 12-10) and the rulebook text fix (PR #17).
  - None of these has a recorded test gate or deploy in `docs/test-results.md`.
- **Before shipping `main`:** run the full gate (`docs/test-results.md` "v3.5 release gate").
  - Include `tests/integration/table.test.ts`, `apps/server/test/scripts.deal.test.ts` and the secrecy tests.
  - Record the commands you ran.
- **Details:** `docs/progress.md` → "State after v3.5 (2026-12-15)" has the open items. It covers Table mode gaps, v3 perf leftovers, the v4 list and owner actions. The older entries below it are history.
