// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

/**
 * The connection to the game server: one WebSocket that reconnects on its own
 * (phones drop sockets whenever the app is backgrounded or the screen sleeps)
 * and rejoins every seat this browser holds.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Action, BotLevel, Coord, GameState, WinGoal } from '@librerails/core';
// Type-only: erased at build time, so no server code reaches the browser.
import type { PointerSpot, RoomView, ServerMessage } from '../../server/src/protocol';

export type { PointerSpot };

export type ConnStatus = 'connecting' | 'connected' | 'reconnecting';

export interface ChatLine {
  readonly from: string;
  readonly text: string;
}

/** What a player is planning, as a shared screen hears it. */
export interface RemotePointer {
  readonly seat: string;
  readonly plan: readonly Coord[];
  readonly spot: PointerSpot | null;
}

export interface ConnectionOptions {
  /**
   * A shared screen (a TV): watch rooms without taking a seat. Rooms this page
   * creates are watched, not joined, and seat tokens are never used.
   */
  readonly watch?: boolean;
}

export interface GameConnection {
  /** This page is a shared screen (see ConnectionOptions.watch). */
  readonly watching: boolean;
  readonly status: ConnStatus;
  readonly roomId: string | null;
  readonly room: RoomView | null;
  readonly game: GameState | null;
  /** The player on turn can take back their last action. */
  readonly canUndo: boolean;
  /** Seats this browser holds in the current room. */
  readonly seats: readonly string[];
  readonly error: string | null;
  readonly chat: readonly ChatLine[];
  /** Shared screens only: what a player is planning right now. */
  readonly pointer: RemotePointer | null;
  /** On a shared screen `firstName` is ignored: nobody sits down. */
  createRoom(mapId: string, firstName: string, rulesetId?: string, disasters?: boolean, win?: WinGoal): void;
  joinRoom(roomId: string, name: string): void;
  /** Shared screens: show a room (by its code). */
  watchRoom(roomId: string): void;
  /** Tell the shared screens what `seat` is planning. */
  point(seat: string, plan: readonly Coord[], spot: PointerSpot | null): void;
  leaveSeat(seat: string): void;
  /** Host, in the lobby. */
  addBot(level?: BotLevel): void;
  removeBot(seat: string): void;
  startGame(): void;
  /** Give this device's seats to the computer and leave the game for good. */
  quitGame(): void;
  intent(action: Action): void;
  /** Take back the last action of `seat`'s turn. */
  undo(seat: string): void;
  say(seat: string, text: string): void;
  leaveRoom(): void;
  clearError(): void;
}

/* ---- Seat tokens: seat id → token, per room, in localStorage. ---- */

const tokensKey = (roomId: string): string => `librerails:seats:${roomId}`;

function loadTokens(roomId: string): Record<string, string> {
  try {
    const v = JSON.parse(localStorage.getItem(tokensKey(roomId)) ?? '{}') as unknown;
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
    return Object.fromEntries(
      Object.entries(v as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === 'string'),
    );
  } catch {
    return {};
  }
}

function saveToken(roomId: string, seat: string, token: string): void {
  localStorage.setItem(tokensKey(roomId), JSON.stringify({ ...loadTokens(roomId), [seat]: token }));
}

function dropToken(roomId: string, seat: string): void {
  const t = loadTokens(roomId);
  delete t[seat];
  localStorage.setItem(tokensKey(roomId), JSON.stringify(t));
}

function dropTokens(roomId: string): void {
  localStorage.removeItem(tokensKey(roomId));
}

export const roomFromUrl = (): string | null => {
  const h = location.hash.replace(/^#\/?/, '').toUpperCase();
  return /^[A-Z0-9]{6}$/.test(h) ? h : null;
};

function setUrlRoom(roomId: string | null): void {
  history.replaceState(null, '', roomId ? `#${roomId}` : location.pathname);
}

/** The invite link for a room: opens the game (not the TV screen) with the room code. */
export const inviteUrl = (roomId: string): string => `${location.origin}/#${roomId}`;

/** The address of the shared-screen view of a room. */
export const tvUrl = (roomId?: string | null): string => `${location.origin}/tv${roomId ? `#${roomId}` : ''}`;

export function useGameConnection(opts: ConnectionOptions = {}): GameConnection {
  const watchMode = !!opts.watch;
  const [status, setStatus] = useState<ConnStatus>('connecting');
  const [roomId, setRoomId] = useState<string | null>(roomFromUrl);
  const [room, setRoom] = useState<RoomView | null>(null);
  const [game, setGame] = useState<GameState | null>(null);
  const [canUndo, setCanUndo] = useState(false);
  const [seats, setSeats] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [chat, setChat] = useState<ChatLine[]>([]);
  const [pointer, setPointer] = useState<RemotePointer | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const roomRef = useRef<string | null>(roomId);
  /** Names to seat once a room this page asked for is created. */
  const pendingNames = useRef<string[]>([]);
  const outbox = useRef<string[]>([]);

  const send = useCallback((msg: unknown) => {
    const data = JSON.stringify(msg);
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(data);
    else outbox.current.push(data);
  }, []);

  const enterRoom = useCallback((id: string | null) => {
    roomRef.current = id;
    setRoomId(id);
    setUrlRoom(id);
    setRoom(null);
    setGame(null);
    setSeats([]);
    setChat([]);
    setPointer(null);
  }, []);

  useEffect(() => {
    let closed = false;
    let attempt = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    /** Reclaim our seats in a room, or show its lobby if we hold none. */
    const rejoin = (id: string): void => {
      const ws = wsRef.current;
      if (watchMode) {
        // A shared screen holds no seats: just watch again.
        if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'WatchRoom', roomId: id }));
        return;
      }
      const tokens = Object.values(loadTokens(id));
      setSeats([]);
      if (ws && ws.readyState === WebSocket.OPEN) {
        for (const token of tokens) ws.send(JSON.stringify({ type: 'JoinRoom', roomId: id, token }));
      }
      if (tokens.length > 0) return;
      // Visiting an invite link: show the lobby without a seat yet.
      void fetch(`/api/rooms/${id}`)
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error('no such room'))))
        .then((v: RoomView) => roomRef.current === id && setRoom(v))
        .catch(() => {
          if (roomRef.current === id) {
            setError(`Room ${id} does not exist.`);
            enterRoom(null);
          }
        });
    };

    // Opening an invite link in a tab that is already on LibreRails only
    // changes the hash: follow it to the new room.
    const onHash = (): void => {
      const id = roomFromUrl();
      if (id === roomRef.current) return;
      enterRoom(id);
      if (id) rejoin(id);
    };

    const connect = (): void => {
      const proto = location.protocol === 'https:' ? 'wss' : 'ws';
      const ws = new WebSocket(`${proto}://${location.host}/ws`);
      wsRef.current = ws;

      ws.onopen = () => {
        attempt = 0;
        setStatus('connected');
      };

      ws.onmessage = (ev) => {
        let msg: ServerMessage;
        try {
          msg = JSON.parse(String(ev.data)) as ServerMessage;
        } catch {
          return;
        }
        switch (msg.type) {
          case 'Hello':
            // (Re)join every seat we hold, then flush anything queued offline.
            if (roomRef.current) rejoin(roomRef.current);
            for (const data of outbox.current.splice(0)) ws.send(data);
            break;
          case 'RoomCreated':
            enterRoom(msg.roomId);
            if (watchMode) ws.send(JSON.stringify({ type: 'WatchRoom', roomId: msg.roomId }));
            for (const name of pendingNames.current.splice(0)) {
              ws.send(JSON.stringify({ type: 'JoinRoom', roomId: msg.roomId, name }));
            }
            break;
          case 'Joined':
            if (msg.roomId !== roomRef.current) break;
            saveToken(msg.roomId, msg.seat, msg.token);
            setSeats((s) => (s.includes(msg.seat) ? s : [...s, msg.seat]));
            break;
          case 'RoomState':
            if (msg.room.id === roomRef.current) setRoom(msg.room);
            break;
          case 'StateSync':
            if (msg.roomId === roomRef.current) {
              setGame(msg.state);
              setCanUndo(!!msg.canUndo);
              setError(null);
            }
            break;
          case 'Pointer':
            if (msg.roomId === roomRef.current) setPointer({ seat: msg.seat, plan: msg.plan, spot: msg.spot ?? null });
            break;
          case 'Chat':
            if (msg.roomId === roomRef.current) setChat((c) => [...c.slice(-99), { from: msg.from, text: msg.text }]);
            break;
          case 'Error':
            if (msg.error === 'no such room' && roomRef.current) {
              if (!watchMode) dropTokens(roomRef.current);
              setError(`Room ${roomRef.current} no longer exists.`);
              enterRoom(null);
              break;
            }
            setError(msg.error);
            break;
        }
      };

      ws.onclose = () => {
        if (closed) return;
        setStatus('reconnecting');
        const delay = Math.min(10_000, 500 * 2 ** attempt++);
        timer = setTimeout(connect, delay);
      };
    };

    // Reconnect straight away when a phone comes back to the foreground.
    const onVisible = (): void => {
      if (document.visibilityState !== 'visible') return;
      const ws = wsRef.current;
      if (!ws || ws.readyState === WebSocket.CLOSED) {
        clearTimeout(timer);
        attempt = 0;
        connect();
      }
    };

    connect();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onVisible);
    window.addEventListener('hashchange', onHash);
    return () => {
      closed = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onVisible);
      window.removeEventListener('hashchange', onHash);
      wsRef.current?.close();
    };
  }, [enterRoom, watchMode]);

  return useMemo<GameConnection>(
    () => ({
      watching: watchMode,
      pointer,
      status,
      roomId,
      room,
      game,
      canUndo,
      seats,
      error,
      chat,
      createRoom(mapId, firstName, rulesetId, disasters, win) {
        pendingNames.current = watchMode ? [] : [firstName];
        send({
          type: 'CreateRoom',
          mapId,
          ...(rulesetId ? { rulesetId } : {}),
          ...(disasters !== undefined ? { disasters } : {}),
          ...(win ? { win } : {}),
        });
      },
      joinRoom(id, name) {
        const entering = id !== roomRef.current;
        if (entering) enterRoom(id);
        // Coming back to a room this browser already has seats in: reclaim
        // them instead of asking for a new one.
        const tokens = entering ? Object.values(loadTokens(id)) : [];
        if (tokens.length > 0) {
          for (const token of tokens) send({ type: 'JoinRoom', roomId: id, token });
          return;
        }
        send({ type: 'JoinRoom', roomId: id, name });
      },
      watchRoom(id) {
        if (id !== roomRef.current) enterRoom(id);
        send({ type: 'WatchRoom', roomId: id });
      },
      point(seat, plan, spot) {
        // Live only: a stale plan is not worth queueing while offline.
        const ws = wsRef.current;
        if (!roomRef.current || !ws || ws.readyState !== WebSocket.OPEN) return;
        ws.send(JSON.stringify({ type: 'Pointer', roomId: roomRef.current, seat, plan, ...(spot ? { spot } : {}) }));
      },
      leaveSeat(seat) {
        if (roomRef.current) {
          send({ type: 'LeaveSeat', roomId: roomRef.current, seat });
          dropToken(roomRef.current, seat);
        }
        setSeats((s) => s.filter((x) => x !== seat));
      },
      addBot(level) {
        if (roomRef.current) send({ type: 'AddBot', roomId: roomRef.current, ...(level ? { level } : {}) });
      },
      removeBot(seat) {
        if (roomRef.current) send({ type: 'RemoveBot', roomId: roomRef.current, seat });
      },
      startGame() {
        if (roomRef.current) send({ type: 'StartGame', roomId: roomRef.current });
      },
      quitGame() {
        const id = roomRef.current;
        if (!id) return;
        send({ type: 'QuitGame', roomId: id });
        dropTokens(id);
        enterRoom(null);
      },
      intent(action) {
        if (roomRef.current) send({ type: 'Intent', roomId: roomRef.current, action });
      },
      undo(seat) {
        if (roomRef.current) send({ type: 'Undo', roomId: roomRef.current, seat });
      },
      say(seat, text) {
        if (roomRef.current) send({ type: 'Chat', roomId: roomRef.current, seat, text });
      },
      leaveRoom() {
        if (watchMode && roomRef.current) send({ type: 'Unwatch' });
        enterRoom(null);
      },
      clearError() {
        setError(null);
      },
    }),
    [watchMode, pointer, status, roomId, room, game, canUndo, seats, error, chat, send, enterRoom],
  );
}
