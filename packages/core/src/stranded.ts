// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

/**
 * Stranded trains. Under rules with a fee for running on rivals' track, a
 * train can end up where every way on is a rival's track and its owner has
 * less than the fee. The owner must then tear up some of their own track, at
 * half what it cost, to raise the fee; one who cannot raise it even by
 * selling all their track is out of the game.
 */

import type { Coord, GameState, Player, PlayerId, TrackSegment } from './types.js';
import { coordKey, milepostAt, sameCoord } from './grid.js';
import { buildCostInto } from './ruleset.js';
import { bridgeCost } from './crossings.js';
import { cargoBlocked } from './disasters.js';

/** Selling track pays this share of what it cost, the total rounded down. */
export const TRACK_SALE_RATE = 0.5;

/** What a segment cost to build: as recorded, or worked out again for older saves. */
export function segmentCost(state: GameState, seg: TrackSegment): number {
  if (seg.cost !== undefined) return seg.cost;
  const into = [seg.a, seg.b].map((c) => {
    const m = milepostAt(state.board, c);
    return m ? buildCostInto(state.ruleset, m) : 1;
  });
  return Math.max(1, Math.min(...into)) + bridgeCost(state, seg.a, seg.b);
}

/** What selling these segments pays. */
export function trackSaleValue(state: GameState, segs: readonly TrackSegment[]): number {
  const total = segs.reduce((sum, s) => sum + segmentCost(state, s), 0);
  return Math.floor(total * TRACK_SALE_RATE);
}

/** Does using this owner's track cost the player a fee this turn? */
export function feeOwed(state: GameState, player: PlayerId, owner: PlayerId): boolean {
  if (owner === player || state.ruleset.trackUseFee === undefined) return false;
  if (state.players.find((p) => p.id === owner)?.out) return false;
  const onTurn = state.players[state.turn.player]?.id === player;
  return !(onTurn && (state.turn.rented ?? []).includes(owner));
}

/** Can the player deliver a load where the train stands? */
function canDeliverHere(state: GameState, p: Player, at: Coord): boolean {
  const city = milepostAt(state.board, at)?.city;
  if (!city || cargoBlocked(state, at)) return false;
  return p.hand.some((card) => card.offers.some((o) => o.city === city.name && p.train.load.includes(o.commodity)));
}

/**
 * The fee the player has to raise, if their train is stranded: on the board,
 * with track around it, every way on a rival's track they have not paid for,
 * less cash than the fee, and no delivery to make where it stands. Otherwise
 * null. A way closed by a disaster still counts as a way on: it will open.
 */
export function strandedFee(state: GameState, player: PlayerId): number | null {
  const fee = state.ruleset.trackUseFee;
  if (fee === undefined) return null;
  const p = state.players.find((x) => x.id === player);
  const at = p?.train.at;
  if (!p || p.out || !at || p.cash >= fee) return null;

  const atCity = !!milepostAt(state.board, at)?.city;
  const behind = p.train.from ?? null;
  let blocked = false;
  for (const seg of state.track) {
    const other = sameCoord(seg.a, at) ? seg.b : sameCoord(seg.b, at) ? seg.a : null;
    if (!other) continue;
    if (state.ruleset.reverseOnlyAtCity && !atCity && behind && sameCoord(other, behind)) continue;
    if (!feeOwed(state, player, seg.owner)) return null;
    blocked = true;
  }
  if (!blocked || canDeliverHere(state, p, at)) return null;
  return fee;
}

/** Stranded, and selling every segment they own would still not raise the fee. */
export function cannotRaiseFee(state: GameState, player: PlayerId): boolean {
  const fee = strandedFee(state, player);
  if (fee === null) return false;
  const p = state.players.find((x) => x.id === player)!;
  const own = state.track.filter((t) => t.owner === player);
  return p.cash + trackSaleValue(state, own) < fee;
}

/**
 * The track to sell to raise the fee, doing least harm: loose ends first (a
 * segment with an end no other own segment touches), cheapest first. Null if
 * the player is not stranded or cannot raise the fee.
 */
export function suggestTrackSale(state: GameState, player: PlayerId): TrackSegment[] | null {
  const fee = strandedFee(state, player);
  if (fee === null) return null;
  const cash = state.players.find((x) => x.id === player)!.cash;
  const left = state.track.filter((t) => t.owner === player);
  const sold: TrackSegment[] = [];
  while (cash + trackSaleValue(state, sold) < fee) {
    if (left.length === 0) return null;
    const degree = new Map<string, number>();
    for (const t of left) for (const k of [coordKey(t.a), coordKey(t.b)]) degree.set(k, (degree.get(k) ?? 0) + 1);
    const loose = (t: TrackSegment): boolean => degree.get(coordKey(t.a)) === 1 || degree.get(coordKey(t.b)) === 1;
    let best = 0;
    for (let i = 1; i < left.length; i++) {
      const a = left[i]!;
      const b = left[best]!;
      if (loose(a) !== loose(b) ? loose(a) : segmentCost(state, a) < segmentCost(state, b)) best = i;
    }
    sold.push(left.splice(best, 1)[0]!);
  }
  return sold;
}
