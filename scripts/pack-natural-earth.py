# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (C) 2026 The LibreRails contributors
"""
Pack Natural Earth data (public domain, https://www.naturalearthdata.com) into
packages/web/public/geo/world.json, the geography the map editor builds
real-world boards from, and packages/web/public/geo/rivers.json, the detailed
rivers it adds when it has them, and packages/web/public/geo/regions.json,
the country and state or province outlines a map can be cut to. The optional North America lake supplement
is packed into lakes-na.json beside the other files.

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
  ne_10m_lakes_north_america (optional lakes-na.json)

  ne_50m_admin_0_countries, ne_10m_admin_1_states_provinces (regions.json)

rivers.json and regions.json are written beside world.json. Each river line keeps Natural
Earth's scale rank (0 for the biggest rivers, up to 12 for the small ones in
the regional files), so the editor can choose how many to draw.

Places get the goods in scripts/data/place-goods.json (made by
scripts/fetch-place-goods.py from Wikipedia) when it is there, with the hand
corrections in scripts/data/place-goods-fixes.json taking their place.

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
# What places produce, read from Wikipedia by scripts/fetch-place-goods.py.
goods_file = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'data', 'place-goods.json')
if os.path.exists(goods_file):
    goods = json.load(open(goods_file, encoding='utf8'))
    # Hand corrections, where an article's wording misleads the reading.
    fixes_file = os.path.join(os.path.dirname(goods_file), 'place-goods-fixes.json')
    if os.path.exists(fixes_file):
        fixes = json.load(open(fixes_file, encoding='utf8'))
        goods.update({k: v for k, v in fixes.items() if not k.startswith('_')})
    for pl in places:
        g = goods.get(f'{pl[0]}|{pl[4]}|{pl[5]}')
        if g: pl.append(g)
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

lake_file = 'ne_10m_lakes_north_america'
if os.path.exists(os.path.join(src, lake_file + '.geojson')):
    ldoc = {
        'source': 'Natural Earth North America lake supplement (public domain), naturalearthdata.com',
        'scale': Q,
        'lakes': polys(load(lake_file)),
    }
    ls = json.dumps(ldoc, separators=(',', ':'))
    open(os.path.join(os.path.dirname(out), 'lakes-na.json'), 'w', encoding='utf8').write(ls)
    print(len(ls), {'lakes': len(ldoc['lakes'])})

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

# Countries and states or provinces, to cut a map to. Outlines are thinned
# (Douglas-Peucker, in packed units) to keep the file small.
def thin(pts, tol):
    n = len(pts) // 2
    if n <= 4: return pts
    keep = [False] * n
    keep[0] = keep[n - 1] = True
    stack = [(0, n - 1)]
    while stack:
        a, b = stack.pop()
        ax, ay, bx, by = pts[2*a], pts[2*a+1], pts[2*b], pts[2*b+1]
        dx, dy = bx - ax, by - ay
        L = (dx*dx + dy*dy) ** 0.5
        far, fi = -1, -1
        for i in range(a + 1, b):
            px, py = pts[2*i], pts[2*i+1]
            d = abs(dx*(ay-py) - dy*(ax-px)) / L if L else ((px-ax)**2 + (py-ay)**2) ** 0.5
            if d > far: far, fi = d, i
        if fi >= 0 and far > tol:
            keep[fi] = True
            stack += [(a, fi), (fi, b)]
    out = []
    for i in range(n):
        if keep[i]: out += pts[2*i:2*i+2]
    return out
def outline(f, tol):
    out = []
    for rings in polys([f]):
        rs = [thin(r, tol) for r in rings]
        rs = [r for r in rs if len(r) >= 8]
        if rs: out.append(rs)
    return out
if all(os.path.exists(os.path.join(src, n + '.geojson')) for n in ('ne_50m_admin_0_countries', 'ne_10m_admin_1_states_provinces')):
    countries, states = [], []
    for f in load('ne_50m_admin_0_countries'):
        p = f['properties']
        o = outline(f, 1)
        if o: countries.append([p['NAME'], p['ADM0_A3'], o])
    for f in load('ne_10m_admin_1_states_provinces'):
        p = f['properties']
        o = outline(f, 1.5)
        if o and p.get('name'): states.append([p['name'], p.get('adm0_a3') or '', p.get('type_en') or '', o])
    countries.sort(key=lambda c: c[0]); states.sort(key=lambda c: (c[1], c[0]))
    gdoc = {
        'source': 'Natural Earth (public domain), naturalearthdata.com; packed by LibreRails',
        'scale': Q,
        'countries': countries,
        'states': states,
    }
    gs = json.dumps(gdoc, separators=(',', ':'), ensure_ascii=False)
    open(os.path.join(os.path.dirname(out), 'regions.json'), 'w', encoding='utf8').write(gs)
    print(len(gs), {'countries': len(countries), 'states': len(states)})
else:
    print('no country or state outlines (regions.json left as it is)')
