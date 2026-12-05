# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (C) 2026 The LibreRails contributors
"""
What each place in world.json produces, read from its English Wikipedia
article: the Economy section (or Industry, Agriculture, Mining…), else the
article's opening and history. Only the names of goods are kept, never any
text, and they are written to scripts/data/place-goods.json, which
scripts/pack-natural-earth.py folds into world.json.

    python scripts/fetch-place-goods.py packages/web/public/geo/world.json [cache-folder] [--only COUNTRY/STATE]

Articles are fetched politely (one request at a time, about one a second,
50 titles per request for coordinates, 10 per request for text) and the relevant text is cached in
the cache folder, so a rerun only fetches what is missing. A place is matched
to an article only if the article's coordinates are near it.
"""
import json
import math
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

UA = 'LibreRails-data-packer/1.0 (map goods table)'
# Seconds between requests.
PAUSE = 1.0
API = 'https://en.wikipedia.org/w/api.php'
HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, 'data', 'place-goods.json')

args = [a for a in sys.argv[1:] if not a.startswith('--')]
only = None
if '--only' in sys.argv:
    only = sys.argv[sys.argv.index('--only') + 1]
    args = [a for a in args if a != only]
world = json.load(open(args[0], encoding='utf8'))
cache_dir = args[1] if len(args) > 1 else os.path.join(HERE, '..', '.cache', 'wiki')
os.makedirs(cache_dir, exist_ok=True)


def get(params, tries=5):
    params = {**params, 'format': 'json', 'formatversion': '2', 'maxlag': '5'}
    url = API + '?' + urllib.parse.urlencode(params)
    for i in range(tries):
        time.sleep(PAUSE)  # be gentle: at most about one request a second
        try:
            req = urllib.request.Request(url, headers={'User-Agent': UA, 'Accept-Encoding': 'identity'})
            r = json.load(urllib.request.urlopen(req, timeout=90))
            if r.get('error', {}).get('code') == 'maxlag':
                time.sleep(5 * (i + 1))
                continue
            return r
        except urllib.error.HTTPError as e:
            # Too many requests: wait as long as asked (or a good while), then try again.
            wait = int(e.headers.get('Retry-After') or 0) or 60 * (i + 1)
            print('  waiting', wait, 's:', e, file=sys.stderr)
            time.sleep(wait)
        except Exception as e:  # network trouble: back off and retry
            print('  retry', i + 1, e, file=sys.stderr)
            time.sleep(10 * (i + 1))
    raise RuntimeError('Wikipedia did not answer')


def km(lat1, lon1, lat2, lon2):
    p = math.pi / 180
    h = math.sin((lat2 - lat1) * p / 2) ** 2 + math.cos(lat1 * p) * math.cos(lat2 * p) * math.sin((lon2 - lon1) * p / 2) ** 2
    return 2 * 6371 * math.asin(min(1, math.sqrt(h)))


def key(pl):
    name, lat, lon, pop, country, state = pl[:6]
    return f'{name}|{country}|{state}'


# Countries whose places Wikipedia usually names "Town, State".
BY_STATE = {'United States of America', 'Canada', 'Australia', 'Brazil', 'India', 'Mexico'}


def candidates(pl):
    name, lat, lon, pop, country, state = pl[:6]
    out = []
    if state and country in BY_STATE:
        out.append(f'{name}, {state}')
    out.append(name)
    if country:
        out.append(f'{name}, {country}')
    if state and country not in BY_STATE:
        out.append(f'{name}, {state}')
    return out


# ---------------------------------------------------------------- matching

places = world['places']
if only:
    c, s = only.split('/', 1)
    places = [p for p in places if p[4] == c and p[5] == s]
titles_file = os.path.join(cache_dir, 'titles.json')
titles = json.load(open(titles_file, encoding='utf8')) if os.path.exists(titles_file) else {}

todo = [p for p in places if key(p) not in titles]
print(len(places), 'places,', len(todo), 'to match')
batch = []


def resolve(batch):
    wanted = sorted({t for p in batch for t in candidates(p)})
    found = {}
    for i in range(0, len(wanted), 50):
        part = wanted[i:i + 50]
        r = get({'action': 'query', 'titles': '|'.join(part), 'redirects': 1, 'prop': 'coordinates|pageprops', 'ppprop': 'disambiguation', 'colimit': 'max'})
        q = r.get('query', {})
        to = {t: t for t in part}
        for n in q.get('normalized', []):
            to[n['from']] = n['to']
        redir = {d['from']: d['to'] for d in q.get('redirects', [])}
        pages = {p['title']: p for p in q.get('pages', [])}
        for t in part:
            u = to[t]
            u = redir.get(u, u)
            p = pages.get(u)
            if not p or p.get('missing') or 'disambiguation' in p.get('pageprops', {}):
                continue
            c = (p.get('coordinates') or [None])[0]
            if c:
                found[t] = (p['title'], c['lat'], c['lon'])
    for p in batch:
        titles[key(p)] = None
        for t in candidates(p):
            f = found.get(t)
            if f and km(p[1], p[2], f[1], f[2]) <= 40:
                titles[key(p)] = f[0]
                break


for i, p in enumerate(todo):
    batch.append(p)
    if len(batch) == 15 or i == len(todo) - 1:
        resolve(batch)
        batch = []
        json.dump(titles, open(titles_file, 'w', encoding='utf8'), ensure_ascii=False)
        print(f'  matched {i + 1}/{len(todo)}', end='\r')
print()

# ---------------------------------------------------------------- text

ECON = re.compile(r'econom|industr|agricultur|mining|commerce|business|resources|employ|manufactur|trade', re.I)
text_dir = os.path.join(cache_dir, 'text2')
os.makedirs(text_dir, exist_ok=True)


def fname(title):
    return os.path.join(text_dir, re.sub(r'[^\w.-]+', '_', title)[:120] + '.json')


def strip(wt):
    wt = re.sub(r'<ref[^>/]*/>', ' ', wt)
    wt = re.sub(r'<ref[^>]*>.*?</ref>', ' ', wt, flags=re.S)
    wt = re.sub(r'<!--.*?-->', ' ', wt, flags=re.S)
    for _ in range(4):
        wt = re.sub(r'\{\{[^{}]*\}\}', ' ', wt)
    wt = re.sub(r'\{\|.*?\|\}', ' ', wt, flags=re.S)  # tables
    wt = re.sub(r'\[\[(?:File|Image|Category):[^\]]*\]\]', ' ', wt)
    wt = re.sub(r'\[\[[^\]|]*\|([^\]]*)\]\]', r'\1', wt)
    wt = re.sub(r'\[\[([^\]]*)\]\]', r'\1', wt)
    wt = re.sub(r'<[^>]+>', ' ', wt)
    wt = re.sub(r"'{2,}", '', wt)
    return re.sub(r'\s+', ' ', wt)


MAIN = re.compile(r'\{\{\s*(?:main|main article|further|see also)\s*\|([^}|]+)', re.I)


def split(wt):
    """The article's opening, its economy sections (and the articles they point to) and its history."""
    parts = re.split(r'^(==+)\s*(.*?)\s*\1\s*$', wt, flags=re.M)
    lead = parts[0]
    econ, hist = [], []
    top = None
    for j in range(1, len(parts) - 2, 3):
        level, head, body = len(parts[j]), parts[j + 1], parts[j + 2]
        if level == 2:
            top = head
        if ECON.search(head) or (top and ECON.search(top)):
            econ.append(body)
        elif top and re.search(r'histor', top, re.I):
            hist.append(body)
    more = [m.strip() for m in MAIN.findall(' '.join(econ)) if re.search(r'econom|industr', m, re.I)]
    return {
        'lead': strip(lead)[:6000],
        'econ': strip(' '.join(econ))[:20000],
        'hist': strip(' '.join(hist))[:20000],
        'more': more[:2],
    }


def read(wanted):
    """Fetch articles' wikitext, ten at a time: {title asked for: wikitext}."""
    out = {}
    for i in range(0, len(wanted), 10):
        part = wanted[i:i + 10]
        r = get({'action': 'query', 'titles': '|'.join(part), 'redirects': 1, 'prop': 'revisions', 'rvprop': 'content', 'rvslots': 'main'})
        q = r.get('query', {})
        back = {}
        for n in q.get('normalized', []):
            back[n['to']] = n['from']
        for d in q.get('redirects', []):
            back[d['to']] = back.get(d['from'], d['from'])
        for pg in q.get('pages', []):
            wt = (pg.get('revisions') or [{}])[0].get('slots', {}).get('main', {}).get('content', '')
            out[back.get(pg['title'], pg['title'])] = wt
    return out


need = sorted({t for t in (titles.get(key(p)) for p in places) if t and not os.path.exists(fname(t))})
print(len(need), 'articles to read')
for i in range(0, len(need), 10):
    part = need[i:i + 10]
    got = {t: split(wt) for t, wt in read(part).items()}
    # An Economy section that points to "Economy of X": read that too.
    extra = read(sorted({m for d in got.values() for m in d['more']}))
    for t in part:
        d = got.get(t, {'lead': '', 'econ': '', 'hist': '', 'more': []})
        for m in d['more']:
            e = extra.get(m)
            if e:
                d['econ'] = (d['econ'] + ' ' + strip(e))[:40000]
        json.dump(d, open(fname(t), 'w', encoding='utf8'), ensure_ascii=False)
    print(f'  read {min(i + 10, len(need))}/{len(need)}', end=chr(13))
print()

# ---------------------------------------------------------------- goods

# Words that show a place produces a good. Generic words only, no company names.
WORDS = {
    'Steel': r'steel ?(?:mill|works|plant|mak|produc|industr|compan|foundr)|steelmak|iron and steel',
    'Iron Ore': r'iron ore|iron mine|iron mining',
    'Cars': r'automotive|automobile|auto (?:plant|parts|assembly|industry)|car (?:plant|factory|assembly|manufactur|maker)|vehicle (?:assembly|manufactur|plant)|motor vehicle',
    'Nickel': r'\bnickel\b',
    'Copper': r'\bcopper\b',
    'Gold': r'\bgold\b(?! medal| coast| cup| award| star| standard| card| line)',
    'Silver': r'silver (?:mine|mining|mines|deposit|rush|ore)',
    'Uranium': r'\buranium\b',
    'Platinum': r'\bplatinum\b|\bpalladium\b',
    'Diamonds': r'diamond (?:mine|mining|mines)',
    'Coal': r'coal ?(?:mine|mining|field|seam|industry|pit)|colliery|collieries',
    'Salt': r'salt (?:mine|mining|works|production)|rock salt',
    'Potash': r'\bpotash\b',
    'Phosphate': r'\bphosphate',
    'Bauxite': r'\bbauxite\b',
    'Tin': r'tin (?:mine|mining|mines)',
    'Cobalt': r'\bcobalt\b',
    'Marble': r'marble (?:quarr|industry)|\bquarr(?:y|ies|ying)\b',
    'Oil': r'oil (?:refin|industry|field|sands|production|well|compan|patch|boom|terminal)|refiner(?:y|ies)|petroleum|crude oil',
    'Natural Gas': r'natural gas|\blng\b|gas field',
    'Chemicals': r'petrochemical|chemical (?:plant|industry|compan|manufactur|valley)|\bchemicals\b',
    'Timber': r'lumber|sawmill|forestry|logging|\btimber\b|wood products|forest products|forest industry',
    'Paper': r'pulp|paper mill|papermak|newsprint|paper (?:industry|compan|products)',
    'Aluminum': r'alumin(?:i)?um',
    'Machinery': r'machinery|machine tools|heavy equipment|equipment manufactur|engineering (?:works|firms|industry)|metalwork|metal fabricat',
    'Electronics': r'electronic|semiconductor|telecommunications equipment|high[- ]tech manufactur',
    'Aircraft': r'aerospace|aircraft (?:manufactur|industr|factor|plant|assembl|maker|builder|parts|engine)|aviation industry',
    'Ships': r'shipbuild|shipyard',
    'Textiles': r'textile|garment|clothing manufactur|cotton mill|woollen mill',
    'Wheat': r'\bwheat\b|\bgrain\b',
    'Corn': r'\bcorn\b|\bmaize\b',
    'Soybeans': r'soybean|\bsoy\b',
    'Rice': r'\brice\b|paddy',
    'Cotton': r'\bcotton\b',
    'Sugar': r'\bsugar',
    'Potatoes': r'potato',
    'Tobacco': r'tobacco',
    'Fruit': r'\bfruit|orchard|\bapples?\b|\bcherr(?:y|ies)\b|\bpeach|\bgrapes?\b|\bberr(?:y|ies)\b',
    'Citrus': r'citrus|\boranges?\b|lemons?',
    'Vegetables': r'vegetable|greenhouse|market garden',
    'Coffee': r'\bcoffee\b',
    'Tea': r'\btea (?:estate|plantation|garden|growing|production)',
    'Cocoa': r'\bcocoa\b|\bcacao\b',
    'Olives': r'\bolive (?:oil|grove|orchard|tree)s?\b|\bolives\b',
    'Spices': r'\bspices?\b|pepper plantation',
    'Peanuts': r'peanut|groundnut',
    'Flowers': r'flower (?:growing|industry|farm|bulb)|horticultur',
    'Palm Oil': r'palm oil|oil palm',
    'Rubber': r'\brubber\b',
    'Cattle': r'\bcattle\b|\bbeef\b|\branch(?:es|ing)?\b|stockyard',
    'Pork': r'\bpork\b|\bhogs?\b|\bpigs?\b',
    'Wool': r'\bwool|\bsheep\b',
    'Dairy': r'dairy|\bcheese\b|\bmilk\b',
    'Poultry': r'poultry|chicken farm|\beggs\b',
    'Fish': r'fishing|fisher(?:y|ies)|fish processing|seafood|aquaculture|\bfish\b',
    'Wine': r'\bwine|vineyard',
    'Beer': r'brewer(?:y|ies)|\bbeer\b|brewing',
    'Whisky': r'distiller|whisk(?:e)?y',
}
PATTERNS = {g: re.compile(w, re.I) for g, w in WORDS.items()}
def goods_of(text, limit=4):
    """The goods an article names most, from its economy sections; from its history only if it has none."""
    score = {}
    first = {}
    weight = {'econ': 3.0, 'lead': 1.5} if text.get('econ') else {'lead': 1.5, 'hist': 1.5}
    for part, w in weight.items():
        t = text.get(part, '')
        for g, pat in PATTERNS.items():
            hits = list(pat.finditer(t))
            if hits:
                # Diminishing returns: a good mentioned often counts more, but not endlessly.
                score[g] = score.get(g, 0) + w * (1 + math.log(len(hits)))
                first[g] = min(first.get(g, 1e9), hits[0].start() + (0 if part == 'econ' else 1e6))
    ranked = sorted(score, key=lambda g: (-score[g], first[g]))
    return [g for g in ranked if score[g] >= 3.0][:limit]


result = json.load(open(OUT, encoding='utf8')) if os.path.exists(OUT) else {}
for p in places:
    t = titles.get(key(p))
    if not t or not os.path.exists(fname(t)):
        continue
    g = goods_of(json.load(open(fname(t), encoding='utf8')))
    if g:
        result[key(p)] = g
    else:
        result.pop(key(p), None)
os.makedirs(os.path.dirname(OUT), exist_ok=True)
json.dump(dict(sorted(result.items())), open(OUT, 'w', encoding='utf8', newline='\n'), ensure_ascii=False, indent=0)
print(len(result), 'places with goods in', OUT)
if only:
    for p in places:
        print(f'  {p[0]:<16} {titles.get(key(p)) or "-":<28} {", ".join(result.get(key(p), []))}')
