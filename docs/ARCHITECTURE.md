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

- Transport: WebSocket, JSON messages initially (binary/diff later if needed).
- Message kinds: `JoinRoom`, `Intent` (client→server), `StateSync`, `StateDiff`,
  `Error`, `Chat` (server→client).
- The server rejects illegal intents and never trusts client-computed state.

## Why web + container

- Best reach for a polished UI and painless multiplayer (no per-OS installers).
- The whole stack Dockerizes into one image serving the client and the game
  server; `docker compose up` is the entire deployment story.
