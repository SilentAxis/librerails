// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import type { Coord, PlayerId } from './types.js';

/**
 * The complete set of player intents the engine understands. The server
 * validates these against the authoritative state via `reduce`.
 */
export type Action =
  | { readonly type: 'BUILD_TRACK'; readonly player: PlayerId; readonly a: Coord; readonly b: Coord }
  | { readonly type: 'MOVE_TRAIN'; readonly player: PlayerId; readonly path: readonly Coord[] }
  | { readonly type: 'LOAD'; readonly player: PlayerId; readonly commodity: string }
  | { readonly type: 'UNLOAD'; readonly player: PlayerId; readonly commodity: string; readonly cardId: string }
  /** Dump one unit of cargo at a city, for no payout (to make room). */
  | { readonly type: 'DROP_LOAD'; readonly player: PlayerId; readonly commodity: string }
  /** Instead of a turn: discard the whole hand, draw a new one, and end the turn. */
  | { readonly type: 'DISCARD_HAND'; readonly player: PlayerId }
  | { readonly type: 'UPGRADE_TRAIN'; readonly player: PlayerId; readonly tier: number }
  /**
   * Stranded on rivals' track without the fee: tear up some of your own track
   * for half what it cost (the total rounded down), to raise the fee.
   */
  | { readonly type: 'SELL_TRACK'; readonly player: PlayerId; readonly segments: readonly { readonly a: Coord; readonly b: Coord }[] }
  | { readonly type: 'END_PHASE'; readonly player: PlayerId };

export type ActionType = Action['type'];
