// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import { useEffect, useState, type FormEvent } from 'react';
import { tvUrl, type GameConnection } from './net';
import { BOT_LEVELS, RULESETS, rulesetById } from '@librerails/core';
import type { BotLevel, GreatCityCount } from '@librerails/core';
import { useWinGoal, WinSettings, winSummary } from './WinSettings';

export const LEVEL_NAME: Record<BotLevel, string> = { easy: 'Easy', normal: 'Normal', hard: 'Hard' };

const NAME_KEY = 'librerails:name';
const DISASTERS_KEY = 'librerails:disasters';

export interface MapInfo {
  readonly id: string;
  readonly name: string;
  readonly imported?: boolean;
  readonly custom?: boolean;
  readonly author?: string;
  readonly greatCities?: GreatCityCount;
}

export function useMaps(): MapInfo[] {
  const [maps, setMaps] = useState<MapInfo[]>([]);
  useEffect(() => {
    void fetch('/api/maps')
      .then((r) => (r.ok ? r.json() : []))
      .then((m: MapInfo[]) => setMaps(m))
      .catch(() => setMaps([]));
  }, []);
  return maps;
}

function useSavedName(): [string, (n: string) => void] {
  const [name, setName] = useState(() => localStorage.getItem(NAME_KEY) ?? '');
  return [
    name,
    (n: string) => {
      setName(n);
      localStorage.setItem(NAME_KEY, n);
    },
  ];
}

/** No room yet: create one or join by code. */
export function Home({ conn, onMakeMap }: { conn: GameConnection; onMakeMap: () => void }) {
  const maps = useMaps();
  const [name, setName] = useSavedName();
  // A link (or the editor's "Play it") can name the map: /?map=<id>.
  const [mapId, setMapId] = useState(() => new URLSearchParams(location.search).get('map') ?? '');
  const [code, setCode] = useState('');
  const chosenMap = (maps.some((m) => m.id === mapId) && mapId) || maps[0]?.id || '';
  const ownMaps = maps.filter((m) => !m.custom);
  const playerMaps = maps.filter((m) => m.custom);
  const [rulesetId, setRulesetId] = useState(RULESETS[0]!.id!);
  const [disasters, setDisasters] = useState(() => localStorage.getItem(DISASTERS_KEY) !== 'off');
  const goal = useWinGoal(rulesetId);
  const validName = name.trim().length > 0;
  const validCode = /^[A-Za-z0-9]{6}$/.test(code.trim());

  const create = (e: FormEvent) => {
    e.preventDefault();
    if (validName && chosenMap) conn.createRoom(chosenMap, name.trim(), rulesetId, disasters, goal.win);
  };
  const join = (e: FormEvent) => {
    e.preventDefault();
    if (validName && validCode) conn.joinRoom(code.trim().toUpperCase(), name.trim());
  };

  return (
    <main className="screen">
      <section className="card">
        <h2>Play LibreRails</h2>
        <label className="field">
          <span>Your name</span>
          <input
            value={name}
            maxLength={32}
            autoComplete="nickname"
            enterKeyHint="done"
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Ada"
          />
        </label>

        <form onSubmit={create} className="stack">
          <h3>New game</h3>
          <label className="field">
            <span>Map</span>
            <select value={chosenMap} onChange={(e) => setMapId(e.target.value)}>
              {ownMaps.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                  {m.imported ? ' (imported, your file)' : ''}
                </option>
              ))}
              {playerMaps.length > 0 && (
                <optgroup label="Made by players">
                  {playerMaps.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                      {m.author ? ` by ${m.author}` : ''}
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
          </label>
          <label className="field">
            <span>Rules</span>
            <select value={rulesetId} onChange={(e) => setRulesetId(e.target.value)}>
              {RULESETS.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
          </label>
          <WinSettings goal={goal} rulesetId={rulesetId} map={maps.find((m) => m.id === chosenMap)?.greatCities} />
          <label className="check">
            <input
              type="checkbox"
              checked={disasters}
              onChange={(e) => {
                setDisasters(e.target.checked);
                localStorage.setItem(DISASTERS_KEY, e.target.checked ? 'on' : 'off');
              }}
            />
            Disasters to suit the map: floods, strikes, blizzards where it snows, outbreaks in the tropics
          </label>
          {maps.find((m) => m.id === chosenMap)?.imported && (
            <p className="notice" role="note">
              This map was imported from a file you own. It stays on this server for your own games and is never
              shared or redistributed by LibreRails.
            </p>
          )}
          <button type="submit" disabled={!validName || !chosenMap}>
            Create room
          </button>
        </form>

        <form onSubmit={join} className="stack">
          <h3>Join a friend</h3>
          <label className="field">
            <span>Room code</span>
            <input
              value={code}
              maxLength={6}
              autoCapitalize="characters"
              autoCorrect="off"
              spellCheck={false}
              enterKeyHint="go"
              onChange={(e) => setCode(e.target.value.toUpperCase())}
              placeholder="ABC234"
              className="code"
            />
          </label>
          <button type="submit" disabled={!validName || !validCode}>
            Join room
          </button>
        </form>

        <div className="stack">
          <h3>Make a map</h3>
          <p className="hint">Lay out a board from any real region, or paint one from scratch, with your own contracts.</p>
          <button type="button" className="secondary" onClick={onMakeMap}>
            Open the map editor
          </button>
        </div>
      </section>
    </main>
  );
}

/** In a room that has not started yet. */
export function RoomLobby({ conn }: { conn: GameConnection }) {
  const maps = useMaps();
  const [name] = useSavedName();
  const [joinName, setJoinName] = useState(name);
  const [localName, setLocalName] = useState('');
  const [copied, setCopied] = useState(false);
  const [botLevel, setBotLevel] = useState<BotLevel>('normal');
  const room = conn.room;
  if (!room) return <main className="screen"><div className="card">Loading room…</div></main>;

  const inviteUrl = `${location.origin}${location.pathname}#${room.id}`;
  const holdsHost = room.host !== null && conn.seats.includes(room.host);
  const full = room.seats.length >= room.maxSeats;

  const share = async () => {
    const data = { title: 'LibreRails', text: `Join my LibreRails game: room ${room.id}`, url: inviteUrl };
    if (navigator.share) {
      try {
        await navigator.share(data);
        return;
      } catch {
        /* cancelled: fall back to copying */
      }
    }
    try {
      await navigator.clipboard.writeText(inviteUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* clipboard blocked: the code is on screen */
    }
  };

  return (
    <main className="screen">
      <section className="card">
        <div className="room-head">
          <div>
            <div className="muted">Room</div>
            <div className="room-code">{room.id}</div>
            <div className="muted">
              Rules: {rulesetById(room.rulesetId).name}; disasters {room.disasters ? 'on' : 'off'}
            </div>
            <div className="muted">To win: {winSummary(room, maps.find((m) => m.id === room.mapId)?.greatCities)}</div>
          </div>
          <button type="button" className="secondary" onClick={() => void share()}>
            {copied ? 'Link copied' : 'Invite'}
          </button>
        </div>

        <h3>
          Players <span className="muted">({room.seats.length}/{room.maxSeats})</span>
        </h3>
        <ul className="seats">
          {room.seats.map((s) => {
            const mine = conn.seats.includes(s.id);
            return (
              <li key={s.id}>
                <span className="swatch" style={{ background: s.color }} />
                <span className="grow">
                  {s.name}
                  {s.id === room.host && <span className="badge">host</span>}
                  {s.bot && <span className="badge bot">computer · {LEVEL_NAME[s.botLevel ?? 'normal'].toLowerCase()}</span>}
                  {mine && <span className="badge mine">you</span>}
                </span>
                {!s.bot && (
                  <span className={`dot ${s.connected ? 'connected' : 'disconnected'}`} title={s.connected ? 'online' : 'offline'} />
                )}
                {mine && (
                  <button type="button" className="ghost" onClick={() => conn.leaveSeat(s.id)}>
                    Leave
                  </button>
                )}
                {s.bot && holdsHost && (
                  <button type="button" className="ghost" onClick={() => conn.removeBot(s.id)} aria-label={`Remove ${s.name}`}>
                    Remove
                  </button>
                )}
              </li>
            );
          })}
        </ul>

        {conn.seats.length === 0 ? (
          <form
            className="row-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (joinName.trim()) conn.joinRoom(room.id, joinName.trim());
            }}
          >
            <input value={joinName} maxLength={32} onChange={(e) => setJoinName(e.target.value)} placeholder="Your name" />
            <button type="submit" disabled={!joinName.trim() || full}>
              Take a seat
            </button>
          </form>
        ) : (
          <form
            className="row-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (localName.trim()) {
                conn.joinRoom(room.id, localName.trim());
                setLocalName('');
              }
            }}
          >
            <input
              value={localName}
              maxLength={32}
              onChange={(e) => setLocalName(e.target.value)}
              placeholder="Add a player on this device"
            />
            <button type="submit" className="secondary" disabled={!localName.trim() || full}>
              Add
            </button>
          </form>
        )}
        {holdsHost && (
          <div className="row-form">
            <select value={botLevel} onChange={(e) => setBotLevel(e.target.value as BotLevel)} aria-label="Computer level">
              {BOT_LEVELS.map((l) => (
                <option key={l} value={l}>
                  {LEVEL_NAME[l]}
                </option>
              ))}
            </select>
            <button type="button" className="secondary" onClick={() => conn.addBot(botLevel)} disabled={full}>
              Add computer player
            </button>
          </div>
        )}
        <p className="hint">
          Friends can join from their own phone or computer with the invite link. Players added on this device take
          turns here (hot-seat). Computer players take their turns on the server.
        </p>
        <p className="hint">
          {room.watchers > 0 ? (
            <>A TV is showing this room: everyone sees the board there.</>
          ) : (
            <>
              Play on a big screen: open <b>{tvUrl(room.id)}</b> on a computer or tablet connected to the TV (AirPlay
              works), and play from your phones.
            </>
          )}
        </p>

        <div className="actions">
          <button type="button" className="ghost" onClick={conn.leaveRoom}>
            Back
          </button>
          {holdsHost ? (
            <button type="button" onClick={conn.startGame} disabled={room.seats.length < 1}>
              Start game
            </button>
          ) : (
            <span className="muted">Waiting for the host to start…</span>
          )}
        </div>
      </section>
    </main>
  );
}
