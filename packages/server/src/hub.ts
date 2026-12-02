// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

/**
 * The hub routes client messages to rooms, tracks which connection holds which
 * seats, and persists rooms after every change. It knows nothing about
 * WebSockets: anything with a `send` method is a connection.
 */

import type { Board } from '@librerails/core';
import { parseClientMessage, PROTOCOL_VERSION } from './protocol.js';
import type { ClientMessage, ServerMessage } from './protocol.js';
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
}

interface ConnState {
  roomId: string | null;
  readonly seats: Set<string>;
}

export class Hub {
  private readonly rooms = new Map<string, Room>();
  /** roomId → seatId → the connection currently holding that seat. */
  private readonly holders = new Map<string, Map<string, Conn>>();
  private readonly conns = new Map<Conn, ConnState>();

  private readonly randomSeed: () => number;
  private readonly now: () => Date;
  private readonly maxRooms: number;
  private readonly log: (msg: string, err?: unknown) => void;

  constructor(private readonly opts: HubOptions) {
    this.randomSeed = opts.randomSeed ?? (() => Math.floor(Math.random() * 0x7fffffff));
    this.now = opts.now ?? (() => new Date());
    this.maxRooms = opts.maxRooms ?? 1000;
    this.log = opts.log ?? (() => {});
  }

  /** Restore persisted rooms. Call once before accepting connections. */
  async init(): Promise<number> {
    for (const snap of await this.opts.store.loadAll()) {
      try {
        const room = Room.restore(snap);
        this.rooms.set(room.id, room);
        this.holders.set(room.id, new Map());
      } catch (err) {
        this.log(`skipping snapshot ${String(snap?.id)}`, err);
      }
    }
    return this.rooms.size;
  }

  get roomCount(): number {
    return this.rooms.size;
  }

  getRoom(id: string): Room | undefined {
    return this.rooms.get(id);
  }

  connect(conn: Conn): void {
    this.conns.set(conn, { roomId: null, seats: new Set() });
    conn.send({ type: 'Hello', protocol: PROTOCOL_VERSION });
  }

  disconnect(conn: Conn): void {
    const st = this.conns.get(conn);
    this.conns.delete(conn);
    if (st) this.release(conn, st);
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
        return this.createRoom(conn, msg.mapId);
      case 'JoinRoom':
        return this.joinRoom(conn, st, msg);
      case 'LeaveSeat':
        return this.leaveSeat(conn, st, msg.roomId, msg.seat);
      case 'StartGame':
        return this.startGame(st, msg.roomId, msg.seed);
      case 'Intent':
        return this.intent(st, msg.roomId, msg.action);
      case 'Chat': {
        const room = this.member(st, msg.roomId);
        if (typeof room === 'string') return room;
        if (!st.seats.has(msg.seat)) return 'you do not hold that seat';
        this.broadcast(room.id, { type: 'Chat', roomId: room.id, from: msg.seat, text: msg.text });
        return;
      }
    }
  }

  private createRoom(conn: Conn, mapId: string): string | void {
    if (this.rooms.size >= this.maxRooms) return 'the server is full';
    try {
      this.opts.loadBoard(mapId);
    } catch {
      return `unknown map: ${mapId}`;
    }
    let id = newRoomId();
    while (this.rooms.has(id)) id = newRoomId();
    const room = Room.create(id, mapId, this.now());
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
    if (room.game) conn.send({ type: 'StateSync', roomId: room.id, state: room.game });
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
    this.broadcast(room.id, { type: 'StateSync', roomId: room.id, state: started.value });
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
    const wasStatus = room.status;
    const applied = room.apply(action);
    if (!applied.ok) return applied.error;
    this.persist(room);
    if (room.status !== wasStatus) this.broadcastRoom(room);
    this.broadcast(room.id, { type: 'StateSync', roomId: room.id, state: applied.value });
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

  private roomConns(roomId: string): Set<Conn> {
    return new Set(this.holders.get(roomId)?.values() ?? []);
  }

  private broadcast(roomId: string, msg: ServerMessage): void {
    for (const c of this.roomConns(roomId)) c.send(msg);
  }

  private broadcastRoom(room: Room, also?: Conn): void {
    const msg: ServerMessage = { type: 'RoomState', room: room.view(this.connectedSeats(room.id)) };
    const targets = this.roomConns(room.id);
    if (also) targets.add(also);
    for (const c of targets) c.send(msg);
  }

  private persist(room: Room): void {
    this.opts.store.save(room.snapshot()).catch((err) => this.log(`failed to save room ${room.id}`, err));
  }
}
