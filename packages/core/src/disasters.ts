// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

/**
 * Disasters: cards shuffled into the contract deck. Drawing one sets it off
 * at once (and another card is drawn in its place). Each strikes the
 * mileposts within a few steps of a city and lasts until the turn of the
 * player who drew it comes round again. LibreRails' own set:
 *
 * - blizzard: no building on tundra, mountain or alpine ground there, and
 *   trains crossing it move at half speed;
 * - sandstorm: no building on desert there, and no train may enter it;
 * - flood: bridges there are washed out, and none may be built there;
 * - derailment: trains there lose a load and miss their next move;
 * - strike: no goods are loaded or delivered at cities there;
 * - conflict: bridges there are blown up and trains there derail; no train
 *   may enter the area and no track may be built in it;
 * - outbreak: cities there are under quarantine, and no train may enter one.
 */

import type {
  ActiveDisaster,
  Board,
  BoardGeo,
  Coord,
  DemandCard,
  Disaster,
  DisasterKind,
  GameState,
  Milepost,
  PlayerId,
  Terrain,
  TrackSegment,
} from './types.js';
import { coordKey, milepostAt, segmentKey } from './grid.js';
import { bridgeCrossings } from './crossings.js';
import { hexDistance } from './demand.js';
import { latitudeAt } from './geo.js';
import { nextInt, seedRng, type RngState } from './rng.js';

/** Ground a blizzard snows in. */
const SNOWY: ReadonlySet<Terrain> = new Set<Terrain>(['tundra', 'mountain', 'alpine']);
/** Ground a sandstorm blows over. */
const SANDY: ReadonlySet<Terrain> = new Set<Terrain>(['hot-desert', 'cold-desert']);

export const DISASTER_NAMES: Readonly<Record<DisasterKind, string>> = {
  blizzard: 'Blizzard',
  sandstorm: 'Sandstorm',
  flood: 'Flood',
  derailment: 'Derailment',
  strike: 'Strike',
  conflict: 'Fighting',
  outbreak: 'Outbreak',
};

const inArea = (d: Disaster, c: Coord): boolean => hexDistance(d.center, c) <= d.radius;

/** Does disaster `d` touch this milepost (for the ground it acts on)? */
function touches(d: Disaster, m: Milepost): boolean {
  if (!inArea(d, m.coord)) return false;
  switch (d.kind) {
    case 'blizzard':
      return SNOWY.has(m.terrain);
    case 'sandstorm':
      return SANDY.has(m.terrain);
    case 'strike':
    case 'outbreak':
      return !!m.city;
    case 'conflict':
    case 'flood':
    case 'derailment':
      return true;
  }
}

/** The mileposts a disaster acts on, for the board to shade. */
export function disasterArea(board: Board, d: Disaster): Milepost[] {
  return board.mileposts.filter((m) => touches(d, m));
}

/** A card's headline and what it does, without how long it lasts. */
export function describeDisaster(d: Disaster): { title: string; effect: string } {
  const near = `within ${d.radius} mileposts of ${d.city}`;
  switch (d.kind) {
    case 'blizzard':
      return {
        title: `Blizzard around ${d.city}`,
        effect: `No track may be built on tundra, mountains or alpine ground ${near}, and trains there move at half speed.`,
      };
    case 'sandstorm':
      return {
        title: `Sandstorm around ${d.city}`,
        effect: `No track may be built in the desert ${near}, and no train may go into it.`,
      };
    case 'flood':
      return {
        title: `Flood near ${d.city}`,
        effect: `Bridges ${near} are washed away, and no bridge may be built there.`,
      };
    case 'derailment':
      return {
        title: `Derailment near ${d.city}`,
        effect: `Every train ${near} loses a load and its next move.`,
      };
    case 'strike':
      return {
        title: `Strike around ${d.city}`,
        effect: `No goods may be loaded or delivered at cities ${near}.`,
      };
    case 'conflict':
      return {
        title: `Fighting around ${d.city}`,
        effect: `Bridges ${near} are blown up and trains there derail, losing a load and their next move. No train may go into the area and no track may be built in it.`,
      };
    case 'outbreak':
      return {
        title: `Outbreak around ${d.city}`,
        effect: `Cities ${near} are under quarantine: no train may go into them. A train already in one may load, deliver and leave.`,
      };
  }
}

const active = (state: GameState): readonly ActiveDisaster[] => state.disasters ?? [];

/* ---- what disasters stop ---- */

/** Why a segment may not be built now, or null. */
export function buildBlocked(state: GameState, a: Coord, b: Coord): string | null {
  const ma = milepostAt(state.board, a);
  const mb = milepostAt(state.board, b);
  if (!ma || !mb) return null;
  for (const { disaster: d } of active(state)) {
    const name = describeDisaster(d).title.toLowerCase();
    switch (d.kind) {
      case 'blizzard':
      case 'sandstorm':
      case 'conflict':
        if (touches(d, ma) || touches(d, mb)) return `no track may be built there during the ${name}`;
        break;
      case 'flood':
        if ((inArea(d, a) || inArea(d, b)) && bridgeCrossings(state.board).has(segmentKey(a, b))) {
          return `no bridge may be built there during the ${name}`;
        }
        break;
      default:
        break;
    }
  }
  return null;
}

/** Why a train may not go into this milepost now, or null. */
export function entryBlocked(state: GameState, c: Coord): string | null {
  const m = milepostAt(state.board, c);
  if (!m) return null;
  for (const { disaster: d } of active(state)) {
    if ((d.kind === 'sandstorm' || d.kind === 'conflict' || d.kind === 'outbreak') && touches(d, m)) {
      return `no train may go there during the ${describeDisaster(d).title.toLowerCase()}`;
    }
  }
  return null;
}

/** Movement a step into this milepost uses up: 2 in a blizzard, else 1. */
export function stepCost(state: GameState, c: Coord): number {
  const m = milepostAt(state.board, c);
  if (!m) return 1;
  return active(state).some(({ disaster: d }) => d.kind === 'blizzard' && touches(d, m)) ? 2 : 1;
}

/** Why goods may not be loaded or delivered at this milepost now, or null. */
export function cargoBlocked(state: GameState, c: Coord): string | null {
  const m = milepostAt(state.board, c);
  if (!m) return null;
  for (const { disaster: d } of active(state)) {
    if (d.kind === 'strike' && touches(d, m)) return `no goods move at ${m.city?.name ?? 'this city'} during the strike`;
  }
  return null;
}

/* ---- striking ---- */

/** Set a disaster off: destroy, derail, and put it in force. */
export function strike(state: GameState, card: DemandCard, drawnBy: PlayerId): GameState {
  const d = card.disaster;
  if (!d) return state;
  let track = state.track;
  let destroyed: TrackSegment[] = [];
  if (d.kind === 'flood' || d.kind === 'conflict') {
  const bridges = bridgeCrossings(state.board);
    const gone = (t: TrackSegment) => (inArea(d, t.a) || inArea(d, t.b)) && bridges.has(segmentKey(t.a, t.b));
    destroyed = track.filter(gone);
    track = track.filter((t) => !gone(t));
  }
  let players = state.players;
  const derailed: PlayerId[] = [];
  if (d.kind === 'derailment' || d.kind === 'conflict') {
    players = players.map((p) => {
      if (!p.train.at || !inArea(d, p.train.at)) return p;
      derailed.push(p.id);
      return { ...p, derailed: true, train: { ...p.train, load: p.train.load.slice(0, -1) } };
    });
  }
  const entry: ActiveDisaster = {
    cardId: card.id,
    disaster: d,
    drawnBy,
    ...(destroyed.length > 0 ? { destroyed } : {}),
    ...(derailed.length > 0 ? { derailed } : {}),
  };
  return { ...state, track, players, disasters: [...active(state), entry] };
}

/**
 * Draw the top card for `player`. Disaster cards strike as they come up and
 * go to the bottom of the deck; the first contract is returned (null when
 * the deck holds none).
 */
export function drawContract(state: GameState, player: PlayerId): { state: GameState; card: DemandCard | null } {
  let s = state;
  for (let tries = s.demandDeck.length; tries > 0; tries--) {
    const top = s.demandDeck[0]!;
    const rest = s.demandDeck.slice(1);
    if (!top.disaster) return { state: { ...s, demandDeck: rest }, card: top };
    s = strike({ ...s, demandDeck: [...rest, top] }, top, player);
  }
  return { state: s, card: null };
}

/**
 * A new turn for `player` has begun: disasters they drew end, and a derailed
 * train of theirs sits this turn out.
 */
export function onTurnStart(state: GameState): GameState {
  const p = state.players[state.turn.player];
  if (!p) return state;
  let s = state;
  if (s.disasters?.some((a) => a.drawnBy === p.id)) {
    s = { ...s, disasters: s.disasters.filter((a) => a.drawnBy !== p.id) };
  }
  if (p.derailed) {
    s = {
      ...s,
      players: s.players.map((x) => (x.id === p.id ? { ...x, derailed: false } : x)),
      turn: { ...s.turn, noMove: true },
    };
  }
  return s;
}

/* ---- the cards for a map ---- */

/** How often each kind turns up, before leaving out the ones a map has no place for. */
const WEIGHTS: Readonly<Record<DisasterKind, number>> = {
  blizzard: 15,
  sandstorm: 15,
  flood: 20,
  derailment: 20,
  strike: 15,
  conflict: 15,
  outbreak: 15,
};

/** Mountains nearer the equator than this see no blizzards (degrees of latitude). */
const SNOW_LATITUDE = 30;
/** The tropics, where an outbreak of fever may close the cities. */
const TROPICS = 23.5;

/**
 * May it snow at this milepost? Tundra is cold wherever it is; mountains only
 * away from the equator. A map that is no real place is taken to be temperate.
 */
function snowsAt(board: Board, m: Milepost): boolean {
  if (m.terrain === 'tundra') return true;
  return SNOWY.has(m.terrain) && Math.abs(latitudeAt(board, m.coord) ?? 90) >= SNOW_LATITUDE;
}

const isTropical = (board: Board, c: Coord): boolean => Math.abs(latitudeAt(board, c) ?? 90) <= TROPICS;

/** Is there enough snowy ground around a place for a blizzard? */
const blizzardFits = (board: Board, c: Coord): boolean =>
  board.mileposts.filter((m) => hexDistance(m.coord, c) <= 4 && snowsAt(board, m)).length >= MIN_GROUND;

/** Fewest of the ground a weather disaster needs around a city to be worth a card. */
const MIN_GROUND = 4;

/**
 * Disaster cards for a board: about one card in ten of a deck of
 * `contracts` cards, each centred on a city where it makes sense: blizzards
 * near snowy ground, sandstorms near desert, floods near bridges, outbreaks in
 * the tropics.
 */
export function disasterCards(board: Board, seed: number, contracts: number): DemandCard[] {
  const cities = board.mileposts.filter((m) => m.city).sort((a, b) => a.city!.name.localeCompare(b.city!.name));
  if (cities.length < 2) return [];
  const bridges = bridgeCrossings(board);
  const count = (c: Milepost, r: number, f: (m: Milepost) => boolean) =>
    board.mileposts.filter((m) => hexDistance(m.coord, c.coord) <= r && f(m)).length;
  const bridgesNear = (c: Milepost, r: number) => {
    let n = 0;
    for (const key of bridges) {
      const [a] = key.split('~');
      const [q, rr] = (a ?? '').split(',').map(Number);
      if (q !== undefined && rr !== undefined && hexDistance({ q, r: rr }, c.coord) <= r) n++;
    }
    return n;
  };
  const big = cities.filter((c) => c.city!.size !== 'small');
  const candidates: Record<DisasterKind, { city: Milepost; radius: number }[]> = {
    blizzard: cities.filter((c) => blizzardFits(board, c.coord)).map((city) => ({ city, radius: 4 })),
    sandstorm: cities.filter((c) => count(c, 4, (m) => SANDY.has(m.terrain)) >= MIN_GROUND).map((city) => ({ city, radius: 4 })),
    flood: cities.filter((c) => bridgesNear(c, 3) >= 3).map((city) => ({ city, radius: 3 })),
    derailment: (big.length > 0 ? big : cities).map((city) => ({ city, radius: 2 })),
    strike: (big.length > 0 ? big : cities).map((city) => ({ city, radius: 3 })),
    conflict: (big.length > 0 ? big : cities).map((city) => ({ city, radius: 3 })),
    outbreak: (big.length > 0 ? big : cities).filter((c) => isTropical(board, c.coord)).map((city) => ({ city, radius: 3 })),
  };
  const total = Math.max(4, Math.min(24, Math.round(contracts / 10)));
  let rng: RngState = seedRng(seed ^ 0x5eed);
  const pick = (n: number): number => {
    const r = nextInt(rng, n);
    rng = r.state;
    return r.value;
  };
  const out: DemandCard[] = [];
  const kinds = (Object.keys(WEIGHTS) as DisasterKind[]).filter((k) => candidates[k].length > 0);
  while (out.length < total && kinds.length > 0) {
    const sum = kinds.reduce((a, k) => a + WEIGHTS[k], 0);
    let x = pick(sum);
    let kind = kinds[0]!;
    for (const k of kinds) {
      if (x < WEIGHTS[k]) {
        kind = k;
        break;
      }
      x -= WEIGHTS[k];
    }
    const list = candidates[kind];
    const { city, radius } = list.splice(pick(list.length), 1)[0]!;
    if (list.length === 0) kinds.splice(kinds.indexOf(kind), 1);
    out.push({
      id: `disaster-${out.length + 1}`,
      offers: [],
      disaster: { kind, city: city.city!.name, center: city.coord, radius },
    });
  }
  return out;
}

/**
 * Tell a game begun before boards knew their place where it lies, and swap
 * the blizzards still in its deck that could never happen there: for an
 * outbreak in the tropics, else a derailment. One already raging runs out by
 * itself.
 */
export function settleDisasters(state: GameState, geo: BoardGeo): GameState {
  const board: Board = { ...state.board, geo };
  const demandDeck = state.demandDeck.map((card): DemandCard => {
    const d = card.disaster;
    if (d?.kind !== 'blizzard' || blizzardFits(board, d.center)) return card;
    return {
      ...card,
      disaster: isTropical(board, d.center) ? { ...d, kind: 'outbreak', radius: 3 } : { ...d, kind: 'derailment', radius: 2 },
    };
  });
  return { ...state, board, demandDeck };
}

/** The coord keys of a disaster's area, for tests and tools. */
export function areaKeys(board: Board, d: Disaster): Set<string> {
  return new Set(disasterArea(board, d).map((m) => coordKey(m.coord)));
}
