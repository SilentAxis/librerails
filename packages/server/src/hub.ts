// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

/**
 * The hub routes client messages to rooms, tracks which connection holds which
 * seats, and persists rooms after every change. It knows nothing about
 * WebSockets: anything with a `send` method is a connection.
 */

import { BOT_TURN_ACTION_LIMIT, chooseBotAction, RULESETS } from '@librerails/core';
import type { Action, Board, BotLevel, Coord, GameState, WinGoal } from '@librerails/core';
import { Banter } from './banter.js';
import { parseClientMessage, PROTOCOL_VERSION } from './protocol.js';
import type { ClientMessage, PointerSpot, ServerMessage } from './protocol.js';
import { newRoomId, Room } from './room.js';
import type { SnapshotStore } from './store.js';

export interface Conn {
  send(msg: ServerMessage): void;
}

export interface HubOptions {
  readonly store: SnapshotStore;
  /** Resolve a map id to a board; throw for unknown maps. */
  readonly loadBoard: (mapId: string) => Board;
  readonly randomSeed?: () => number;
  readonly now?: () => Date;
  readonly maxRooms?: number;
  readonly log?: (msg: string, err?: unknown) => void;
  /** Pause between computer moves, so people can follow them. Default 100 ms. */
  readonly botDelayMs?: number;
  /** Dice for computer players' names and what they say in the chat, 0 ≤ x < 1. Default Math.random. */
  readonly chatRandom?: () => number;
}

interface ConnState {
  roomId: string | null;
  readonly seats: Set<string>;
  /** The room this connection watches as a shared screen, if any. */
  watching: string | null;
}

export class Hub {
  private readonly rooms = new Map<string, Room>();
  /** roomId → seatId → the connection currently holding that seat. */
  private readonly holders = new Map<string, Map<string, Conn>>();
  private readonly conns = new Map<Conn, ConnState>();
  /** roomId → connections watching it without a seat (shared screens). */
  private readonly watchers = new Map<string, Set<Conn>>();
  /** Rooms with a computer move scheduled. */
  private readonly botTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** roomId → actions the bot on turn has taken this turn (safety net). */
  private readonly botTurnActions = new Map<string, { turn: string; count: number }>();
  private readonly botDelayMs: number;
  private readonly banter: Banter;

  private readonly randomSeed: () => number;
  private readonly now: () => Date;
  private readonly maxRooms: number;
  private readonly log: (msg: string, err?: unknown) => void;

  constructor(private readonly opts: HubOptions) {
    this.randomSeed = opts.randomSeed ?? (() => Math.floor(Math.random() * 0x7fffffff));
    this.now = opts.now ?? (() => new Date());
    this.maxRooms = opts.maxRooms ?? 1000;
    this.log = opts.log ?? (() => {});
    this.botDelayMs = opts.botDelayMs ?? 100;
    this.banter = new Banter({
      say: (room, seat, text) => this.broadcast(room.id, { type: 'Chat', roomId: room.id, from: seat, text }),
      hasAudience: (room) => this.roomConns(room.id).size > 0,
      ...(opts.chatRandom ? { random: opts.chatRandom } : {}),
    });
  }

  /** Stop scheduled computer moves and chat (shutdown, tests). */
  close(): void {
    this.banter.close();
    for (const t of this.botTimers.values()) clearTimeout(t);
    this.botTimers.clear();
  }

  /** Restore persisted rooms. Call once before accepting connections. */
  async init(): Promise<number> {
    for (const snap of await this.opts.store.loadAll()) {
      try {
        const room = Room.restore(snap);
        room.settle(this.opts.loadBoard);
        this.rooms.set(room.id, room);
        this.holders.set(room.id, new Map());
      } catch (err) {
        this.log(`skipping snapshot ${String(snap?.id)}`, err);
      }
    }
    // A restart mid-way through a computer turn: carry on with it.
    for (const room of this.rooms.values()) this.scheduleBot(room);
    return this.rooms.size;
  }

  get roomCount(): number {
    return this.rooms.size;
  }

  getRoom(id: string): Room | undefined {
    return this.rooms.get(id);
  }

  connect(conn: Conn): void {
    this.conns.set(conn, { roomId: null, seats: new Set(), watching: null });
    conn.send({ type: 'Hello', protocol: PROTOCOL_VERSION });
  }

  disconnect(conn: Conn): void {
    const st = this.conns.get(conn);
    this.conns.delete(conn);
    if (!st) return;
    this.release(conn, st);
    this.unwatch(conn, st);
  }

  /** How many shared screens watch a room. */
  watcherCount(roomId: string): number {
    return this.watchers.get(roomId)?.size ?? 0;
  }

  handle(conn: Conn, raw: string): void {
    const st = this.conns.get(conn);
    if (!st) return;
    const parsed = parseClientMessage(raw);
    if (!parsed.ok) {
      conn.send({ type: 'Error', error: parsed.error });
      return;
    }
    const error = this.dispatch(conn, st, parsed.msg);
    if (error) conn.send({ type: 'Error', error });
  }

  /* ---------------------------------------------------------------- */

  private dispatch(conn: Conn, st: ConnState, msg: ClientMessage): string | void {
    switch (msg.type) {
      case 'CreateRoom':
        return this.createRoom(conn, msg.mapId, msg.rulesetId, msg.disasters ?? true, msg.win);
      case 'JoinRoom':
        return this.joinRoom(conn, st, msg);
      case 'LeaveSeat':
        return this.leaveSeat(conn, st, msg.roomId, msg.seat);
      case 'AddBot':
        return this.addBot(st, msg.roomId, msg.level);
      case 'RemoveBot':
        return this.removeBot(st, msg.roomId, msg.seat);
      case 'QuitGame':
        return this.quitGame(conn, st, msg.roomId);
      case 'StartGame':
        return this.startGame(st, msg.roomId, msg.seed);
      case 'Intent':
        return this.intent(st, msg.roomId, msg.action);
      case 'Undo':
        return this.undo(st, msg.roomId, msg.seat);
      case 'WatchRoom':
        return this.watch(conn, st, msg.roomId);
      case 'Unwatch':
        this.unwatch(conn, st);
        return;
      case 'Pointer':
        return this.pointer(st, msg.roomId, msg.seat, msg.plan, msg.spot);
      case 'Chat': {
        const room = this.member(st, msg.roomId);
        if (typeof room === 'string') return room;
        if (!st.seats.has(msg.seat)) return 'you do not hold that seat';
        this.broadcast(room.id, { type: 'Chat', roomId: room.id, from: msg.seat, text: msg.text });
        this.banter.heard(room, msg.seat, msg.text);
        return;
      }
    }
  }

  private createRoom(conn: Conn, mapId: string, rulesetId?: string, disasters = true, win?: WinGoal): string | void {
    if (this.rooms.size >= this.maxRooms) return 'the server is full';
    try {
      this.opts.loadBoard(mapId);
    } catch {
      return `unknown map: ${mapId}`;
    }
    let id = newRoomId();
    while (this.rooms.has(id)) id = newRoomId();
    if (rulesetId !== undefined && !RULESETS.some((r) => r.id === rulesetId)) return `unknown rules: ${rulesetId}`;
    const room = Room.create(id, mapId, this.now(), rulesetId, disasters, win);
    this.rooms.set(id, room);
    this.holders.set(id, new Map());
    this.persist(room);
    conn.send({ type: 'RoomCreated', roomId: id });
  }

  private joinRoom(
    conn: Conn,
    st: ConnState,
    msg: Extract<ClientMessage, { type: 'JoinRoom' }>,
  ): string | void {
    const room = this.rooms.get(msg.roomId);
    if (!room) return 'no such room';

    // A connection plays in one room at a time.
    if (st.roomId && st.roomId !== room.id) this.release(conn, st);

    let seatId: string;
    let token: string;
    if (msg.token) {
      const seat = room.seatForToken(msg.token);
      if (!seat) return 'invalid seat token';
      seatId = seat.id;
      token = msg.token;
      // Reclaiming a seat takes it over from any stale connection.
      const prev = this.holders.get(room.id)!.get(seatId);
      if (prev && prev !== conn) {
        this.conns.get(prev)?.seats.delete(seatId);
        prev.send({ type: 'Error', error: `seat ${seatId} was reclaimed by another connection` });
      }
    } else {
      const added = room.addSeat(msg.name!, msg.color);
      if (!added.ok) return added.error;
      seatId = added.value.seat.id;
      token = added.value.token;
      this.persist(room);
    }

    st.roomId = room.id;
    st.seats.add(seatId);
    this.holders.get(room.id)!.set(seatId, conn);

    conn.send({ type: 'Joined', roomId: room.id, seat: seatId, token });
    this.broadcastRoom(room);
    if (room.game) conn.send(this.stateSync(room, room.game));
  }

  private leaveSeat(conn: Conn, st: ConnState, roomId: string, seatId: string): string | void {
    const room = this.member(st, roomId);
    if (typeof room === 'string') return room;
    if (!st.seats.has(seatId)) return 'you do not hold that seat';
    const removed = room.removeSeat(seatId);
    if (!removed.ok) return removed.error;
    st.seats.delete(seatId);
    this.holders.get(room.id)!.delete(seatId);
    if (st.seats.size === 0) st.roomId = null;
    this.persist(room);
    this.broadcastRoom(room, conn);
  }

  /* ---------------------------------------------------------------- */
  /* Shared screens                                                   */
  /* ---------------------------------------------------------------- */

  private watch(conn: Conn, st: ConnState, roomId: string): string | void {
    const room = this.rooms.get(roomId);
    if (!room) return 'no such room';
    if (st.watching !== roomId) {
      this.unwatch(conn, st);
      st.watching = roomId;
      let set = this.watchers.get(roomId);
      if (!set) this.watchers.set(roomId, (set = new Set()));
      set.add(conn);
    }
    conn.send({ type: 'Watching', roomId });
    this.broadcastRoom(room);
    if (room.game) conn.send(this.stateSync(room, room.game));
  }

  private unwatch(conn: Conn, st: ConnState): void {
    const roomId = st.watching;
    if (!roomId) return;
    st.watching = null;
    const set = this.watchers.get(roomId);
    set?.delete(conn);
    if (set && set.size === 0) this.watchers.delete(roomId);
    const room = this.rooms.get(roomId);
    if (room) this.broadcastRoom(room);
  }

  /** Forward what a player is planning to the room's shared screens. */
  private pointer(st: ConnState, roomId: string, seat: string, plan: readonly Coord[], spot?: PointerSpot): string | void {
    const room = this.member(st, roomId);
    if (typeof room === 'string') return room;
    if (!st.seats.has(seat)) return 'you do not hold that seat';
    const msg: ServerMessage = { type: 'Pointer', roomId, seat, plan, ...(spot ? { spot } : {}) };
    for (const c of this.watchers.get(roomId) ?? []) c.send(msg);
  }

  private hostRoom(st: ConnState, roomId: string): Room | string {
    const room = this.member(st, roomId);
    if (typeof room === 'string') return room;
    if (!room.host || !st.seats.has(room.host)) return 'only the host can do that';
    return room;
  }

  private addBot(st: ConnState, roomId: string, level?: BotLevel): string | void {
    const room = this.hostRoom(st, roomId);
    if (typeof room === 'string') return room;
    const added = room.addBot(level, this.opts.chatRandom);
    if (!added.ok) return added.error;
    this.persist(room);
    this.broadcastRoom(room);
  }

  private removeBot(st: ConnState, roomId: string, seatId: string): string | void {
    const room = this.hostRoom(st, roomId);
    if (typeof room === 'string') return room;
    if (!room.isBot(seatId)) return 'that seat is not a computer player';
    const removed = room.removeSeat(seatId);
    if (!removed.ok) return removed.error;
    this.persist(room);
    this.broadcastRoom(room);
  }

  private quitGame(conn: Conn, st: ConnState, roomId: string): string | void {
    const room = this.member(st, roomId);
    if (typeof room === 'string') return room;
    if (room.status === 'lobby') return 'the game has not started: leave your seat instead';
    const quitting = new Set(st.seats);
    const handed = room.handToComputer(quitting);
    if (!handed.ok) return handed.error;
    this.release(conn, st);
    this.persist(room);
    this.broadcastRoom(room);
    this.scheduleBot(room);
  }

  private startGame(st: ConnState, roomId: string, seed?: number): string | void {
    const room = this.member(st, roomId);
    if (typeof room === 'string') return room;
    if (!room.host || !st.seats.has(room.host)) return 'only the host can start the game';
    let board: Board;
    try {
      board = this.opts.loadBoard(room.snapshot().mapId);
    } catch {
      return 'the room map is no longer available';
    }
    const started = room.start(board, seed ?? this.randomSeed());
    if (!started.ok) return started.error;
    this.persist(room);
    this.broadcastRoom(room);
    this.broadcast(room.id, this.stateSync(room, started.value));
    this.scheduleBot(room);
  }

  private intent(
    st: ConnState,
    roomId: string,
    action: Extract<ClientMessage, { type: 'Intent' }>['action'],
  ): string | void {
    const room = this.member(st, roomId);
    if (typeof room === 'string') return room;
    // Authority: a client may only act for seats it holds.
    if (!st.seats.has(action.player)) return 'you do not hold that seat';
    const error = this.applyAndShare(room, action);
    if (error) return error;
    this.scheduleBot(room);
  }

  private applyAndShare(room: Room, action: Action): string | void {
    const wasStatus = room.status;
    const before = room.game;
    const applied = room.apply(action);
    if (!applied.ok) return applied.error;
    this.persist(room);
    if (room.status !== wasStatus) this.broadcastRoom(room);
    this.broadcast(room.id, this.stateSync(room, applied.value));
    if (before) this.banter.played(room, before, action, applied.value);
  }

  private stateSync(room: Room, state: GameState): ServerMessage {
    return { type: 'StateSync', roomId: room.id, state, canUndo: room.canUndo };
  }

  private undo(st: ConnState, roomId: string, seat: string): string | void {
    const room = this.member(st, roomId);
    if (typeof room === 'string') return room;
    if (!st.seats.has(seat)) return 'you do not hold that seat';
    const undone = room.undo(seat);
    if (!undone.ok) return undone.error;
    this.persist(room);
    this.broadcast(room.id, this.stateSync(room, undone.value));
  }

  /* ---------------------------------------------------------------- */
  /* Computer players                                                 */
  /* ---------------------------------------------------------------- */

  /** If a computer seat is on turn, play its next move after a short pause. */
  private scheduleBot(room: Room): void {
    if (this.botTimers.has(room.id) || !room.botOnTurn()) return;
    const timer = setTimeout(() => {
      this.botTimers.delete(room.id);
      this.botStep(room);
    }, this.botDelayMs);
    timer.unref?.();
    this.botTimers.set(room.id, timer);
  }

  private botStep(room: Room): void {
    if (this.rooms.get(room.id) !== room) return;
    const seat = room.botOnTurn();
    const game = room.game;
    if (!seat || !game) return;

    // Count actions per turn; past the limit, end the phase whatever the bot thinks.
    // A turn is told apart by round and position: the same player can play twice in a row.
    const turnKey = (g: GameState): string => `${g.turn.player}/${g.turn.round ?? 0}/${g.turn.seq ?? 0}`;
    const counter = this.botTurnActions.get(room.id);
    const count = counter?.turn === turnKey(game) ? counter.count : 0;

    let action: Action | null;
    try {
      action = count >= BOT_TURN_ACTION_LIMIT ? null : chooseBotAction(game, room.botLevel(seat));
    } catch (err) {
      this.log(`computer player failed in room ${room.id}`, err);
      action = null;
    }
    const end: Action = { type: 'END_PHASE', player: seat as Action['player'] };
    let error = this.applyAndShare(room, action ?? end);
    if (error && action) error = this.applyAndShare(room, end);
    if (error) {
      this.log(`computer player stuck in room ${room.id}: ${error}`);
      return;
    }

    const now = room.game ? turnKey(room.game) : '';
    this.botTurnActions.set(room.id, { turn: now, count: now === turnKey(game) ? count + 1 : 0 });
    this.scheduleBot(room);
  }

  /* ---------------------------------------------------------------- */

  private member(st: ConnState, roomId: string): Room | string {
    const room = this.rooms.get(roomId);
    if (!room) return 'no such room';
    if (st.roomId !== roomId || st.seats.size === 0) return 'join the room first';
    return room;
  }

  /** Drop a connection's hold on its seats (the seats themselves stay). */
  private release(conn: Conn, st: ConnState): void {
    const roomId = st.roomId;
    if (!roomId) return;
    const holders = this.holders.get(roomId);
    for (const seatId of st.seats) {
      if (holders?.get(seatId) === conn) holders.delete(seatId);
    }
    st.seats.clear();
    st.roomId = null;
    const room = this.rooms.get(roomId);
    if (room) this.broadcastRoom(room);
  }

  private connectedSeats(roomId: string): Set<string> {
    return new Set(this.holders.get(roomId)?.keys() ?? []);
  }

  /** Everyone who hears about a room: seat holders and shared screens. */
  private roomConns(roomId: string): Set<Conn> {
    return new Set([...(this.holders.get(roomId)?.values() ?? []), ...(this.watchers.get(roomId) ?? [])]);
  }

  private broadcast(roomId: string, msg: ServerMessage): void {
    for (const c of this.roomConns(roomId)) c.send(msg);
  }

  private broadcastRoom(room: Room, also?: Conn): void {
    const msg: ServerMessage = { type: 'RoomState', room: room.view(this.connectedSeats(room.id), this.watcherCount(room.id)) };
    const targets = this.roomConns(room.id);
    if (also) targets.add(also);
    for (const c of targets) c.send(msg);
  }

  private persist(room: Room): void {
    this.opts.store.save(room.snapshot()).catch((err) => this.log(`failed to save room ${room.id}`, err));
  }
}
