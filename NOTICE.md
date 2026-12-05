# NOTICE

LibreRails
Copyright (C) 2026 The LibreRails contributors

This program is free software: you can redistribute it and/or modify it under the
terms of the GNU Affero General Public License as published by the Free Software
Foundation, either version 3 of the License, or (at your option) any later
version. See [`LICENSE`](LICENSE).

Bundled content assets (maps, art, text) are licensed CC-BY-SA-4.0 unless noted
otherwise; see [`docs/LICENSING.md`](docs/LICENSING.md).

## Third-party data

- **Natural Earth** (public domain, naturalearthdata.com): coastlines, lakes,
  rivers, borders and populated places, packed into
  `packages/web/public/geo/world.json` (and the detailed rivers, including the
  North America, Europe and Australia supplements, into `packages/web/public/geo/rivers.json`)
  by `scripts/pack-natural-earth.py`; country and state or province outlines
  into `packages/web/public/geo/regions.json` and the North America lake supplement
  into `packages/web/public/geo/lakes-na.json` the same way.
- **Wikipedia** (CC BY-SA 4.0, en.wikipedia.org): what each place produces is
  read from the Economy section (or opening and history) of its English
  Wikipedia article by `scripts/fetch-place-goods.py`. Only the names of goods
  are kept, in `scripts/data/place-goods.json` and the places in
  `world.json`; no article text is copied.
- **Terrain Tiles on AWS** (open data): the map editor fetches elevation tiles
  while it lays out a board; none are bundled. Their sources include SRTM,
  GMTED2010 and ETOPO1; maps made from them carry that credit.
- **Geospatial Ontario**: the generalized [Hudson Bay Lowlands ecozone boundary](https://geohub.lio.gov.on.ca/datasets/ecozone)
  is used to generate wetland terrain. Contains information licensed under the
  [Open Government Licence – Ontario](https://www.ontario.ca/page/open-government-licence-ontario).

## Independence / non-affiliation

LibreRails is an independent, clean-room implementation of the crayon-rail
board-game *genre*. It is not affiliated with, sponsored by, or endorsed by any
commercial publisher, and it incorporates no third-party game content, artwork,
rulebook text, or trademarks. Any references to compatibility with other games'
file formats are factual statements about interoperability for content you own;
see [`docs/IP-POLICY.md`](docs/IP-POLICY.md).
