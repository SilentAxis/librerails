// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import type {
  Board,
  DemandCard,
  GameId,
  GameState,
  Player,
  Ruleset,
} from './types.js';
import { asPlayerId } from './types.js';
import { DEFAULT_RULESET } from './ruleset.js';
import { nextInt, seedRng } from './rng.js';
import { startTurn } from './reduce.js';

export interface NewPlayer {
  readonly id: string;
  readonly name: string;
  readonly color: string;
}

export interface CreateGameOptions {
  readonly id: GameId;
  readonly board: Board;
  readonly players: readonly NewPlayer[];
  readonly ruleset?: Ruleset;
  readonly demandDeck?: readonly DemandCard[];
  readonly seed?: number;
}

/** Deterministic Fisher–Yates shuffle threaded through the engine RNG. */
function shuffle<T>(items: readonly T[], state0: number): { items: T[]; state: number } {
  const arr = items.slice();
  let state = state0;
  for (let i = arr.length - 1; i > 0; i--) {
    const r = nextInt(state, i + 1);
    state = r.state;
    const j = r.value;
    const a = arr[i]!;
    const b = arr[j]!;
    arr[i] = b;
    arr[j] = a;
  }
  return { items: arr, state };
}

/** Build a fresh, valid initial game state from a board and player list. */
export function createGame(opts: CreateGameOptions): GameState {
  const ruleset = opts.ruleset ?? DEFAULT_RULESET;
  if (opts.players.length < 1) throw new Error('a game needs at least one player');

  let rngState = seedRng(opts.seed ?? 1);
  const shuffled = shuffle(opts.demandDeck ?? [], rngState);
  rngState = shuffled.state;
  const deck = shuffled.items;

  // Deal hands round-robin from the top of the shuffled deck. Disasters are
  // not dealt: they stay in the deck, to strike when drawn in play.
  const contracts = deck.filter((c) => !c.disaster);
  const hands: DemandCard[][] = opts.players.map(() => []);
  const dealt = new Set<DemandCard>();
  let top = 0;
  for (let k = 0; k < ruleset.handSize; k++) {
    for (let p = 0; p < opts.players.length; p++) {
      const card = contracts[top];
      if (card) {
        hands[p]!.push(card);
        dealt.add(card);
        top++;
      }
    }
  }
  const remaining = deck.filter((c) => !dealt.has(c));

  const players: Player[] = opts.players.map((np, i) => ({
    id: asPlayerId(np.id),
    name: np.name,
    color: np.color,
    cash: ruleset.startingCash,
    hand: hands[i] ?? [],
    train: { tier: 0, at: null, load: [] },
  }));

  const base: GameState = {
    id: opts.id,
    board: opts.board,
    ruleset,
    players,
    track: [],
    demandDeck: remaining,
    turn: { player: 0, phase: 'build', spentThisTurn: 0, movedThisTurn: 0 },
    rngState,
    winner: null,
    firstPlayer: ruleset.firstPlayerByPayout ? biggestPayoutSeat(players) : 0,
  };
  return { ...base, turn: startTurn(base, 1, 0) };
}

/** The seat whose hand holds the biggest single payout; ties go to the next biggest, then the lower seat. */
function biggestPayoutSeat(players: readonly Player[]): number {
  const payouts = players.map((p) => p.hand.flatMap((c) => c.offers.map((o) => o.payout)).sort((a, b) => b - a));
  let best = 0;
  for (let i = 1; i < players.length; i++) {
    const a = payouts[i]!;
    const b = payouts[best]!;
    for (let k = 0; k < Math.max(a.length, b.length); k++) {
      const x = a[k] ?? -1;
      const y = b[k] ?? -1;
      if (x !== y) {
        if (x > y) best = i;
        break;
      }
    }
  }
  return best;
}
