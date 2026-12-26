// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

/**
 * A room: the seats, the lobby → playing → finished lifecycle, and the one
 * authoritative engine state. Transport-agnostic and synchronous so it is easy
 * to test; the hub wires it to connections and persistence.
 */

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { asGameId, buildDemandDeck, createGame, disasterCards, reduce, RULESETS, rulesetById, rulesetForBoard, settleDisasters, withWinGoal } from '@librerails/core';
import type { BotLevel, WinGoal } from '@librerails/core';
import type { Action, Board, DemandCard, GameState } from '@librerails/core';
import { pickBotName } from './botNames.js';
import type { RoomStatus, RoomView } from './protocol.js';

export const MAX_SEATS = 6;
export const SNAPSHOT_VERSION = 1;

const PALETTE = ['#e4572e', '#2e86e4', '#f3a712', '#29bf12', '#a14ebf', '#e0e0e0'];

export interface Seat {
  readonly id: string;
  readonly name: string;
  readonly color: string;
  /** sha256 of the seat token; the token itself is never stored. Empty for computer seats. */
  readonly tokenHash: string;
  /** Played by the computer: added as a bot, or handed over by a player who quit. */
  readonly bot?: boolean;
  /** How well the computer plays this seat (default: normal). */
  readonly botLevel?: BotLevel;
}

/** Everything needed to restore a room after a restart. */
export interface RoomSnapshot {
  readonly version: number;
  readonly id: string;
  readonly mapId: string;
  /** Rules version (see RULESETS in core). Older snapshots have none: the house rules. */
  readonly rulesetId?: string;
  /** Disaster cards in the deck. Older snapshots have none: no disasters. */
  readonly disasters?: boolean;
  /** What it takes to win, where the host chose. Older snapshots have none: as the rules say. */
  readonly win?: WinGoal;
  readonly createdAt: string;
  readonly status: RoomStatus;
  readonly seats: readonly Seat[];
  readonly nextSeat: number;
  readonly seed: number | null;
  readonly game: GameState | null;
  /** Every accepted action in order, for deterministic replay. */
  readonly log: readonly Action[];
  /**
   * The state at the last point the player on turn can undo back to (the
   * start of their turn, or their last delivery), and their actions since.
   * Missing in snapshots from before undo existed: nothing to undo then.
   */
  readonly undoBase?: GameState | null;
  readonly undoLog?: readonly Action[];
}

export type Result<T> = { ok: true; value: T } | { ok: false; error: string };
const ok = <T>(value: T): Result<T> => ({ ok: true, value });
const fail = <T>(error: string): Result<T> => ({ ok: false, error });

export const hashToken = (token: string): string =>
  createHash('sha256').update(token).digest('hex');

function tokenMatches(token: string, hash: string): boolean {
  if (!hash) return false;
  const a = Buffer.from(hashToken(token), 'hex');
  const b = Buffer.from(hash, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

const ROOM_ID_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const ROOM_ID_RE = /^[A-Z0-9]{6}$/;

export function newRoomId(): string {
  const bytes = randomBytes(6);
  let id = '';
  for (const b of bytes) id += ROOM_ID_ALPHABET[b % ROOM_ID_ALPHABET.length];
  return id;
}

/**
 * Two demand cards per city, never fewer than 24: on a big map a small deck
 * runs out long before anyone can reach the wealth goal.
 */
export function deckSizeFor(board: Board): number {
  return Math.max(24, 2 * board.mileposts.filter((m) => m.city).length);
}

/** The contract deck, with disaster cards added when the room has them. */
function withDisasters(board: Board, seed: number, deck: DemandCard[], on: boolean): DemandCard[] {
  return on ? [...deck, ...disasterCards(board, seed, deck.length)] : deck;
}

export class Room {
  private snap: RoomSnapshot;

  private constructor(snap: RoomSnapshot) {
    this.snap = snap;
  }

  static create(id: string, mapId: string, now: Date, rulesetId: string = RULESETS[0]!.id!, disasters = true, win: WinGoal = {}): Room {
    return new Room({
      version: SNAPSHOT_VERSION,
      id,
      mapId,
      rulesetId: rulesetById(rulesetId).id!,
      disasters,
      win,
      createdAt: now.toISOString(),
      status: 'lobby',
      seats: [],
      nextSeat: 1,
      seed: null,
      game: null,
      log: [],
    });
  }

  static restore(snap: RoomSnapshot): Room {
    if (snap.version !== SNAPSHOT_VERSION) {
      throw new Error(`unsupported snapshot version ${snap.version}`);
    }
    if (!ROOM_ID_RE.test(snap.id)) throw new Error(`invalid room id ${snap.id}`);
    return new Room(snap);
  }

  /**
   * A game begun before boards knew where on the globe they lie: take the
   * place from its map, so the disasters still to come suit the climate.
   */
  settle(loadBoard: (mapId: string) => Board): void {
    const { game, undoBase, disasters, status, mapId } = this.snap;
    if (status !== 'playing' || !disasters || !game || game.board.geo) return;
    let geo: Board['geo'];
    try {
      geo = loadBoard(mapId).geo;
    } catch {
      return; // The map is gone; the game goes on as it was.
    }
    if (!geo) return;
    this.snap = {
      ...this.snap,
      game: settleDisasters(game, geo),
      ...(undoBase ? { undoBase: settleDisasters(undoBase, geo) } : {}),
    };
  }

  get id(): string {
    return this.snap.id;
  }
  get status(): RoomStatus {
    return this.snap.status;
  }
  get game(): GameState | null {
    return this.snap.game;
  }
  get seats(): readonly Seat[] {
    return this.snap.seats;
  }
  /** The first seat a person holds is the host. */
  get host(): string | null {
    return this.snap.seats.find((s) => !s.bot)?.id ?? null;
  }

  snapshot(): RoomSnapshot {
    return this.snap;
  }

  /** `watchers`: how many shared screens watch the room. */
  view(connected: ReadonlySet<string>, watchers = 0): RoomView {
    return {
      id: this.snap.id,
      mapId: this.snap.mapId,
      rulesetId: this.snap.rulesetId ?? 'house',
      disasters: !!this.snap.disasters,
      wealthGoal: this.snap.win?.wealth ?? rulesetById(this.snap.rulesetId ?? 'house').wealthGoal,
      cityGoal: this.snap.win?.cities ?? 'auto',
      status: this.snap.status,
      host: this.host,
      seats: this.snap.seats.map((s) => ({
        id: s.id,
        name: s.name,
        color: s.color,
        bot: !!s.bot,
        ...(s.bot ? { botLevel: s.botLevel ?? 'normal' } : {}),
        // Computer seats are always there.
        connected: !!s.bot || connected.has(s.id),
      })),
      maxSeats: MAX_SEATS,
      watchers,
    };
  }

  /** Seats played by people (not the computer). */
  get humanSeats(): readonly Seat[] {
    return this.snap.seats.filter((s) => !s.bot);
  }

  /** How well the computer plays a seat. */
  botLevel(seatId: string): BotLevel {
    return this.snap.seats.find((s) => s.id === seatId)?.botLevel ?? 'normal';
  }

  isBot(seatId: string): boolean {
    return !!this.snap.seats.find((s) => s.id === seatId)?.bot;
  }

  /** The computer seat whose turn it is, if the game is on and it is one. */
  botOnTurn(): string | null {
    const game = this.snap.game;
    if (this.snap.status !== 'playing' || !game || game.winner) return null;
    const id = game.players[game.turn.player]?.id;
    return id && this.isBot(id) ? id : null;
  }

  private checkSeatFree(name: string): Result<string> {
    if (this.snap.status !== 'lobby') return fail('the game has already started');
    if (this.snap.seats.length >= MAX_SEATS) return fail('the room is full');
    const trimmed = name.trim();
    if (!trimmed) return fail('a name is required');
    if (this.snap.seats.some((s) => s.name.toLowerCase() === trimmed.toLowerCase())) {
      return fail('that name is taken in this room');
    }
    return ok(trimmed);
  }

  private pickColor(color?: string): string {
    const used = new Set(this.snap.seats.map((s) => s.color.toLowerCase()));
    return color && !used.has(color.toLowerCase())
      ? color
      : (PALETTE.find((c) => !used.has(c)) ?? PALETTE[0]!);
  }

  private pushSeat(seat: Omit<Seat, 'id'>): Seat {
    const full: Seat = { id: `p${this.snap.nextSeat}`, ...seat };
    this.snap = { ...this.snap, seats: [...this.snap.seats, full], nextSeat: this.snap.nextSeat + 1 };
    return full;
  }

  /** Take a new seat. Returns the seat and its secret token. */
  addSeat(name: string, color?: string): Result<{ seat: Seat; token: string }> {
    const checked = this.checkSeatFree(name);
    if (!checked.ok) return fail(checked.error);
    const token = randomBytes(24).toString('base64url');
    const seat = this.pushSeat({ name: checked.value, color: this.pickColor(color), tokenHash: hashToken(token) });
    return ok({ seat, token });
  }

  /** Add a computer player, with a name of its own. */
  addBot(level: BotLevel = 'normal', random: () => number = Math.random): Result<Seat> {
    const checked = this.checkSeatFree(pickBotName(this.snap.seats.map((s) => s.name), random));
    if (!checked.ok) return fail(checked.error);
    return ok(this.pushSeat({ name: checked.value, color: this.pickColor(), tokenHash: '', bot: true, botLevel: level }));
  }

  /**
   * Players quitting a game in progress: the computer takes over their seats
   * so everyone else can play on, and their tokens stop working. When no
   * person is left the game ends.
   */
  handToComputer(seatIds: ReadonlySet<string>): Result<void> {
    if (this.snap.status === 'lobby') return fail('the game has not started');
    if (![...seatIds].every((id) => this.snap.seats.some((s) => s.id === id))) return fail('no such seat');
    const seats = this.snap.seats.map((s) => (seatIds.has(s.id) ? { ...s, bot: true, tokenHash: '' } : s));
    const anyone = seats.some((s) => !s.bot);
    this.snap = { ...this.snap, seats, status: anyone ? this.snap.status : 'finished' };
    return ok(undefined);
  }

  /** Find the seat a reconnect token belongs to. */
  seatForToken(token: string): Seat | undefined {
    return this.snap.seats.find((s) => tokenMatches(token, s.tokenHash));
  }

  removeSeat(seatId: string): Result<void> {
    if (this.snap.status !== 'lobby') return fail('seats cannot be left once the game has started');
    if (!this.snap.seats.some((s) => s.id === seatId)) return fail('no such seat');
    this.snap = { ...this.snap, seats: this.snap.seats.filter((s) => s.id !== seatId) };
    return ok(undefined);
  }

  start(board: Board, seed: number): Result<GameState> {
    if (this.snap.status !== 'lobby') return fail('the game has already started');
    if (this.snap.seats.length < 1) return fail('a game needs at least one seat');
    if (this.humanSeats.length < 1) return fail('a game needs at least one person playing');
    if (board.id !== this.snap.mapId) return fail('board does not match the room map');

    const game = createGame({
      id: asGameId(this.snap.id),
      board,
      ruleset: withWinGoal(rulesetForBoard(rulesetById(this.snap.rulesetId ?? 'house'), board), board, this.snap.win),
      players: this.snap.seats.map((s) => ({ id: s.id, name: s.name, color: s.color })),
      demandDeck: withDisasters(board, seed, buildDemandDeck(board, seed, deckSizeFor(board)), !!this.snap.disasters),
      seed,
    });
    this.snap = { ...this.snap, status: 'playing', seed, game, log: [], undoBase: game, undoLog: [] };
    return ok(game);
  }

  /**
   * Apply a game action through the engine. The caller must already have
   * checked that the sender holds `action.player`.
   */
  apply(action: Action): Result<GameState> {
    const game = this.snap.game;
    if (this.snap.status === 'lobby' || !game) return fail('the game has not started');
    if (this.snap.status === 'finished') return fail('the game is already over');

    let result;
    try {
      result = reduce(game, action);
    } catch {
      // The engine trusts action shapes; a malformed action from the wire must
      // not take the server down.
      return fail('malformed action');
    }
    if (!result.ok) return fail(result.error);

    // A new turn starts a fresh undo history. So does anything that draws a
    // card the player has now seen (a delivery, a new hand): it cannot be
    // taken back. A turn can pass back to the same player (one-player games,
    // the switchback opening), so compare the round and position too.
    const t0 = game.turn;
    const t1 = result.state.turn;
    const newTurn = t0.player !== t1.player || t0.round !== t1.round || t0.seq !== t1.seq;
    const fresh = newTurn || action.type === 'UNLOAD' || action.type === 'DISCARD_HAND' || !this.snap.undoBase;
    this.snap = {
      ...this.snap,
      game: result.state,
      log: [...this.snap.log, action],
      status: result.state.winner ? 'finished' : 'playing',
      undoBase: fresh ? result.state : this.snap.undoBase,
      undoLog: fresh ? [] : [...(this.snap.undoLog ?? []), action],
    };
    return ok(result.state);
  }

  /** Can the player on turn take back their last action? */
  get canUndo(): boolean {
    return this.snap.status === 'playing' && !!this.snap.undoBase && (this.snap.undoLog?.length ?? 0) > 0;
  }

  /**
   * Take back the last action of the turn, phase changes included, by
   * replaying the turn without it. The caller checks the sender holds `seat`.
   */
  undo(seat: string): Result<GameState> {
    const game = this.snap.game;
    if (this.snap.status !== 'playing' || !game) return fail('the game is not in progress');
    if (game.players[game.turn.player]?.id !== seat) return fail('it is not your turn');
    const base = this.snap.undoBase;
    const actions = this.snap.undoLog ?? [];
    if (!base || actions.length === 0) {
      return fail('nothing to undo: your turn has just started, or your last action was a delivery');
    }
    const keep = actions.slice(0, -1);
    let state = base;
    for (const a of keep) {
      const r = reduce(state, a);
      if (!r.ok) return fail(`cannot replay the turn: ${r.error}`);
      state = r.state;
    }
    this.snap = { ...this.snap, game: state, log: this.snap.log.slice(0, -1), undoLog: keep };
    return ok(state);
  }
}
