// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadBuiltinBoard } from '@librerails/mapfmt';
import { Hub, type Conn } from './hub.js';
import type { ClientMessage, ServerMessage } from './protocol.js';
import { MemorySnapshotStore } from './store.js';
import { deckSizeFor, MAX_SEATS, Room } from './room.js';
import { asPlayerId } from '@librerails/core';
import { BOT_NAMES } from './botNames.js';

class FakeConn implements Conn {
  readonly inbox: ServerMessage[] = [];
  send(msg: ServerMessage): void {
    this.inbox.push(msg);
  }
  last<T extends ServerMessage['type']>(type: T): Extract<ServerMessage, { type: T }> | undefined {
    for (let i = this.inbox.length - 1; i >= 0; i--) {
      const m = this.inbox[i]!;
      if (m.type === type) return m as Extract<ServerMessage, { type: T }>;
    }
    return undefined;
  }
  clear(): void {
    this.inbox.length = 0;
  }
}

function setup(store = new MemorySnapshotStore(), botDelayMs = 400) {
  const hub = new Hub({ store, loadBoard: loadBuiltinBoard, randomSeed: () => 42, botDelayMs, chatRandom: () => 0 });
  const conn = (): FakeConn => {
    const c = new FakeConn();
    hub.connect(c);
    return c;
  };
  const send = (c: FakeConn, msg: ClientMessage | Record<string, unknown>): void =>
    hub.handle(c, JSON.stringify(msg));
  // Most tests here were written against the house rules (build, move, transfer, end).
  const createRoom = (c: FakeConn, rulesetId = 'house'): string => {
    send(c, { type: 'CreateRoom', mapId: 'demo-loop', rulesetId });
    return c.last('RoomCreated')!.roomId;
  };
  const join = (c: FakeConn, roomId: string, name: string) => {
    send(c, { type: 'JoinRoom', roomId, name });
    const j = c.last('Joined');
    expect(j, `join as ${name}`).toBeDefined();
    return j!;
  };
  return { hub, store, conn, send, createRoom, join };
}

/** Create a room with the server's default rules. */
const send0 = (s: { send: (c: FakeConn, m: Record<string, unknown>) => void }, c: FakeConn): void =>
  s.send(c, { type: 'CreateRoom', mapId: 'demo-loop' });

const endPhase = (roomId: string, player: string): ClientMessage => ({
  type: 'Intent',
  roomId,
  action: { type: 'END_PHASE', player: player as never },
});

describe('Hub: lobby', () => {
  it('greets new connections with the protocol version', () => {
    const { conn } = setup();
    expect(conn().inbox[0]).toEqual({ type: 'Hello', protocol: 1 });
  });

  it('rejects unknown maps and malformed messages', () => {
    const { hub, conn, send } = setup();
    const c = conn();
    send(c, { type: 'CreateRoom', mapId: 'demo-loop', rulesetId: 'nope' });
    expect(c.last('Error')?.error).toMatch(/unknown rules/);
    send(c, { type: 'CreateRoom', mapId: 'nope' });
    expect(c.last('Error')?.error).toMatch(/unknown map/);
    send(c, { type: 'JoinRoom', roomId: 'ABCDEF' });
    expect(c.last('Error')?.error).toMatch(/name or token required/);
    hub.handle(c, '{not json');
    expect(c.last('Error')?.error).toBe('invalid JSON');
    send(c, { type: 'Bogus' });
    expect(c.last('Error')?.error).toMatch(/unknown message type/);
  });

  it('seats players, assigns distinct colours, and never leaks tokens in RoomState', () => {
    const { conn, createRoom, join } = setup();
    const a = conn();
    const b = conn();
    const roomId = createRoom(a);
    const ja = join(a, roomId, 'Ada');
    const jb = join(b, roomId, 'Bob');
    expect(ja.seat).toBe('p1');
    expect(jb.seat).toBe('p2');

    const view = a.last('RoomState')!.room;
    expect(view.host).toBe('p1');
    expect(view.seats.map((s) => s.name)).toEqual(['Ada', 'Bob']);
    expect(new Set(view.seats.map((s) => s.color)).size).toBe(2);
    expect(view.seats.every((s) => s.connected)).toBe(true);
    expect(JSON.stringify(a.inbox)).not.toContain(jb.token);
  });

  it('refuses duplicate names and a full room', () => {
    const { conn, send, createRoom, join } = setup();
    const c = conn();
    const roomId = createRoom(c);
    join(c, roomId, 'Ada');
    send(c, { type: 'JoinRoom', roomId, name: 'ada' });
    expect(c.last('Error')?.error).toMatch(/name is taken/);
    for (let i = 1; i < MAX_SEATS; i++) join(c, roomId, `P${i}`);
    send(c, { type: 'JoinRoom', roomId, name: 'Late' });
    expect(c.last('Error')?.error).toMatch(/full/);
  });

  it('only lets the host start, and lets lobby seats be left', () => {
    const { conn, send, createRoom, join } = setup();
    const a = conn();
    const b = conn();
    const roomId = createRoom(a);
    join(a, roomId, 'Ada');
    join(b, roomId, 'Bob');
    send(b, { type: 'StartGame', roomId });
    expect(b.last('Error')?.error).toMatch(/only the host/);

    send(b, { type: 'LeaveSeat', roomId, seat: 'p2' });
    expect(a.last('RoomState')!.room.seats.map((s) => s.id)).toEqual(['p1']);

    send(a, { type: 'StartGame', roomId });
    expect(a.last('RoomState')!.room.status).toBe('playing');
    expect(a.last('StateSync')!.state.players.map((p) => p.id)).toEqual(['p1']);
  });
});

describe('Hub: play', () => {
  function started() {
    const s = setup();
    const a = s.conn();
    const b = s.conn();
    const roomId = s.createRoom(a);
    const ja = s.join(a, roomId, 'Ada');
    const jb = s.join(b, roomId, 'Bob');
    s.send(a, { type: 'StartGame', roomId, seed: 9 });
    return { ...s, a, b, roomId, ja, jb };
  }

  it('applies intents through the engine and broadcasts state to every seat', () => {
    const { a, b, send, roomId } = started();
    b.clear();
    send(a, {
      type: 'Intent',
      roomId,
      action: { type: 'BUILD_TRACK', player: 'p1' as never, a: { q: 0, r: 0 }, b: { q: 1, r: 0 } },
    });
    expect(a.last('Error')).toBeUndefined();
    const st = b.last('StateSync')!.state;
    expect(st.track).toHaveLength(1);
    expect(st.track[0]!.owner).toBe('p1');
  });

  it('rejects intents for seats the connection does not hold', () => {
    const { b, send, roomId, hub } = started();
    send(b, endPhase(roomId, 'p1'));
    expect(b.last('Error')?.error).toBe('you do not hold that seat');
    expect(hub.getRoom(roomId)!.game!.turn.phase).toBe('build');
  });

  it('passes engine validation errors back to the sender', () => {
    const { b, send, roomId } = started();
    send(b, endPhase(roomId, 'p2'));
    expect(b.last('Error')?.error).toBe('it is not your turn');
  });

  it('survives malformed actions without crashing', () => {
    const { a, send, roomId } = started();
    send(a, { type: 'Intent', roomId, action: { type: 'BUILD_TRACK', player: 'p1' } } as Record<string, unknown>);
    expect(a.last('Error')).toBeDefined();
  });

  it('supports hot-seat: one connection holding several seats', () => {
    const s = setup();
    const c = s.conn();
    const roomId = s.createRoom(c);
    s.join(c, roomId, 'Ada');
    s.join(c, roomId, 'Bob');
    s.send(c, { type: 'StartGame', roomId });
    for (let i = 0; i < 4; i++) s.send(c, endPhase(roomId, 'p1'));
    expect(c.last('StateSync')!.state.turn.player).toBe(1);
    s.send(c, endPhase(roomId, 'p2'));
    expect(c.last('Error')).toBeUndefined();
    expect(c.last('StateSync')!.state.turn.phase).toBe('move');
  });

  it('marks seats disconnected and lets them be reclaimed with the token', () => {
    const { a, b, hub, conn, send, roomId, jb } = started();
    hub.disconnect(b);
    const after = a.last('RoomState')!.room;
    expect(after.seats.find((s) => s.id === 'p2')!.connected).toBe(false);

    const b2 = conn();
    send(b2, { type: 'JoinRoom', roomId, token: 'wrong' });
    expect(b2.last('Error')?.error).toBe('invalid seat token');

    send(b2, { type: 'JoinRoom', roomId, token: jb.token });
    expect(b2.last('Joined')!.seat).toBe('p2');
    expect(b2.last('StateSync')).toBeDefined();
    expect(a.last('RoomState')!.room.seats.every((s) => s.connected)).toBe(true);
  });

  it('a reclaim takes the seat from a stale connection', () => {
    const { b, conn, send, roomId, jb } = started();
    const b2 = conn();
    send(b2, { type: 'JoinRoom', roomId, token: jb.token });
    expect(b.last('Error')?.error).toMatch(/reclaimed/);
    send(b, { type: 'Chat', roomId, seat: 'p2', text: 'hi' });
    expect(b.last('Error')?.error).toMatch(/join the room first|do not hold/);
  });

  it('relays chat only from held seats', () => {
    const { a, b, send, roomId } = started();
    send(a, { type: 'Chat', roomId, seat: 'p2', text: 'spoof' });
    expect(a.last('Error')?.error).toBe('you do not hold that seat');
    send(a, { type: 'Chat', roomId, seat: 'p1', text: 'hello' });
    expect(b.last('Chat')).toEqual({ type: 'Chat', roomId, from: 'p1', text: 'hello' });
  });

  it('restores rooms from the store after a restart, tokens included', async () => {
    const s = started();
    s.send(s.a, endPhase(s.roomId, 'p1'));
    await Promise.resolve();

    const hub2 = new Hub({ store: s.store, loadBoard: loadBuiltinBoard });
    expect(await hub2.init()).toBe(1);
    const c = new FakeConn();
    hub2.connect(c);
    hub2.handle(c, JSON.stringify({ type: 'JoinRoom', roomId: s.roomId, token: s.ja.token }));
    const st = c.last('StateSync')!.state;
    expect(st.turn.phase).toBe('move');
    expect(hub2.getRoom(s.roomId)!.snapshot().log).toHaveLength(1);
  });

  it('refits the disasters of a game from before maps told where they lie', async () => {
    const s = started();
    const snap = s.hub.getRoom(s.roomId)!.snapshot();
    const blizzard = { id: 'disaster-1', offers: [], disaster: { kind: 'blizzard' as const, city: 'Eastburg', center: { q: 0, r: 0 }, radius: 4 } };
    const old = { ...snap.game!, demandDeck: [blizzard, ...snap.game!.demandDeck] };
    const geo = { lat0: -6, lon0: 21, spacingKm: 29, originQ: 0, originR: 0 };
    const restart = async (disasters: boolean, loadBoard: (id: string) => ReturnType<typeof loadBuiltinBoard>) => {
      const store = new MemorySnapshotStore();
      await store.save({ ...snap, disasters, game: old, undoBase: old });
      const hub = new Hub({ store, loadBoard });
      expect(await hub.init()).toBe(1);
      return hub.getRoom(s.roomId)!.snapshot();
    };
    const tropical = (id: string) => ({ ...loadBuiltinBoard(id), geo });
    const after = await restart(true, tropical);
    expect(after.game!.demandDeck[0]!.disaster!.kind).toBe('outbreak');
    expect(after.undoBase!.demandDeck[0]!.disaster!.kind).toBe('outbreak');
    expect(after.game!.players).toEqual(old.players);
    // Nothing to go by: the game is left as it was.
    expect((await restart(true, loadBuiltinBoard)).game).toEqual(old);
    expect((await restart(true, () => { throw new Error('gone'); })).game).toEqual(old);
  });
});

describe('Hub: computer players and quitting', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  /** Ada (host) and a computer player, or Ada and Bob. */
  function room(withBot: boolean) {
    const s = setup(new MemorySnapshotStore(), 10);
    const a = s.conn();
    const roomId = s.createRoom(a);
    const ja = s.join(a, roomId, 'Ada');
    const b = s.conn();
    let jb: ReturnType<typeof s.join> | undefined;
    if (withBot) s.send(a, { type: 'AddBot', roomId });
    else jb = s.join(b, roomId, 'Bob');
    return { ...s, a, b, roomId, ja, jb };
  }

  it('lets only the host add and remove computer players, in the lobby', () => {
    const { a, b, send, join, roomId } = room(true);
    const view = a.last('RoomState')!.room;
    expect(view.seats.map((x) => [x.name, x.bot, x.connected])).toEqual([
      ['Ada', false, true],
      [BOT_NAMES[0], true, true],
    ]);
    join(b, roomId, 'Bob');
    send(b, { type: 'AddBot', roomId });
    expect(b.last('Error')?.error).toMatch(/only the host/);
    send(b, { type: 'RemoveBot', roomId, seat: 'p2' });
    expect(b.last('Error')?.error).toMatch(/only the host/);
    send(a, { type: 'RemoveBot', roomId, seat: 'p3' });
    expect(a.last('Error')?.error).toMatch(/not a computer/);
    send(a, { type: 'RemoveBot', roomId, seat: 'p2' });
    expect(a.last('RoomState')!.room.seats.map((x) => x.name)).toEqual(['Ada', 'Bob']);
  });

  it('adds computer players at a chosen level', () => {
    const { a, send, roomId } = room(true);
    send(a, { type: 'AddBot', roomId, level: 'hard' });
    const seats = a.last('RoomState')!.room.seats;
    expect(seats.map((x) => x.botLevel)).toEqual([undefined, 'normal', 'hard']);
    send(a, { type: 'AddBot', roomId, level: 'genius' } as never);
    expect(a.last('Error')?.error).toMatch(/level/);
  });

  it('plays the computer seat’s turn and hands back to the person', () => {
    const { a, send, roomId, hub } = room(true);
    send(a, { type: 'StartGame', roomId, seed: 3 });
    for (let i = 0; i < 4; i++) send(a, endPhase(roomId, 'p1'));
    expect(hub.getRoom(roomId)!.game!.turn.player).toBe(1);

    vi.runAllTimers();
    const st = a.last('StateSync')!.state;
    expect(st.turn).toMatchObject({ player: 0, phase: 'build' });
    expect(st.track.some((t) => t.owner === 'p2')).toBe(true);
    expect(a.last('Error')).toBeUndefined();
  });

  it('carries on with a computer turn after a restart', async () => {
    const s = room(true);
    s.send(s.a, { type: 'StartGame', roomId: s.roomId, seed: 3 });
    for (let i = 0; i < 4; i++) s.send(s.a, endPhase(s.roomId, 'p1'));
    s.hub.close();
    await Promise.resolve();

    const hub2 = new Hub({ store: s.store, loadBoard: loadBuiltinBoard, botDelayMs: 10 });
    await hub2.init();
    vi.runAllTimers();
    expect(hub2.getRoom(s.roomId)!.game!.turn.player).toBe(0);
  });

  it('quitting hands the seat to the computer and voids its token', () => {
    const { a, b, conn, send, roomId, jb, hub } = room(false);
    send(a, { type: 'StartGame', roomId, seed: 3 });
    send(b, { type: 'QuitGame', roomId });
    const view = a.last('RoomState')!.room;
    expect(view.seats.find((x) => x.id === 'p2')).toMatchObject({ name: 'Bob', bot: true });
    expect(view.status).toBe('playing');

    const b2 = conn();
    send(b2, { type: 'JoinRoom', roomId, token: jb!.token });
    expect(b2.last('Error')?.error).toBe('invalid seat token');

    for (let i = 0; i < 4; i++) send(a, endPhase(roomId, 'p1'));
    vi.runAllTimers();
    expect(hub.getRoom(roomId)!.game!.turn.player).toBe(0);
  });

  it('ends the game when the last person quits, and refuses quitting from the lobby', () => {
    const { a, send, roomId, hub } = room(true);
    send(a, { type: 'QuitGame', roomId });
    expect(a.last('Error')?.error).toMatch(/not started/);
    send(a, { type: 'StartGame', roomId });
    send(a, { type: 'QuitGame', roomId });
    expect(hub.getRoom(roomId)!.status).toBe('finished');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('leaves a room with only computer players without a host, so it cannot start', () => {
    const { a, send, roomId } = room(true);
    send(a, { type: 'LeaveSeat', roomId, seat: 'p1' });
    expect(a.last('RoomState')!.room.host).toBeNull();
  });
});

describe('choosing what it takes to win', () => {
  it('plays to the goal the host chose, and tells everyone', () => {
    const { conn, send, join, hub } = setup();
    const a = conn();
    send(a, { type: 'CreateRoom', mapId: 'demo-loop', win: { wealth: 400, cities: 'all' } });
    const roomId = a.last('RoomCreated')!.roomId;
    join(a, roomId, 'Ada');
    expect(a.last('RoomState')!.room).toMatchObject({ wealthGoal: 400, cityGoal: 'all' });
    send(a, { type: 'StartGame', roomId });
    expect(hub.getRoom(roomId)!.game!.ruleset.wealthGoal).toBe(400);
  });

  it('goes by the rules when nothing is chosen', () => {
    const { conn, createRoom, join } = setup();
    const a = conn();
    join(a, createRoom(a), 'Ada');
    expect(a.last('RoomState')!.room).toMatchObject({ wealthGoal: 250, cityGoal: 'auto' });
  });

  it('refuses goals out of range', () => {
    const { conn, send } = setup();
    const a = conn();
    for (const win of [{ wealth: 149 }, { wealth: 501 }, { wealth: 200.5 }, { wealth: '200' }, { cities: 'none' }, 5, null]) {
      send(a, { type: 'CreateRoom', mapId: 'demo-loop', win });
      expect(a.last('Error')?.error, JSON.stringify(win)).toMatch(/invalid CreateRoom: win/);
      expect(a.last('RoomCreated')).toBeUndefined();
      a.clear();
    }
  });
});

describe('starting a game on a big map', () => {
  it('deals out more money and a higher build limit', () => {
    const city = (name: string, good: string) => ({ name, size: 'major' as const, produces: [good], great: true });
    const mileposts = Array.from({ length: 65 }, (_, q) => ({
      coord: { q, r: 0 },
      terrain: 'plain' as const,
      ...(q === 0 ? { city: city('A', 'steel') } : q === 64 ? { city: city('B', 'grain') } : {}),
    }));
    const room = Room.create('ABCDEF', 'long', new Date(0));
    room.addSeat('Ada');
    const game = room.start({ id: 'long', name: 'Long', mileposts }, 1);
    if (!game.ok) throw new Error(game.error);
    expect(game.value.players[0]!.cash).toBe(100);
    expect(game.value.ruleset.buildBudgetPerTurn).toBe(40);
  });
});

describe('deckSizeFor', () => {
  it('deals two demand cards per city, never fewer than 24', () => {
    const city = { name: 'X', size: 'small' as const, produces: [], great: false };
    const board = (cities: number) => ({
      id: 'b',
      name: 'B',
      mileposts: Array.from({ length: cities + 5 }, (_, i) => ({
        coord: { q: i, r: 0 },
        terrain: 'plain' as const,
        ...(i < cities ? { city: { ...city, name: `C${i}` } } : {}),
      })),
    });
    expect(deckSizeFor(board(3))).toBe(24);
    expect(deckSizeFor(board(51))).toBe(102);
  });
});

describe('Hub: undo', () => {
  function started() {
    const s = setup();
    const a = s.conn();
    const b = s.conn();
    const roomId = s.createRoom(a);
    s.join(a, roomId, 'Ada');
    s.join(b, roomId, 'Bob');
    s.send(a, { type: 'StartGame', roomId, seed: 9 });
    return { ...s, a, b, roomId };
  }
  const build = (roomId: string): ClientMessage => ({
    type: 'Intent',
    roomId,
    action: { type: 'BUILD_TRACK', player: 'p1' as never, a: { q: 0, r: 0 }, b: { q: 1, r: 0 } },
  });

  it('takes back actions one at a time, phase changes included, within the turn', () => {
    const { a, b, send, roomId } = started();
    expect(a.last('StateSync')!.canUndo).toBe(false);
    const cash = a.last('StateSync')!.state.players[0]!.cash;
    send(a, build(roomId));
    send(a, endPhase(roomId, 'p1'));
    expect(b.last('StateSync')).toMatchObject({ canUndo: true, state: { turn: { phase: 'move' } } });

    send(a, { type: 'Undo', roomId, seat: 'p1' });
    let st = b.last('StateSync')!;
    expect(st.state.turn.phase).toBe('build');
    expect(st.state.track).toHaveLength(1);

    send(a, { type: 'Undo', roomId, seat: 'p1' });
    st = b.last('StateSync')!;
    expect(st.state.track).toHaveLength(0);
    expect(st.state.players[0]!.cash).toBe(cash);
    expect(st.canUndo).toBe(false);

    send(a, { type: 'Undo', roomId, seat: 'p1' });
    expect(a.last('Error')?.error).toMatch(/nothing to undo/);
  });

  it('only lets the player on turn undo, and not into the previous turn', () => {
    const { a, b, send, roomId } = started();
    send(a, build(roomId));
    send(b, { type: 'Undo', roomId, seat: 'p2' });
    expect(b.last('Error')?.error).toBe('it is not your turn');
    send(b, { type: 'Undo', roomId, seat: 'p1' });
    expect(b.last('Error')?.error).toBe('you do not hold that seat');

    for (let i = 0; i < 4; i++) send(a, endPhase(roomId, 'p1'));
    send(b, { type: 'Undo', roomId, seat: 'p2' });
    expect(b.last('Error')?.error).toMatch(/nothing to undo/);
    expect(b.last('StateSync')!.state.turn.player).toBe(1);
  });

  it('starts a fresh undo history each turn, even with one player', () => {
    const s = setup();
    const a = s.conn();
    const roomId = s.createRoom(a);
    s.join(a, roomId, 'Ada');
    s.send(a, { type: 'StartGame', roomId });
    for (let i = 0; i < 4; i++) s.send(a, endPhase(roomId, 'p1'));
    expect(a.last('StateSync')).toMatchObject({ canUndo: false, state: { turn: { player: 0, phase: 'build' } } });
    s.send(a, { type: 'Undo', roomId, seat: 'p1' });
    expect(a.last('Error')?.error).toMatch(/nothing to undo/);
  });

  it('plays the classic rules by default, with build-only opening turns', () => {
    const s = setup();
    const a = s.conn();
    send0(s, a);
    const roomId = a.last('RoomCreated')!.roomId;
    s.join(a, roomId, 'Ada');
    expect(a.last('RoomState')).toMatchObject({ room: { rulesetId: 'classic' } });
    s.send(a, { type: 'StartGame', roomId });
    expect(a.last('StateSync')).toMatchObject({ state: { ruleset: { id: 'classic' }, turn: { round: 1, phase: 'build' } } });
    // Round 1 to round 2 hands the turn back to the same (only) player: undo must not reach back.
    s.send(a, endPhase(roomId, 'p1'));
    expect(a.last('StateSync')).toMatchObject({ canUndo: false, state: { turn: { round: 2, phase: 'build' } } });
    s.send(a, endPhase(roomId, 'p1'));
    expect(a.last('StateSync')).toMatchObject({ state: { turn: { round: 3, phase: 'move' } } });
  });

  it('does not take back a delivery: it has drawn a card', () => {
    const board = loadBuiltinBoard('demo-loop');
    const room = Room.create('ABCDEF', 'demo-loop', new Date(0), 'house');
    room.addSeat('Ada');
    const game = room.start(board, 1);
    if (!game.ok) throw new Error(game.error);
    const east = board.mileposts.find((m) => m.city?.name === 'Eastburg')!.coord;
    const ready = {
      ...game.value,
      turn: { ...game.value.turn, phase: 'transfer' as const },
      players: game.value.players.map((p) => ({
        ...p,
        train: { ...p.train, at: east, load: ['steel'] },
        hand: [{ id: 'x', offers: [{ commodity: 'steel', city: 'Eastburg', payout: 20 }] }],
      })),
    };
    const restored = Room.restore({ ...room.snapshot(), game: ready, undoBase: ready, undoLog: [] });
    const p1 = asPlayerId('p1');
    expect(restored.apply({ type: 'LOAD', player: p1, commodity: 'steel' }).ok).toBe(false); // Eastburg makes grain
    expect(restored.apply({ type: 'UNLOAD', player: p1, commodity: 'steel', cardId: 'x' }).ok).toBe(true);
    expect(restored.canUndo).toBe(false);
    expect(restored.apply({ type: 'END_PHASE', player: p1 }).ok).toBe(true);
    expect(restored.undo('p1').ok).toBe(true);
    expect(restored.game!.players[0]!.cash).toBe(ready.players[0]!.cash + 20);
    expect(restored.undo('p1').ok).toBe(false);
  });
});

describe("a map's own card set", () => {
  it('deals from the cards the map brings', () => {
    const base = loadBuiltinBoard('demo-loop');
    const cards = Array.from({ length: 8 }, (_, i) => ({
      id: `w${i}`,
      offers: [{ commodity: 'grain', city: 'Northport', payout: 10 + i }],
    }));
    const board = { ...base, demand: { cards } };
    const room = Room.create('ABCDEF', 'demo-loop', new Date(0), 'house');
    room.addSeat('Ada');
    room.addSeat('Bo');
    const game = room.start(board, 3);
    if (!game.ok) throw new Error(game.error);
    const dealt = [...game.value.players.flatMap((p) => p.hand), ...game.value.demandDeck].filter((c) => !c.disaster);
    expect(dealt.map((c) => c.id).sort()).toEqual(cards.map((c) => c.id).sort());
  });

  it('adds disaster cards to the deck unless the room turns them off', () => {
    const board = loadBuiltinBoard('demo-loop');
    const play = (disasters: boolean) => {
      const room = Room.create('ABCDEF', 'demo-loop', new Date(0), 'classic', disasters);
      room.addSeat('Ada');
      const game = room.start(board, 3);
      if (!game.ok) throw new Error(game.error);
      expect(room.view(new Set()).disasters).toBe(disasters);
      return game.value.demandDeck.filter((c) => c.disaster).length;
    };
    expect(play(true)).toBeGreaterThan(0);
    expect(play(false)).toBe(0);
  });
});

describe('Hub: shared screens (watchers)', () => {
  it('a watcher sees the room and the game without taking a seat', () => {
    const s = setup();
    const tv = s.conn();
    const host = s.conn();
    const roomId = s.createRoom(tv);
    s.send(tv, { type: 'WatchRoom', roomId });
    expect(tv.last('Watching')).toEqual({ type: 'Watching', roomId });
    expect(tv.last('RoomState')?.room.watchers).toBe(1);
    expect(tv.last('RoomState')?.room.seats).toHaveLength(0);

    const { seat } = s.join(host, roomId, 'Ada');
    // The first person to sit down hosts; the screen holds nothing.
    expect(tv.last('RoomState')?.room.host).toBe(seat);
    expect(host.last('RoomState')?.room.watchers).toBe(1);

    s.send(host, { type: 'StartGame', roomId });
    expect(tv.last('StateSync')?.state.players).toHaveLength(1);
    s.send(host, endPhase(roomId, seat));
    expect(tv.last('StateSync')?.state.turn.phase).toBe(host.last('StateSync')?.state.turn.phase);
  });

  it('a watcher can do nothing in the room', () => {
    const s = setup();
    const tv = s.conn();
    const host = s.conn();
    const roomId = s.createRoom(host);
    const { seat } = s.join(host, roomId, 'Ada');
    s.send(tv, { type: 'WatchRoom', roomId });
    s.send(tv, { type: 'StartGame', roomId });
    expect(tv.last('Error')?.error).toBe('join the room first');
    s.send(host, { type: 'StartGame', roomId });
    tv.clear();
    s.send(tv, endPhase(roomId, seat));
    expect(tv.last('Error')?.error).toBe('join the room first');
    s.send(tv, { type: 'Chat', roomId, seat, text: 'hi' });
    expect(tv.last('Error')).toBeDefined();
  });

  it('watching a missing room fails, and late watchers get the game straight away', () => {
    const s = setup();
    const tv = s.conn();
    s.send(tv, { type: 'WatchRoom', roomId: 'ZZZZZZ' });
    expect(tv.last('Error')?.error).toBe('no such room');

    const host = s.conn();
    const roomId = s.createRoom(host);
    s.join(host, roomId, 'Ada');
    s.send(host, { type: 'StartGame', roomId });
    s.send(tv, { type: 'WatchRoom', roomId });
    expect(tv.last('StateSync')?.roomId).toBe(roomId);
  });

  it('counts watchers as they come and go', () => {
    const s = setup();
    const host = s.conn();
    const roomId = s.createRoom(host);
    s.join(host, roomId, 'Ada');
    const tv1 = s.conn();
    const tv2 = s.conn();
    s.send(tv1, { type: 'WatchRoom', roomId });
    s.send(tv2, { type: 'WatchRoom', roomId });
    s.send(tv2, { type: 'WatchRoom', roomId }); // again: still one
    expect(host.last('RoomState')?.room.watchers).toBe(2);
    expect(s.hub.watcherCount(roomId)).toBe(2);
    s.hub.disconnect(tv1);
    expect(host.last('RoomState')?.room.watchers).toBe(1);
    s.send(tv2, { type: 'Unwatch' });
    expect(host.last('RoomState')?.room.watchers).toBe(0);
    host.clear();
    s.send(host, { type: 'Chat', roomId, seat: 'p1', text: 'anyone?' });
    expect(tv2.last('Chat')).toBeUndefined();
  });

  it('forwards the planning player’s pointer to watchers only', () => {
    const s = setup();
    const host = s.conn();
    const other = s.conn();
    const tv = s.conn();
    const roomId = s.createRoom(host);
    const { seat } = s.join(host, roomId, 'Ada');
    s.join(other, roomId, 'Bo');
    s.send(tv, { type: 'WatchRoom', roomId });
    const plan = [
      { q: 1, r: 2 },
      { q: 2, r: 2 },
    ];
    s.send(host, { type: 'Pointer', roomId, seat, plan, spot: { commodity: 'Coal', city: 'Alpha' } });
    expect(tv.last('Pointer')).toEqual({ type: 'Pointer', roomId, seat, plan, spot: { commodity: 'Coal', city: 'Alpha' } });
    expect(other.last('Pointer')).toBeUndefined();
    expect(host.last('Pointer')).toBeUndefined();

    // Only for a seat you hold, and only well-formed plans.
    s.send(other, { type: 'Pointer', roomId, seat, plan: [] });
    expect(other.last('Error')?.error).toBe('you do not hold that seat');
    s.send(host, { type: 'Pointer', roomId, seat, plan: [{ q: 'x', r: 1 }] });
    expect(host.last('Error')?.error).toMatch(/invalid Pointer: plan/);
    s.send(host, { type: 'Pointer', roomId, seat, plan: Array.from({ length: 300 }, () => ({ q: 0, r: 0 })) });
    expect(host.last('Error')?.error).toMatch(/invalid Pointer: plan/);
    s.send(tv, { type: 'Pointer', roomId, seat, plan: [] });
    expect(tv.last('Error')?.error).toBe('join the room first');
  });
});
