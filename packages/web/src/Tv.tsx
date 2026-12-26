// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

/**
 * The shared screen: a TV (or any big display) that shows the whole board to
 * the room while everyone plays from their own phone. It watches the room
 * without a seat and needs no input once the game is under way.
 *
 * Open /tv on the device that drives the TV, e.g. a Mac or iPad AirPlaying
 * to an Apple TV, a laptop on HDMI, or a smart TV's own browser. /tv?new
 * starts a room straight away, for screens nobody can click on (see tvStart).
 */

import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { greatCitiesNeeded, RULESETS, rulesetById, wealthGoal } from '@librerails/core';
import type { GameState, Player, PlayerId } from '@librerails/core';
import { Board, type PlanMode } from './Board';
import { DisasterNews, DisasterStrip } from './Disasters';
import { phaseLabel, spotHighlight } from './Game';
import { BoardIndex } from './geometry';
import { useMaps } from './Lobby';
import { inviteUrl, useGameConnection, type GameConnection } from './net';
import { previewMove, previewTrack } from './planner';
import { Qr } from './Qr';
import { autoStartFrom } from './tvStart';
import { citiesPhrase, useWinGoal, WinSettings, winSummary } from './WinSettings';

export const TV_PATH = '/tv';

const noop = (): void => {};

export function TvScreen() {
  const conn = useGameConnection({ watch: true });
  useWakeLock();

  let body;
  if (!conn.roomId) body = <TvHome conn={conn} />;
  else if (conn.game) body = <TvGame conn={conn} game={conn.game} />;
  else body = <TvLobby conn={conn} />;

  return (
    <div className="tv">
      {body}
      {conn.status !== 'connected' && (
        <div className="tv-offline" role="status">
          {conn.status === 'connecting' ? 'Connecting…' : 'Reconnecting…'}
        </div>
      )}
    </div>
  );
}

/** Keep the screen from sleeping while it shows the game. */
function useWakeLock(): void {
  useEffect(() => {
    type Sentinel = { release(): Promise<void> };
    const wl = (navigator as Navigator & { wakeLock?: { request(t: 'screen'): Promise<Sentinel> } }).wakeLock;
    if (!wl) return;
    let lock: Sentinel | null = null;
    let gone = false;
    const take = (): void => {
      if (document.visibilityState !== 'visible') return;
      wl.request('screen')
        .then((l) => {
          if (gone) void l.release();
          else lock = l;
        })
        .catch(() => {
          /* refused (battery saver, no permission): the screen may sleep */
        });
    };
    take();
    document.addEventListener('visibilitychange', take);
    return () => {
      gone = true;
      document.removeEventListener('visibilitychange', take);
      void lock?.release();
    };
  }, []);
}

function FullScreenButton() {
  const [full, setFull] = useState(() => !!document.fullscreenElement);
  useEffect(() => {
    const on = () => setFull(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', on);
    return () => document.removeEventListener('fullscreenchange', on);
  }, []);
  if (full || !document.documentElement.requestFullscreen) return null;
  return (
    <button type="button" className="ghost tv-full" onClick={() => void document.documentElement.requestFullscreen().catch(noop)}>
      Full screen
    </button>
  );
}

/* ------------------------------------------------------------------ */

/** No room yet: show one by its code, or start a new game on this screen. */
function TvHome({ conn }: { conn: GameConnection }) {
  const maps = useMaps();
  const [code, setCode] = useState('');
  const [mapId, setMapId] = useState('');
  const [rulesetId, setRulesetId] = useState(RULESETS[0]!.id!);
  const [disasters, setDisasters] = useState(true);
  const goal = useWinGoal(rulesetId);
  const chosenMap = (maps.some((m) => m.id === mapId) && mapId) || maps[0]?.id || '';
  const validCode = /^[A-Za-z0-9]{6}$/.test(code.trim());

  // /tv?new: create a room as soon as the maps are known, once.
  const auto = useMemo(
    () => autoStartFrom(location.search, maps.map((m) => m.id), RULESETS.map((r) => r.id!)),
    [maps],
  );
  const asked = useMemo(() => new URLSearchParams(location.search).has('new'), []);
  const autoDone = useRef(false);
  useEffect(() => {
    if (!auto || autoDone.current) return;
    autoDone.current = true;
    conn.createRoom(auto.mapId, '', auto.rulesetId, auto.disasters);
    // Leaving the room later shows this page, not another new room.
    history.replaceState(null, '', location.pathname + location.hash);
  }, [auto, conn]);
  if (asked && !autoDone.current && !conn.error) return <main className="tv-home tv-sub">Starting a new game…</main>;

  const watch = (e: FormEvent) => {
    e.preventDefault();
    if (validCode) conn.watchRoom(code.trim().toUpperCase());
  };
  const create = (e: FormEvent) => {
    e.preventDefault();
    if (chosenMap) conn.createRoom(chosenMap, '', rulesetId, disasters, goal.win);
  };

  return (
    <main className="tv-home">
      <h1 className="tv-title">LibreRails</h1>
      <p className="tv-sub">The big screen: everyone sees the board here and plays from their own phone.</p>
      {conn.error && (
        <div className="banner" role="alert" onClick={conn.clearError}>
          {conn.error}
        </div>
      )}
      <div className="tv-home-cards">
        <form className="card stack" onSubmit={create}>
          <h2>New game on this screen</h2>
          <label className="field">
            <span>Map</span>
            <select value={chosenMap} onChange={(e) => setMapId(e.target.value)}>
              {maps.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                  {m.author ? ` by ${m.author}` : ''}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Rules</span>
            <select value={rulesetId} onChange={(e) => setRulesetId(e.target.value)}>
              {RULESETS.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
          </label>
          <WinSettings goal={goal} rulesetId={rulesetId} map={maps.find((m) => m.id === chosenMap)?.greatCities} />
          <label className="check">
            <input type="checkbox" checked={disasters} onChange={(e) => setDisasters(e.target.checked)} />
            Disasters
          </label>
          <button type="submit" disabled={!chosenMap}>
            Create room
          </button>
          <p className="hint">Players then scan the code on screen with their phones. The first to sit down hosts.</p>
        </form>
        <form className="card stack" onSubmit={watch}>
          <h2>Show a game</h2>
          <label className="field">
            <span>Room code</span>
            <input
              value={code}
              maxLength={6}
              autoCapitalize="characters"
              autoCorrect="off"
              spellCheck={false}
              onChange={(e) => setCode(e.target.value.toUpperCase())}
              placeholder="ABC234"
              className="code"
            />
          </label>
          <button type="submit" disabled={!validCode}>
            Show on this screen
          </button>
          <p className="hint">Already made a room on a phone? Its code is at the top of the phone’s screen.</p>
        </form>
      </div>
    </main>
  );
}

/* ------------------------------------------------------------------ */

/** Join here: a big QR code and the room code, and who has sat down. */
function TvLobby({ conn }: { conn: GameConnection }) {
  const room = conn.room;
  if (!room) return <main className="tv-home tv-sub">Loading room…</main>;
  const url = inviteUrl(room.id);
  const host = room.seats.find((s) => s.id === room.host);
  return (
    <main className="tv-lobby">
      <section className="tv-join">
        <Qr text={url} label={`QR code to join room ${room.id}`} className="tv-qr-big" />
        <div className="tv-join-text">
          <div className="tv-label">Scan to join, or open</div>
          <div className="tv-url">{url.replace(/^https?:\/\//, '').replace(/#.*$/, '')}</div>
          <div className="tv-label">and enter room code</div>
          <div className="tv-code">{room.id}</div>
        </div>
      </section>
      <section className="tv-seats">
        <h2>
          Players <span className="muted">{room.seats.length}/{room.maxSeats}</span>
        </h2>
        {room.seats.length === 0 && <p className="tv-sub">Nobody yet. The first to sit down hosts the game.</p>}
        <ul>
          {room.seats.map((s) => (
            <li key={s.id}>
              <span className="swatch" style={{ background: s.color }} />
              <span className="grow">{s.name}</span>
              {s.id === room.host && <span className="badge">host</span>}
              {s.bot && <span className="badge bot">computer</span>}
              {!s.bot && <span className={`dot ${s.connected ? 'connected' : 'disconnected'}`} />}
            </li>
          ))}
        </ul>
        <p className="tv-sub">
          {host ? `${host.name} starts the game from their phone.` : 'Waiting for players…'}
          <br />
          <span className="muted">
            {rulesetById(room.rulesetId).name} · disasters {room.disasters ? 'on' : 'off'}
            <br />
            To win: {winSummary(room, maps.find((m) => m.id === room.mapId)?.greatCities)}
          </span>
        </p>
        <div className="tv-lobby-actions">
          <FullScreenButton />
          <button type="button" className="ghost" onClick={conn.leaveRoom}>
            Another room
          </button>
        </div>
      </section>
    </main>
  );
}

/* ------------------------------------------------------------------ */

/** The game: the whole board, and the scores down the side. */
function TvGame({ conn, game }: { conn: GameConnection; game: GameState }) {
  const index = useMemo(() => new BoardIndex(game.board), [game.board]);
  const active = game.players[game.turn.player]!;
  const phase = game.turn.phase;
  const bots = useMemo(() => new Set(conn.room?.seats.filter((s) => s.bot).map((s) => s.id) ?? []), [conn.room]);
  const turnKey = `${active.id}/${game.turn.round ?? 0}/${game.turn.seq ?? 0}/${phase}`;

  // What the player on turn is planning on their phone, until the turn or phase moves on.
  const [pointer, setPointer] = useState(conn.pointer);
  useEffect(() => setPointer(conn.pointer), [conn.pointer]);
  useEffect(() => setPointer(null), [turnKey]);
  const theirs = pointer && pointer.seat === active.id ? pointer : null;
  const plan = theirs?.plan ?? [];

  const mode: PlanMode = phase === 'build' ? 'build' : phase === 'move' ? 'move' : 'view';
  const me = active.id as PlayerId;
  const trackPreview = useMemo(
    () => (mode === 'build' && plan.length > 1 ? previewTrack(game, me, plan) : null),
    [mode, plan, game, me],
  );
  const movePreview = useMemo(
    () => (mode === 'move' && plan.length > 0 ? previewMove(game, me, plan) : null),
    [mode, plan, game, me],
  );
  const highlight = useMemo(() => spotHighlight(game, theirs?.spot ?? null), [game, theirs]);

  let planning: string | null = null;
  if (trackPreview?.ok && trackPreview.actions.length > 0) {
    planning = `Planning ${trackPreview.actions.length} segment${trackPreview.actions.length === 1 ? '' : 's'} · $${trackPreview.total}`;
  } else if (movePreview?.ok && plan.length > 1) {
    planning = `Planning a move of ${movePreview.steps}`;
  } else if (theirs?.spot) {
    planning = `Looking at ${theirs.spot.commodity} → ${theirs.spot.city}`;
  }

  const winner = game.winner ? game.players.find((p) => p.id === game.winner) : undefined;
  const turnStyle = { ['--turn-color' as string]: active.color } as React.CSSProperties;
  const connected = new Map(conn.room?.seats.map((s) => [s.id, s.connected]) ?? []);

  return (
    <div className="tv-game" style={turnStyle}>
      <div className="tv-board">
        <Board
          game={game}
          index={index}
          mode={mode}
          me={me}
          plan={plan}
          trackPreview={trackPreview}
          movePreview={movePreview}
          onPlanPoint={noop}
          highlight={highlight}
        />
        <DisasterStrip game={game} mine={[]} derailedNow={false} onLook={noop} />
        {!winner && <DisasterNews game={game} mine={[]} onLook={noop} autoCloseMs={9000} />}
        {winner && (
          <div className="tv-winner" role="status">
            <span className="swatch" style={{ background: winner.color }} /> {winner.name} wins!
            <button type="button" className="secondary tv-exit" onClick={conn.leaveRoom}>
              Exit game
            </button>
          </div>
        )}
      </div>

      <aside className="tv-side">
        {!winner && (
          <div className="tv-turn">
            <div className="tv-turn-who">
              <span className="swatch" style={{ background: active.color }} />
              <span className="grow">{active.name}</span>
            </div>
            <div className="tv-turn-phase">
              {phaseLabel(game)}
              {bots.has(active.id) && <span className="muted"> · computer</span>}
            </div>
            <TurnMeter game={game} active={active} />
            {planning && <div className="tv-planning">{planning}</div>}
          </div>
        )}
        <ul className="tv-players">
          {game.players.map((p, i) => (
            <TvPlayer
              key={p.id}
              game={game}
              p={p}
              active={i === game.turn.player && !winner}
              bot={bots.has(p.id)}
              online={connected.get(p.id) ?? false}
            />
          ))}
        </ul>
        <p className="tv-goal">
          To win: join {citiesPhrase(greatCitiesNeeded(game), game.board.mileposts.filter((m) => m.city?.great).length)} and hold $
          {wealthGoal(game)}
        </p>
        {conn.roomId && (
          <div className="tv-corner">
            <Qr text={inviteUrl(conn.roomId)} label={`QR code for room ${conn.roomId}`} className="tv-qr-small" />
            <div>
              <div className="muted">Room</div>
              <div className="tv-code-small">{conn.roomId}</div>
              <div className="tv-corner-buttons">
                <FullScreenButton />
                {/* Only this screen stops showing the game: the phones play on. */}
                <button type="button" className="ghost tv-exit" onClick={conn.leaveRoom}>
                  Exit game
                </button>
              </div>
            </div>
          </div>
        )}
      </aside>
    </div>
  );
}

function TurnMeter({ game, active }: { game: GameState; active: Player }) {
  const phase = game.turn.phase;
  const meter =
    phase === 'build'
      ? { label: 'Budget', value: game.ruleset.buildBudgetPerTurn - game.turn.spentThisTurn, max: game.ruleset.buildBudgetPerTurn, unit: '$' }
      : phase === 'move'
        ? (() => {
            const speed = game.ruleset.trainTiers[active.train.tier]?.speed ?? 0;
            return { label: 'Moves', value: speed - game.turn.movedThisTurn, max: speed, unit: '' };
          })()
        : null;
  if (!meter) return null;
  return (
    <div className="tv-meter">
      <span className="tv-meter-fill" style={{ width: `${Math.max(0, (meter.value / Math.max(1, meter.max)) * 100)}%` }} />
      <span className="tv-meter-text">
        {meter.label} {meter.unit}
        {meter.value} of {meter.unit}
        {meter.max}
      </span>
    </div>
  );
}

function TvPlayer({
  game,
  p,
  active,
  bot,
  online,
}: {
  game: GameState;
  p: Player;
  active: boolean;
  bot: boolean;
  online: boolean;
}) {
  const tier = game.ruleset.trainTiers[p.train.tier];
  return (
    <li className={`tv-player${active ? ' active' : ''}`} style={{ ['--pc' as string]: p.color }}>
      <div className="tv-player-head">
        <span className="swatch" style={{ background: p.color }} />
        <span className="grow tv-player-name">{p.name}</span>
        {!bot && !online && <span className="tv-away">away</span>}
        <span className="tv-cash">${p.cash}</span>
      </div>
      <div className="tv-player-detail">
        <span>{tier?.name}</span>
        <span className="chips">
          {p.train.load.length === 0 ? (
            <span className="muted">no cargo</span>
          ) : (
            p.train.load.map((c, i) => (
              <span key={i} className="chip">
                {c}
              </span>
            ))
          )}
        </span>
      </div>
    </li>
  );
}
