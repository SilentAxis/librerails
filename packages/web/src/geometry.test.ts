// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import { describe, expect, it } from 'vitest';
import { readWheel, type WheelInput } from './geometry';

const wheel = (w: Partial<WheelInput>): WheelInput => ({
  deltaX: 0,
  deltaY: 0,
  deltaMode: 0,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  ...w,
});

describe('readWheel', () => {
  it('pans on a touchpad two-finger scroll', () => {
    expect(readWheel(wheel({ deltaY: 12 }), false)).toEqual({ intent: { kind: 'pan', dx: -0, dy: -12 }, touchpad: true });
    expect(readWheel(wheel({ deltaX: 30, deltaY: 4 }), false).intent).toEqual({ kind: 'pan', dx: -30, dy: -4 });
    expect(readWheel(wheel({ deltaY: 2.5 }), false).intent.kind).toBe('pan');
  });

  it('keeps panning through a fast touchpad flick', () => {
    expect(readWheel(wheel({ deltaY: 120 }), true).intent).toEqual({ kind: 'pan', dx: -0, dy: -120 });
  });

  it('zooms on a mouse wheel notch', () => {
    const r = readWheel(wheel({ deltaY: 100 }), false);
    expect(r.touchpad).toBe(false);
    expect(r.intent.kind).toBe('zoom');
    if (r.intent.kind === 'zoom') expect(r.intent.factor).toBeLessThan(1);
    expect(readWheel(wheel({ deltaY: -3, deltaMode: 1 }), false).intent.kind).toBe('zoom');
    // A notch on a scaled (e.g. 150%) display is not a whole number of pixels.
    expect(readWheel(wheel({ deltaY: 199.99999439 }), false).intent.kind).toBe('zoom');
  });

  it('zooms on a pinch (ctrl+wheel), in bounded steps', () => {
    const r = readWheel(wheel({ deltaY: -8, ctrlKey: true }), true);
    expect(r.intent.kind).toBe('zoom');
    if (r.intent.kind === 'zoom') expect(r.intent.factor).toBeGreaterThan(1);
    const big = readWheel(wheel({ deltaY: 500, ctrlKey: true }), false).intent;
    if (big.kind === 'zoom') expect(big.factor).toBeGreaterThan(0.5);
  });

  it('pans sideways with shift+wheel', () => {
    expect(readWheel(wheel({ deltaY: 100, shiftKey: true }), false).intent).toEqual({ kind: 'pan', dx: -100, dy: 0 });
  });
});
