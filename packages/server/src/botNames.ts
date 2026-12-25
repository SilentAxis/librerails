// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

/**
 * Names for computer players: made-up railway folk. No two share a word, so
 * that in the chat a first name or a nickname is enough to say who is meant.
 */
export const BOT_NAMES: readonly string[] = [
  'Boxcar Betty',
  'Diesel Dan',
  'Caboose Carl',
  'Whistlestop Wilma',
  'Semaphore Sam',
  'Switchyard Suzy',
  'Turntable Tom',
  'Locomotive Lou',
  'Trestle Tess',
  'Sleeper Stan',
  'Firebox Fiona',
  'Handcar Hank',
  'Junction June',
  'Narrow-Gauge Ned',
  'Piston Pete',
  'Roundhouse Rosie',
  'Smokestack Sid',
  'Timetable Tilly',
  'Flatcar Fred',
  'Gandy Gus',
  'Mainline Mabel',
  'Ballast Bob',
  'Cowcatcher Cleo',
  'Viaduct Vera',
];

/** A name nobody in the room has, at random; numbered ones if they ever run out. */
export function pickBotName(taken: readonly string[], random: () => number): string {
  const used = new Set(taken.map((n) => n.toLowerCase()));
  const free = BOT_NAMES.filter((n) => !used.has(n.toLowerCase()));
  if (free.length > 0) return free[Math.floor(random() * free.length)]!;
  let n = 1;
  while (used.has(`computer ${n}`)) n++;
  return `Computer ${n}`;
}
