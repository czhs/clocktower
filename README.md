# Clocktower Town

A browser-based pixel-art town for Blood on the Clocktower, with a human Storyteller, private cottages,
text/voice chat, and 5–15 players per game. It covers Trouble Brewing, Bad Moon Rising, Sects & Violets,
Travellers, Fabled and homebrew characters. The 3D town is at `/` and the 2D Classic town at `/v2/`.
**Table mode** (`/table/<code>`) is a phone companion for in-person games: seats, face-down character
coins and a Storyteller grimoire.

## Preview locally with Docker

Install and start Docker Desktop, then from this folder:

```sh
docker compose up --build -d
```

Open **http://localhost:3002**. Create a local account and a lobby. You can explore the town,
walk inside houses, and try chat before starting a game. Use a separate browser profile or private
window for a second account; two tabs in the same profile share an account and take over its seat.
Starting a game requires five ready players and a Storyteller.

After editing code, run the same command again and refresh the browser. This preview serves a
built client, so changes require a rebuild. To inspect logs or stop it:

```sh
docker compose logs -f app
docker compose down
```

Accounts, notebooks, and saved records live in the `local-data` Docker volume and survive rebuilds
and `down`. Login secrets are generated on first launch and kept in the same volume. Running games
are in memory and end on restart. This setup has its own database and listens only on your computer;
it does not deploy to or connect to the shared game server.

If port 3002 is occupied, run `CT_LOCAL_PORT=3003 docker compose up --build -d` and open
http://localhost:3003. Keep that variable when running subsequent Compose commands.

Voice works out of the box: Compose also starts a local LiveKit server in dev mode (ports 7880,
7881/tcp and 7882/udp on 127.0.0.1; key `devkey`, secret `secret`), and the app shares its network.
To use another LiveKit instead (e.g. a Cloud development project), provide `CT_LOCAL_LIVEKIT_URL`,
`CT_LOCAL_LIVEKIT_API_KEY`, and `CT_LOCAL_LIVEKIT_API_SECRET` to Compose. Rooms use the `local` prefix. Local HTTP on `localhost` supports mic
permission; opening the app on a phone over a LAN address requires separate networking/HTTPS setup.

## Without Docker

With **Node 24+** and **pnpm 10.34.7** installed:

```sh
pnpm install --frozen-lockfile
pnpm preview:local
```

Open http://localhost:3002. The local database and generated secrets are in ignored `data/local/`.
Stop with Ctrl-C and rerun `pnpm preview:local` after changes. On platforms without a prebuilt
`better-sqlite3` binary, installation also needs Python and a C++ build toolchain.

If you have npm but an older Node version or no pnpm, use an isolated toolchain without replacing
your installed Node:

```sh
npm exec --yes --package=node@24 --package=pnpm@10.34.7 -- pnpm install --frozen-lockfile
npm exec --yes --package=node@24 --package=pnpm@10.34.7 -- pnpm preview:local
```

## Development notes

- [Product vision](docs/vision.md), [architecture](docs/architecture.md), [v2 release notes](docs/RELEASE-v2.md).
- Chat shows as speech bubbles over the speaker: each line is its own bubble for 5 s, up to 3 per
  person (a 4th pops the topmost). Press T to whisper: outdoors by day only people within 3 steps hear
  and read you, and others see "…". Indoors and at night it is normal talk. Enter opens chat.
- Press Tab (or click the stripe on its right edge) to hide or show the waiting-room sheet. The player list on the right hides with P. Share (code and link) and Lobby settings are buttons in the top-right toolbar (Share · Lobby · Rules · Settings · How to play).
- In the waiting room, the round Character button (bottom right, above Pins) opens the character picker. On phones the toolbar folds into one Menu button.
- The Storyteller sets the story in the waiting room with the Grimoire ("Open Grimoire"); the game then starts with exactly that many players. In the game, G opens the Grimoire: seats, tokens, the next step, tonight's visits, and Visit to jump into a house.
- Players waiting in their own home get a tips card (what is happening, their character, how things work) with Next, Back and Hide tips.
- Voice is two switches in the Voice panel, like a video call: **Mic** (V) and **Speaker** (B), crossed out in red when off. The first press turns voice on. The player list shows everyone's mic and speaker.
- Talking outlines: green for everyone you hear and for yourself while your mic is live, amber for a whisperer you can
  see but are out of range of. The server relays who is talking, so players who have not joined voice see them too.
- Voice and text stay within the current area in every phase, including the waiting room and
  after a game: the square, or the cottage you are in. There is no direct-message inbox.
- Walk indoors with WASD/arrows or tap the floor. Walk down through the doorway, use Leave, or press
  Escape to exit. Night locks and Storyteller movement controls still apply.
- Shared-host builds, tests, and deployments follow [CLAUDE.md](CLAUDE.md). The local preview above
  is a separate, explicitly requested workflow.
