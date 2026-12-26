// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

/**
 * The rules of one game in plain words, read from the game itself: its
 * numbers differ with the rules version, the map's size and the host's
 * choices, so nothing here is written down twice.
 */

import { DISASTER_NAMES, greatCitiesNeeded, isTrainUpgrade, terrainBuildCost, trainUpgradeCost, wealthGoal } from '@librerails/core';
import type { DisasterKind, GameState, Terrain } from '@librerails/core';
import { citiesPhrase } from './WinSettings';

export interface RuleSection {
  readonly title: string;
  readonly lines: readonly string[];
}

const DISASTER_RULE: Record<DisasterKind, string> = {
  blizzard: 'no building on tundra, mountain or alpine ground there, and trains cross it at half speed.',
  sandstorm: 'no building in the desert there, and no train may go into it.',
  flood: 'bridges there are washed away, and none may be built.',
  derailment: 'every train there loses a load and its next move.',
  strike: 'no goods are loaded or delivered at cities there.',
  conflict: 'bridges there are blown up and trains derail; no train may go in and no track may be built.',
  outbreak: 'no train may go into cities there; one already inside may load, deliver and leave.',
};

const PHASE = { build: 'build', move: 'move and handle cargo', transfer: 'handle cargo', end: '' } as const;

const list = (words: readonly string[]): string =>
  words.length < 2 ? (words[0] ?? '') : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** "Plain and forest $1", for the ground this map has, cheapest first. */
function groundCosts(game: GameState): string {
  const byCost = new Map<number, string[]>();
  const here = new Set<Terrain>(game.board.mileposts.map((m) => m.terrain));
  here.delete('water');
  for (const t of here) {
    const cost = Math.max(1, terrainBuildCost(game.ruleset, t));
    byCost.set(cost, [...(byCost.get(cost) ?? []), t.replace('-', ' ')]);
  }
  return capital([...byCost].sort(([a], [b]) => a - b).map(([cost, names]) => `${list(names.sort())} $${cost}`).join('; '));
}

export function gameRules(game: GameState, disastersOn: boolean): RuleSection[] {
  const r = game.ruleset;
  const great = game.board.mileposts.filter((m) => m.city?.great).map((m) => m.city!.name).sort();
  const needed = greatCitiesNeeded(game);
  const usesOthers = r.trackUseFee !== undefined;

  const winning = [
    `Join ${citiesPhrase(needed, great.length)} in one unbroken line of your own track, and hold $${wealthGoal(game)}.`,
    ...(great.length > 0 ? [`Great cities: ${list(great)}.`] : []),
    r.equalTurns
      ? 'It counts at the end of your turn. The round is then played out, and the finisher with the most cash wins.'
      : 'The first player to have both wins at once.',
    ...(r.equalTurns && r.winTieRaise ? [`If finishers tie on cash, the goal rises by $${r.winTieRaise} and play goes on.`] : []),
  ];

  const phases = (r.phases ?? (['build', 'move', 'transfer', 'end'] as const)).map((p) => PHASE[p]).filter(Boolean);
  const turn = [
    `Each turn: ${phases.join(', then ')}.`,
    ...(r.initialBuildTurns ? [`The first ${r.initialBuildTurns} rounds are building only.`] : []),
    `You hold ${r.handSize} contracts. Each delivery draws a new one.`,
    ...(r.discardHand ? ['Instead of a turn, you may trade in your whole hand for new contracts.'] : []),
  ];

  const c = r.cityCost;
  const limit = r.cityEntryLimit;
  const building = [
    `Spend up to $${r.buildBudgetPerTurn} a turn, on track and train upgrades together.`,
    `${groundCosts(game)}.`,
    ...(c ? [`Into a city: small $${c.small ?? 1}, medium $${c.medium ?? 1}, major $${c.major ?? 1}.`] : []),
    ...(r.riverCrossingCost ? [`Across a river: $${r.riverCrossingCost} more.`] : []),
    r.buildFrom === 'major-city' ? 'New track starts at any major city or your own track.' : 'Your first track starts at a city; after that, at your own track.',
    ...(r.majorCityBuildsPerTurn !== undefined ? [`At most ${r.majorCityBuildsPerTurn} segments a turn out of major cities.`] : []),
    ...(limit ? [`A small city takes track from ${limit.small ?? 'any number of'} players, a medium one from ${limit.medium ?? 'any number of'}.`] : []),
    ...(r.maxOwnSegmentsIntoCity !== undefined ? [`At most ${r.maxOwnSegmentsIntoCity} of your segments into one small or medium city.`] : []),
  ];

  const trains = [
    ...r.trainTiers.map((t) => {
      const from = r.trainTiers.filter((x) => isTrainUpgrade(x, t)).map((x) => ({ name: x.name, cost: trainUpgradeCost(x, t) }));
      const cheapest = Math.min(...from.map((x) => x.cost));
      const steps = from.filter((x) => x.cost === cheapest).map((x) => x.name);
      const price = from.length > 0 ? `; $${cheapest} from ${steps.join(' or ')}` : '; everyone starts with it';
      return `${t.name}: ${t.speed} mileposts a turn, ${t.capacity} loads${price}.`;
    }),
    ...(r.reverseOnlyAtCity ? ['A train may turn back only at a city.'] : []),
    usesOthers ? `Using another player’s track costs $${r.trackUseFee} a turn, paid to them.` : 'Trains run on their owner’s track only.',
  ];

  // The cards go back under the deck, so it always shows which kinds the map has.
  const kinds = new Set<DisasterKind>([
    ...game.demandDeck.flatMap((x) => (x.disaster ? [x.disaster.kind] : [])),
    ...(game.disasters ?? []).map((a) => a.disaster.kind),
  ]);
  const disasters =
    disastersOn && kinds.size > 0
      ? [
          'They come up among the contracts, strike around a city, and last until the next turn of the player who drew them.',
          ...(Object.keys(DISASTER_RULE) as DisasterKind[]).filter((k) => kinds.has(k)).map((k) => `${DISASTER_NAMES[k]}: ${DISASTER_RULE[k]}`),
        ]
      : ['Off in this game.'];

  return [
    { title: 'Winning', lines: winning },
    { title: 'Your turn', lines: turn },
    { title: 'Building', lines: building },
    { title: 'Trains', lines: trains },
    { title: 'Disasters', lines: disasters },
  ];
}
