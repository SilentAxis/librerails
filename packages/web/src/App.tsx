// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import { useEffect, useRef, useState } from 'react';
import { areAdjacent, asPlayerId, sameCoord, segmentKey } from '@librerails/core';
import type { Action, Coord, GameState, Milepost } from '@librerails/core';

type ServerMessage =
  | { type: 'StateSync'; state: GameState }
  | { type: 'Error'; error: string };

const TERRAIN_FILL: Record<string, string> = {
  plain: '#2f6b3a',
  forest: '#1f5130',
  hill: '#6b5a2f',
  mountain: '#5a5a62',
  alpine: '#8a8f99',
  water: '#1f4a6b',
};

const toXY = (c: Coord): { x: number; y: number } => ({
  x: 80 + c.q * 72 + c.r * 36,
  y: 80 + c.r * 64,
});

export function App() {
  const wsRef = useRef<WebSocket | null>(null);
  const [state, setState] = useState<GameState | null>(null);
  const [status, setStatus] = useState<'connecting' | 'connected' | 'disconnected'>('connecting');
  const [error, setError] = useState<string | null>(null);
  const [me, setMe] = useState('p1');
  const [selected, setSelected] = useState<Coord | null>(null);

  useEffect(() => {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${location.host}/ws`);
    wsRef.current = ws;
    ws.onopen = () => setStatus('connected');
    ws.onclose = () => setStatus('disconnected');
    ws.onmessage = (ev) => {
      let msg: ServerMessage;
      try {
        msg = JSON.parse(String(ev.data)) as ServerMessage;
      } catch {
        return;
      }
      if (msg.type === 'StateSync') {
        setState(msg.state);
        setError(null);
      } else if (msg.type === 'Error') {
        setError(msg.error);
      }
    };
    return () => ws.close();
  }, []);

  function send(action: Action): void {
    wsRef.current?.send(JSON.stringify({ type: 'Intent', action }));
  }

  function onMilepostClick(c: Coord): void {
    if (!state) return;
    if (!selected) {
      setSelected(c);
      return;
    }
    if (sameCoord(selected, c)) {
      setSelected(null);
      return;
    }
    if (areAdjacent(selected, c)) {
      send({ type: 'BUILD_TRACK', player: asPlayerId(me), a: selected, b: c });
    }
    setSelected(null);
  }

  const activePlayer = state ? state.players[state.turn.player] : undefined;
  const myTurn = activePlayer?.id === asPlayerId(me);
  const mine = state?.players.find((p) => p.id === asPlayerId(me));
  const colorOf = (owner: string): string =>
    state?.players.find((p) => p.id === owner)?.color ?? '#888';

  return (
    <div className="app">
      <header>
        <h1>LibreRails</h1>
        <span className="tag">crayon-rails · open · AGPL</span>
        <span style={{ marginLeft: 'auto' }}>
          <span className={`dot ${status}`} />
          {status}
        </span>
      </header>

      <div className="board">
        {state ? (
          <svg width={720} height={560} role="img" aria-label="game board">
            {/* track */}
            {state.track.map((seg) => {
              const a = toXY(seg.a);
              const b = toXY(seg.b);
              return (
                <line
                  key={segmentKey(seg.a, seg.b)}
                  x1={a.x}
                  y1={a.y}
                  x2={b.x}
                  y2={b.y}
                  stroke={colorOf(seg.owner)}
                  strokeWidth={5}
                  strokeLinecap="round"
                />
              );
            })}
            {/* mileposts */}
            {state.board.mileposts.map((m: Milepost) => {
              const { x, y } = toXY(m.coord);
              const isCity = Boolean(m.city);
              const isSel = selected && sameCoord(selected, m.coord);
              const r = isCity ? (m.city?.size === 'major' ? 14 : m.city?.size === 'medium' ? 11 : 9) : 6;
              return (
                <g key={`${m.coord.q},${m.coord.r}`} onClick={() => onMilepostClick(m.coord)} style={{ cursor: 'pointer' }}>
                  <circle
                    cx={x}
                    cy={y}
                    r={r}
                    fill={TERRAIN_FILL[m.terrain] ?? '#444'}
                    stroke={isSel ? '#4aa3ff' : m.city?.great ? '#ffd166' : '#0b0e13'}
                    strokeWidth={isSel ? 3 : m.city?.great ? 3 : 1.5}
                  />
                  {isCity && m.city && (
                    <>
                      <text x={x} y={y - r - 5} fill="#e6edf3" fontSize={12} textAnchor="middle">
                        {m.city.name}
                      </text>
                      {m.city.produces.length > 0 && (
                        <text x={x} y={y + r + 12} fill="#9aa7b4" fontSize={10} textAnchor="middle">
                          {m.city.produces.join(', ')}
                        </text>
                      )}
                    </>
                  )}
                </g>
              );
            })}
          </svg>
        ) : (
          <div style={{ padding: 24, color: '#9aa7b4' }}>Waiting for game state…</div>
        )}
      </div>

      <aside>
        {state && (
          <>
            <div>
              Turn: <span className="phase">{state.turn.phase}</span> · building spent{' '}
              {state.turn.spentThisTurn}/{state.ruleset.buildBudgetPerTurn}
            </div>

            {state.players.map((p, i) => (
              <div key={p.id} className={`player${i === state.turn.player ? ' active' : ''}`}>
                <div className="name">
                  <span className="swatch" style={{ background: p.color }} />
                  {p.name}
                </div>
                <div className="stats">
                  ${p.cash} · {p.hand.length} cards · train tier {p.train.tier}
                </div>
              </div>
            ))}

            <div className="row">
              <label htmlFor="me">Control:</label>
              <select id="me" value={me} onChange={(e) => setMe(e.target.value)}>
                {state.players.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="row">
              <button disabled={!myTurn} onClick={() => send({ type: 'END_PHASE', player: asPlayerId(me) })}>
                End phase
              </button>
            </div>

            {error && <div className="error">{error}</div>}

            {mine && (
              <div style={{ marginTop: 14 }}>
                <div style={{ fontWeight: 600, marginBottom: 6 }}>Your contracts</div>
                {mine.hand.length === 0 && <div className="hint">No contracts dealt.</div>}
                {mine.hand.map((card) => (
                  <div key={card.id} className="player" style={{ padding: '8px 10px' }}>
                    {card.offers.map((o, idx) => (
                      <div key={idx} className="stats" style={{ color: 'var(--text)' }}>
                        {o.commodity} → {o.city} <span style={{ color: 'var(--accent)' }}>${o.payout}</span>
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            )}

            <div className="hint">
              Click a city, then an adjacent milepost, to build track (build phase only).
              Hot-seat: switch “Control” to play the other side.
            </div>
          </>
        )}
      </aside>
    </div>
  );
}
