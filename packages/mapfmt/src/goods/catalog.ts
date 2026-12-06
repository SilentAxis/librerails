// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors
//
// The goods LibreRails suggests for real-world maps (content licensed
// CC-BY-SA-4.0). A map may use any other name too: these are only the ones
// the regional table below draws from, so a map made from it reads the same.

export type GoodsCategory = 'crops' | 'livestock' | 'food' | 'forest' | 'mining' | 'energy' | 'industry' | 'services';

export interface GoodsInfo {
  readonly name: string;
  readonly category: GoodsCategory;
}

const group = (category: GoodsCategory, names: readonly string[]): GoodsInfo[] =>
  names.map((name) => ({ name, category }));

export const GOODS: readonly GoodsInfo[] = [
  ...group('crops', [
    'Wheat', 'Corn', 'Soybeans', 'Rice', 'Cotton', 'Sugar', 'Potatoes', 'Tobacco', 'Fruit', 'Citrus',
    'Vegetables', 'Coffee', 'Tea', 'Cocoa', 'Olives', 'Spices', 'Jute', 'Peanuts', 'Flowers', 'Palm Oil',
    'Rubber', 'Cork',
  ]),
  ...group('livestock', ['Cattle', 'Pork', 'Wool', 'Dairy', 'Poultry']),
  ...group('food', ['Fish', 'Wine', 'Beer', 'Whisky', 'Tequila']),
  ...group('forest', ['Timber', 'Paper']),
  ...group('mining', [
    'Coal', 'Iron Ore', 'Copper', 'Gold', 'Silver', 'Nickel', 'Bauxite', 'Uranium', 'Potash', 'Phosphate',
    'Salt', 'Marble', 'Tin', 'Diamonds', 'Platinum', 'Cobalt', 'Gems',
  ]),
  ...group('energy', ['Oil', 'Natural Gas']),
  ...group('industry', [
    'Steel', 'Aluminum', 'Machinery', 'Cars', 'Chemicals', 'Textiles', 'Electronics', 'Aircraft', 'Ships',
  ]),
  ...group('services', ['Finance']),
];

const BY_NAME = new Map(GOODS.map((g) => [g.name, g]));

/** The catalogue entry for a good, if it is one of ours. */
export function goodsInfo(name: string): GoodsInfo | undefined {
  return BY_NAME.get(name);
}
