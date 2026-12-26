# LibreRails Rules (working spec)

This is LibreRails' **own** description of the crayon-rail mechanics it implements.
It is original wording written for this project. It is a living spec that the
`core` engine is built against — not a copy of any publisher's rulebook.

## Rules versions

Crayon-rail games have been published in several editions whose rules differ in
details. LibreRails keeps each as a **rules version** (`RULESETS` in
`packages/core/src/ruleset.ts`), chosen when a room is created:

| id | name | summary |
| --- | --- | --- |
| `classic` | Classic (v1) | the classic rules described below; the default |
| `classic-fast` | Classic (v1), fast trains | the same, with every train faster (12 and 16 mileposts) |
| `house` | LibreRails house rules | the original LibreRails rules in the rest of this document |

A version is data: numbers plus optional rule switches. A rule a version
leaves out behaves as in the house rules, so a new edition is added by
listing what it changes.

### Classic (v1)

**Big maps.** The $50 start and $20 build limit below suit maps where a long
haul is about 32 mileposts. Where goods travel farther, both grow in
proportion, up to three times (a map with hauls twice as long starts everyone
with $100 and lets them build $40 a turn). Contracts the
game makes up pay more there too, unless the map sets its own payouts. Smaller
maps keep the usual amounts.

**The win.** The host may set the cash it takes to win ($150 to $500) and ask
for all of the map's great cities, or all but one. Standard is the number
below, however many more the map has; on a big map (one where the amounts above
grow) it is never more than all but one. The setup screen shows what each choice
comes to on the chosen map. Only great cities that track can join count.

**Turn order.** Everyone starts with $50, a Freight and three demand cards.
The player holding the single biggest payout goes first. The first two rounds
are building only: round one runs in seat order, round two runs back the
other way (the last player builds twice in a row), and after that play goes
round in seat order again. A normal turn is **operate, then build**:

1. **Move and handle cargo.** Run the train up to its speed. At any city on
   the way, load, deliver or drop cargo as often as you like; none of that
   uses up movement. The train may only turn back at a city.
2. **Build.** Spend up to $20, on track and a train upgrade together.

Instead of a turn, a player may trade in the whole hand: discard all three
cards and draw three new ones. That uses up the turn.

**Building.** New track may start at any major city, or at any milepost the
player has already built to. Each segment costs the milepost it is built to:

| building to | cost |
| --- | --- |
| clear milepost, hot or cold desert | $1 |
| mountain, tundra | $2 |
| small or medium city | $3 |
| major city | $5 |
| across a river | +$2 |

At most two segments a turn may be built out of major cities (building
into them is not limited). A small city takes track from at most two
players and a medium city from at most three, and no player may build more
than three segments into one of them. Only one segment may join any two
mileposts.

**Running on others' track.** A train may use other players' track for $4
a turn to each owner whose track it uses, paid to that owner before using it.
This fee is separate from the $20 build limit.

**Upgrades.** Freight (9 mileposts, 2 loads) becomes Fast Freight (12, 2) or
Heavy Freight (9, 3) for $20; either becomes Superfreight (12, 3) for $20.

**Winning.** A player who, at the end of their turn, has one unbroken line
of track joining six major cities (or all of them, on a map with fewer) and
at least $250 cash has finished. The round is played out so everyone has the
same number of turns; then the finisher with the most cash wins. If finishers
tie on cash, the goal rises by $50 and play continues.

**Not yet implemented.** The edition's optional variants other than fast
trains; a city's
multi-milepost "belt" area; lake-channel crossings (the importer does not
find them yet); and the rule that track may never cut a player off from a
city it has the right to enter.

## Disasters

Every rule version can play with disasters; the host chooses when creating
the room (on by default). The set is LibreRails' own.

Disaster cards are shuffled into the contract deck, about one card in ten.
They are never dealt at the start. When a player draws one (after a
delivery, or when trading in their hand), it strikes at once, goes to the
bottom of the deck, and the player draws again until they get a contract.

Each card names a city and strikes the mileposts within a few steps of it.
It lasts until the turn of the player who drew it comes round again:

| disaster | what it does |
| --- | --- |
| Blizzard | No track may be built on tundra, mountain or alpine ground in the area; a train going into such a milepost uses two of its moves. |
| Sandstorm | No track may be built in hot or cold desert in the area, and no train may go into it. |
| Flood | Bridges (segments crossing a river) in the area are washed away; no bridge may be built there. |
| Derailment | Every train in the area loses a load and misses its owner's next move. |
| Strike | No goods are loaded or delivered at cities in the area. |
| Fighting | Bridges in the area are blown up and trains there derail; no train may go into the area and no track may be built in it. |
| Outbreak | Cities in the area are under quarantine: no train may go into one. A train already there may load, deliver and leave. |

Destroyed track is gone: its owner may build it again once the disaster is
over. A map only gets the disasters that fit it: blizzards near snowy
ground, sandstorms near desert, floods near bridges, outbreaks in the tropics.
On a map made from real geography, mountains within 30 degrees of the equator
do not count as snowy; tundra always does. Maps without a place on the globe
(drawn by hand or imported) are taken to be temperate: they can have blizzards
but no outbreaks.

## House rules

The rest of this document describes the house rules.

### Overview

2–6 players each build a private rail network across a shared map, run a train to
haul commodities between cities, and fulfill delivery contracts for money. The
first player to connect the map's great cities and reach the wealth goal wins.

### The board

- The map is a grid of **mileposts** (nodes). Adjacent mileposts can be joined by
  a **track segment**.
- Each milepost has a **terrain**: plain, forest, hill, mountain, alpine, hot
  desert, cold desert, tundra, or water. Terrain sets the **cost to build** a segment reaching it.
- Some mileposts are **cities**, classified as *small*, *medium*, or *major*.
  Cities **produce** zero or more commodities and are where deliveries are made.
- A subset of major cities are the map's **great cities** used in the win
  condition.

### Setup

- Each player starts with a fixed amount of cash and an empty network.
- Each player draws a hand of **demand cards** (default: 3). A demand card lists
  one or more offers of the form *"deliver COMMODITY to CITY for $AMOUNT"*.
  A map may bring its own cards; otherwise they are generated, and an offer
  pays more the farther the city lies, over land, from where the good is made.
- Turn order is fixed; an optional initial-build phase may be used.

### A turn

Each turn has ordered phases:

1. **Build / upgrade.** Spend up to a per-turn **build budget** to add track
   segments adjacent to your existing network (or to a legal start). Pay the
   terrain cost of each milepost reached. A segment that crosses a river
   needs a **bridge**, which adds a surcharge (default: $2). Optionally spend
   to **upgrade your train** (faster, or larger capacity).
   An upgrade must never make the train slower or smaller: Freight (speed 9,
   2 loads) can become Fast Freight (12, 2) or Heavy Freight (9, 3), and
   either of those can only become Superfreight (12, 3). An upgrade costs the
   difference in price between the two trains ($20 a step by default).
2. **Move.** Move your train along track you own (or pay to use track owned by
   others, if that rule is enabled) up to your train's **speed** in mileposts.
   You may stop at any city on the way to load, deliver or drop cargo, then
   carry on with the mileposts you have left.
3. **Load / unload.** At a city, pick up commodities it produces (up to your
   train's capacity) and/or drop off commodities to satisfy a held demand.
4. **Deliver & redraw.** When a drop-off matches a demand card, collect the
   payout, discard that card, and draw a replacement.

**Dropping cargo.** At any city, during your move or after it, you may dump a
load you no longer want, for no payout. This frees room for a better load:
picking up goods on speculation, before you hold a demand for them, is a fair
strategy.

**Undo.** During your turn you may take back your actions one at a time,
moving back across phases if needed (for example, to undo a move and load
first). A delivery is final: it has drawn a new card. Undo never reaches into
an earlier turn.

### Economy

- **Building** costs money (terrain + surcharges).
- **Delivering** earns the demand card's payout.
- Running out of cash with debts due may force selling track / penalties
  (ruleset-configurable).

### Winning

A player wins at the end of a turn in which they both:
1. have connected at least **N great cities** (map-defined), and
2. hold at least the map's **wealth goal** in cash.

Exact numbers (starting cash, build budget, hand size, N, wealth goal, train
tiers, surcharges) are **parameters of the ruleset and the map**, so different
maps can tune the game. Defaults live in `core` and can be overridden per map.

## Design notes for the engine

- All randomness (card draws) goes through a single seeded RNG for deterministic
  replay.
- Every phase action is a typed engine **action**; the reducer validates legality
  and computes the next state. Illegal actions are rejected, never partially
  applied.
