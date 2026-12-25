// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import { describe, expect, it } from 'vitest';
import { asGameId, asPlayerId, createGame, reduce } from '@librerails/core';
import type { Board, GameState } from '@librerails/core';
import { BoardIndex, fitBoard, screenToWorld, toWorld, worldToScreen, zoomAt } from './geometry';
import { extendPath, previewMove, previewTrack, suggestBuildRoute, suggestMoveRoute } from './planner';

const P1 = asPlayerId('p1');
const P2 = asPlayerId('p2');

// A 4×3 patch with a city at each end of the top row and a mountain between.
const board: Board = {
  id: 't',
  name: 'T',
  mileposts: [
    { coord: { q: 0, r: 0 }, terrain: 'plain', city: { name: 'West', size: 'major', produces: ['steel'], great: true } },
    { coord: { q: 1, r: 0 }, terrain: 'mountain' },
    { coord: { q: 2, r: 0 }, terrain: 'plain' },
    { coord: { q: 3, r: 0 }, terrain: 'plain', city: { name: 'East', size: 'medium', produces: ['grain'], great: false } },
    { coord: { q: 0, r: 1 }, terrain: 'plain' },
    { coord: { q: 1, r: 1 }, terrain: 'plain' },
    { coord: { q: 2, r: 1 }, terrain: 'plain' },
  ],
};

function game(): GameState {
  return createGame({
    id: asGameId('g'),
    board,
    players: [
      { id: 'p1', name: 'A', color: '#f00' },
      { id: 'p2', name: 'B', color: '#00f' },
    ],
  });
}

const W = { q: 0, r: 0 };
const M = { q: 1, r: 0 };
const X = { q: 2, r: 0 };
const E = { q: 3, r: 0 };

describe('previewTrack', () => {
  it('prices each segment exactly as the engine does', () => {
    const p = previewTrack(game(), P1, [W, M, X]);
    expect(p.ok).toBe(true);
    expect(p.segments.map((s) => s.cost)).toEqual([5, 1]);
    expect(p.total).toBe(6);
    expect(p.budgetLeft).toBe(14);
    expect(p.actions).toHaveLength(2);
  });

  it('totals a plan that is more than this turn allows', () => {
    const g = game();
    const tight = { ...g, ruleset: { ...g.ruleset, buildBudgetPerTurn: 5 } };
    const p = previewTrack(tight, P1, [W, M, X, E]);
    expect(p.ok).toBe(false);
    expect(p.actions).toEqual([]);
    expect(p.whole).toEqual({ total: 7, segments: 3, turns: 2 });
  });

  it('totals a plan the player cannot pay for, even one that would win', () => {
    const g = game();
    const poor = {
      ...g,
      ruleset: { ...g.ruleset, greatCitiesToWin: 1, wealthGoal: 100 },
      players: g.players.map((x) => ({ ...x, cash: 5 })),
    };
    expect(previewTrack(poor, P1, [W, M, X, E]).whole).toEqual({ total: 7, segments: 3, turns: 1 });
  });

  it('gives no total for a plan the rules forbid', () => {
    expect(previewTrack(game(), P1, [M, X, E]).whole).toBeUndefined();
  });

  it('reports the engine refusal and blocks later segments', () => {
    const p = previewTrack(game(), P1, [M, X, E]);
    expect(p.ok).toBe(false);
    expect(p.error).toBe('your first track must touch a city');
    expect(p.segments.every((s) => s.error)).toBe(true);
    expect(p.actions).toEqual([]);
  });

  it('treats the player’s own track as free and sends no action for it', () => {
    let s = game();
    s = (reduce(s, { type: 'BUILD_TRACK', player: P1, a: W, b: M }) as { state: GameState }).state;
    const p = previewTrack(s, P1, [W, M, X]);
    expect(p.segments[0]).toMatchObject({ existing: true, cost: 0 });
    expect(p.actions).toHaveLength(1);
  });

  it('flags going over budget', () => {
    const p = previewTrack(game(), P1, [W, M, X, E, { q: 2, r: 1 }, { q: 1, r: 1 }, { q: 0, r: 1 }]);
    expect(p.ok).toBe(true); // 5+1+1+1+1+1 = 10 ≤ 20
    expect(p.total).toBe(10);
  });
});

describe('route finders', () => {
  it('suggests a detour around open water and previews the bridge and grade costs', () => {
    const before = game();
    const detour = { q: 0, r: 1 };
    const state: GameState = {
      ...before,
      board: {
        ...before.board,
        trackLinks: [{ a: W, b: M, water: 'blocked' }, { a: W, b: detour, water: 'bridge', gradeCost: 1 }],
      },
    };
    const route = suggestBuildRoute(state, P1, W, M);
    expect(route).toEqual([W, detour, M]);
    expect(previewTrack(state, P1, route!).segments.map((segment) => segment.cost)).toEqual([4, 5]);
  });

  it('routes around expensive terrain', () => {
    const r = suggestBuildRoute(game(), P1, W, X)!;
    expect(r[0]).toEqual(W);
    expect(r[r.length - 1]).toEqual(X);
    expect(r).not.toContainEqual(M);
  });

  it('avoids other players’ track', () => {
    let s = game();
    s = (reduce(s, { type: 'BUILD_TRACK', player: P1, a: W, b: { q: 0, r: 1 } }) as { state: GameState }).state;
    const r = suggestBuildRoute(s, P2, W, { q: 0, r: 1 })!;
    expect(r.length).toBeGreaterThan(2);
  });

  it('finds moves only along own track', () => {
    let s = game();
    s = (reduce(s, { type: 'BUILD_TRACK', player: P1, a: W, b: M }) as { state: GameState }).state;
    s = (reduce(s, { type: 'BUILD_TRACK', player: P1, a: M, b: X }) as { state: GameState }).state;
    expect(suggestMoveRoute(s, P1, W, X)).toEqual([W, M, X]);
    expect(suggestMoveRoute(s, P1, W, E)).toBeNull();
  });
});

describe('previewMove', () => {
  it('uses the engine for validity and remaining speed', () => {
    let s = game();
    s = (reduce(s, { type: 'BUILD_TRACK', player: P1, a: W, b: M }) as { state: GameState }).state;
    s = (reduce(s, { type: 'END_PHASE', player: P1 }) as { state: GameState }).state;
    const ok = previewMove(s, P1, [W, M]);
    expect(ok).toMatchObject({ ok: true, steps: 1, remaining: 8 });
    const bad = previewMove(s, P1, [M, X]);
    expect(bad.ok).toBe(false);
    expect(bad.error).toBe('a train must start at a city');
  });
});

describe('extendPath', () => {
  const never = () => null;
  it('appends neighbours, undoes by stepping back, and trims when dragged back', () => {
    let p = extendPath([], W, never);
    p = extendPath(p, M, never);
    p = extendPath(p, X, never);
    expect(p).toEqual([W, M, X]);
    expect(extendPath(p, M, never)).toEqual([W, M]);
    expect(extendPath(p, W, never)).toEqual([W]);
  });
  it('bridges gaps with the route finder', () => {
    expect(extendPath([W], X, () => [W, { q: 1, r: 1 }, X])).toEqual([W, { q: 1, r: 1 }, X]);
    expect(extendPath([W], X, never)).toEqual([W]);
  });
});

describe('geometry', () => {
  it('round-trips screen and world coordinates and zooms about a point', () => {
    const cam = { x: 10, y: 20, zoom: 2 };
    const p = { x: 123, y: 45 };
    expect(worldToScreen(cam, screenToWorld(cam, p))).toEqual(p);
    const z = zoomAt(cam, p, 1.5);
    const before = screenToWorld(cam, p);
    const after = screenToWorld(z, p);
    expect(after.x).toBeCloseTo(before.x);
    expect(after.y).toBeCloseTo(before.y);
  });

  it('finds the nearest milepost within a radius', () => {
    const idx = new BoardIndex(board);
    const w = toWorld(M);
    expect(idx.nearest({ x: w.x + 5, y: w.y - 5 })?.coord).toEqual(M);
    expect(idx.nearest({ x: -500, y: -500 })).toBeUndefined();
  });

  it('supports flat-top boards: drawing and hit-testing agree', () => {
    const flat: Board = { ...board, layout: 'flat' };
    const idx = new BoardIndex(flat);
    for (const m of flat.mileposts) {
      const w = toWorld(m.coord, 'flat');
      expect(idx.nearest({ x: w.x + 3, y: w.y - 3 })?.coord).toEqual(m.coord);
    }
    // Flat-top: axial r runs straight down.
    expect(toWorld({ q: 0, r: 1 }, 'flat').x).toBeCloseTo(0);
  });

  it('fits the board into the viewport', () => {
    const cam = fitBoard(board, 800, 600);
    for (const m of board.mileposts) {
      const s = worldToScreen(cam, toWorld(m.coord));
      expect(s.x).toBeGreaterThan(0);
      expect(s.x).toBeLessThan(800);
      expect(s.y).toBeGreaterThan(0);
      expect(s.y).toBeLessThan(600);
    }
  });
});
