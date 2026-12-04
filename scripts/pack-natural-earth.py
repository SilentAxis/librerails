# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (C) 2026 The LibreRails contributors
"""
Pack Natural Earth data (public domain, https://www.naturalearthdata.com) into
packages/web/public/geo/world.json, the geography the map editor builds
real-world boards from, and packages/web/public/geo/rivers.json, the detailed
rivers it adds when it has them.

Download these GeoJSON files (for example from
https://github.com/nvkelso/natural-earth-vector/tree/master/geojson) into one
folder, then run:

    python scripts/pack-natural-earth.py <folder> packages/web/public/geo/world.json

  ne_50m_land, ne_50m_lakes, ne_50m_rivers_lake_centerlines,
  ne_50m_admin_0_boundary_lines_land, ne_50m_admin_1_states_provinces_lines,
  ne_10m_populated_places_simple,
  ne_10m_rivers_lake_centerlines, ne_10m_rivers_north_america,
  ne_10m_rivers_europe, ne_10m_rivers_australia (the rivers.json files; any
  that are missing are left out)

rivers.json is written beside world.json. Each river line keeps Natural
Earth's scale rank (0 for the biggest rivers, up to 12 for the small ones in
the regional files), so the editor can choose how many to draw.

Coordinates are rounded to 0.01 degree (about 1 km) and stored as integers.
"""
import json
import os
import sys

src, out = sys.argv[1], sys.argv[2]
def load(n): return json.load(open(os.path.join(src, n + '.geojson'), encoding='utf8'))['features']
Q = 100  # units per degree: 0.01 degree
def ring(coords):
    flat, last = [], None
    for lon, lat, *_ in coords:
        p = (round(lon * Q), round(lat * Q))
        if p != last:
            flat += p; last = p
    return flat
def polys(feats):
    out = []
    for f in feats:
        g = f['geometry']
        if not g: continue
        ps = g['coordinates'] if g['type'] == 'MultiPolygon' else [g['coordinates']]
        for p in ps:
            rings = [ring(r) for r in p]
            rings = [r for r in rings if len(r) >= 8]
            if rings: out.append(rings)
    return out
def lines(feats, keep=lambda f: True):
    out = []
    for f in feats:
        g = f['geometry']
        if not g or not keep(f): continue
        ls = g['coordinates'] if g['type'] == 'MultiLineString' else [g['coordinates']]
        for l in ls:
            r = ring(l)
            if len(r) >= 4: out.append(r)
    return out
places = []
for f in load('ne_10m_populated_places_simple'):
    p = f['properties']
    pop = max(p.get('pop_max') or 0, p.get('pop_min') or 0)
    places.append([p['name'], round(p['latitude'], 3), round(p['longitude'], 3), int(pop), p.get('adm0name') or '', p.get('adm1name') or ''])
places.sort(key=lambda x: -x[3])
doc = {
    'source': 'Natural Earth (public domain), naturalearthdata.com; packed by LibreRails',
    'scale': Q,
    'land': polys(load('ne_50m_land')),
    'lakes': polys(load('ne_50m_lakes')),
    'rivers': lines(load('ne_50m_rivers_lake_centerlines')),
    'borders': lines(load('ne_50m_admin_0_boundary_lines_land')),
    'states': lines(load('ne_50m_admin_1_states_provinces_lines')),
    'places': places,
}
s = json.dumps(doc, separators=(',', ':'), ensure_ascii=False)
open(out, 'w', encoding='utf8').write(s)
print(len(s), {k: len(v) for k, v in doc.items() if isinstance(v, list)})

RIVER_FILES = ['ne_10m_rivers_lake_centerlines', 'ne_10m_rivers_north_america',
               'ne_10m_rivers_europe', 'ne_10m_rivers_australia']
detail, ranks = [], []
for n in RIVER_FILES:
    if not os.path.exists(os.path.join(src, n + '.geojson')):
        print('no', n, '(left out)')
        continue
    for f in load(n):
        rank = int(f['properties'].get('scalerank') or 0)
        for l in lines([f]):
            detail.append(l); ranks.append(rank)
rdoc = {
    'source': 'Natural Earth (public domain), naturalearthdata.com; packed by LibreRails',
    'scale': Q,
    'rivers': detail,
    'ranks': ranks,
}
rs = json.dumps(rdoc, separators=(',', ':'))
open(os.path.join(os.path.dirname(out), 'rivers.json'), 'w', encoding='utf8').write(rs)
print(len(rs), {'rivers': len(detail)})
