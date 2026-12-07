// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import type { Action } from './actions.js';
import type { Coord, DemandCard, GameState, Milepost, Player, PlayerId, TrackSegment, TurnState } from './types.js';
import { areAdjacent, coordKey, milepostAt, sameCoord, segmentKey } from './grid.js';
import { buildCostInto, isTrainUpgrade, trainUpgradeCost, turnPhases } from './ruleset.js';
import { trackLinkBlocked, trackLinkCost } from './crossings.js';
import { buildBlocked, cargoBlocked, drawContract, entryBlocked, onTurnStart, stepCost } from './disasters.js';
import { cannotRaiseFee, strandedFee, trackSaleValue } from './stranded.js';

export type ReduceResult =
  | { readonly ok: true; readonly state: GameState }
  | { readonly ok: false; readonly error: string };

const ok = (state: GameState): ReduceResult => ({ ok: true, state });
const err = (error: string): ReduceResult => ({ ok: false, error });

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function currentPlayer(state: GameState): Player | undefined {
  return state.players[state.turn.player];
}

function updatePlayer(
  players: readonly Player[],
  id: PlayerId,
  fn: (p: Player) => Player,
): Player[] {
  return players.map((p) => (p.id === id ? fn(p) : p));
}

/** Coord-keys that appear in the given player's track network. */
function playerNodeKeys(state: GameState, player: PlayerId): Set<string> {
  const set = new Set<string>();
  for (const seg of state.track) {
    if (seg.owner === player) {
      set.add(coordKey(seg.a));
      set.add(coordKey(seg.b));
    }
  }
  return set;
}

/** Undirected segment keys owned by the player (for movement checks). */
function ownSegmentKeys(state: GameState, player: PlayerId): Set<string> {
  const set = new Set<string>();
  for (const seg of state.track) {
    if (seg.owner === player) set.add(segmentKey(seg.a, seg.b));
  }
  return set;
}

/**
 * Most of the map's great cities that one unbroken piece of the player's
 * track joins (branches and loops count; separate pieces do not add up).
 */
export function greatCitiesConnected(state: GameState, player: PlayerId): number {
  const adj = new Map<string, string[]>();
  for (const seg of state.track) {
    if (seg.owner !== player) continue;
    const a = coordKey(seg.a);
    const b = coordKey(seg.b);
    (adj.get(a) ?? adj.set(a, []).get(a)!).push(b);
    (adj.get(b) ?? adj.set(b, []).get(b)!).push(a);
  }
  const great = new Set(state.board.mileposts.filter((m) => m.city?.great).map((m) => coordKey(m.coord)));
  const seen = new Set<string>();
  let best = 0;
  for (const start of adj.keys()) {
    if (seen.has(start)) continue;
    let n = 0;
    const stack = [start];
    seen.add(start);
    while (stack.length > 0) {
      const k = stack.pop()!;
      if (great.has(k)) n++;
      for (const x of adj.get(k) ?? []) {
        if (!seen.has(x)) {
          seen.add(x);
          stack.push(x);
        }
      }
    }
    best = Math.max(best, n);
  }
  return best;
}

/** Great cities needed to win on this board (never more than the board has). */
export function greatCitiesNeeded(state: GameState): number {
  const onBoard = state.board.mileposts.filter((m) => m.city?.great).length;
  return Math.min(state.ruleset.greatCitiesToWin, onBoard);
}

/** The wealth goal, after any raises from tied finishes. */
export function wealthGoal(state: GameState): number {
  return state.ruleset.wealthGoal + (state.wealthGoalRaise ?? 0);
}

function meetsWinCondition(state: GameState, p: Player): boolean {
  return !p.out && greatCitiesConnected(state, p.id) >= greatCitiesNeeded(state) && p.cash >= wealthGoal(state);
}

/** First player (if any) who satisfies the win condition. */
function evaluateWinner(state: GameState): PlayerId | null {
  for (const p of state.players) if (meetsWinCondition(state, p)) return p.id;
  return null;
}

/** House rules: the first player to qualify wins at once. Equal-turns games settle at the end of the round. */
function withWinner(state: GameState): GameState {
  if (state.ruleset.equalTurns) return state;
  const winner = evaluateWinner(state);
  return winner ? { ...state, winner } : state;
}

/* ------------------------------------------------------------------ */
/* Turn order                                                          */
/* ------------------------------------------------------------------ */

/** Seats in the order they play in the given round. */
export function seatOrder(state: GameState, round: number): number[] {
  const n = state.players.length;
  const first = state.firstPlayer ?? 0;
  const order = Array.from({ length: n }, (_, i) => (first + i) % n);
  const r = state.ruleset;
  if (r.switchbackStart && round === 2 && (r.initialBuildTurns ?? 0) >= 2) order.reverse();
  return order;
}

const roundOf = (t: TurnState): number => t.round ?? 1;

function seqOf(state: GameState): number {
  if (state.turn.seq !== undefined) return state.turn.seq;
  return Math.max(0, seatOrder(state, roundOf(state.turn)).indexOf(state.turn.player));
}

/** A fresh turn for the seat at `seq` in `round`. */
export function startTurn(state: GameState, round: number, seq: number): TurnState {
  return {
    player: seatOrder(state, round)[seq] ?? 0,
    round,
    seq,
    phase: turnPhases(state.ruleset, round)[0]!,
    spentThisTurn: 0,
    movedThisTurn: 0,
    majorBuilds: 0,
    rented: [],
    acted: false,
  };
}

/** End the current player's turn: record a finish, settle the round, start the next turn. */
function advanceTurn(state: GameState): GameState {
  let s = state;
  const actor = currentPlayer(s);
  if (s.ruleset.equalTurns && actor && meetsWinCondition(s, actor) && !(s.finishers ?? []).includes(actor.id)) {
    s = { ...s, finishers: [...(s.finishers ?? []), actor.id] };
  }
  return enterTurn(nextSeat(s));
}

/** Move to the next seat, settling the round when it is over. */
function nextSeat(state: GameState): GameState {
  let s = state;
  const round = roundOf(s.turn);
  const seq = seqOf(s) + 1;
  if (seq < s.players.length) return onTurnStart({ ...s, turn: startTurn(s, round, seq) });

  // The round is over: settle any finish, then open the next round.
  const finishers = s.finishers ?? [];
  if (s.ruleset.equalTurns && finishers.length > 0) {
    const cash = (id: PlayerId): number => s.players.find((p) => p.id === id)?.cash ?? 0;
    const top = Math.max(...finishers.map(cash));
    const leaders = finishers.filter((id) => cash(id) === top);
    if (leaders.length === 1) return { ...s, winner: leaders[0]!, finishers: [] };
    s = { ...s, finishers: [], wealthGoalRaise: (s.wealthGoalRaise ?? 0) + (s.ruleset.winTieRaise ?? 0) };
  }
  return onTurnStart({ ...s, turn: startTurn(s, round + 1, 0) });
}

/**
 * Start the turn of the player on turn: one stranded beyond rescue is out of
 * the game; players who are out are passed over; the last one left wins.
 */
function enterTurn(state: GameState): GameState {
  let s = state;
  for (let guard = 0; guard <= 2 * s.players.length + 1 && !s.winner; guard++) {
    const p = currentPlayer(s);
    if (!p) return s;
    if (!p.out && cannotRaiseFee(s, p.id)) {
      s = { ...s, players: updatePlayer(s.players, p.id, (x) => ({ ...x, out: true })) };
    }
    const left = s.players.filter((x) => !x.out);
    if (s.players.length > 1 && left.length === 1) return { ...s, winner: left[0]!.id };
    if (left.length === 0 || !currentPlayer(s)!.out) return s;
    s = nextSeat(s);
  }
  return s;
}

/* ------------------------------------------------------------------ */
/* Transition                                                          */
/* ------------------------------------------------------------------ */

/**
 * The core engine transition. Pure and total: given a state and an action it
 * returns either the next state or a validation error. Illegal actions are
 * never partially applied.
 */
export function reduce(state: GameState, action: Action): ReduceResult {
  if (state.winner) return err('the game is already over');

  const actor = currentPlayer(state);
  if (!actor) return err('no current player');
  if (action.player !== actor.id) return err('it is not your turn');

  const r = dispatch(state, actor, action);
  if (!r.ok || r.state.winner) return r;
  // Anything but a turn change counts as having started the turn.
  const sameTurn = r.state.turn.round === state.turn.round && r.state.turn.seq === state.turn.seq && r.state.turn.player === state.turn.player;
  if (sameTurn && !r.state.turn.acted) return ok({ ...r.state, turn: { ...r.state.turn, acted: true } });
  return r;
}

function dispatch(state: GameState, actor: Player, action: Action): ReduceResult {
  switch (action.type) {
    case 'BUILD_TRACK':
      return buildTrack(state, actor, action);
    case 'UPGRADE_TRAIN':
      return upgradeTrain(state, actor, action);
    case 'MOVE_TRAIN':
      return moveTrain(state, actor, action);
    case 'LOAD':
      return loadCargo(state, actor, action);
    case 'UNLOAD':
      return unloadCargo(state, actor, action);
    case 'DROP_LOAD':
      return dropCargo(state, actor, action);
    case 'END_PHASE':
      return endPhase(state);
    case 'DISCARD_HAND':
      return discardHand(state, actor);
    case 'SELL_TRACK':
      return sellTrack(state, actor, action);
    default: {
      const _exhaustive: never = action;
      return err(`unknown action: ${String(_exhaustive)}`);
    }
  }
}

/* ------------------------------------------------------------------ */
/* Build phase                                                         */
/* ------------------------------------------------------------------ */

function buildTrack(
  state: GameState,
  actor: Player,
  action: Extract<Action, { type: 'BUILD_TRACK' }>,
): ReduceResult {
  if (state.turn.phase !== 'build') return err('not the build phase');
  if (sameCoord(action.a, action.b)) return err('a segment needs two distinct mileposts');

  const mpA = milepostAt(state.board, action.a);
  const mpB = milepostAt(state.board, action.b);
  if (!mpA || !mpB) return err('a segment endpoint is off the board');
  if (!areAdjacent(action.a, action.b)) return err('mileposts are not adjacent');
  if (trackLinkBlocked(state.board, action.a, action.b)) return err('open water blocks this segment');

  const key = segmentKey(action.a, action.b);
  if (state.track.some((s) => segmentKey(s.a, s.b) === key)) {
    return err('that segment is already built');
  }
  const blocked = buildBlocked(state, action.a, action.b);
  if (blocked) return err(blocked);

  const rules = state.ruleset;
  const nodes = playerNodeKeys(state, actor.id);
  const aOwned = nodes.has(coordKey(action.a));
  const bOwned = nodes.has(coordKey(action.b));
  const isMajor = (m: Milepost): boolean => m.city?.size === 'major';

  // Which end the track is built from.
  let from: Milepost | null;
  if (aOwned) from = mpA;
  else if (bOwned) from = mpB;
  else if (rules.buildFrom === 'major-city') {
    from = isMajor(mpA) ? mpA : isMajor(mpB) ? mpB : null;
    if (!from) return err('new track must start from a major city or your own track');
  } else if (nodes.size === 0) {
    from = mpA.city ? mpA : mpB.city ? mpB : null;
    if (!from) return err('your first track must touch a city');
  } else {
    return err('a segment must connect to your existing network');
  }
  const to = from === mpA ? mpB : mpA;

  const costInto = (m: Milepost): number => buildCostInto(rules, m);
  let cost = aOwned && bOwned ? Math.max(costInto(mpA), costInto(mpB)) : costInto(to);
  cost = Math.max(1, cost) + trackLinkCost(state, action.a, action.b);

  const majorBuilds = (state.turn.majorBuilds ?? 0) + (isMajor(from) ? 1 : 0);
  if (rules.majorCityBuildsPerTurn !== undefined && isMajor(from) && majorBuilds > rules.majorCityBuildsPerTurn) {
    return err(`you may build only ${rules.majorCityBuildsPerTurn} segments out of major cities in a turn`);
  }
  for (const m of [mpA, mpB]) {
    const e = cityEntryError(state, actor.id, m);
    if (e) return err(e);
  }

  if (state.turn.spentThisTurn + cost > state.ruleset.buildBudgetPerTurn) {
    return err('that would exceed your build budget for this turn');
  }
  if (actor.cash < cost) return err('insufficient cash to build');

  const seg: TrackSegment = { a: action.a, b: action.b, owner: actor.id, cost };
  const players = updatePlayer(state.players, actor.id, (p) => ({ ...p, cash: p.cash - cost }));

  return ok(
    withWinner({
      ...state,
      players,
      track: [...state.track, seg],
      turn: { ...state.turn, spentThisTurn: state.turn.spentThisTurn + cost, majorBuilds },
    }),
  );
}

/**
 * Why `player` may not build into this milepost's city, or null if they may.
 * Small and medium cities take track from only so many players, and so many segments each. */
export function cityEntryError(state: GameState, player: PlayerId, m: Milepost): string | null {
  const city = m.city;
  if (!city || city.size === 'major') return null;
  const limit = state.ruleset.cityEntryLimit?.[city.size];
  const maxOwn = state.ruleset.maxOwnSegmentsIntoCity;
  if (limit === undefined && maxOwn === undefined) return null;
  const touching = state.track.filter((t) => sameCoord(t.a, m.coord) || sameCoord(t.b, m.coord));
  const mine = touching.filter((t) => t.owner === player).length;
  if (maxOwn !== undefined && mine >= maxOwn) return `you already have ${maxOwn} segments into ${city.name}`;
  const others = new Set(touching.filter((t) => t.owner !== player).map((t) => t.owner));
  if (limit !== undefined && mine === 0 && others.size >= limit) {
    return `${city.name} already has track from ${limit} players`;
  }
  return null;
}

function upgradeTrain(
  state: GameState,
  actor: Player,
  action: Extract<Action, { type: 'UPGRADE_TRAIN' }>,
): ReduceResult {
  if (state.turn.phase !== 'build') return err('upgrades happen in the build phase');
  const target = state.ruleset.trainTiers[action.tier];
  if (!target) return err('invalid train tier');
  if (action.tier === actor.train.tier) return err('train is already that tier');
  const current = state.ruleset.trainTiers[actor.train.tier];
  if (!current) return err('invalid train tier');
  if (!isTrainUpgrade(current, target)) {
    return err(`${current.name} can only be upgraded to a train that is faster or carries more, and gives up neither`);
  }

  const cost = trainUpgradeCost(current, target);
  if (state.turn.spentThisTurn + cost > state.ruleset.buildBudgetPerTurn) {
    return err('upgrading would exceed your build budget for this turn');
  }
  if (actor.cash < cost) return err('insufficient cash to upgrade');

  const players = updatePlayer(state.players, actor.id, (p) => ({
    ...p,
    cash: p.cash - cost,
    train: { ...p.train, tier: action.tier },
  }));
  return ok({
    ...state,
    players,
    turn: { ...state.turn, spentThisTurn: state.turn.spentThisTurn + cost },
  });
}

/* ------------------------------------------------------------------ */
/* Move phase                                                          */
/* ------------------------------------------------------------------ */

function moveTrain(
  state: GameState,
  actor: Player,
  action: Extract<Action, { type: 'MOVE_TRAIN' }>,
): ReduceResult {
  if (state.turn.phase !== 'move') return err('not the move phase');
  if (action.path.length === 0) return err('empty move path');
  if (state.turn.noMove) return err('your train was derailed and misses this move');
  for (const c of action.path) {
    if (!milepostAt(state.board, c)) return err('the move path leaves the board');
  }

  const tier = state.ruleset.trainTiers[actor.train.tier];
  if (!tier) return err('invalid train tier');

  const first = action.path[0]!;
  let pos = actor.train.at;
  let i = 1;
  if (pos === null) {
    // Placing the train: it must start at a city; placement is free.
    if (!milepostAt(state.board, first)?.city) return err('a train must start at a city');
    const closed = entryBlocked(state, first);
    if (closed) return err(closed);
    pos = first;
  } else {
    if (!sameCoord(pos, first)) return err("the move must start at the train's current position");
  }

  const rules = state.ruleset;
  const ownerOf = new Map(state.track.map((t) => [segmentKey(t.a, t.b), t.owner]));
  const fee = rules.trackUseFee;
  let cash = actor.cash;
  const paid = new Map<PlayerId, number>();
  const rented = [...(state.turn.rented ?? [])];
  let prev: Coord | null = actor.train.at === null ? null : (actor.train.from ?? null);
  let steps = 0;
  for (; i < action.path.length; i++) {
    const next = action.path[i]!;
    const owner = ownerOf.get(segmentKey(pos, next));
    if (owner === undefined) return err('there is no track there');
    if (owner !== actor.id && !state.players.find((p) => p.id === owner)?.out) {
      if (fee === undefined) return err('you can only move along your own track');
      if (!rented.includes(owner)) {
        if (cash < fee) return err(`you need $${fee} to use another player's track`);
        cash -= fee;
        paid.set(owner, (paid.get(owner) ?? 0) + fee);
        rented.push(owner);
      }
    }
    if (rules.reverseOnlyAtCity && prev && sameCoord(prev, next) && !milepostAt(state.board, pos)?.city) {
      return err('a train can only reverse at a city');
    }
    const closed = entryBlocked(state, next);
    if (closed) return err(closed);
    prev = pos;
    pos = next;
    steps += stepCost(state, next);
  }

  if (state.turn.movedThisTurn + steps > tier.speed) {
    return err("that exceeds your train's speed for this turn");
  }

  const dest = pos;
  const facing = action.path.length > 1 ? prev : actor.train.at === null ? null : (actor.train.from ?? null);
  const players = state.players.map((p) => {
    if (p.id === actor.id) return { ...p, cash, train: { ...p.train, at: dest, from: facing } };
    const got = paid.get(p.id);
    return got ? { ...p, cash: p.cash + got } : p;
  });
  return ok({
    ...state,
    players,
    turn: { ...state.turn, movedThisTurn: state.turn.movedThisTurn + steps, rented },
  });
}

/** Stranded without the fee: tear up own track for half what it cost. */
function sellTrack(
  state: GameState,
  actor: Player,
  action: Extract<Action, { type: 'SELL_TRACK' }>,
): ReduceResult {
  const fee = strandedFee(state, actor.id);
  if (fee === null) return err("you can only sell track when your train is stuck on other players' track without the fee");
  if (action.segments.length === 0) return err('choose some track to sell');
  const keys = new Set(action.segments.map((s) => segmentKey(s.a, s.b)));
  if (keys.size !== action.segments.length) return err('a segment is listed twice');
  const sold = state.track.filter((t) => keys.has(segmentKey(t.a, t.b)));
  if (sold.length !== keys.size) return err('there is no track there');
  if (sold.some((t) => t.owner !== actor.id)) return err('you can only sell your own track');
  const refund = trackSaleValue(state, sold);
  if (refund <= 0) return err('that track is worth less than $1: sell more at once');
  return ok({
    ...state,
    track: state.track.filter((t) => !keys.has(segmentKey(t.a, t.b))),
    players: updatePlayer(state.players, actor.id, (p) => ({ ...p, cash: p.cash + refund })),
  });
}

/* ------------------------------------------------------------------ */
/* Cargo: during the move (at any city the train stands on) or after   */
/* ------------------------------------------------------------------ */

/** Cargo can be handled while moving, stopping at a city on the way, or in the transfer phase. */
const cargoPhase = (state: GameState): boolean => state.turn.phase === 'move' || state.turn.phase === 'transfer';
const CARGO_PHASE_ERROR = 'cargo is loaded, delivered or dropped during your move or transfer phase';

function dropCargo(
  state: GameState,
  actor: Player,
  action: Extract<Action, { type: 'DROP_LOAD' }>,
): ReduceResult {
  if (!cargoPhase(state)) return err(CARGO_PHASE_ERROR);
  const at = actor.train.at;
  if (!at) return err('your train is not on the board');
  if (!milepostAt(state.board, at)?.city) return err('you can only drop cargo at a city');
  const idx = actor.train.load.indexOf(action.commodity);
  if (idx < 0) return err(`your train is not carrying ${action.commodity}`);
  const load = actor.train.load.slice();
  load.splice(idx, 1);
  const players = updatePlayer(state.players, actor.id, (p) => ({ ...p, train: { ...p.train, load } }));
  return ok({ ...state, players });
}

function loadCargo(
  state: GameState,
  actor: Player,
  action: Extract<Action, { type: 'LOAD' }>,
): ReduceResult {
  if (!cargoPhase(state)) return err(CARGO_PHASE_ERROR);
  const at = actor.train.at;
  if (!at) return err('your train is not on the board');
  const mp = milepostAt(state.board, at);
  if (!mp?.city) return err('you can only load at a city');
  const struck = cargoBlocked(state, at);
  if (struck) return err(struck);
  if (!mp.city.produces.includes(action.commodity)) {
    return err(`${mp.city.name} does not produce ${action.commodity}`);
  }
  const tier = state.ruleset.trainTiers[actor.train.tier];
  if (!tier) return err('invalid train tier');
  if (actor.train.load.length >= tier.capacity) return err('your train is at capacity');

  const players = updatePlayer(state.players, actor.id, (p) => ({
    ...p,
    train: { ...p.train, load: [...p.train.load, action.commodity] },
  }));
  return ok({ ...state, players });
}

function unloadCargo(
  state: GameState,
  actor: Player,
  action: Extract<Action, { type: 'UNLOAD' }>,
): ReduceResult {
  if (!cargoPhase(state)) return err(CARGO_PHASE_ERROR);
  const at = actor.train.at;
  if (!at) return err('your train is not on the board');
  const mp = milepostAt(state.board, at);
  if (!mp?.city) return err('you can only deliver at a city');
  const struck = cargoBlocked(state, at);
  if (struck) return err(struck);

  const loadIdx = actor.train.load.indexOf(action.commodity);
  if (loadIdx < 0) return err(`your train is not carrying ${action.commodity}`);

  const card = actor.hand.find((c) => c.id === action.cardId);
  if (!card) return err('you do not hold that contract');
  const offer = card.offers.find(
    (o) => o.commodity === action.commodity && o.city === mp.city!.name,
  );
  if (!offer) return err('that contract does not match this delivery');

  // Fulfill: drop one unit, collect the payout, discard the whole card, and
  // draw a replacement from the top of the deck.
  const newLoad = actor.train.load.slice();
  newLoad.splice(loadIdx, 1);

  // The used card goes to the bottom of the deck, standing in for the
  // discard pile that is shuffled back in when the deck runs out. A
  // disaster drawn on the way strikes (and may derail this very train).
  const paid = updatePlayer(state.players, actor.id, (p) => ({
    ...p,
    cash: p.cash + offer.payout,
    hand: p.hand.filter((c) => c.id !== card.id),
    train: { ...p.train, load: newLoad },
  }));
  const drawn = drawContract({ ...state, players: paid, demandDeck: [...state.demandDeck, card] }, actor.id);
  const players = drawn.card
    ? updatePlayer(drawn.state.players, actor.id, (p) => ({ ...p, hand: [...p.hand, drawn.card!] }))
    : drawn.state.players;

  return ok(withWinner({ ...drawn.state, players }));
}

/* ------------------------------------------------------------------ */
/* Phase / turn advance                                                */
/* ------------------------------------------------------------------ */

function endPhase(state: GameState): ReduceResult {
  const phases = turnPhases(state.ruleset, roundOf(state.turn));
  const next = phases[phases.indexOf(state.turn.phase) + 1];
  if (next) return ok({ ...state, turn: { ...state.turn, phase: next } });
  return ok(advanceTurn(state));
}

/** Trade the whole hand for a new one, in place of the turn. */
function discardHand(state: GameState, actor: Player): ReduceResult {
  if (!state.ruleset.discardHand) return err('these rules do not allow discarding your hand');
  if (state.turn.acted) return err('you can only discard your hand instead of taking your turn');
  let s: GameState = {
    ...state,
    players: updatePlayer(state.players, actor.id, (p) => ({ ...p, hand: [] })),
    demandDeck: [...state.demandDeck, ...actor.hand],
  };
  const hand: DemandCard[] = [];
  while (hand.length < state.ruleset.handSize) {
    const drawn = drawContract(s, actor.id);
    s = drawn.state;
    if (!drawn.card) break;
    hand.push(drawn.card);
  }
  const players = updatePlayer(s.players, actor.id, (p) => ({ ...p, hand }));
  return ok(advanceTurn({ ...s, players }));
}
