# LibreRails

**An open, re-imagined crayon-rails train game.** Build track across a map, haul
cargo between cities, fulfill demand, and race to connect the great cities — with
a modern, fast, beautiful web UI and online multiplayer.

LibreRails is **free/libre software** (AGPL-3.0-or-later). It is an independent,
clean-room implementation of the *crayon-rail* board-game genre. It is **not**
affiliated with, endorsed by, or derived from any commercial product, and it
ships **no** third-party game content. See [`docs/IP-POLICY.md`](docs/IP-POLICY.md).

> Status: **early scaffold.** The architecture and project skeleton are in place;
> the rules engine, UI, and map importer are under active construction. See the
> [roadmap](docs/ROADMAP.md).

## What it is (and isn't)

- A reimplementation of the **rules and mechanics** of the crayon-rail genre
  (track-drawing, pickup-and-deliver, demand cards). Game *rules* are not
  copyrightable — only specific expression is. We write our own.
- Shipped with **original, freely-licensed maps** (CC-BY-SA-4.0).
- Able to **import map files you already own** from other games, for your own
  personal interoperability — LibreRails never bundles or redistributes that
  content. (See the IP policy.)
- **Not** a copy of any game's name, artwork, rulebook text, or map content.

## Quick start (development)

```bash
npm install          # installs all workspaces
npm run build        # builds the TypeScript projects
npm test             # runs the engine unit tests
npm run dev:server   # starts the game server (http + websocket)
npm run dev:web      # starts the web client (Vite dev server)
```

### Playing on phones and tablets

LibreRails runs in any modern mobile browser; there is nothing to install.
During development `npm run dev:web` listens on your local network, so a phone
on the same Wi-Fi can open the "Network" address Vite prints. Share a room with
the **Invite** button.

### Computer players and quitting

In the lobby, the host can **Add computer player** (up to six seats in all).
Each gets a railway name of its own.
The server plays their turns, with a short pause between moves so you can
follow them; `BOT_DELAY_MS` changes the pause (100 by default, in
milliseconds). They tease each other in the chat and answer what you write
there; use a computer player's name to pick who answers. The lines are built
in: nothing you type is sent to any other service. In a game, **Menu → Quit game**
hands your seat to the computer so everyone else can play on. **Back to
menu** keeps your seat: enter the room code again to return.

### Winning

When you create a game, choose the cash it takes to win ($150 to $500) and how
many great cities to join: the standard number (6 in the classic rules), all but
one, or all. Each choice shows what it comes to on your map, such as 6 of 10.
During a game, **Menu → Rules of this game** lists what it is played by: the
win, costs, limits, trains and disasters.

### Long moves

Plan a move that is too long for one turn, and LibreRails tells you about how
many turns it takes. Continue, and your train drives on by itself at each of
your turns until it arrives; **Stop** ends that at any time, and so does moving
by hand. It waits at a city where you can deliver, or load something a contract
wants. A planned track also shows its total cost when it is more than one
turn's build limit.

### Finding a city

Click a city's name in your contracts or on the Train tab to center the map on it.

### Undo

During your turn, **Undo** first removes points from the route you are
drawing. With nothing drawn, it takes back your last action, phase changes
included. Deliveries are final. On the load/deliver step, **End turn** passes
the turn.

### Importing a map file you own

LibreRails can convert map files from older crayon-rail programs that you
already own, so you can play them on your own server:

```bash
npm run build
npm run import-map -- path/to/your-map.ebm   # writes to imports/ (git-ignored)
npm run dev:server                           # lists it as "imported, your file"
```

Imported maps stay on your machine. Never commit or share them: see
[`docs/IP-POLICY.md`](docs/IP-POLICY.md).

## Run with Docker

```bash
docker compose up --build
```

Then open http://localhost:8080.

## Repository layout

```
packages/
  core/     Pure, deterministic rules engine (no UI, no I/O). The heart.
  mapfmt/   Map model + import/export (including a clean-room importer).
  server/   Authoritative game server: lobbies, state, persistence, websockets.
  web/      Browser client: rendering, input, the modern UI/UX.
docs/       Architecture, roadmap, rules, and IP policy.
```

## Licensing

- **Code:** [GNU AGPL-3.0-or-later](LICENSE).
- **Content** (maps, art, text assets): **CC-BY-SA-4.0** — see [`docs/LICENSING.md`](docs/LICENSING.md).

## Contributing

See [`CONTRIBUTING.md`](CONTRIBUTING.md). The most important rule: **never commit
third-party game content** (maps, art, rulebook text from other games).
