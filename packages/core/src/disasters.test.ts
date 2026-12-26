// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import { describe, expect, it } from 'vitest';
import type { Action } from './actions.js';
import { disasterCards, drawContract, settleDisasters, strike } from './disasters.js';
import { createGame } from './game.js';
import { reduce } from './reduce.js';
import { CLASSIC_RULESET } from './ruleset.js';
import type { Board, City, Coord, DemandCard, Disaster, DisasterKind, GameState, Milepost, Player, TrackSegment } from './types.js';
import { asGameId, asPlayerId } from './types.js';

const P1 = asPlayerId('p1');
const P2 = asPlayerId('p2');
const C = (q: number, r = 0): Coord => ({ q, r });
const city = (name: string, size: City['size'] = 'major'): City => ({ name, size, produces: ['Steel'], great: size === 'major' });

// Alpha - plain - tundra - tundra - desert - Beta ~river~ plain - Gamma, along r = 0.
const board: Board = {
  id: 'line',
  name: 'Line',
  mileposts: [
    { coord: C(0), terrain: 'plain', city: city('Alpha') },
    { coord: C(1), terrain: 'plain' },
    { coord: C(2), terrain: 'tundra' },
    { coord: C(3), terrain: 'tundra' },
    { coord: C(4), terrain: 'hot-desert' },
    { coord: C(5), terrain: 'plain', city: city('Beta') },
    { coord: C(6), terrain: 'plain' },
    { coord: C(7), terrain: 'plain', city: city('Gamma', 'medium') },
  ] satisfies Milepost[],
  features: [{ kind: 'river', path: [5.5, -1, 5.5, 1] }],
};

const line = (owner = P1): TrackSegment[] => [0, 1, 2, 3, 4, 5, 6].map((q) => ({ a: C(q), b: C(q + 1), owner }));
const at = (q: number, load: string[] = []): Player['train'] => ({ tier: 0, at: C(q), load });

function player(id: string, over: Partial<Player> = {}): Player {
  return { id: asPlayerId(id), name: id, color: '#fff', cash: 50, hand: [], train: { tier: 0, at: null, load: [] }, ...over };
}

function game(over: Partial<GameState> = {}): GameState {
  return {
    id: asGameId('d'),
    board,
    ruleset: CLASSIC_RULESET,
    players: [player('p1'), player('p2')],
    track: line(),
    demandDeck: [],
    turn: { player: 0, round: 3, seq: 0, phase: 'move', spentThisTurn: 0, movedThisTurn: 0, majorBuilds: 0, rented: [], acted: true },
    rngState: 1,
    winner: null,
    firstPlayer: 0,
    ...over,
  };
}

const card = (kind: DisasterKind, cityName: string, center: Coord, radius = 2): DemandCard => ({
  id: `x-${kind}`,
  offers: [],
  disaster: { kind, city: cityName, center, radius } satisfies Disaster,
});

const hit = (s: GameState, kind: DisasterKind, name: string, center: Coord, radius = 2, by = P2): GameState =>
  strike(s, card(kind, name, center, radius), by);

const tryAct = (s: GameState, a: Action) => reduce(s, a);
const move = (path: Coord[]): Action => ({ type: 'MOVE_TRAIN', player: P1, path });
const endTurn = (s: GameState): GameState => {
  // Play out the phases of the player on turn.
  const id = s.players[s.turn.player]!.id;
  let x = s;
  for (let i = 0; i < 3 && x.turn.player === s.turn.player && x.turn.seq === s.turn.seq; i++) {
    const r = reduce(x, { type: 'END_PHASE', player: id });
    if (!r.ok) throw new Error(r.error);
    x = r.state;
  }
  return x;
};

describe('disasters', () => {
  it('a blizzard stops building on snowy ground and halves speed there', () => {
    const s = hit(game({ track: [], players: [player('p1', { train: at(0) }), player('p2')] }), 'blizzard', 'Alpha', C(0), 4);
    const b = { ...s, turn: { ...s.turn, phase: 'build' as const } };
    expect(tryAct(b, { type: 'BUILD_TRACK', player: P1, a: C(0), b: C(1) }).ok).toBe(true);
    const r = tryAct({ ...b, track: [{ a: C(0), b: C(1), owner: P1 }] }, { type: 'BUILD_TRACK', player: P1, a: C(1), b: C(2) });
    expect(r.ok ? '' : r.error).toMatch(/blizzard/);

    // Speed 9: plain, tundra (2), tundra (2), desert, Beta = 7 of 9.
    const m = hit(game({ players: [player('p1', { train: at(0) }), player('p2')] }), 'blizzard', 'Alpha', C(0), 4);
    const moved = tryAct(m, move([C(0), C(1), C(2), C(3), C(4), C(5)]));
    expect(moved.ok && moved.state.turn.movedThisTurn).toBe(7);
    const tooFar = tryAct(m, move([C(0), C(1), C(2), C(3), C(4), C(5), C(6), C(7)]));
    expect(tooFar.ok && tooFar.state.turn.movedThisTurn).toBe(9);
  });

  it('a sandstorm closes the desert to trains', () => {
    const s = hit(game({ players: [player('p1', { train: at(1) }), player('p2')] }), 'sandstorm', 'Beta', C(5), 2);
    expect(tryAct(s, move([C(1), C(2), C(3)])).ok).toBe(true);
    const r = tryAct(s, move([C(1), C(2), C(3), C(4)]));
    expect(r.ok ? '' : r.error).toMatch(/sandstorm/);
  });

  it('a flood washes out bridges until the turn of whoever drew it comes round', () => {
    let s = hit(game({ turn: { ...game().turn, player: 1, seq: 1 } }), 'flood', 'Beta', C(5), 2);
    expect(s.track).toHaveLength(6);
    expect(s.disasters![0]!.destroyed).toEqual([{ a: C(5), b: C(6), owner: P1 }]);
    // p1 builds next: not across the river.
    s = endTurn(s);
    expect(s.turn.player).toBe(0);
    const b = { ...s, turn: { ...s.turn, phase: 'build' as const } };
    const r = tryAct(b, { type: 'BUILD_TRACK', player: P1, a: C(5), b: C(6) });
    expect(r.ok ? '' : r.error).toMatch(/bridge/);
    // Over when p2's turn comes again.
    s = endTurn(s);
    expect(s.turn.player).toBe(1);
    expect(s.disasters).toEqual([]);
  });

  it('a derailment costs a load and the next move', () => {
    let s = game({
      players: [player('p1', { train: at(4, ['Steel', 'Coal']) }), player('p2', { train: at(0, ['Fish']) })],
      turn: { ...game().turn, player: 1, seq: 1 },
    });
    s = hit(s, 'derailment', 'Beta', C(5), 2);
    expect(s.players[0]!.train.load).toEqual(['Steel']);
    expect(s.players[0]!.derailed).toBe(true);
    expect(s.players[1]!.train.load).toEqual(['Fish']);
    s = endTurn(s);
    expect(s.turn).toMatchObject({ player: 0, noMove: true });
    expect(s.players[0]!.derailed).toBe(false);
    const r = tryAct(s, move([C(4), C(5)]));
    expect(r.ok ? '' : r.error).toMatch(/derailed/);
  });

  it('a strike stops deliveries and loading at cities in the area', () => {
    const contract: DemandCard = { id: 'c1', offers: [{ commodity: 'Steel', city: 'Beta', payout: 20 }] };
    const s = hit(game({ players: [player('p1', { train: at(5, ['Steel']), hand: [contract] }), player('p2')] }), 'strike', 'Beta', C(5), 1);
    const r = tryAct(s, { type: 'UNLOAD', player: P1, commodity: 'Steel', cardId: 'c1' });
    expect(r.ok ? '' : r.error).toMatch(/strike/);
    expect(tryAct(s, { type: 'LOAD', player: P1, commodity: 'Steel' }).ok).toBe(false);
  });

  it('an outbreak closes cities to trains, but lets one inside work and leave', () => {
    const contract: DemandCard = { id: 'c1', offers: [{ commodity: 'Steel', city: 'Beta', payout: 20 }] };
    const near = hit(game({ players: [player('p1', { train: at(3) }), player('p2')] }), 'outbreak', 'Beta', C(5), 1);
    expect(tryAct(near, move([C(3), C(4)])).ok).toBe(true);
    const r = tryAct(near, move([C(3), C(4), C(5)]));
    expect(r.ok ? '' : r.error).toMatch(/outbreak/);
    const inside = hit(game({ players: [player('p1', { train: at(5, ['Steel']), hand: [contract] }), player('p2')] }), 'outbreak', 'Beta', C(5), 1);
    expect(tryAct(inside, { type: 'UNLOAD', player: P1, commodity: 'Steel', cardId: 'c1' }).ok).toBe(true);
    expect(tryAct(inside, { type: 'LOAD', player: P1, commodity: 'Steel' }).ok).toBe(true);
    expect(tryAct(inside, move([C(5), C(4)])).ok).toBe(true);
  });

  it('fighting blows up bridges, derails trains and closes the area', () => {
    const s = hit(game({ players: [player('p1', { train: at(6, ['Steel']) }), player('p2', { train: at(1) })] }), 'conflict', 'Gamma', C(7), 2);
    expect(s.track.some((t) => t.a.q === 5 && t.b.q === 6)).toBe(false);
    expect(s.disasters![0]!.derailed).toEqual([P1]);
    expect(s.players[0]!.train.load).toEqual([]);
    const p2: Action = { type: 'MOVE_TRAIN', player: P2, path: [C(1), C(2), C(3), C(4)] };
    const free = { ...s, track: line(P2), turn: { ...s.turn, player: 1, seq: 1 } };
    expect(tryAct(free, p2).ok).toBe(true);
    const into = tryAct(free, { ...p2, path: [C(1), C(2), C(3), C(4), C(5)] } as Action);
    expect(into.ok ? '' : into.error).toMatch(/fighting/);
  });

  it('a disaster drawn after a delivery strikes, and the next contract is drawn', () => {
    const contract = (id: string): DemandCard => ({ id, offers: [{ commodity: 'Steel', city: 'Gamma', payout: 15 }] });
    const quake = card('derailment', 'Gamma', C(7), 1);
    const s = game({
      players: [player('p1', { train: at(7, ['Steel', 'Coal']), hand: [contract('c1')] }), player('p2')],
      demandDeck: [quake, contract('c2')],
    });
    const r = reduce(s, { type: 'UNLOAD', player: P1, commodity: 'Steel', cardId: 'c1' });
    if (!r.ok) throw new Error(r.error);
    const me = r.state.players[0]!;
    expect(me.cash).toBe(65);
    expect(me.hand.map((c) => c.id)).toEqual(['c2']);
    expect(me.train.load).toEqual([]); // delivered one, lost the other
    expect(me.derailed).toBe(true);
    expect(r.state.demandDeck.map((c) => c.id)).toEqual(['c1', 'x-derailment']);
    expect(r.state.disasters!.map((d) => d.disaster.kind)).toEqual(['derailment']);
  });

  it('only disasters left: nothing is drawn, each strikes once', () => {
    const s = game({ demandDeck: [card('strike', 'Beta', C(5))] });
    const { state, card: got } = drawContract(s, P1);
    expect(got).toBeNull();
    expect(state.disasters).toHaveLength(1);
  });

  it('are never dealt at the start', () => {
    const deck: DemandCard[] = [
      ...Array.from({ length: 6 }, (_, i) => card('strike', 'Beta', C(5))).map((c, i) => ({ ...c, id: `d${i}` })),
      ...Array.from({ length: 6 }, (_, i): DemandCard => ({ id: `c${i}`, offers: [{ commodity: 'Steel', city: 'Beta', payout: 9 }] })),
    ];
    const g = createGame({ id: asGameId('g'), board, players: [{ id: 'a', name: 'A', color: '#f00' }, { id: 'b', name: 'B', color: '#0f0' }], demandDeck: deck, seed: 3, ruleset: CLASSIC_RULESET });
    for (const p of g.players) {
      expect(p.hand).toHaveLength(3);
      expect(p.hand.every((c) => !c.disaster)).toBe(true);
    }
    expect(g.demandDeck).toHaveLength(6);
  });
});

describe('disaster cards for a map', () => {
  it('fit the map: weather only where its ground is', () => {
    const cards = disasterCards(board, 7, 100);
    // One card in ten would be 10, but this little map only has room for 9:
    // a derailment, a strike and fighting at each of its three bigger cities.
    expect(cards.length).toBe(9);
    const kinds = new Set(cards.map((c) => c.disaster!.kind));
    // Four snowy or sandy mileposts are needed around a city: this map has two of each.
    expect(kinds.has('blizzard')).toBe(false);
    expect(kinds.has('sandstorm')).toBe(false);
    for (const c of cards) {
      expect(c.offers).toEqual([]);
      expect(['Alpha', 'Beta', 'Gamma']).toContain(c.disaster!.city);
    }
    expect(disasterCards(board, 7, 100)).toEqual(cards);
    expect(new Set(cards.map((c) => c.id)).size).toBe(cards.length);
  });

  it('bring blizzards to snowy maps', () => {
    const snowy: Board = { ...board, mileposts: board.mileposts.map((m) => (m.city ? m : { ...m, terrain: 'tundra' })) };
    const kinds = disasterCards(snowy, 1, 240).map((c) => c.disaster!.kind);
    expect(kinds).toContain('blizzard');
  });

  describe('and its climate', () => {
    const geo = (lat0: number) => ({ lat0, lon0: 20, spacingKm: 30, originQ: 3, originR: 0 });
    const hills: Board = { ...board, mileposts: board.mileposts.map((m) => (m.city ? m : { ...m, terrain: 'mountain' })) };
    const kinds = (b: Board) => new Set(disasterCards(b, 1, 240).map((c) => c.disaster!.kind));

    it('mountains see blizzards in the north and south, outbreaks near the equator', () => {
      for (const lat of [47, -40]) {
        expect(kinds({ ...hills, geo: geo(lat) })).toContain('blizzard');
        expect(kinds({ ...hills, geo: geo(lat) })).not.toContain('outbreak');
      }
      for (const lat of [-6, 10]) {
        expect(kinds({ ...hills, geo: geo(lat) })).not.toContain('blizzard');
        expect(kinds({ ...hills, geo: geo(lat) })).toContain('outbreak');
      }
      // Between the two: neither.
      expect(kinds({ ...hills, geo: geo(27) })).not.toContain('blizzard');
      expect(kinds({ ...hills, geo: geo(27) })).not.toContain('outbreak');
    });

    it('a map that is no real place is temperate', () => {
      expect(kinds(hills)).toContain('blizzard');
      expect(kinds(hills)).not.toContain('outbreak');
    });

    it('a game already begun swaps the blizzards that could not happen', () => {
      const deck = [card('blizzard', 'Beta', C(5), 4), card('flood', 'Beta', C(5), 3)];
      const s = game({ board: hills, demandDeck: deck });
      const kindsAt = (lat: number) => settleDisasters(s, geo(lat)).demandDeck.map((c) => c.disaster!.kind);
      expect(kindsAt(-6)).toEqual(['outbreak', 'flood']);
      expect(kindsAt(27)).toEqual(['derailment', 'flood']);
      expect(kindsAt(47)).toEqual(['blizzard', 'flood']);
      expect(settleDisasters(s, geo(-6)).demandDeck.map((c) => c.id)).toEqual(deck.map((c) => c.id));
      expect(settleDisasters(s, geo(-6)).board.geo).toEqual(geo(-6));
    });
  });
});
