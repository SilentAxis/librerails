// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  asPlayerId,
  greatCitiesNeeded,
  isTrainUpgrade,
  milepostAt,
  reduce,
  sameCoord,
  strandedFee,
  suggestTrackSale,
  trackSaleValue,
  trainUpgradeCost,
  turnPhases,
  wealthGoal,
} from '@librerails/core';
import type { Action, Coord, GameState, Player, PlayerId } from '@librerails/core';
import { Board, type BoardFocus, type BoardHighlight, type PlanMode } from './Board';
import { DisasterNews, DisasterStrip } from './Disasters';
import { BoardIndex } from './geometry';
import { gameRules } from './gameRules';
import { citiesPhrase } from './WinSettings';
import { tvUrl, type GameConnection } from './net';
import { extendPath, previewMove, previewTrack, suggestBuildRoute, suggestMoveRoute, type TrackPreview } from './planner';
import { loadTrips, planTrip, saveTrips, tripGoal, tripStep, turnsLeft, type Trip, type TripPlan, type Trips } from './trip';

type Tab = 'turn' | 'contracts' | 'players' | 'chat';

/** Would the engine accept this action right now? */
const allowed = (game: GameState, action: Action): boolean => reduce(game, action).ok;

export function Game({ conn, game }: { conn: GameConnection; game: GameState }) {
  const index = useMemo(() => new BoardIndex(game.board), [game.board]);
  const active = game.players[game.turn.player]!;
  const bots = useMemo(() => new Set(conn.room?.seats.filter((s) => s.bot).map((s) => s.id) ?? []), [conn.room]);
  const myTurn = conn.seats.includes(active.id);
  // Hot-seat: the controls follow whichever held seat is on turn.
  const me: PlayerId | null = myTurn ? active.id : (conn.seats[0] as PlayerId | undefined) ?? null;
  const mePlayer = game.players.find((p) => p.id === me) ?? null;

  const phase = game.turn.phase;
  const mode: PlanMode = !myTurn ? 'view' : phase === 'build' ? 'build' : phase === 'move' ? 'move' : 'view';

  const [plan, setPlan] = useState<Coord[]>([]);
  const [tab, setTab] = useState<Tab>('turn');
  const [sheetOpen, setSheetOpen] = useState(false);

  // The contract offer being pointed at (or tapped): its cities flash on the board.
  const [spot, setSpot] = useState<Spot | null>(null);
  const highlight = useMemo(() => spotHighlight(game, spot), [spot, game]);

  // A new phase or turn starts with a clean plan.
  useEffect(() => setPlan([]), [game.turn.player, game.turn.phase]);

  const trackPreview = useMemo(
    () => (mode === 'build' && me && plan.length > 1 ? previewTrack(game, me, plan) : null),
    [mode, me, plan, game],
  );
  const movePreview = useMemo(
    () => (mode === 'move' && me && plan.length > 0 ? previewMove(game, me, plan) : null),
    [mode, me, plan, game],
  );

  // A way too long for this turn can be driven over several.
  const tripPlan = useMemo(
    () => (mode === 'move' && me && movePreview && !movePreview.ok ? planTrip(game, me, plan) : null),
    [mode, me, movePreview, plan, game],
  );

  const trainAt = mePlayer?.train.at ?? null;

  // Each of my turns' moves starts with the view on my train. With a shared
  // screen showing the whole board, the phone follows my train all turn.
  const onTv = (conn.room?.watchers ?? 0) > 0;
  const turnKey = `${active.id}/${game.turn.round ?? 0}/${game.turn.seq ?? 0}`;
  const trainFocus = useMemo<BoardFocus | null>(
    () =>
      myTurn && (phase === 'move' || onTv) && trainAt ? { at: trainAt, key: `${turnKey}/${phase === 'move' ? 'move' : 'turn'}` } : null,
    [myTurn, phase, trainAt, turnKey, onTv],
  );

  // Show the shared screen what I am planning: the route and the offer I point at.
  useSharePointer(conn, onTv && myTurn && !game.winner ? me : null, plan, spot);
  // "Show me" on a disaster glides there, until the next turn or phase.
  const [lookAt, setLookAt] = useState<BoardFocus | null>(null);
  useEffect(() => setLookAt(null), [turnKey, phase]);
  const look = useCallback((at: Coord) => setLookAt({ at, key: `look/${at.q},${at.r}/${Date.now()}` }), []);
  const lookCity = useCallback(
    (name: string) => {
      const at = game.board.mileposts.find((m) => m.city?.name === name)?.coord;
      if (!at) return;
      look(at);
      // On a phone the open panel covers the map.
      setSheetOpen(false);
    },
    [game.board, look],
  );
  const focus = lookAt ?? trainFocus;
  const turnStyle = { ['--turn-color' as string]: active.color } as React.CSSProperties;

  const onPlanPoint = useCallback(
    (c: Coord, kind: 'start' | 'extend') => {
      if (!me) return;
      if (mode === 'build') {
        const bridge = (a: Coord, b: Coord) => suggestBuildRoute(game, me, a, b);
        setPlan((p) => {
          if (kind === 'start') {
            const end = p[p.length - 1];
            return end && sameCoord(end, c) ? p : [c];
          }
          return extendPath(p, c, bridge);
        });
      } else if (mode === 'move') {
        const bridge = (a: Coord, b: Coord) => suggestMoveRoute(game, me, a, b);
        setPlan((p) => {
          if (!trainAt) {
            // Placing the train: the plan starts at the city you pick.
            return kind === 'start' || p.length === 0 ? [c] : extendPath(p, c, bridge);
          }
          const base = p.length > 0 ? p : [trainAt];
          if (kind === 'start' && !sameCoord(c, base[base.length - 1]!)) {
            return extendPath([trainAt], c, bridge);
          }
          return extendPath(base, c, bridge);
        });
      }
    },
    [me, mode, game, trainAt],
  );

  const { trip, tripNote, startTrip, stopTrip } = useTrips(conn, game, me, myTurn);
  const [asking, setAsking] = useState(false);
  useEffect(() => setAsking(false), [plan]);

  // One Undo: drop the last planned point, or with nothing planned take back
  // the last action of the turn (a phase change included).
  const undo = useCallback(() => {
    if (plan.length > 0) setPlan((p) => p.slice(0, -1));
    else if (me && conn.canUndo) conn.undo(me);
  }, [plan.length, me, conn]);
  const clear = useCallback(() => setPlan([]), []);

  const canCommit =
    (mode === 'build' && !!trackPreview?.ok && trackPreview.actions.length > 0) ||
    (mode === 'move' && !!movePreview?.ok && !!movePreview.action && plan.length > (trainAt ? 1 : 0)) ||
    !!tripPlan;

  const commit = useCallback(() => {
    if (mode === 'build' && trackPreview?.ok) trackPreview.actions.forEach((a) => conn.intent(a));
    if (mode === 'move' && tripPlan) {
      setAsking(true);
      return;
    }
    if (mode === 'move' && movePreview?.ok && movePreview.action) {
      // Driving by hand takes over from a trip.
      stopTrip();
      conn.intent(movePreview.action);
    }
    setPlan([]);
  }, [mode, trackPreview, movePreview, tripPlan, stopTrip, conn]);

  const endPhase = useCallback(() => {
    if (me) conn.intent({ type: 'END_PHASE', player: me });
  }, [me, conn]);

  // End turn steps through whatever phases are left this turn.
  const endTurn = useCallback(() => {
    if (!me) return;
    const phases = turnPhases(game.ruleset, game.turn.round ?? 1);
    const steps = Math.max(1, phases.length - phases.indexOf(phase));
    for (let i = 0; i < steps; i++) conn.intent({ type: 'END_PHASE', player: me });
  }, [me, conn, phase, game.ruleset, game.turn.round]);

  // Keyboard shortcuts (ignored while typing).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      if (e.key === 'Escape') clear();
      else if ((e.ctrlKey || e.metaKey) && e.key === 'z') {
        e.preventDefault();
        undo();
      } else if (e.key === 'Backspace' && plan.length > 0) {
        e.preventDefault();
        undo();
      } else if (e.key === 'Enter' && canCommit && !asking && t?.tagName !== 'BUTTON') commit();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [clear, undo, commit, canCommit, asking, plan.length]);

  const winner = game.winner ? game.players.find((p) => p.id === game.winner) : undefined;

  return (
    <div className={`game${sheetOpen ? ' sheet-open' : ''}`}>
      <div className={`board-area${myTurn && !game.winner ? ' my-turn' : ''}`} style={turnStyle}>
        <Board
          game={game}
          index={index}
          mode={mode}
          me={me}
          plan={plan}
          trackPreview={trackPreview}
          movePreview={tripPlan && movePreview ? { ...movePreview, ok: true } : movePreview}
          onPlanPoint={onPlanPoint}
          highlight={highlight}
          focus={focus}
        />
        <DisasterStrip game={game} mine={conn.seats} derailedNow={myTurn && !!game.turn.noMove} onLook={look} />
        {!game.winner && <DisasterNews game={game} mine={conn.seats} onLook={look} />}
        {myTurn && !game.winner && (
          <div key={`${turnKey}/${phase}`} className="phase-toast" role="status">
            <span>{conn.seats.length > 1 ? `${active.name}’s turn` : 'Your turn'}</span>
            <span className="phase">{phaseLabel(game)}</span>
          </div>
        )}
        <ActionBar
          game={game}
          active={active}
          activeIsBot={bots.has(active.id)}
          myTurn={myTurn}
          sharedDevice={conn.seats.length > 1}
          mode={mode}
          planLength={plan.length}
          canUndoAction={conn.canUndo}
          trackPreview={trackPreview}
          movePreview={movePreview}
          tripPlan={tripPlan}
          tripStatus={me && trip ? tripStatus(game, me, trip, tripNote) : tripNote}
          onStopTrip={trip ? stopTrip : null}
          trainPlaced={!!trainAt}
          canCommit={canCommit}
          onUndo={undo}
          onClear={clear}
          onCommit={commit}
          onEndPhase={endPhase}
          onEndTurn={endTurn}
        />
        {asking && tripPlan && (
          <TripDialog
            plan={tripPlan}
            goal={tripGoal(game, plan)}
            onGo={(skipBuild) => {
              startTrip({ path: plan, skipBuild });
              setPlan([]);
            }}
            onClose={() => setAsking(false)}
          />
        )}
        {conn.error && (
          <div className="toast" role="alert" onClick={conn.clearError}>
            {conn.error}
          </div>
        )}
        {winner && (
          <div className="winner" role="status">
            <div className="winner-name">
              <span className="swatch" style={{ background: winner.color }} /> {winner.name} wins!
            </div>
            <button type="button" className="secondary" onClick={conn.leaveRoom}>
              Back to menu
            </button>
          </div>
        )}
      </div>

      <aside className="panel">
        <button
          type="button"
          className="sheet-handle"
          aria-expanded={sheetOpen}
          aria-label={sheetOpen ? 'Collapse panel' : 'Expand panel'}
          onClick={() => setSheetOpen((o) => !o)}
        >
          <span />
        </button>
        <nav className="tabs" role="tablist">
          {(['turn', 'contracts', 'players', 'chat'] as const).map((t) => (
            <button
              key={t}
              type="button"
              role="tab"
              aria-selected={tab === t}
              className={tab === t ? 'tab active' : 'tab'}
              onClick={() => {
                // On a phone, tapping the open tab again gives the map back.
                setSheetOpen((open) => !(open && tab === t));
                setTab(t);
              }}
            >
              {t === 'turn' ? 'Train' : t[0]!.toUpperCase() + t.slice(1)}
              {t === 'chat' && conn.chat.length > 0 && <span className="count">{conn.chat.length}</span>}
            </button>
          ))}
        </nav>
        <div className="panel-body">
          {tab === 'turn' && <TrainPanel conn={conn} game={game} me={mePlayer} myTurn={myTurn} onLookCity={lookCity} />}
          {tab === 'contracts' && (
            <Contracts game={game} me={mePlayer} myTurn={myTurn} conn={conn} spot={spot} onSpot={setSpot} onLookCity={lookCity} />
          )}
          {tab === 'players' && <Players game={game} conn={conn} bots={bots} />}
          {tab === 'chat' && <Chat conn={conn} game={game} me={me} />}
        </div>
      </aside>
    </div>
  );
}

/* ------------------------------------------------------------------ */

/**
 * Send the shared screens what `seat` is planning, at most every 150 ms (and
 * once more when it stops changing), and an empty plan when it is over.
 */
function useSharePointer(conn: GameConnection, seat: PlayerId | null, plan: readonly Coord[], spot: Spot | null): void {
  const last = useRef(0);
  const sent = useRef<string | null>(null);
  const { point } = conn;
  useEffect(() => {
    if (!seat) {
      if (sent.current) point(sent.current, [], null);
      sent.current = null;
      return;
    }
    const go = () => {
      last.current = Date.now();
      sent.current = seat;
      point(seat, plan.slice(0, 256), spot);
    };
    const wait = 150 - (Date.now() - last.current);
    if (wait <= 0) {
      go();
      return;
    }
    const t = setTimeout(go, wait);
    return () => clearTimeout(t);
  }, [seat, plan, spot, point]);
}

/** A trip under way, in a line. */
function tripStatus(game: GameState, me: PlayerId, trip: Trip, note: string | null): string {
  const n = turnsLeft(game, me, trip);
  const left = n > 0 ? `, about ${n} more turn${n === 1 ? '' : 's'}` : '';
  return `Auto-move to ${tripGoal(game, trip.path)}${left}${note ? ` (waiting: ${note})` : ''}`;
}

/**
 * Trips of the seats on this device, by seat. While one is under way, each of
 * that seat's turns moves the train on, once, as if the player had done it.
 */
function useTrips(conn: GameConnection, game: GameState, me: PlayerId | null, myTurn: boolean) {
  const { roomId, status, intent } = conn;
  const [trips, setTrips] = useState<Trips>(() => loadTrips(roomId));
  const [note, setNote] = useState<{ seat: string; text: string } | null>(null);
  useEffect(() => saveTrips(roomId, trips), [roomId, trips]);

  const drop = useCallback((seat: string) => setTrips(({ [seat]: _gone, ...rest }) => rest), []);
  const trip = (me && trips[me]) || null;

  // One go per phase of a turn: after an undo the player is back in charge.
  const done = useRef<string | null>(null);
  const at = `${me}/${game.turn.round ?? 0}/${game.turn.seq ?? 0}/${game.turn.phase}`;
  // Why a trip stopped is news for one phase only.
  useEffect(() => {
    if (!trip) setNote(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the phase changes
  }, [at]);
  useEffect(() => {
    if (!me || !trip || !myTurn || status !== 'connected' || done.current === at) return;
    const step = tripStep(game, me, trip);
    if (step.kind === 'none') return;
    done.current = at;
    if (step.kind === 'wait') {
      setNote({ seat: me, text: step.reason });
      return;
    }
    if (step.kind === 'stop') setNote({ seat: me, text: `Auto-move stopped: ${step.reason}` });
    else {
      setNote(null);
      step.actions.forEach(intent);
    }
    if (step.kind !== 'go') drop(me);
  }, [me, trip, myTurn, status, at, game, intent, drop]);

  const startTrip = useCallback(
    (t: Trip) => {
      if (!me) return;
      done.current = null;
      setNote(null);
      setTrips((all) => ({ ...all, [me]: t }));
    },
    [me],
  );
  const stopTrip = useCallback(() => {
    if (!me) return;
    setNote(null);
    drop(me);
  }, [me, drop]);

  return { trip, tripNote: note && note.seat === me ? note.text : null, startTrip, stopTrip };
}

/** Asks before setting out on a move of several turns. */
function TripDialog(props: { plan: TripPlan; goal: string; onGo: (skipBuild: boolean) => void; onClose: () => void }) {
  const { plan, goal } = props;
  const ref = useRef<HTMLDialogElement>(null);
  const [skipBuild, setSkipBuild] = useState(false);
  useEffect(() => ref.current?.showModal(), []);
  return (
    <dialog ref={ref} className="menu" onClose={props.onClose} onClick={(e) => e.target === ref.current && props.onClose()}>
      <div className="stack">
        <h3>This will take about {plan.turns} turns</h3>
        <p>
          It is {plan.steps} mileposts to {goal}. Your train will drive on by itself at each of your turns. You can stop
          it at any time.
        </p>
        {plan.fee !== undefined && (
          <p className="notice">
            Part of the way is other players’ track: that costs ${plan.fee} per owner for every turn you are on it.
          </p>
        )}
        <label className="check">
          <input type="checkbox" checked={skipBuild} onChange={(e) => setSkipBuild(e.target.checked)} />
          End my turns for me on the way (no building)
        </label>
        <button type="button" onClick={() => props.onGo(skipBuild)}>
          Continue
        </button>
        <button type="button" className="ghost" onClick={props.onClose}>
          Cancel
        </button>
      </div>
    </dialog>
  );
}

/** A planned route's cost, also when it is more than this turn allows. */
function trackStatus(game: GameState, cash: number, p: TrackPreview): string {
  const segments = (n: number): string => `${n} segment${n === 1 ? '' : 's'}`;
  if (p.ok) return `Build ${segments(p.actions.length)} for $${p.total}`;
  if (!p.whole) return p.error!;
  const { total, turns } = p.whole;
  const left = game.ruleset.buildBudgetPerTurn - game.turn.spentThisTurn;
  const why =
    total > left
      ? `$${left} left to build with this turn, so about ${turns} turns`
      : total <= cash
        ? p.error!
        : null;
  return [`Total $${total} for ${segments(p.whole.segments)}`, why, total > cash ? `you have $${cash}` : null].filter(Boolean).join(' · ');
}

function ActionBar(props: {
  game: GameState;
  active: Player;
  activeIsBot: boolean;
  myTurn: boolean;
  /** Several players use this device, so say whose turn it is. */
  sharedDevice: boolean;
  mode: PlanMode;
  planLength: number;
  canUndoAction: boolean;
  trackPreview: ReturnType<typeof previewTrack> | null;
  movePreview: ReturnType<typeof previewMove> | null;
  tripPlan: TripPlan | null;
  /** The trip under way, or why the last one stopped. */
  tripStatus: string | null;
  onStopTrip: (() => void) | null;
  trainPlaced: boolean;
  canCommit: boolean;
  onUndo: () => void;
  onClear: () => void;
  onCommit: () => void;
  onEndPhase: () => void;
  onEndTurn: () => void;
}) {
  const { game, active, myTurn, mode, trackPreview, movePreview } = props;
  const budget = game.ruleset.buildBudgetPerTurn;
  const spent = game.turn.spentThisTurn;
  const tier = game.ruleset.trainTiers[active.train.tier];
  const speed = tier?.speed ?? 0;

  let status: string;
  let tone: 'ok' | 'bad' | '' = '';
  if (!myTurn) {
    status = props.activeIsBot ? `${active.name} (computer) is playing…` : `Waiting for ${active.name}…`;
  } else if (mode === 'build') {
    if (trackPreview) {
      status = trackStatus(game, active.cash, trackPreview);
      tone = trackPreview.ok ? 'ok' : 'bad';
    } else {
      status = props.planLength === 1 ? 'Now tap or drag to where the track should go' : 'Drag from a city or your track to plan';
    }
  } else if (mode === 'move') {
    if (props.tripPlan) {
      const { steps, turns } = props.tripPlan;
      status = `${steps} mileposts: about ${turns} turns`;
      tone = 'ok';
    } else if (movePreview && props.planLength > (props.trainPlaced ? 1 : 0)) {
      status = movePreview.ok
        ? props.trainPlaced
          ? `Move ${movePreview.steps} · ${movePreview.remaining} left${movePreview.fee ? ` · $${movePreview.fee} to use others' track` : ''}`
          : 'Place your train here'
        : movePreview.error!;
      tone = movePreview.ok ? 'ok' : 'bad';
    } else {
      const atCity = active.train.at ? milepostAt(game.board, active.train.at)?.city : undefined;
      status = !props.trainPlaced
        ? 'Tap a city to place your train'
        : atCity
          ? `At ${atCity.name}: load or deliver in the Train tab, or drag on along your track`
          : 'Drag from your train along your track';
    }
  } else {
    status = 'Load, deliver or drop cargo in the Train tab';
  }

  const meter =
    game.turn.phase === 'build'
      ? { label: 'Budget', value: budget - spent - (trackPreview?.ok ? trackPreview.total : 0), max: budget }
      : game.turn.phase === 'move'
        ? { label: 'Moves', value: speed - game.turn.movedThisTurn - (movePreview?.ok ? movePreview.steps : 0), max: speed }
        : null;

  return (
    <div className={`action-bar${myTurn ? ' mine' : ''}`}>
      <div className="ab-top">
        <span className="swatch" style={{ background: active.color }} />
        <span className="ab-who">{active.name}</span>
        <span className="phase">{phaseLabel(game)}</span>
        {meter && (
          <span className="meter" title={`${meter.label}: ${meter.value} of ${meter.max}`}>
            <span className="meter-fill" style={{ width: `${Math.max(0, (meter.value / Math.max(1, meter.max)) * 100)}%` }} />
            <span className="meter-text">
              {meter.label} {meter.value}/{meter.max}
            </span>
          </span>
        )}
      </div>
      <div className={`ab-status ${tone}`} aria-live="polite">
        {/* Phones have no room for the line above: its words go in front of these. */}
        {myTurn && (
          <span className="ab-inline">
            {props.sharedDevice && <b>{active.name} </b>}
            <span className="phase">{phaseLabel(game)}</span>
            {' · '}
          </span>
        )}
        {status}
      </div>
      {props.tripStatus && (
        <div className="ab-trip" role="status">
          <span className="grow">{props.tripStatus}</span>
          {props.onStopTrip && (
            <button type="button" className="secondary" onClick={props.onStopTrip}>
              Stop
            </button>
          )}
        </div>
      )}
      {myTurn && (
        <div className="ab-buttons">
          <button
            type="button"
            className="ghost"
            onClick={props.onUndo}
            disabled={props.planLength === 0 && !props.canUndoAction}
            aria-label={props.planLength > 0 ? 'Undo last planned point' : 'Undo your last action'}
            title={props.planLength > 0 ? 'Undo last planned point' : 'Undo your last action (deliveries are final)'}
          >
            Undo
          </button>
          {mode !== 'view' && (
            <>
              <button type="button" className="ghost" onClick={props.onClear} disabled={props.planLength === 0}>
                Clear
              </button>
              <button type="button" onClick={props.onCommit} disabled={!props.canCommit}>
                {mode === 'build' ? 'Build' : props.tripPlan ? 'Move…' : props.trainPlaced ? 'Move' : 'Place'}
              </button>
            </>
          )}
          {isLastStep(game) ? (
            <button type="button" onClick={props.onEndTurn}>
              End turn
            </button>
          ) : (
            <button type="button" className="secondary" onClick={props.onEndPhase}>
              Next phase
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** Where a contract offer's goods come from and go to, to flash on the board. */
export function spotHighlight(game: GameState, spot: Spot | null): BoardHighlight | null {
  if (!spot) return null;
  const sources = game.board.mileposts.filter((m) => m.city?.produces.includes(spot.commodity)).map((m) => m.coord);
  const dest = game.board.mileposts.find((m) => m.city?.name === spot.city)?.coord ?? null;
  return { sources, dest };
}

/** True when the current phase is the last thing to do this turn (an empty end phase does not count). */
function isLastStep(game: GameState): boolean {
  const phases = turnPhases(game.ruleset, game.turn.round ?? 1);
  const i = phases.indexOf(game.turn.phase);
  return i >= phases.length - 1 || (phases[i + 1] === 'end' && i + 1 === phases.length - 1);
}

/** The phase, and the opening round when the rules have build-only openings. */
export function phaseLabel(game: GameState): string {
  const opening = game.ruleset.initialBuildTurns ?? 0;
  const round = game.turn.round ?? 1;
  if (round <= opening) return `opening ${round}/${opening}: build`;
  return game.turn.phase;
}

/** A city's name: click it to center the map there. */
function CityLink({ name, onLook }: { name: string; onLook: (name: string) => void }) {
  return (
    <button
      type="button"
      className="city-link"
      title={`Center the map on ${name}`}
      onClick={(e) => {
        // Inside a contract offer: do not also switch its flashing off.
        e.stopPropagation();
        onLook(name);
      }}
    >
      {name}
    </button>
  );
}

function TrainPanel({
  conn,
  game,
  me,
  myTurn,
  onLookCity,
}: {
  conn: GameConnection;
  game: GameState;
  me: Player | null;
  myTurn: boolean;
  onLookCity: (name: string) => void;
}) {
  if (!me) return <p className="muted">You are watching this game.</p>;
  const tiers = game.ruleset.trainTiers;
  const tier = tiers[me.train.tier]!;
  const at = me.train.at;
  const city = at ? milepostAt(game.board, at)?.city : undefined;
  const phase = game.turn.phase;
  // Cargo is handled at a city while moving (stopping on the way) or after the move.
  const cargoHere = myTurn && (phase === 'move' || phase === 'transfer') && !!city;

  const deliveries = city
    ? me.hand.flatMap((card) =>
        card.offers
          .filter((o) => o.city === city.name && me.train.load.includes(o.commodity))
          .map((o) => ({ card, offer: o })),
      )
    : [];

  const fee = myTurn ? strandedFee(game, me.id) : null;
  const sale = fee !== null ? suggestTrackSale(game, me.id) : null;
  const sell: Action | null = sale && { type: 'SELL_TRACK', player: me.id, segments: sale.map(({ a, b }) => ({ a, b })) };

  return (
    <div className="stack">
      {me.out && <p className="notice">You are out of the game: stranded on other players' track without the fee.</p>}
      {fee !== null && (
        <div className="notice stack">
          <span>
            Stranded: every way on is other players' track, and you need ${fee} to use it. Sell some of your own track for
            half what it cost.
          </span>
          {sale && sell && (
            <button
              type="button"
              disabled={!allowed(game, sell)}
              onClick={() => {
                const n = `${sale.length} segment${sale.length === 1 ? '' : 's'}`;
                const msg = `Tear up ${n} of your track for $${trackSaleValue(game, sale)}? Loose ends and the cheapest track go first.`;
                if (window.confirm(msg)) conn.intent(sell);
              }}
            >
              Sell {sale.length} segment{sale.length === 1 ? '' : 's'} for ${trackSaleValue(game, sale)}
            </button>
          )}
        </div>
      )}
      <div className="stat-grid">
        <div>
          <div className="muted">Cash</div>
          <div className="big">${me.cash}</div>
        </div>
        <div>
          <div className="muted">Train</div>
          <div className="big">{tier.name}</div>
        </div>
        <div>
          <div className="muted">Speed</div>
          <div>{tier.speed}</div>
        </div>
        <div>
          <div className="muted">Capacity</div>
          <div>
            {me.train.load.length}/{tier.capacity}
          </div>
        </div>
      </div>
      <div>
        <div className="muted">At</div>
        <div>{city ? <CityLink name={city.name} onLook={onLookCity} /> : at ? 'open track' : 'not placed yet'}</div>
      </div>
      <div>
        <div className="muted">Cargo</div>
        <div className="chips">
          {me.train.load.length === 0 && <span className="muted">empty</span>}
          {me.train.load.map((c, i) => {
            const drop: Action = { type: 'DROP_LOAD', player: me.id, commodity: c };
            return (
              <span key={i} className="chip">
                {c}
                {cargoHere && (
                  <button
                    type="button"
                    className="chip-x"
                    title={`Drop ${c} here for nothing, to make room`}
                    aria-label={`Drop ${c}`}
                    disabled={!allowed(game, drop)}
                    onClick={() => conn.intent(drop)}
                  >
                    ×
                  </button>
                )}
              </span>
            );
          })}
        </div>
      </div>

      {cargoHere && city && (
        <div className="stack">
          <h4>At {city.name}</h4>
          <div className="chips">
            {city.produces.map((commodity) => {
              const a: Action = { type: 'LOAD', player: me.id, commodity };
              return (
                <button key={commodity} type="button" disabled={!allowed(game, a)} onClick={() => conn.intent(a)}>
                  Load {commodity}
                </button>
              );
            })}
          </div>
          {deliveries.map(({ card, offer }) => {
            const a: Action = { type: 'UNLOAD', player: me.id, commodity: offer.commodity, cardId: card.id };
            return (
              <button key={`${card.id}-${offer.commodity}`} type="button" disabled={!allowed(game, a)} onClick={() => conn.intent(a)}>
                Deliver {offer.commodity} for ${offer.payout}
              </button>
            );
          })}
        </div>
      )}

      {myTurn && phase === 'build' && (
        <div className="stack">
          <h4>Upgrade</h4>
          {tiers.every((t) => !isTrainUpgrade(tier, t)) && <p className="muted">Your train is the best there is.</p>}
          {tiers.map((t, i) => {
            if (!isTrainUpgrade(tier, t)) return null;
            const a: Action = { type: 'UPGRADE_TRAIN', player: me.id, tier: i };
            return (
              <button key={t.name} type="button" className="secondary" disabled={!allowed(game, a)} onClick={() => conn.intent(a)}>
                {t.name} · speed {t.speed}, cap {t.capacity} · ${trainUpgradeCost(tier, t)}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** A contract offer to show on the map. */
export interface Spot {
  readonly commodity: string;
  readonly city: string;
}

function Contracts({
  game,
  me,
  myTurn,
  conn,
  spot,
  onSpot,
  onLookCity,
}: {
  game: GameState;
  me: Player | null;
  myTurn: boolean;
  conn: GameConnection;
  spot: Spot | null;
  onSpot: (s: Spot | null) => void;
  onLookCity: (name: string) => void;
}) {
  // Leaving the tab stops the flashing.
  useEffect(() => () => onSpot(null), [onSpot]);
  // Was the offer being tapped already shown when the tap began? A tap
  // focuses the offer (which shows it) before its click, so the click alone
  // cannot tell a first tap from a second.
  const shownAtPress = useRef(false);
  if (!me) return <p className="muted">You are watching this game.</p>;
  const discard: Action = { type: 'DISCARD_HAND', player: me.id };
  const canDiscard = myTurn && !!game.ruleset.discardHand && allowed(game, discard);
  return (
    <div className="stack">
      {myTurn && game.ruleset.discardHand && (
        <button
          type="button"
          className="secondary"
          disabled={!canDiscard}
          title="Discard all your contracts and draw new ones. This takes your whole turn."
          onClick={() => {
            if (window.confirm('Trade in all your contracts for new ones? This uses up your whole turn.')) conn.intent(discard);
          }}
        >
          Trade in all contracts (uses your turn)
        </button>
      )}
      {me.hand.length === 0 && <p className="muted">No contracts.</p>}
      {me.hand.map((card) => (
        <div key={card.id} className="contract">
          {card.offers.map((o, i) => {
            const carrying = me.train.load.includes(o.commodity);
            const shown = spot?.commodity === o.commodity && spot.city === o.city;
            return (
              <div
                key={i}
                className={`offer${carrying ? ' carrying' : ''}${shown ? ' spotted' : ''}`}
                role="button"
                tabIndex={0}
                title={`Show where ${o.commodity} comes from and ${o.city} on the map`}
                // Mouse: point at an offer to show it. Touch: tap to show, tap again to hide.
                onPointerEnter={(e) => e.pointerType === 'mouse' && onSpot({ commodity: o.commodity, city: o.city })}
                onPointerDown={(e) => {
                  // A mouse already showed it on the way in: a click then hides it.
                  shownAtPress.current = e.pointerType === 'mouse' || shown;
                }}
                onPointerLeave={(e) => e.pointerType === 'mouse' && onSpot(null)}
                onFocus={() => onSpot({ commodity: o.commodity, city: o.city })}
                onBlur={() => onSpot(null)}
                onClick={() => {
                  onSpot(shownAtPress.current ? null : { commodity: o.commodity, city: o.city });
                  shownAtPress.current = false;
                }}
              >
                <span className="commodity">{o.commodity}</span>
                <span className="arrow">→</span>
                <span className="grow">
                  <CityLink name={o.city} onLook={onLookCity} />
                </span>
                <span className="payout">${o.payout}</span>
              </div>
            );
          })}
        </div>
      ))}
      <p className="hint">Each card is one contract: deliver any one of its offers. Offers for cargo you carry are highlighted.</p>
      <p className="hint">
        Point at (or tap) an offer to make its cities flash on the map: <span className="key-source">orange</span> where the
        goods come from, <span className="key-dest">blue</span> where they are wanted. Click a city’s name to center the map on it.
      </p>
      <p className="hint">Deck: {game.demandDeck.length} cards left.</p>
    </div>
  );
}

function Players({ game, conn, bots }: { game: GameState; conn: GameConnection; bots: ReadonlySet<string> }) {
  const connected = new Map(conn.room?.seats.map((s) => [s.id, s.connected]) ?? []);
  return (
    <div className="stack">
      {game.players.map((p, i) => (
        <div key={p.id} className={`player${i === game.turn.player ? ' active' : ''}`}>
          <div className="name">
            <span className="swatch" style={{ background: p.color }} />
            <span className="grow">{p.name}</span>
            {bots.has(p.id) && (
              <span className="badge bot">computer · {conn.room?.seats.find((x) => x.id === p.id)?.botLevel ?? 'normal'}</span>
            )}
            {conn.seats.includes(p.id) && <span className="badge mine">you</span>}
            {p.out && <span className="badge out">out</span>}
            {!bots.has(p.id) && <span className={`dot ${connected.get(p.id) ? 'connected' : 'disconnected'}`} />}
          </div>
          <div className="stats">
            ${p.cash} · {game.ruleset.trainTiers[p.train.tier]?.name} · {p.hand.length} contracts
          </div>
        </div>
      ))}
      <p className="hint">
        {game.ruleset.name ?? 'Rules'}: to win, join {citiesPhrase(greatCitiesNeeded(game), game.board.mileposts.filter((m) => m.city?.great).length)} in one unbroken line and hold $
        {wealthGoal(game)}
        {game.ruleset.equalTurns ? ' at the end of your turn; the round is then finished and the most cash wins.' : '.'}
      </p>
    </div>
  );
}

function Chat({ conn, game, me }: { conn: GameConnection; game: GameState; me: PlayerId | null }) {
  const [text, setText] = useState('');
  const log = useRef<HTMLDivElement>(null);
  // Follow the conversation, unless the reader has scrolled back in it.
  const following = useRef(true);
  const toEnd = () => {
    const el = log.current;
    if (el && following.current) el.scrollTop = el.scrollHeight;
  };
  useLayoutEffect(toEnd, [conn.chat]);
  useEffect(() => {
    // A phone's keyboard or a turned screen changes the height: stay at the end.
    if (!log.current || typeof ResizeObserver === 'undefined') return;
    const seen = new ResizeObserver(toEnd);
    seen.observe(log.current);
    return () => seen.disconnect();
  }, []);
  const nameOf = (id: string) => game.players.find((p) => p.id === asPlayerId(id))?.name ?? id;
  return (
    <div className="chat">
      <div
        className="chat-log"
        ref={log}
        onScroll={(e) => {
          const el = e.currentTarget;
          following.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
      >
        {conn.chat.length === 0 && <p className="muted">No messages yet.</p>}
        {conn.chat.map((l, i) => (
          <div key={i}>
            <b>{nameOf(l.from)}:</b> {l.text}
          </div>
        ))}
      </div>
      {me && (
        <form
          className="row-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (text.trim()) {
              following.current = true;
              conn.say(me, text.trim());
              setText('');
            }
          }}
        >
          <input value={text} maxLength={500} onChange={(e) => setText(e.target.value)} placeholder="Message" enterKeyHint="send" />
          <button type="submit" disabled={!text.trim()}>
            Send
          </button>
        </form>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */

/** The in-game menu: step away (keep your seat) or quit for good. */
export function GameMenu({ conn }: { conn: GameConnection }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [page, setPage] = useState<'menu' | 'rules' | 'quit'>('menu');
  const game = conn.game;
  const held = conn.room?.seats.filter((s) => conn.seats.includes(s.id)) ?? [];
  const over = conn.room?.status === 'finished' || !!conn.game?.winner;
  const names = held.map((s) => s.name).join(', ');

  const open = () => {
    setPage('menu');
    ref.current?.showModal();
  };
  const close = () => ref.current?.close();

  return (
    <>
      <button type="button" className="ghost menu-button" onClick={open} aria-haspopup="dialog">
        Menu
      </button>
      <dialog ref={ref} className="menu" onClick={(e) => e.target === ref.current && close()}>
        {page === 'rules' && game ? (
          <div className="stack rules">
            <h3>Rules of this game</h3>
            <p className="hint">
              {game.ruleset.name ?? 'Rules'} on {game.board.name}
            </p>
            {gameRules(game, !!conn.room?.disasters).map((s) => (
              <section key={s.title}>
                <h4>{s.title}</h4>
                <ul>
                  {s.lines.map((l) => (
                    <li key={l}>{l}</li>
                  ))}
                </ul>
              </section>
            ))}
            <div className="rules-close">
              <button type="button" onClick={close}>
                Close
              </button>
            </div>
          </div>
        ) : page !== 'quit' ? (
          <div className="stack">
            <h3>Game menu</h3>
            {game && (
              <button type="button" className="secondary" onClick={() => setPage('rules')}>
                Rules of this game
              </button>
            )}
            <button
              type="button"
              className="secondary"
              onClick={() => {
                close();
                conn.leaveRoom();
              }}
            >
              Back to menu
            </button>
            <p className="hint">
              Show the board on a TV: open <b>{tvUrl(conn.roomId)}</b> on a computer or tablet connected to it
              (AirPlay works).
            </p>
            <p className="hint">
              {over
                ? 'The game is over.'
                : `Your seat stays yours: come back any time with room code ${conn.roomId ?? ''} on this device.`}
            </p>
            {!over && held.length > 0 && (
              <button type="button" className="danger" onClick={() => setPage('quit')}>
                Quit game
              </button>
            )}
            <button type="button" className="ghost" onClick={close}>
              Keep playing
            </button>
          </div>
        ) : (
          <div className="stack">
            <h3>Quit this game?</h3>
            <p>
              The computer takes over {held.length === 1 ? 'your seat' : `the seats on this device (${names})`} so
              everyone else can play on. You cannot come back to this game.
            </p>
            <button
              type="button"
              className="danger"
              onClick={() => {
                close();
                conn.quitGame();
              }}
            >
              Quit game
            </button>
            <button type="button" className="ghost" onClick={() => setPage('menu')}>
              Cancel
            </button>
          </div>
        )}
      </dialog>
    </>
  );
}
