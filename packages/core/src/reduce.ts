// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import type { Action } from './actions.js';
import type { GameState, Player, PlayerId, TrackSegment, TurnPhase } from './types.js';
import { areAdjacent, coordKey, milepostAt, sameCoord, segmentKey } from './grid.js';
import { isTrainUpgrade, terrainBuildCost, trainUpgradeCost } from './ruleset.js';
import { bridgeCost } from './crossings.js';

export type ReduceResult =
  | { readonly ok: true; readonly state: GameState }
  | { readonly ok: false; readonly error: string };

const ok = (state: GameState): ReduceResult => ({ ok: true, state });
const err = (error: string): ReduceResult => ({ ok: false, error });

const PHASE_ORDER: readonly TurnPhase[] = ['build', 'move', 'transfer', 'end'];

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

/** How many of the map's great cities the player's network touches. */
function greatCitiesConnected(state: GameState, player: PlayerId): number {
  const nodes = playerNodeKeys(state, player);
  let n = 0;
  for (const m of state.board.mileposts) {
    if (m.city?.great && nodes.has(coordKey(m.coord))) n++;
  }
  return n;
}

/** First player (if any) who satisfies the win condition. */
function evaluateWinner(state: GameState): PlayerId | null {
  for (const p of state.players) {
    if (
      greatCitiesConnected(state, p.id) >= state.ruleset.greatCitiesToWin &&
      p.cash >= state.ruleset.wealthGoal
    ) {
      return p.id;
    }
  }
  return null;
}

function withWinner(state: GameState): GameState {
  const winner = evaluateWinner(state);
  return winner ? { ...state, winner } : state;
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

  const key = segmentKey(action.a, action.b);
  if (state.track.some((s) => segmentKey(s.a, s.b) === key)) {
    return err('that segment is already built');
  }

  const nodes = playerNodeKeys(state, actor.id);
  const aOwned = nodes.has(coordKey(action.a));
  const bOwned = nodes.has(coordKey(action.b));

  if (nodes.size === 0) {
    if (!mpA.city && !mpB.city) return err('your first track must touch a city');
  } else if (!aOwned && !bOwned) {
    return err('a segment must connect to your existing network');
  }

  const costA = terrainBuildCost(state.ruleset, mpA.terrain);
  const costB = terrainBuildCost(state.ruleset, mpB.terrain);
  let cost: number;
  if (aOwned && !bOwned) cost = costB;
  else if (bOwned && !aOwned) cost = costA;
  else cost = Math.max(costA, costB);
  cost = Math.max(1, cost) + bridgeCost(state, action.a, action.b);

  if (state.turn.spentThisTurn + cost > state.ruleset.buildBudgetPerTurn) {
    return err('that would exceed your build budget for this turn');
  }
  if (actor.cash < cost) return err('insufficient cash to build');

  const seg: TrackSegment = { a: action.a, b: action.b, owner: actor.id };
  const players = updatePlayer(state.players, actor.id, (p) => ({ ...p, cash: p.cash - cost }));

  return ok(
    withWinner({
      ...state,
      players,
      track: [...state.track, seg],
      turn: { ...state.turn, spentThisTurn: state.turn.spentThisTurn + cost },
    }),
  );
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
    pos = first;
  } else {
    if (!sameCoord(pos, first)) return err("the move must start at the train's current position");
  }

  const own = ownSegmentKeys(state, actor.id);
  let steps = 0;
  for (; i < action.path.length; i++) {
    const next = action.path[i]!;
    if (!own.has(segmentKey(pos, next))) return err('you can only move along your own track');
    pos = next;
    steps++;
  }

  if (state.turn.movedThisTurn + steps > tier.speed) {
    return err("that exceeds your train's speed for this turn");
  }

  const dest = pos;
  const players = updatePlayer(state.players, actor.id, (p) => ({
    ...p,
    train: { ...p.train, at: dest },
  }));
  return ok({
    ...state,
    players,
    turn: { ...state.turn, movedThisTurn: state.turn.movedThisTurn + steps },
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

  const drawn = state.demandDeck[0];
  const newDeck = drawn ? state.demandDeck.slice(1) : state.demandDeck;
  const newHand = actor.hand.filter((c) => c.id !== card.id);
  if (drawn) newHand.push(drawn);

  const players = updatePlayer(state.players, actor.id, (p) => ({
    ...p,
    cash: p.cash + offer.payout,
    hand: newHand,
    train: { ...p.train, load: newLoad },
  }));

  return ok(withWinner({ ...state, players, demandDeck: newDeck }));
}

/* ------------------------------------------------------------------ */
/* Phase / turn advance                                                */
/* ------------------------------------------------------------------ */

function endPhase(state: GameState): ReduceResult {
  const idx = PHASE_ORDER.indexOf(state.turn.phase);
  const next = PHASE_ORDER[idx + 1];
  if (next) {
    return ok({ ...state, turn: { ...state.turn, phase: next } });
  }
  const nextPlayer = (state.turn.player + 1) % state.players.length;
  return ok({
    ...state,
    turn: { player: nextPlayer, phase: 'build', spentThisTurn: 0, movedThisTurn: 0 },
  });
}
