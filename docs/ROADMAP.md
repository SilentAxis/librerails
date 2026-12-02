# Roadmap

Milestones are ordered by dependency, not date. Each should land as its own PR
with tests.

## M0 — Scaffold ✅
- Monorepo, licensing (AGPL + CC-BY-SA), IP policy, Docker, CI-ready structure.
- Empty-but-coherent `core` / `mapfmt` / `server` / `web` packages that build.

## M1 — Core domain model ✅
- Full type model: board (mileposts, terrain, cities), track, players, trains,
  cargo, demand cards, turn phases.
- Map format (`.lrmap`) v1 + loader/validator in `mapfmt`.
- A tiny original built-in map for testing.

## M2 — Rules engine ✅
- Reducer + action validation: build track (terrain costs), move train
  (speed/limits), load/unload, fulfill demand (payouts, redraw), bank/economy.
- Win conditions (connect N major cities + wealth threshold).
- Seeded RNG; deterministic replay; comprehensive unit tests.

## M3 — Server + hot-seat play ✅
- WebSocket transport, room/lobby, authoritative turn loop.
- One game, multiple clients; reconnection; file-snapshot persistence.
- Hot-seat: one connection may hold several seats.
- Not yet: cleanup of abandoned rooms, per-connection rate limits, spectators,
  turn timers (see M4/M6).

## M4 — Web client (the UX leap)
- Board rendering (Canvas/WebGL), smooth pan/zoom.
- Track-drawing interaction that is genuinely better than the original:
  drag-to-plan routes, cost preview, undo, snap-to-milepost.
- HUD: hand of demand cards, train status, bank, turn timer.
- Online multiplayer end-to-end.

## M5 — Map importer (interoperability)
- Reverse-engineer the owned source format (data structures only) and implement a
  converter to `.lrmap`. Ships no content; user supplies files.
  (Groundwork can begin early while tools/knowledge are available.)
- Import UI with validation and a clear "this file is yours / not redistributed"
  notice.

## M6 — Content + polish
- Several original, CC-BY-SA maps.
- AI opponents (optional), spectating, match history, accessibility pass,
  i18n, mobile-friendly layout.

## Later / ideas
- Play-by-"async" (take your turn whenever) as a modern replacement for the old
  play-by-email flow.
- Tournament/ranked rooms, map editor in-browser, replay sharing.
