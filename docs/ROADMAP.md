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

## M4 — Web client (the UX leap) 🚧
- ✅ Board rendering (Canvas), smooth pan/zoom: drag, wheel, trackpad and
  two-finger pinch.
- ✅ Track drawing: drag-to-plan or tap-tap with automatic cheapest routing,
  live cost preview computed by the engine itself, undo/clear,
  snap-to-milepost.
- ✅ Train moves planned the same way along your own track.
- ✅ HUD: contracts, train status, cash, load/deliver, upgrades, players, chat.
- ✅ Lobby: create/join by code, invite link (share sheet on phones),
  hot-seat players, host start; auto-reconnect.
- ✅ Phones and tablets: touch-first input, bottom-sheet panel under 900px,
  44px tap targets, safe areas.
- ✅ Online multiplayer end-to-end.
- ✅ Undo within your turn: builds, moves, loads and phase changes, one at a
  time (deliveries are final); End turn on the last step.
- ✅ Map lines: coastlines, lake shores, rivers and borders (drawing only).
- ✅ Big screen + phones: `/tv` shows a room on a TV (the whole board, whose
  turn it is, every player's cash, train and cargo, disaster news, and a QR
  code to join) while everyone plays from their own phone. It watches without
  a seat and needs no input once the game is on. The player on turn's planned
  route and the contract offer they point at show on the TV as they go, and
  the phone follows its own train. For an Apple TV, AirPlay the `/tv` page
  from a Mac (as a separate display) or an iPad; a smart TV's own browser, a
  laptop on HDMI or a casting stick work the same way. A native tvOS app is
  not planned (see Later).
- ✅ `/tv?new` starts a room as soon as the page opens (optional `map=`,
  `rules=`, `disasters=off`), for screens nobody clicks on: e.g. a browser
  added to Steam as a non-Steam game with `--kiosk --app=…/tv?new` and
  streamed to an Apple TV with the Steam Link app.
- Still to do: turn timer (needs server support), animations, keyboard-only
  board navigation.

## M5 — Map importer (interoperability) 🚧
- ✅ Format notes for legacy `.ebm` maps, structure only:
  [`docs/formats/legacy-crayon-rail.md`](formats/legacy-crayon-rail.md).
- ✅ Converter to `.lrmap` (mileposts, terrain, cities, goods) with per-file
  warnings; flat-top hex layout so imported maps keep their shape.
- ✅ `npm run import-map -- <file>` writes to the git-ignored `imports/`; the
  server lists those maps as "imported, your file" with an ownership notice.
- ✅ Fills the whole grid: unlisted points on land become plain mileposts,
  with land found from the file's coastline, lake and border points; `H`
  marks water. (Before this, imported boards kept only the listed points and
  fell apart into islands.)
- Still to do: water crossings (rivers,
  lakes, coastlines) once the engine supports edge costs; optionally import
  the map's demand cards and rule parameters; in-browser import for
  self-hosted servers.

## M6 — Content + polish 🚧
- ✅ Computer players: the host adds them in the lobby; the server plays their
  turns with the engine's own rules (`chooseBotAction` in `core`, stateless
  and deterministic, so bot turns survive a restart). One difficulty for now.
- ✅ Quit game: the computer takes over the quitting player's seats and the
  game goes on; when nobody is left the game ends. "Back to menu" keeps your
  seat, and the room code (or invite link) brings you back to it.
- ✅ Card sets: a map can bring its own demand cards, generator settings, or
  both ([format](formats/lrmap.md#card-set-demand)). Generated payouts follow
  the land distance from the nearest producer.
- ✅ Regional goods: our own table of what real places produce, to suggest
  what a city makes on a real-world map. Each town also gets the goods its
  Wikipedia article's Economy section names (Sudbury nickel, Hamilton steel,
  Sarnia chemicals), ahead of its area's.
- ✅ Map editor in the browser (`/editor`): lay a board out from any real
  region (Natural Earth coastlines, lakes, rivers, borders and cities;
  hills and mountains from open elevation data), or start from a blank sea;
  paint terrain, place and edit cities and their goods (with suggestions for
  the area), write contracts or tune the generated ones, deal a sample hand,
  undo and redo; drafts are kept in the browser, maps download as `.lrmap`.
  Major cities go on the biggest landmass, and the editor refuses a map whose
  great cities cannot all be joined (no ferries yet).
- ✅ Trace over a picture in the editor: pin two places on it to where they
  are on the board and it is moved, turned and sized to match; the picture
  stays in the browser.
- ✅ Disasters: blizzards, sandstorms, floods, derailments, strikes,
  fighting and outbreaks, as cards in the contract deck, fitted to each map
  and its climate; on by default,
  the host can turn them off.
- ✅ Major cities drawn as red octagons, to stand out.
- ✅ More detail on real-region maps: hills judged against the region itself,
  so gentle country shows its own hills (a choice; world-standard hills are
  still there), and detailed rivers, with more of them the closer the
  mileposts are (or as many as you choose).
- ✅ Cut a real-region map to countries or states: tap them on the world map
  (Michigan gives both peninsulas and nothing of its neighbours); land
  outside gets no mileposts or cities, the sea around is kept.
- ✅ More terrain: hot desert, cold desert and tundra. Real-region maps get
  them from our own table of the world's deserts and the Arctic tree line;
  the editor can paint them anywhere. Classic rules price deserts like clear
  ground and tundra like a mountain.
- ✅ Save maps on the server and play them: no accounts, a key kept in the
  maker's browser lets them change or delete a map; saved maps show in the
  lobby as made by players, and open in the editor (other people's as a copy).
- Still to do: several original, CC-BY-SA maps; difficulty levels; letting the
  host hand a seat whose player has gone offline to the computer; spectating
  from a phone (shared screens can already watch); match history; accessibility pass; i18n.

## Later / ideas
- A native tvOS app, so an Apple TV can show a game without another device
  AirPlaying to it. tvOS has no web view, so it would need its own board
  renderer talking the same WebSocket protocol as a watcher.
- Play-by-"async" (take your turn whenever) as a modern replacement for the old
  play-by-email flow.
- Tournament/ranked rooms, replay sharing.
