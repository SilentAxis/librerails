// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

/**
 * Wire protocol v1 (JSON over WebSocket).
 *
 * Clients send intents; the server validates everything against the engine and
 * its own room bookkeeping, and never trusts client-computed state.
 */

import type { Action, BotLevel, CityGoal, Coord, GameState, WinGoal } from '@librerails/core';
import { BOT_LEVELS, CITY_GOALS, isWealthGoal, WEALTH_GOAL } from '@librerails/core';

export const PROTOCOL_VERSION = 1;

/* ------------------------------------------------------------------ */
/* Client → server                                                     */
/* ------------------------------------------------------------------ */

export type ClientMessage =
  /** Create a new room in the lobby state. Does not join it. */
  | {
      readonly type: 'CreateRoom';
      readonly mapId: string;
      readonly rulesetId?: string;
      readonly disasters?: boolean;
      /** What it takes to win; whatever is left out is as the rules say. */
      readonly win?: WinGoal;
    }
  /**
   * Take a new seat (`name`), or reclaim an existing seat after a disconnect
   * (`token`). One connection may hold several seats in the same room: that is
   * hot-seat play.
   */
  | {
      readonly type: 'JoinRoom';
      readonly roomId: string;
      readonly name?: string;
      readonly color?: string;
      readonly token?: string;
    }
  /** Give up a seat. Only allowed while the room is still in the lobby. */
  | { readonly type: 'LeaveSeat'; readonly roomId: string; readonly seat: string }
  /** Host only, in the lobby: add a computer player. */
  | { readonly type: 'AddBot'; readonly roomId: string; readonly level?: BotLevel }
  /** Host only, in the lobby: remove a computer player. */
  | { readonly type: 'RemoveBot'; readonly roomId: string; readonly seat: string }
  /**
   * Quit a game in progress for good: the computer takes over every seat this
   * connection holds, and their tokens stop working.
   */
  | { readonly type: 'QuitGame'; readonly roomId: string }
  /** Start the game. Only the host seat's holder may do this. */
  | { readonly type: 'StartGame'; readonly roomId: string; readonly seed?: number }
  /** Take back the last action of your turn (not deliveries). */
  | { readonly type: 'Undo'; readonly roomId: string; readonly seat: string }
  /** A game action. `action.player` must be a seat this connection holds. */
  | { readonly type: 'Intent'; readonly roomId: string; readonly action: Action }
  | { readonly type: 'Chat'; readonly roomId: string; readonly seat: string; readonly text: string }
  /**
   * Watch a room without a seat: a shared screen (a TV) that shows the board
   * to everyone. A watcher gets every room and game update, and can do
   * nothing else in the room. One connection watches one room at a time.
   */
  | { readonly type: 'WatchRoom'; readonly roomId: string }
  /** Stop watching. */
  | { readonly type: 'Unwatch' }
  /**
   * What a player is planning right now (the route being drawn, the contract
   * offer being pointed at), for the shared screen to show. Sent only while
   * someone watches; forwarded to watchers only, never stored.
   */
  | {
      readonly type: 'Pointer';
      readonly roomId: string;
      readonly seat: string;
      readonly plan: readonly Coord[];
      readonly spot?: PointerSpot;
    };

/** A contract offer a player is pointing at. */
export interface PointerSpot {
  readonly commodity: string;
  readonly city: string;
}

/* ------------------------------------------------------------------ */
/* Server → client                                                     */
/* ------------------------------------------------------------------ */

export type RoomStatus = 'lobby' | 'playing' | 'finished';

export interface SeatView {
  readonly id: string;
  readonly name: string;
  readonly color: string;
  readonly connected: boolean;
  /** Played by the computer. */
  readonly bot: boolean;
  /** How well the computer plays (computer seats only). */
  readonly botLevel?: BotLevel;
}

/** Public view of a room. Never contains seat tokens. */
export interface RoomView {
  readonly id: string;
  readonly mapId: string;
  /** Which rules version the room plays. */
  readonly rulesetId: string;
  /** Disaster cards are shuffled into the deck. */
  readonly disasters: boolean;
  /** Cash it takes to win. */
  readonly wealthGoal: number;
  /** Great cities it takes to win. */
  readonly cityGoal: CityGoal;
  readonly status: RoomStatus;
  readonly host: string | null;
  readonly seats: readonly SeatView[];
  readonly maxSeats: number;
  /** Shared screens watching the room right now (0 when not known). */
  readonly watchers: number;
}

export type ServerMessage =
  | { readonly type: 'Hello'; readonly protocol: number }
  | { readonly type: 'RoomCreated'; readonly roomId: string }
  /** Sent only to the connection that took or reclaimed the seat. Keep the token secret. */
  | { readonly type: 'Joined'; readonly roomId: string; readonly seat: string; readonly token: string }
  | { readonly type: 'RoomState'; readonly room: RoomView }
  | {
      readonly type: 'StateSync';
      readonly roomId: string;
      readonly state: GameState;
      /** The player on turn can take back their last action. */
      readonly canUndo: boolean;
    }
  | { readonly type: 'Chat'; readonly roomId: string; readonly from: string; readonly text: string }
  /** Sent to the connection that started watching a room. */
  | { readonly type: 'Watching'; readonly roomId: string }
  /** A player's plan, forwarded to watchers (see the client `Pointer`). */
  | {
      readonly type: 'Pointer';
      readonly roomId: string;
      readonly seat: string;
      readonly plan: readonly Coord[];
      readonly spot?: PointerSpot;
    }
  | { readonly type: 'Error'; readonly error: string };

/* ------------------------------------------------------------------ */
/* Validation                                                          */
/* ------------------------------------------------------------------ */

export const LIMITS = {
  nameLength: 32,
  chatLength: 500,
  tokenLength: 128,
  idLength: 64,
  /** Most mileposts in a forwarded plan. */
  pointerPlan: 256,
} as const;

type Parsed = { ok: true; msg: ClientMessage } | { ok: false; error: string };

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const str = (v: unknown, max: number): v is string =>
  typeof v === 'string' && v.length > 0 && v.length <= max;

const optStr = (v: unknown, max: number): boolean => v === undefined || str(v, max);

/**
 * Shape-check an incoming message. This guards the server's own bookkeeping;
 * the content of `Intent.action` is validated by the engine's `reduce`, which
 * rejects anything malformed.
 */
export function parseClientMessage(raw: string): Parsed {
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return { ok: false, error: 'invalid JSON' };
  }
  if (!isObj(v)) return { ok: false, error: 'message must be an object' };

  const bad = (what: string): Parsed => ({ ok: false, error: `invalid ${String(v.type)}: ${what}` });
  const roomOk = str(v.roomId, LIMITS.idLength);

  switch (v.type) {
    case 'CreateRoom':
      if (!str(v.mapId, LIMITS.idLength)) return bad('mapId');
      if (v.rulesetId !== undefined && !str(v.rulesetId, LIMITS.idLength)) return bad('rulesetId');
      if (v.disasters !== undefined && typeof v.disasters !== 'boolean') return bad('disasters');
      if (v.win !== undefined && !isObj(v.win)) return bad('win');
      if (v.win?.wealth !== undefined && !isWealthGoal(v.win.wealth))
        return bad(`win.wealth must be a whole number from ${WEALTH_GOAL.min} to ${WEALTH_GOAL.max}`);
      if (v.win?.cities !== undefined && !CITY_GOALS.includes(v.win.cities as CityGoal)) return bad('win.cities');
      return {
        ok: true,
        msg: {
          type: 'CreateRoom',
          mapId: v.mapId,
          ...(typeof v.rulesetId === 'string' ? { rulesetId: v.rulesetId } : {}),
          ...(typeof v.disasters === 'boolean' ? { disasters: v.disasters } : {}),
          ...(v.win
            ? {
                win: {
                  ...(v.win.wealth !== undefined ? { wealth: v.win.wealth as number } : {}),
                  ...(v.win.cities !== undefined ? { cities: v.win.cities as CityGoal } : {}),
                },
              }
            : {}),
        },
      };

    case 'JoinRoom': {
      if (!roomOk) return bad('roomId');
      if (!optStr(v.name, LIMITS.nameLength)) return bad('name');
      if (!optStr(v.color, 16) || (v.color !== undefined && !/^#[0-9a-fA-F]{6}$/.test(String(v.color))))
        return bad('color');
      if (!optStr(v.token, LIMITS.tokenLength)) return bad('token');
      if (v.name === undefined && v.token === undefined) return bad('name or token required');
      return {
        ok: true,
        msg: {
          type: 'JoinRoom',
          roomId: v.roomId as string,
          ...(v.name !== undefined ? { name: (v.name as string).trim() } : {}),
          ...(v.color !== undefined ? { color: v.color as string } : {}),
          ...(v.token !== undefined ? { token: v.token as string } : {}),
        },
      };
    }

    case 'LeaveSeat':
      if (!roomOk) return bad('roomId');
      if (!str(v.seat, LIMITS.idLength)) return bad('seat');
      return { ok: true, msg: { type: 'LeaveSeat', roomId: v.roomId as string, seat: v.seat } };

    case 'AddBot':
      if (!roomOk) return bad('roomId');
      if (v.level !== undefined && !BOT_LEVELS.includes(v.level as BotLevel)) return bad('level');
      return {
        ok: true,
        msg: { type: 'AddBot', roomId: v.roomId as string, ...(v.level !== undefined ? { level: v.level as BotLevel } : {}) },
      };

    case 'RemoveBot':
      if (!roomOk) return bad('roomId');
      if (!str(v.seat, LIMITS.idLength)) return bad('seat');
      return { ok: true, msg: { type: 'RemoveBot', roomId: v.roomId as string, seat: v.seat } };

    case 'QuitGame':
      if (!roomOk) return bad('roomId');
      return { ok: true, msg: { type: 'QuitGame', roomId: v.roomId as string } };

    case 'Undo':
      if (!roomOk) return bad('roomId');
      if (!str(v.seat, LIMITS.idLength)) return bad('seat');
      return { ok: true, msg: { type: 'Undo', roomId: v.roomId as string, seat: v.seat } };

    case 'StartGame':
      if (!roomOk) return bad('roomId');
      if (v.seed !== undefined && !Number.isSafeInteger(v.seed)) return bad('seed');
      return {
        ok: true,
        msg: {
          type: 'StartGame',
          roomId: v.roomId as string,
          ...(v.seed !== undefined ? { seed: v.seed as number } : {}),
        },
      };

    case 'Intent':
      if (!roomOk) return bad('roomId');
      if (!isObj(v.action) || typeof v.action.type !== 'string' || typeof v.action.player !== 'string')
        return bad('action');
      return {
        ok: true,
        msg: { type: 'Intent', roomId: v.roomId as string, action: v.action as unknown as Action },
      };

    case 'Chat':
      if (!roomOk) return bad('roomId');
      if (!str(v.seat, LIMITS.idLength)) return bad('seat');
      if (!str(v.text, LIMITS.chatLength)) return bad('text');
      return { ok: true, msg: { type: 'Chat', roomId: v.roomId as string, seat: v.seat, text: v.text } };

    case 'WatchRoom':
      if (!roomOk) return bad('roomId');
      return { ok: true, msg: { type: 'WatchRoom', roomId: v.roomId as string } };

    case 'Unwatch':
      return { ok: true, msg: { type: 'Unwatch' } };

    case 'Pointer': {
      if (!roomOk) return bad('roomId');
      if (!str(v.seat, LIMITS.idLength)) return bad('seat');
      if (!Array.isArray(v.plan) || v.plan.length > LIMITS.pointerPlan) return bad('plan');
      const plan: Coord[] = [];
      for (const c of v.plan as unknown[]) {
        if (!isObj(c) || !Number.isSafeInteger(c.q) || !Number.isSafeInteger(c.r)) return bad('plan');
        plan.push({ q: c.q as number, r: c.r as number });
      }
      let spot: PointerSpot | undefined;
      if (v.spot !== undefined && v.spot !== null) {
        if (!isObj(v.spot) || !str(v.spot.commodity, LIMITS.idLength) || !str(v.spot.city, LIMITS.idLength))
          return bad('spot');
        spot = { commodity: v.spot.commodity, city: v.spot.city };
      }
      return {
        ok: true,
        msg: { type: 'Pointer', roomId: v.roomId as string, seat: v.seat, plan, ...(spot ? { spot } : {}) },
      };
    }

    default:
      return { ok: false, error: `unknown message type: ${String(v.type)}` };
  }
}
