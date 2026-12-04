// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import { lazy, Suspense, useEffect, useState } from 'react';
import { Game, GameMenu } from './Game';
import { Home, RoomLobby } from './Lobby';
import { useGameConnection } from './net';
import { TV_PATH, TvScreen } from './Tv';

// The editor and its geography code load only when it is opened.
const EDITOR_PATH = '/editor';
const MapEditor = lazy(() => import('./Editor').then((m) => ({ default: m.MapEditor })));

export function App() {
  // /tv is the shared screen: it watches a room and never takes a seat.
  return location.pathname === TV_PATH ? <TvScreen /> : <PlayApp />;
}

function PlayApp() {
  const conn = useGameConnection();
  // The map editor lives at /editor, so a reload or a bookmark opens it again.
  // (The # part of the address is the room code of an invite link.)
  const [editing, setEditing] = useState(() => location.pathname === EDITOR_PATH);
  useEffect(() => {
    const onPop = () => setEditing(location.pathname === EDITOR_PATH);
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  const openEditor = (on: boolean, playMap?: string) => {
    history.pushState(null, '', on ? EDITOR_PATH : playMap ? `/?map=${encodeURIComponent(playMap)}` : '/');
    setEditing(on);
  };

  const statusLabel =
    conn.status === 'connected' ? 'online' : conn.status === 'connecting' ? 'connecting…' : 'reconnecting…';

  let body;
  if (!conn.roomId && editing) {
    body = (
      <Suspense fallback={<main className="screen muted">Loading the map editor…</main>}>
        <MapEditor onClose={() => openEditor(false)} onPlay={(id) => openEditor(false, id)} />
      </Suspense>
    );
  } else if (!conn.roomId) body = <Home conn={conn} onMakeMap={() => openEditor(true)} />;
  else if (conn.game) body = <Game conn={conn} game={conn.game} />;
  else body = <RoomLobby conn={conn} />;

  return (
    <div className="app">
      <header>
        <h1>LibreRails</h1>
        {conn.roomId && <span className="tag">Room {conn.roomId}</span>}
        {!!conn.room?.watchers && (
          <span className="tag tv-tag" title="A shared screen shows this game">
            on TV
          </span>
        )}
        {!conn.roomId && editing && <span className="tag">Map editor</span>}
        <span className="conn" title={statusLabel}>
          <span className={`dot ${conn.status === 'connected' ? 'connected' : conn.status === 'connecting' ? 'connecting' : 'disconnected'}`} />
          <span className="conn-label">{statusLabel}</span>
        </span>
        {conn.game && <GameMenu conn={conn} />}
      </header>
      {!conn.game && conn.error && (
        <div className="banner" role="alert" onClick={conn.clearError}>
          {conn.error}
        </div>
      )}
      {body}
    </div>
  );
}
