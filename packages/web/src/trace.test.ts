// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import { describe, expect, it } from 'vitest';
import { apply, fitTransform, twoPinTransform, unapply } from './trace';

const close = (a: { x: number; y: number }, b: { x: number; y: number }) => {
  expect(a.x).toBeCloseTo(b.x, 6);
  expect(a.y).toBeCloseTo(b.y, 6);
};

describe('placing a picture', () => {
  it('fits a picture inside a box, centred', () => {
    const m = fitTransform(200, 100, { x0: 0, y0: 0, x1: 100, y1: 100 });
    close(apply(m, { x: 0, y: 0 }), { x: 0, y: 25 });
    close(apply(m, { x: 200, y: 100 }), { x: 100, y: 75 });
  });

  it('takes two pinned places exactly where they were put', () => {
    const u1 = { x: 10, y: 20 };
    const u2 = { x: 110, y: 20 };
    const w1 = { x: 500, y: 500 };
    const w2 = { x: 500, y: 700 }; // turned a quarter, twice the size
    const m = twoPinTransform(u1, w1, u2, w2)!;
    close(apply(m, u1), w1);
    close(apply(m, u2), w2);
    close(apply(m, { x: 10, y: 120 }), { x: 300, y: 500 });
    close(unapply(m, { x: 300, y: 500 })!, { x: 10, y: 120 });
    expect(twoPinTransform(u1, w1, u1, w2)).toBeNull();
  });
});
