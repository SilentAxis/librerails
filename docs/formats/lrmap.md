# LibreRails map format (`.lrmap`)

A map is one JSON document. The code that reads and writes it is
[`packages/mapfmt/src/lrmap.ts`](../../packages/mapfmt/src/lrmap.ts);
[`packages/mapfmt/maps/demo-loop.lrmap.json`](../../packages/mapfmt/maps/demo-loop.lrmap.json)
is a small complete example. Map content is licensed CC-BY-SA-4.0 unless the
file's `license` says otherwise.

## Top level

| field | required | meaning |
| --- | --- | --- |
| `format` | yes | always `"librerails-map"` |
| `version` | yes | format version, currently `1` |
| `id`, `name` | yes | stable id and display name |
| `license`, `attribution` | no | licence and credit for the map's content |
| `layout` | no | `"pointy"` (default) or `"flat"` hexes; drawing only |
| `mileposts` | yes | the board, see below |
| `features` | no | lines to draw: `coast`, `lake`, `river`, `border` |
| `trackLinks` | no | segment-specific water restrictions and grade costs |
| `demand` | no | the map's card set, see below |
| `geo` | no | where a real-world map lies on the globe, see below |

## Mileposts

`{ "q": 0, "r": 0, "terrain": "plain", "city": { … } }`: axial grid
coordinates, a terrain (`plain`, `forest`, `hill`, `mountain`, `alpine`,
`hot-desert`, `cold-desert`, `tundra`, `wetland`, `water`) and, for a city, `name`, `size` (`small`, `medium`, `major`),
`produces` (a list of goods) and `great` (counts toward the win). A city
bigger than one milepost repeats the same name on each of its mileposts.

## Track links (`trackLinks`)

Each entry has two adjacent milepost coordinates, `a` and `b`. The order is
irrelevant. `water: "blocked"` prevents construction across open water.
`water: "bridge"` uses the ruleset's bridge surcharge, charged once if a river
also crosses that link. An optional positive integer `gradeCost` adds to the
build cost in either direction. Include `water`, `gradeCost`, or both. Links
without an entry use their terrain and any river crossing as usual.

## Card set (`demand`)

Without `demand`, a game generates its contracts from the cities and what
they produce. With it, the map decides:

```json
"demand": {
  "cards": [
    { "id": "c1", "offers": [
      { "commodity": "Coal", "city": "Chicago", "payout": 24 },
      { "commodity": "Wine", "city": "Denver", "payout": 41 }
    ] }
  ],
  "generate": { "size": 60, "offersPerCard": 3, "minPayout": 8, "maxPayout": 55 }
}
```

- **`cards` only:** the deck is exactly these cards.
- **`generate` only:** a deck is generated with these settings.
- **Both:** the written cards, topped up with generated ones to
  `generate.size` cards in all.

Each written offer must name a city on the map and a good that some city on
the map produces, and pay a positive amount; card ids must be unique.

Generated offers send a good to a city that does not make it, and pay by
distance: the shortest land route, in mileposts, from the nearest city that
makes it. `generate` settings, all optional:

| setting | default | meaning |
| --- | --- | --- |
| `size` | two cards per city, at least 24 | cards in the deck |
| `offersPerCard` | 3 | offers on each card (1–6) |
| `minPayout`, `maxPayout` | 10, 48 | payout range; where long hauls are over 32 mileposts the default maximum grows in proportion, up to 144 |
| `perMilepost` | — | fixed payout per milepost; without it a long haul on this map (the longest tenth) pays about `maxPayout` |

Payouts vary by up to 10% either way, so equal distances do not all pay the
same.

## Real-world maps (`geo`)

Maps laid out from a real region by the map editor keep the grid they were
built on, so the editor can tell where any milepost lies on the globe (to
suggest goods for a new city, for instance). Games ignore it.

```json
"geo": { "lat0": 37, "lon0": -95.75, "spacingKm": 103, "originQ": 13, "originR": 0 }
```

Mileposts are `spacingKm` apart on a Lambert azimuthal equal-area projection
centred on `lat0, lon0` (degrees), whose centre lies at axial
`originQ, originR`. A milepost at `q, r` is
`x = spacingKm × ((q − originQ) + (r − originR) / 2)` km east and
`y = spacingKm × √3/2 × (r − originR)` km south of the centre.

## Suggested goods for real places

`suggestGoods(lat, lon)` in `@librerails/mapfmt` suggests what a city at a
real place could produce, from our own table of producing areas
([`goods/regions.ts`](../../packages/mapfmt/src/goods/regions.ts)), using the
names in [`goods/catalog.ts`](../../packages/mapfmt/src/goods/catalog.ts).
A map may use any other goods names too.
