// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import { describe, expect, it } from 'vitest';
import { loadBuiltinBoard } from '@librerails/mapfmt';
import { Hub, type Conn } from './hub.js';
import type { ClientMessage, ServerMessage } from './protocol.js';
import { MemorySnapshotStore } from './store.js';
import { MAX_SEATS } from './room.js';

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

function setup(store = new MemorySnapshotStore()) {
  const hub = new Hub({ store, loadBoard: loadBuiltinBoard, randomSeed: () => 42 });
  const conn = (): FakeConn => {
    const c = new FakeConn();
    hub.connect(c);
    return c;
  };
  const send = (c: FakeConn, msg: ClientMessage | Record<string, unknown>): void =>
    hub.handle(c, JSON.stringify(msg));
  const createRoom = (c: FakeConn): string => {
    send(c, { type: 'CreateRoom', mapId: 'demo-loop' });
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
      action: { type: 'BUILD_TRACK', player: 'p1', a: { q: 0, r: 0 }, b: { q: 1, r: 0 } },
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
    send(a, { type: 'Intent', roomId, action: { type: 'BUILD_TRACK', player: 'p1' } });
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
});
