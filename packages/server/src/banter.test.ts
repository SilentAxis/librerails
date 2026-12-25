// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Action, GameState } from '@librerails/core';
import { loadBuiltinBoard } from '@librerails/mapfmt';
import { BOT_NAMES } from './botNames.js';
import { Banter, moodOf, REMARK_GAP_MS, TYPING_MS } from './banter.js';
import { Hub, type Conn } from './hub.js';
import { LIMITS, type ServerMessage } from './protocol.js';
import { Room } from './room.js';
import { MemorySnapshotStore } from './store.js';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

/** Ada with some computer players, in a started game. */
function table(bots: number, random: () => number = () => 0) {
  const room = Room.create('ABCDEF', 'demo-loop', new Date(0));
  room.addSeat('Ada');
  for (let i = 0; i < bots; i++) room.addBot('normal', () => 0);
  room.start(loadBuiltinBoard('demo-loop'), 3);
  const said: { seat: string; text: string }[] = [];
  const audience = { there: true };
  const banter = new Banter({ say: (_, seat, text) => said.push({ seat, text }), hasAudience: () => audience.there, random });
  return { room, banter, said, audience };
}

const upgrade = (player: string): Action => ({ type: 'UPGRADE_TRAIN', player: player as never, tier: 1 });

describe('moodOf', () => {
  it('tells greetings, praise, insults, impatience and questions apart', () => {
    expect(moodOf('Hello there')).toBe('hello');
    expect(moodOf('nice move')).toBe('thanks');
    expect(moodOf('not bad')).not.toBe('insulted');
    expect(moodOf('you are BAD at this')).toBe('insulted');
    expect(moodOf("you're no good")).toBe('insulted');
    expect(moodOf('hurry up')).toBe('hurry');
    expect(moodOf('where are you going?')).toBe('question');
    expect(moodOf('goodbye')).toBe('bye');
    // Whole words only: no "hi" in "this".
    expect(moodOf('this railway')).toBeNull();
  });
});

describe('Banter: answering people', () => {
  it('answers after a moment, by name', () => {
    const { room, banter, said } = table(2);
    banter.heard(room, 'p1', 'hello');
    expect(said).toEqual([]);
    vi.advanceTimersByTime(2 * TYPING_MS);
    expect(said).toHaveLength(1);
    expect(said[0]!.text).toContain('Ada');
    expect(said[0]!.text).not.toMatch(/[{}]/);
  });

  it('lets the computer player who was named answer', () => {
    const { room, banter, said } = table(3);
    banter.heard(room, 'p1', `${BOT_NAMES[2]!.toUpperCase()}, you are slow`);
    vi.runAllTimers();
    expect(said.map((s) => s.seat)).toEqual(['p4']);
  });

  it('knows them by first name or nickname', () => {
    for (const word of BOT_NAMES[1]!.split(' ')) {
      const { room, banter, said } = table(3);
      banter.heard(room, 'p1', `hey ${word.toLowerCase()}!`);
      vi.runAllTimers();
      expect(said.map((s) => s.seat), word).toEqual(['p3']);
    }
  });

  it('gives one answer to several messages in a row', () => {
    const { room, banter, said } = table(1);
    for (const t of ['hi', 'you', 'there']) banter.heard(room, 'p1', t);
    vi.runAllTimers();
    expect(said).toHaveLength(1);
  });

  it('puts names in as they are, and stays within the chat limit', () => {
    const { banter, said } = table(1);
    const room = Room.create('ABCDEG', 'demo-loop', new Date(0));
    room.addSeat('$&{money}'.padEnd(LIMITS.nameLength, 'x'));
    room.addBot();
    banter.heard(room, 'p1', 'hello');
    vi.runAllTimers();
    expect(said[0]!.text).toContain('$&{money}');
    expect(said[0]!.text.length).toBeLessThanOrEqual(LIMITS.chatLength);
  });
});

describe('Banter: needling each other', () => {
  const play = (t: ReturnType<typeof table>, action: Action, after?: Partial<GameState>) =>
    t.banter.played(t.room, t.room.game!, action, { ...t.room.game!, ...after });

  it('remarks on another computer player, who answers back once', () => {
    const t = table(2);
    play(t, upgrade('p2'));
    vi.runAllTimers();
    expect(t.said.map((s) => s.seat)).toEqual(['p2', 'p3']);
    expect(t.said[0]!.text).toContain(BOT_NAMES[1]);
    expect(t.said[1]!.text).toContain(BOT_NAMES[0]);
  });

  it('does not flood the chat', () => {
    const t = table(2, () => 0.55); // no answering back
    for (let i = 0; i < 20; i++) play(t, upgrade('p2'));
    expect(t.said).toHaveLength(1);
    vi.advanceTimersByTime(REMARK_GAP_MS);
    play(t, upgrade('p2'));
    expect(t.said).toHaveLength(2);
    expect(t.said[1]!.text).not.toBe(t.said[0]!.text);
  });

  it('says what a delivery paid', () => {
    const t = table(2);
    const players = t.room.game!.players.map((p) => (p.id === 'p2' ? { ...p, cash: p.cash + 23 } : p));
    play(t, { type: 'UNLOAD', player: 'p2' as never, commodity: 'x', cardId: 'y' }, { players });
    expect(t.said[0]!.text).toContain('$23');
  });

  it('leaves people alone, needs a rival, and keeps quiet in an empty room', () => {
    const t = table(2);
    play(t, upgrade('p1'));
    t.audience.there = false;
    play(t, upgrade('p2'));
    const alone = table(1);
    play(alone, upgrade('p2'));
    vi.runAllTimers();
    expect([...t.said, ...alone.said]).toEqual([]);
  });

  it('says good game at the end', () => {
    const won = table(1);
    play(won, upgrade('p2'), { winner: 'p2' as never });
    expect(won.said).toHaveLength(1);
    const lost = table(1);
    play(lost, upgrade('p1'), { winner: 'p1' as never });
    expect(lost.said[0]).toMatchObject({ seat: 'p2' });
    expect(lost.said[0]!.text).toContain('Ada');
  });

  it('never speaks for someone who quit', () => {
    const t = table(1);
    const room = Room.create('ABCDEH', 'demo-loop', new Date(0));
    room.addSeat('Ada');
    room.addSeat('Bob');
    room.start(loadBuiltinBoard('demo-loop'), 3);
    room.handToComputer(new Set(['p2']));
    t.banter.heard(room, 'p1', 'Bob?');
    vi.runAllTimers();
    expect(t.said).toEqual([]);
  });
});

describe('Hub: chat with computer players', () => {
  it('sends their answers to the room, and nothing after closing', () => {
    const hub = new Hub({ store: new MemorySnapshotStore(), loadBoard: loadBuiltinBoard, chatRandom: () => 0 });
    const inbox: ServerMessage[] = [];
    const a: Conn = { send: (m) => void inbox.push(m) };
    const send = (m: object): void => hub.handle(a, JSON.stringify(m));
    hub.connect(a);
    send({ type: 'CreateRoom', mapId: 'demo-loop' });
    const roomId = inbox.flatMap((m) => (m.type === 'RoomCreated' ? [m.roomId] : []))[0]!;
    send({ type: 'JoinRoom', roomId, name: 'Ada' });
    send({ type: 'AddBot', roomId });
    const from = (): string[] => inbox.flatMap((m) => (m.type === 'Chat' ? [m.from] : []));

    send({ type: 'Chat', roomId, seat: 'p1', text: 'hello' });
    vi.runAllTimers();
    expect(from()).toEqual(['p1', 'p2']);

    send({ type: 'Chat', roomId, seat: 'p1', text: 'hello?' });
    hub.close();
    vi.runAllTimers();
    expect(from()).toEqual(['p1', 'p2', 'p1']);
  });
});
