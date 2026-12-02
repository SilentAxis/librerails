// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

/**
 * Deterministic, serializable RNG state. The whole engine draws randomness only
 * through this, and the state lives inside GameState, so any game is perfectly
 * replayable from its seed + action log.
 */
export type RngState = number;

export function seedRng(seed: number): RngState {
  // Normalize to a uint32.
  return seed >>> 0;
}

/** Advance the RNG once. Pure: returns the value in [0,1) and the next state. */
export function nextRng(state: RngState): { value: number; state: RngState } {
  let t = (state + 0x6d2b79f5) | 0;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  const value = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  return { value, state: t >>> 0 };
}

/** Draw an integer in [0, n). */
export function nextInt(state: RngState, n: number): { value: number; state: RngState } {
  const r = nextRng(state);
  return { value: Math.floor(r.value * n), state: r.state };
}
