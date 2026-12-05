// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import { describe, expect, it } from 'vitest';
import { autoStartFrom } from './tvStart';

const maps = ['demo-loop', 'big-map'];
const rules = ['classic', 'house'];

describe('autoStartFrom', () => {
  it('only starts a room when asked', () => {
    expect(autoStartFrom('', maps, rules)).toBeNull();
    expect(autoStartFrom('?map=big-map', maps, rules)).toBeNull();
  });

  it('defaults to the first map and rules, with disasters', () => {
    expect(autoStartFrom('?new', maps, rules)).toEqual({ mapId: 'demo-loop', rulesetId: 'classic', disasters: true });
  });

  it('takes the map, rules and disasters from the address', () => {
    expect(autoStartFrom('?new&map=big-map&rules=house&disasters=off', maps, rules)).toEqual({
      mapId: 'big-map',
      rulesetId: 'house',
      disasters: false,
    });
  });

  it('falls back for unknown maps and rules, and waits for the map list', () => {
    expect(autoStartFrom('?new&map=nope&rules=nope', maps, rules)).toEqual({
      mapId: 'demo-loop',
      rulesetId: 'classic',
      disasters: true,
    });
    expect(autoStartFrom('?new', [], rules)).toBeNull();
  });
});
