// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import { describe, expect, it } from 'vitest';
import { BOT_NAMES, pickBotName } from './botNames.js';
import { LIMITS } from './protocol.js';

describe('bot names', () => {
  it('share no word, so one word tells who is meant', () => {
    const words = BOT_NAMES.flatMap((n) => n.toLowerCase().split(/[ -]/));
    expect(new Set(words).size).toBe(words.length);
    for (const n of BOT_NAMES) expect(n.length).toBeLessThanOrEqual(LIMITS.nameLength);
  });

  it('are picked at random from those not taken, whatever the case', () => {
    expect(pickBotName([], () => 0)).toBe(BOT_NAMES[0]);
    expect(pickBotName([], () => 0.999)).toBe(BOT_NAMES[BOT_NAMES.length - 1]);
    expect(pickBotName([BOT_NAMES[0]!.toUpperCase()], () => 0)).toBe(BOT_NAMES[1]);
  });

  it('never run out', () => {
    expect(pickBotName([...BOT_NAMES, 'Computer 1'], () => 0)).toBe('Computer 2');
  });
});
