// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import { describe, expect, it } from 'vitest';
import { qrPath } from './qrPath';

describe('qrPath', () => {
  it('draws an invite link as a QR symbol', () => {
    const { size, d } = qrPath('https://rails.example.org/#ABC234');
    // Version 2 or 3 at level M: 25 or 29 modules a side.
    expect([25, 29]).toContain(size);
    // The top-left finder pattern starts with a row of seven dark modules.
    expect(d.startsWith('M0 0h7v1h-7z')).toBe(true);
  });

  it('is deterministic', () => {
    expect(qrPath('ABC234')).toEqual(qrPath('ABC234'));
  });
});
