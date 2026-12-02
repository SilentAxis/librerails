// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import type { Action } from './actions.js';
import type { GameState, Player, PlayerId, TrackSegment, TurnPhase } from './types.js';
import { areAdjacent, coordKey, milepostAt, sameCoord, segmentKey } from './grid.js';
import { terrainBuildCost } from './ruleset.js';

export type ReduceResult =
  | { readonly ok: true; readonly state: GameState }
  | { readonly ok: false; readonly error: string };

const ok = (state: GameState): ReduceResult => ({ ok: true, state });
const err = (error: string): ReduceResult => ({ ok: false, error });

const PHASE_ORDER: readonly TurnPhase[] = ['build', 'move', 'transfer', 'end'];

function currentPlayer(state: GameState): Player | undefined {
  return state.players[state.turn.player];
}

/** Set of coord-keys that appear in the given player's track network. */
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
    case 'END_PHASE':
      return endPhase(state);
    case 'MOVE_TRAIN':
    case 'LOAD':
    case 'UNLOAD':
    case 'UPGRADE_TRAIN':
      // Implemented in roadmap M2 (rules engine).
      return err(`action '${action.type}' is not implemented yet`);
    default: {
      const _exhaustive: never = action;
      return err(`unknown action: ${String(_exhaustive)}`);
    }
  }
}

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

  // Pay to enter whichever milepost(s) are not already in your network.
  const costA = terrainBuildCost(state.ruleset, mpA.terrain);
  const costB = terrainBuildCost(state.ruleset, mpB.terrain);
  let cost: number;
  if (aOwned && !bOwned) cost = costB;
  else if (bOwned && !aOwned) cost = costA;
  else cost = Math.max(costA, costB);
  cost = Math.max(1, cost);

  if (state.turn.spentThisTurn + cost > state.ruleset.buildBudgetPerTurn) {
    return err('that would exceed your build budget for this turn');
  }
  if (actor.cash < cost) return err('insufficient cash to build');

  const seg: TrackSegment = { a: action.a, b: action.b, owner: actor.id };
  const players = state.players.map((p) =>
    p.id === actor.id ? { ...p, cash: p.cash - cost } : p,
  );

  return ok({
    ...state,
    players,
    track: [...state.track, seg],
    turn: { ...state.turn, spentThisTurn: state.turn.spentThisTurn + cost },
  });
}

function endPhase(state: GameState): ReduceResult {
  const idx = PHASE_ORDER.indexOf(state.turn.phase);
  const next = PHASE_ORDER[idx + 1];
  if (next) {
    return ok({ ...state, turn: { ...state.turn, phase: next } });
  }
  // End of this player's turn — advance to the next player's build phase.
  const nextPlayer = (state.turn.player + 1) % state.players.length;
  return ok({
    ...state,
    turn: { player: nextPlayer, phase: 'build', spentThisTurn: 0 },
  });
}
