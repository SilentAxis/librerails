// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import { Game, GameMenu } from './Game';
import { Home, RoomLobby } from './Lobby';
import { useGameConnection } from './net';

export function App() {
  const conn = useGameConnection();
  const statusLabel =
    conn.status === 'connected' ? 'online' : conn.status === 'connecting' ? 'connecting…' : 'reconnecting…';

  let body;
  if (!conn.roomId) body = <Home conn={conn} />;
  else if (conn.game) body = <Game conn={conn} game={conn.game} />;
  else body = <RoomLobby conn={conn} />;

  return (
    <div className="app">
      <header>
        <h1>LibreRails</h1>
        {conn.roomId && <span className="tag">Room {conn.roomId}</span>}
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
