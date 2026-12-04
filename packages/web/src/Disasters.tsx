// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

/**
 * Disasters in a game: a card that announces each one as it strikes, and a
 * strip of the ones still in force (tap one to look at its area).
 */

import { useEffect, useRef, useState } from 'react';
import { describeDisaster, DISASTER_NAMES } from '@librerails/core';
import type { ActiveDisaster, Coord, GameState, PlayerId } from '@librerails/core';
import { DISASTER_COLOR } from './Board';

const keyOf = (a: ActiveDisaster): string => `${a.cardId}/${a.drawnBy}`;

function nameOf(game: GameState, id: PlayerId, mine: readonly string[]): string {
  if (mine.length === 1 && mine[0] === id) return 'you';
  return game.players.find((p) => p.id === id)?.name ?? 'someone';
}

/** How long it lasts, said plainly. */
function until(game: GameState, a: ActiveDisaster, mine: readonly string[]): string {
  const who = nameOf(game, a.drawnBy, mine);
  return who === 'you' ? 'Until your next turn.' : `Until ${who}’s next turn.`;
}

/** What it did when it struck: track lost and trains derailed. */
function aftermath(game: GameState, a: ActiveDisaster, mine: readonly string[]): string[] {
  const out: string[] = [];
  if (a.destroyed && a.destroyed.length > 0) {
    const by = new Map<PlayerId, number>();
    for (const t of a.destroyed) by.set(t.owner, (by.get(t.owner) ?? 0) + 1);
    const parts = [...by].map(([id, n]) => {
      const who = nameOf(game, id, mine);
      return `${n} of ${who === 'you' ? 'your' : `${who}’s`} bridge${n === 1 ? '' : 's'}`;
    });
    out.push(`Destroyed: ${parts.join(', ')}.`);
  } else if (a.disaster.kind === 'flood' || a.disaster.kind === 'conflict') {
    out.push('No bridges were hit.');
  }
  if (a.derailed && a.derailed.length > 0) {
    const who = a.derailed.map((id) => nameOf(game, id, mine));
    out.push(`Derailed: ${who.join(', ')}.`);
  } else if (a.disaster.kind === 'derailment' || a.disaster.kind === 'conflict') {
    out.push('No train was there.');
  }
  return out;
}

/** A card for each disaster as it strikes, one at a time, until dismissed. */
export function DisasterNews({
  game,
  mine,
  onLook,
  autoCloseMs,
}: {
  game: GameState;
  mine: readonly string[];
  onLook: (at: Coord) => void;
  /** A shared screen nobody touches: show each for this long, without buttons. */
  autoCloseMs?: number;
}) {
  const now = game.disasters ?? [];
  // Disasters already in force when the game was opened are not news.
  const seen = useRef<Set<string> | null>(null);
  if (seen.current === null) seen.current = new Set(now.map(keyOf));
  const [, bump] = useState(0);
  useEffect(() => {
    // Forget the ones that ended, so the same card can strike again later.
    const live = new Set(now.map(keyOf));
    for (const k of [...seen.current!]) if (!live.has(k)) seen.current!.delete(k);
  }, [now]);

  const fresh = now.find((a) => !seen.current!.has(keyOf(a)));
  const freshKey = fresh ? keyOf(fresh) : null;
  useEffect(() => {
    if (!freshKey || !autoCloseMs) return;
    const t = setTimeout(() => {
      seen.current!.add(freshKey);
      bump((n) => n + 1);
    }, autoCloseMs);
    return () => clearTimeout(t);
  }, [freshKey, autoCloseMs]);
  if (!fresh) return null;
  const { title, effect } = describeDisaster(fresh.disaster);
  const dismiss = () => {
    seen.current!.add(keyOf(fresh));
    bump((n) => n + 1);
  };
  return (
    <div
      className="disaster-news"
      role="alertdialog"
      aria-label={title}
      style={{ ['--disaster' as string]: DISASTER_COLOR[fresh.disaster.kind] }}
    >
      <div className="disaster-kind">{DISASTER_NAMES[fresh.disaster.kind]}</div>
      <h3>{title}</h3>
      <p>{effect}</p>
      {aftermath(game, fresh, mine).map((line) => (
        <p key={line} className="disaster-after">
          {line}
        </p>
      ))}
      <p className="hint">{until(game, fresh, mine)}</p>
      {!autoCloseMs && <div className="actions">
        <button
          type="button"
          className="secondary"
          onClick={() => {
            onLook(fresh.disaster.center);
            dismiss();
          }}
        >
          Show me
        </button>
        <button type="button" onClick={dismiss}>
          OK
        </button>
      </div>}
    </div>
  );
}

/** The disasters in force, and a derailed train's lost move. */
export function DisasterStrip({
  game,
  mine,
  derailedNow,
  onLook,
}: {
  game: GameState;
  mine: readonly string[];
  /** My train misses this move. */
  derailedNow: boolean;
  onLook: (at: Coord) => void;
}) {
  const now = game.disasters ?? [];
  if (now.length === 0 && !derailedNow) return null;
  return (
    <div className="disaster-strip">
      {derailedNow && <span className="disaster-chip derailed">Your train was derailed: no move this turn</span>}
      {now.map((a) => {
        const { title, effect } = describeDisaster(a.disaster);
        return (
          <button
            key={keyOf(a)}
            type="button"
            className="disaster-chip"
            style={{ ['--disaster' as string]: DISASTER_COLOR[a.disaster.kind] }}
            title={`${effect} ${until(game, a, mine)}`}
            onClick={() => onLook(a.disaster.center)}
          >
            {title}
          </button>
        );
      })}
    </div>
  );
}
