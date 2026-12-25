# Architecture

LibreRails is a TypeScript monorepo with a strict separation between the **rules
engine**, the **server**, and the **client**. The engine is the source of truth
for *what the game is*; everything else is transport and presentation.

```
                    ┌─────────────────────────────┐
                    │        @librerails/core      │
                    │  pure, deterministic engine   │
                    │  state + actions + reducer    │
                    │  (no I/O, no framework, no UI)│
                    └───────────────┬──────────────┘
                                    │ imports
          ┌─────────────────────────┼──────────────────────────┐
          │                         │                           │
┌─────────▼─────────┐    ┌──────────▼──────────┐     ┌──────────▼──────────┐
│ @librerails/mapfmt│    │ @librerails/server  │     │  @librerails/web    │
│ map model + I/O   │    │ Node + WebSocket     │     │  React + Canvas      │
│ import/export      │    │ lobbies, persistence │     │  rendering + input   │
└───────────────────┘    └─────────┬───────────┘     └──────────┬──────────┘
          ▲                         │  authoritative state        │
          └─────────────────────────┤  diffs over WS              │
                                     └─────────────────────────────┘
```

## Principles

1. **The engine is pure and deterministic.** `reduce(state, action) -> state`.
   No clocks, no randomness except via an injected, seeded RNG. Same inputs ⇒
   same outputs. This makes the game testable, replayable, and
   server-authoritative with trivial client prediction.
2. **The server is authoritative.** Clients send *intents* (actions); the server
   validates them against the engine and broadcasts the resulting state (or
   diffs). Clients never compute canonical state.
3. **The client is "just" a view.** All game logic lives in `core`. The web
   client renders state and collects input. This is what lets the UI/UX be
   ambitious without risking rule drift.
4. **Content is data, not code.** Maps are data loaded at runtime (`mapfmt`),
   never hardcoded. This keeps the IP boundary clean and makes modding natural.

## Package boundaries

### `@librerails/core`
- Domain types: `GameState`, `Board`, `Milepost`, `TrackSegment`, `Player`,
  `Train`, `Cargo`, `DemandCard`, `Turn`.
- Action types and a reducer. Rule validation (legal moves, build costs,
  delivery payouts, win checks).
- Deterministic seeded RNG for card draws.
- **Depends on:** nothing (except `@librerails/mapfmt` types for the board model).

### `@librerails/mapfmt`
- The canonical LibreRails map format (`.lrmap`, JSON-based, documented).
- Import/export. A **clean-room importer** for other games' owned files
  (format reverse-engineered for interoperability; ships no content).
- Validation of maps against the engine's board model.

### `@librerails/server`
- HTTP (health, static client, map upload endpoints) + WebSocket game transport.
- Lobby/room management, matchmaking, turn orchestration, persistence
  (pluggable; start with in-memory + file snapshots, add a DB later).
- Runs the authoritative engine instance per game.

### `@librerails/web`
- Rendering (Canvas/WebGL for the board; React for HUD/menus/overlays).
- Input: track-drawing UX, train routing, card management — the "dramatically
  better" part.
- Talks to the server over WebSocket; applies state/diffs.

## Networking model

- Transport: WebSocket at `/ws`, JSON messages (binary/diff later if needed).
  The types live in `packages/server/src/protocol.ts`.
- Client → server: `CreateRoom`, `JoinRoom` (new seat by `name`, or reclaim a
  seat by `token`), `LeaveSeat` (lobby only), `StartGame` (host only),
  `Intent` (an engine `Action`), `Chat`, `WatchRoom` / `Unwatch` (a shared
  screen), `Pointer` (what the player on turn is planning, for shared screens).
- Shared screens (`/tv`): a connection that sends `WatchRoom` gets every
  `RoomState` and `StateSync` of that room without holding a seat, and can do
  nothing else there; `RoomView.watchers` counts them. A player's client sends
  `Pointer` (their planned route, at most 256 mileposts, and the contract offer
  they point at) while a screen watches; the server forwards it to the room's
  watchers only and keeps nothing.
- Server → client: `Hello`, `RoomCreated`, `Joined` (seat id + secret token,
  sent only to that connection), `RoomState` (public room view, never tokens),
  `StateSync` (full engine state), `Chat`, `Watching` (to a new watcher),
  `Pointer` (to watchers), `Error`.
- `CreateRoom` may carry `win` (`wealth`, 150 to 500, and `cities`: `auto`,
  `all-but-one` or `all`); the server turns it into the game's own ruleset.
- Moves over several turns are the web client's (`packages/web/src/trip.ts`): it
  sends ordinary `Intent`s at each turn, so the server knows nothing of them and
  they pause while the page is closed.
- Computer players chat too (`packages/server/src/banter.ts`): the server sends
  their lines as ordinary `Chat` messages from their seats. It is kept out of
  the engine and the action log, so replays do not depend on it.
- The server rejects illegal intents and never trusts client-computed state. A
  connection may only send intents for seats it holds; one connection may hold
  several seats (hot-seat).
- Reconnection: a client keeps its seat token and sends `JoinRoom` with it;
  that takes the seat over from any stale connection.
- Persistence: after every change the room (seats with hashed tokens, engine
  state, and the accepted-action log) is written to `DATA_DIR/<ROOM>.json`
  (write-then-rename) and restored on startup.
- HTTP: `/healthz`, `/api/maps`, `/api/rooms/<ROOM>`.
- Saved maps: `POST /api/maps` with `{map, author}` saves a map made in the
  editor and answers with its id and a key; `PUT` and `DELETE
  /api/maps/<id>` with `Authorization: Bearer <key>` change or remove it, and
  `GET /api/maps/<id>` hands a built-in or saved map to the editor (imported
  maps are never handed out). Maps live in `DATA_DIR/maps/` as
  `<id>.lrmap.json` beside `<id>.meta.json` (author, dates, and a hash of the
  key). There are no accounts: the key, kept in the maker's browser, is the
  proof. Uploads are checked like any map, limited in size and count, and
  saves are rate-limited per address.

## Why web + container

- Best reach for a polished UI and painless multiplayer (no per-OS installers).
- The whole stack Dockerizes into one image serving the client and the game
  server; `docker compose up` is the entire deployment story.
