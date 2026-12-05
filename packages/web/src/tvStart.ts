// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

/**
 * The shared screen's auto-start link: `/tv?new` creates a room as soon as the
 * page opens, so a screen nobody can click on (a browser launched from Steam
 * and streamed to a TV, a kiosk) goes straight to the join code.
 *
 * Optional: `map=<id>`, `rules=<id>`, `disasters=off`.
 */

export interface AutoStart {
  readonly mapId: string;
  readonly rulesetId: string;
  readonly disasters: boolean;
}

/**
 * What to create for this address, or null when it does not ask for a new
 * room. Unknown maps and rules fall back to the first on offer; with no maps
 * known yet there is nothing to create.
 */
export function autoStartFrom(
  search: string,
  mapIds: readonly string[],
  rulesetIds: readonly string[],
): AutoStart | null {
  const q = new URLSearchParams(search);
  if (!q.has('new') || mapIds.length === 0 || rulesetIds.length === 0) return null;
  const map = q.get('map');
  const rules = q.get('rules');
  return {
    mapId: map && mapIds.includes(map) ? map : mapIds[0]!,
    rulesetId: rules && rulesetIds.includes(rules) ? rules : rulesetIds[0]!,
    disasters: !['off', '0', 'false', 'no'].includes((q.get('disasters') ?? '').toLowerCase()),
  };
}
