// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

/**
 * The map editor: build a board from a real region (or start from a blank
 * sea), then paint terrain, place and edit cities and their goods, and set the
 * card set. Drafts are kept in this browser; maps are saved as `.lrmap` files.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  asGameId,
  buildDemandDeck,
  createGame,
  payoutFor,
  type CitySize,
  type Coord,
  type DemandCard,
  type DemandSettings,
  type Terrain,
} from '@librerails/core';
import {
  boxAround,
  checkBox,
  defaultRiverRank,
  forPlay,
  generateRealMap,
  goodsNear,
  gridSize,
  GOODS,
  keptShare,
  loadElevation,
  mergeGoods,
  parseLrMap,
  picksToPolys,
  readRegions,
  regionAt,
  regionParts,
  regionsNear,
  REAL_MAP_ATTRIBUTION,
  spacingFor,
  suggestGoods,
  TERRARIUM_URL,
  type GeoBox,
  type GeoData,
  type LrCard,
  type LrCity,
  type Outlines,
  type RegionData,
  type RegionLevel,
  type RegionPick,
  type Regions,
  type Relief,
  type RiverDetail,
  type TileFetcher,
} from '@librerails/mapfmt';
import { Board, type BoardFlag, type BoardFocus } from './Board';
import { BoardIndex, toWorld, type Point } from './geometry';
import {
  blankMap,
  checkMap,
  citiesOnMap,
  disk,
  dropBrokenOffers,
  goodsOnMap,
  milepostOf,
  newCityName,
  openMapFile,
  paintTerrain,
  placeOf,
  setCity,
  slug,
  unreachableError,
  viewBoard,
  type EditDoc,
} from './mapEdit';
import { deleteMap, fetchMap, listMaps, ownedMaps, ownsMap, replaceMap, saveMap, type ServerMapInfo } from './savedMaps';
import { apply, fitTransform, loadPicture, storePicture, twoPinTransform, unapply, type Affine } from './trace';
import { WorldMap, type WorldTool } from './WorldMap';

const DRAFT_KEY = 'librerails:editor-draft';
/** The server id the draft is saved under, if it has been saved there. */
const SERVER_ID_KEY = 'librerails:editor-server-id';

/* ------------------------------------------------------------------ */
/* Data                                                                */
/* ------------------------------------------------------------------ */

let geoPromise: Promise<GeoData> | null = null;
function loadGeo(): Promise<GeoData> {
  geoPromise ??= Promise.all([
    fetch('/geo/world.json').then((r) => {
      if (!r.ok) throw new Error(`could not load the world map (${r.status})`);
      return r.json() as Promise<GeoData>;
    }),
    loadGeoDetail<RiverDetail>('/geo/rivers.json'),
    loadGeoDetail<{ lakes: GeoData['lakes'] }>('/geo/lakes-na.json'),
  ]).then(([geo, rivers, lakes]) => (geoLoaded = {
    ...geo,
    ...(rivers?.scale === geo.scale ? { riverDetail: rivers } : {}),
    ...(lakes?.scale === geo.scale ? { lakeDetail: lakes.lakes } : {}),
  }));
  geoPromise.catch(() => (geoPromise = null));
  return geoPromise;
}

let regionsPromise: Promise<Regions> | null = null;
/** Country and state outlines, fetched the first time someone picks regions. */
function useRegions(wanted: boolean): { regions: Regions | null; error: string | null } {
  const [regions, setRegions] = useState<Regions | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!wanted || regions) return;
    let live = true;
    regionsPromise ??= fetch('/geo/regions.json').then(async (r) => {
      if (!r.ok) throw new Error(`could not load the country and state outlines (${r.status})`);
      return readRegions((await r.json()) as RegionData);
    });
    regionsPromise.catch(() => (regionsPromise = null));
    regionsPromise.then(
      (g) => live && setRegions(g),
      (e: Error) => live && setError(e.message),
    );
    return () => {
      live = false;
    };
  }, [wanted, regions]);
  return { regions, error };
}

/** Optional detail files can fall back to the world data. */
async function loadGeoDetail<T>(url: string): Promise<(T & { scale: number }) | null> {
  try {
    const r = await fetch(url);
    if (!r.ok) return null;
    return (await r.json()) as T & { scale: number };
  } catch {
    return null;
  }
}

/** The world data once loaded, for suggestions outside the new-map form. */
let geoLoaded: GeoData | null = null;

/** What a city here might make: the nearest town's own goods (from Wikipedia), then its area's. */
function goodsAt(at: { lat: number; lon: number }, limit: number): string[] {
  const own = geoLoaded ? goodsNear(geoLoaded, at.lat, at.lon) : [];
  return mergeGoods(own, suggestGoods(at.lat, at.lon, limit), limit);
}

/** How many rivers to draw: the most Natural Earth scale rank kept. */
const RIVER_LEVELS: readonly { rank: number; label: string }[] = [
  { rank: 6, label: 'Only the big rivers' },
  { rank: 9, label: 'Big and medium rivers' },
  { rank: 12, label: 'All rivers, small ones too' },
];

function useGeo(): { geo: GeoData | null; error: string | null } {
  const [geo, setGeo] = useState<GeoData | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    loadGeo().then(
      (g) => live && setGeo(g),
      (e: Error) => live && setError(e.message),
    );
    return () => {
      live = false;
    };
  }, []);
  return { geo, error };
}

/** Fetch one elevation tile and read its pixels, exactly as stored. */
const fetchTile: TileFetcher = async (z, x, y) => {
  const url = TERRARIUM_URL.replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y));
  const res = await fetch(url);
  if (!res.ok) return null;
  const bmp = await createImageBitmap(await res.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  const c = document.createElement('canvas');
  c.width = bmp.width;
  c.height = bmp.height;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(bmp, 0, 0);
  return ctx.getImageData(0, 0, c.width, c.height).data;
};

interface Preset {
  readonly name: string;
  readonly box: GeoBox;
}

const PRESETS: readonly Preset[] = [
  { name: 'United States', box: { south: 24.5, west: -125, north: 49.5, east: -66.5 } },
  { name: 'Eastern United States', box: { south: 25, west: -92, north: 47.5, east: -67 } },
  { name: 'Western United States', box: { south: 31, west: -125, north: 49.5, east: -102 } },
  { name: 'Southern Canada', box: { south: 42, west: -130, north: 58, east: -52 } },
  { name: 'Ontario and the Great Lakes', box: { south: 41.65, west: -95.2, north: 56.9, east: -74.3 } },
  { name: 'Mexico', box: { south: 14.5, west: -118, north: 33, east: -86 } },
  { name: 'Europe', box: { south: 36, west: -11, north: 60, east: 32 } },
  { name: 'Great Britain and Ireland', box: { south: 49.8, west: -10.8, north: 59, east: 2 } },
  { name: 'France', box: { south: 42.2, west: -5.2, north: 51.2, east: 8.4 } },
  { name: 'Germany and the Low Countries', box: { south: 47.2, west: 2.5, north: 55.2, east: 15.5 } },
  { name: 'Spain and Portugal', box: { south: 35.9, west: -9.6, north: 44, east: 3.4 } },
  { name: 'Italy', box: { south: 36.5, west: 6.5, north: 47.2, east: 18.7 } },
  { name: 'Scandinavia', box: { south: 54.5, west: 4.5, north: 71.2, east: 31.5 } },
  { name: 'India', box: { south: 6.5, west: 67, north: 35.7, east: 97.5 } },
  { name: 'China', box: { south: 18, west: 73, north: 53.6, east: 135 } },
  { name: 'Japan', box: { south: 30.5, west: 129, north: 45.6, east: 146 } },
  { name: 'Australia', box: { south: -39.5, west: 112.5, north: -10.5, east: 154 } },
  { name: 'Southern Africa', box: { south: -35, west: 11, north: -15, east: 41 } },
  { name: 'South America', box: { south: -56, west: -82, north: 13, east: -34 } },
];

/* ------------------------------------------------------------------ */
/* The editor                                                          */
/* ------------------------------------------------------------------ */

function loadDraft(): EditDoc | null {
  try {
    const raw = localStorage.getItem(DRAFT_KEY);
    return raw ? openMapFile(raw) : null;
  } catch {
    return null;
  }
}

export function MapEditor({ onClose, onPlay }: { onClose: () => void; onPlay: (mapId: string) => void }) {
  const [doc, setDoc] = useState<EditDoc | null>(loadDraft);
  const [serverId, setServerIdState] = useState<string | null>(() => localStorage.getItem(SERVER_ID_KEY));
  const setServerId = useCallback((id: string | null) => {
    setServerIdState(id);
    try {
      if (id) localStorage.setItem(SERVER_ID_KEY, id);
      else localStorage.removeItem(SERVER_ID_KEY);
    } catch {
      /* not kept */
    }
  }, []);
  const past = useRef<EditDoc[]>([]);
  const future = useRef<EditDoc[]>([]);
  const [, bump] = useState(0);

  // Keep the draft in this browser, a moment after the last change.
  useEffect(() => {
    const t = setTimeout(() => {
      try {
        if (doc) localStorage.setItem(DRAFT_KEY, JSON.stringify(doc));
        else localStorage.removeItem(DRAFT_KEY);
      } catch {
        /* storage full or blocked: the draft just is not kept */
      }
    }, 500);
    return () => clearTimeout(t);
  }, [doc]);

  /** A new step: undoable. */
  const commit = useCallback((next: EditDoc) => {
    setDoc((cur) => {
      if (cur && cur !== next) {
        past.current.push(cur);
        if (past.current.length > 100) past.current.shift();
        future.current = [];
      }
      return next;
    });
    bump((n) => n + 1);
  }, []);
  /** More of the same step (a paint stroke): not a step of its own. */
  const amend = useCallback((next: EditDoc) => setDoc(next), []);
  const undo = useCallback(() => {
    setDoc((cur) => {
      const prev = past.current.pop();
      if (!prev || !cur) return cur;
      future.current.push(cur);
      return prev;
    });
    bump((n) => n + 1);
  }, []);
  const redo = useCallback(() => {
    setDoc((cur) => {
      const next = future.current.pop();
      if (!next || !cur) return cur;
      past.current.push(cur);
      return next;
    });
    bump((n) => n + 1);
  }, []);

  /** The version last saved to (or opened from) the server in this visit. */
  const [savedDoc, setSavedDoc] = useState<EditDoc | null>(null);
  const start = (d: EditDoc, savedAs: string | null = null) => {
    past.current = [];
    future.current = [];
    setDoc(d);
    setServerId(savedAs);
    setSavedDoc(savedAs ? d : null);
  };
  const discard = () => {
    const ask = serverId
      ? 'Start a new map? This one stays saved on the server, but changes since the last save will be lost.'
      : 'Start a new map? The map you are working on will be lost unless you downloaded it.';
    if (!window.confirm(ask)) return;
    past.current = [];
    future.current = [];
    setDoc(null);
    setServerId(null);
  };

  if (!doc) return <NewMap onStart={start} onClose={onClose} />;
  return (
    <EditMap
      doc={doc}
      commit={commit}
      amend={amend}
      undo={undo}
      redo={redo}
      canUndo={past.current.length > 0}
      canRedo={future.current.length > 0}
      onNew={discard}
      onClose={onClose}
      serverId={serverId}
      setServerId={setServerId}
      savedDoc={savedDoc}
      setSavedDoc={setSavedDoc}
      onPlay={onPlay}
    />
  );
}

/* ------------------------------------------------------------------ */
/* Step 1: a new map                                                   */
/* ------------------------------------------------------------------ */

function NewMap({ onStart, onClose }: { onStart: (d: EditDoc, savedAs?: string | null) => void; onClose: () => void }) {
  const { geo, error: geoError } = useGeo();
  const [box, setBox] = useState<GeoBox | null>(null);
  const [fly, setFly] = useState(0);
  const [tool, setTool] = useState<WorldTool>('draw');
  const [name, setName] = useState('');
  const [target, setTarget] = useState(2000);
  const [autoCities, setAutoCities] = useState(true);
  const [cities, setCities] = useState({ major: 6, medium: 12, small: 30 });
  const [useElevation, setUseElevation] = useState(true);
  const [stateBorders, setStateBorders] = useState(true);
  const [climate, setClimate] = useState(true);
  const [relief, setRelief] = useState<Relief>('local');
  /** The most river rank to keep, or 0 to choose by the spacing. */
  const [riverChoice, setRiverChoice] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [blank, setBlank] = useState({ cols: 50, rows: 34 });

  const [level, setLevel] = useState<RegionLevel>('state');
  const [picks, setPicks] = useState<readonly RegionPick[]>([]);
  const { regions, error: regionsError } = useRegions(tool === 'pick' || picks.length > 0);

  const boxProblem = box ? checkBox(box) : null;
  const within = useMemo((): Outlines | undefined => picksToPolys(picks) ?? undefined, [picks]);
  // Neighbours that were not picked, so a coastal milepost just off a picked outline is not taken for theirs.
  const without = useMemo((): Outlines | undefined => {
    if (!regions || !box || picks.length === 0) return undefined;
    const ids = new Set(picks.map((p) => p.region.id));
    const levels = new Set(picks.map((p) => p.region.level));
    const near = [...levels].flatMap((l) => regionsNear(l === 'country' ? regions.countries : regions.states, box, ids));
    return { scale: picks[0]!.region.scale, polys: near.flatMap((r) => r.polys) };
  }, [regions, box, picks]);
  const share = useMemo(() => (geo && box && !boxProblem ? keptShare(geo, box, within) : 1), [geo, box, boxProblem, within]);
  const spacing = box && !boxProblem ? spacingFor(box, target / share) : null;
  const total = box && spacing ? Math.round(gridSize(box, spacing) * share) : 0;

  /** Name the map after the picks, unless the user typed a name of their own. */
  const autoName = useRef('');
  const namePicks = (next: readonly RegionPick[]) => {
    const own = name.trim() !== '' && name !== autoName.current && !PRESETS.some((p) => p.name === name);
    if (own) return;
    const names = next.map((p) => p.region.name);
    const n =
      names.length === 0
        ? ''
        : names.length === 1
          ? names[0]!
          : names.length === 2
            ? `${names[0]} and ${names[1]}`
            : `${names[0]}, ${names[1]} and more`;
    autoName.current = n;
    setName(n);
  };
  const pickAt = (at: { lat: number; lon: number }) => {
    if (!regions) return;
    const region = regionAt(level === 'country' ? regions.countries : regions.states, at.lat, at.lon);
    if (!region) return;
    const next = picks.some((p) => p.region.id === region.id)
      ? picks.filter((p) => p.region.id !== region.id)
      : [...picks, { region, parts: regionParts(region, at) }];
    setPicks(next);
    namePicks(next);
    const around = boxAround(next);
    if (around) setBox(around);
  };
  const unpick = (id: string) => {
    const next = picks.filter((p) => p.region.id !== id);
    setPicks(next);
    namePicks(next);
    const around = boxAround(next);
    if (around) setBox(around);
  };
  const pickLabel = (r: RegionPick['region']) =>
    r.level === 'country' ? r.name : `${r.name}, ${regions?.countryName.get(r.country) ?? r.country}`;
  const riverRank = riverChoice || (spacing ? defaultRiverRank(spacing) : 12);

  const pickPreset = (i: number) => {
    const p = PRESETS[i];
    if (!p) return;
    setBox(p.box);
    if (!name) setName(p.name);
    setFly((f) => f + 1);
  };

  const generate = async () => {
    if (!geo || !box || !spacing) return;
    setError(null);
    try {
      let elevation;
      const warnings: string[] = [];
      if (useElevation) {
        setBusy('Fetching elevation…');
        let done = 0;
        const counted: TileFetcher = async (z, x, y) => {
          const t = await fetchTile(z, x, y);
          done++;
          setBusy(`Fetching elevation… ${done} tiles`);
          return t;
        };
        const e = await loadElevation(box, spacing, counted);
        if (e.tiles === 0) warnings.push('elevation could not be fetched: all land is plain');
        else elevation = e.sample;
      }
      setBusy('Laying out the board…');
      await new Promise((r) => setTimeout(r, 20));
      const mapName = name.trim() || 'My map';
      const result = generateRealMap(geo, {
        id: `${slug(mapName)}-${Date.now().toString(36)}`,
        name: mapName,
        box,
        spacingKm: spacing,
        elevation,
        stateBorders,
        climate,
        relief,
        riverRank,
        within,
        without,
        ...(autoCities ? {} : { cities }),
      });
      if (result.warnings.length + warnings.length > 0) {
        console.info('map generator:', [...warnings, ...result.warnings].join('; '));
      }
      onStart(result.map);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const openFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      onStart(openMapFile(await file.text()));
    } catch (e) {
      setError(`That file is not a map LibreRails can open: ${(e as Error).message}`);
    }
  };

  const num = (v: string, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.round(Number(v) || 0)));

  return (
    <div className="editor">
      <div className="ed-board">
        {geo ? (
          <WorldMap geo={geo} box={box} onBox={setBox} tool={tool} flyKey={fly} picks={picks} onPick={pickAt} />
        ) : (
          <div className="ed-loading">{geoError ?? 'Loading the world map…'}</div>
        )}
        <div className="ed-toolbar">
          <button type="button" className={tool === 'draw' ? '' : 'secondary'} onClick={() => setTool('draw')}>
            Draw region
          </button>
          <button type="button" className={tool === 'pick' ? '' : 'secondary'} onClick={() => setTool('pick')}>
            Pick countries or states
          </button>
          <button type="button" className={tool === 'move' ? '' : 'secondary'} onClick={() => setTool('move')}>
            Move map
          </button>
        </div>
      </div>
      <aside className="ed-panel">
        <div className="ed-panel-body stack">
          <div className="actions">
            <h2>New map</h2>
            <button type="button" className="ghost" onClick={onClose}>
              Back
            </button>
          </div>
          <p className="hint">
            Drag on the world map to choose a region, or jump to one. The board is laid out from real coastlines,
            lakes, rivers, borders, elevation and cities; then you can change anything.
          </p>
          <label className="field">
            <span>Jump to</span>
            <select value="" onChange={(e) => pickPreset(Number(e.target.value))}>
              <option value="">Choose a region…</option>
              {PRESETS.map((p, i) => (
                <option key={p.name} value={i}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          {box && (
            <div className="ed-box">
              {(['north', 'south', 'west', 'east'] as const).map((side) => (
                <label key={side} className="field">
                  <span>{side[0]!.toUpperCase() + side.slice(1)}</span>
                  <input
                    type="number"
                    step="0.5"
                    value={box[side]}
                    onChange={(e) => setBox({ ...box, [side]: Number(e.target.value) })}
                  />
                </label>
              ))}
            </div>
          )}
          {(tool === 'pick' || picks.length > 0) && (
            <div className="ed-picks">
              <div className="seg" role="radiogroup" aria-label="Pick">
                {(
                  [
                    ['state', 'States and provinces'],
                    ['country', 'Countries'],
                  ] as const
                ).map(([l, label]) => (
                  <button
                    key={l}
                    type="button"
                    role="radio"
                    aria-checked={level === l}
                    className={level === l ? '' : 'secondary'}
                    onClick={() => {
                      setLevel(l);
                      setTool('pick');
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {regionsError ? (
                <p className="notice">{regionsError}</p>
              ) : !regions ? (
                <p className="hint">Loading country and state outlines…</p>
              ) : picks.length === 0 ? (
                <p className="hint">
                  Tap {level === 'country' ? 'countries' : 'states or provinces'} on the map. Only their land gets
                  mileposts; tap again to drop one.
                </p>
              ) : (
                <>
                  <ul className="ed-pick-list">
                    {picks.map((p) => (
                      <li key={p.region.id}>
                        <span>{pickLabel(p.region)}</span>
                        <button
                          type="button"
                          className="ghost"
                          aria-label={`Drop ${p.region.name}`}
                          onClick={() => unpick(p.region.id)}
                        >
                          ✕
                        </button>
                      </li>
                    ))}
                  </ul>
                  <button type="button" className="secondary" onClick={() => setPicks([])}>
                    Use the whole box again
                  </button>
                </>
              )}
            </div>
          )}
          {boxProblem && <p className="notice">{boxProblem[0]!.toUpperCase() + boxProblem.slice(1)}.</p>}
          <label className="field">
            <span>Map name</span>
            <input value={name} maxLength={60} placeholder="e.g. The Great Lakes" onChange={(e) => setName(e.target.value)} />
          </label>
          <label className="field">
            <span>
              Size: about {target.toLocaleString()} mileposts
              {spacing ? `, ${spacing} km apart (${total.toLocaleString()} with the sea)` : ''}
            </span>
            <input type="range" min={300} max={6000} step={100} value={target} onChange={(e) => setTarget(Number(e.target.value))} />
          </label>
          <label className="check">
            <input type="checkbox" checked={autoCities} onChange={(e) => setAutoCities(e.target.checked)} />
            Choose how many cities for me
          </label>
          {!autoCities && (
            <div className="ed-box">
              {(['major', 'medium', 'small'] as const).map((s) => (
                <label key={s} className="field">
                  <span>{s[0]!.toUpperCase() + s.slice(1)}</span>
                  <input
                    type="number"
                    min={0}
                    max={200}
                    value={cities[s]}
                    onChange={(e) => setCities({ ...cities, [s]: num(e.target.value, 0, 200) })}
                  />
                </label>
              ))}
            </div>
          )}
          <label className="check">
            <input type="checkbox" checked={useElevation} onChange={(e) => setUseElevation(e.target.checked)} />
            Hills and mountains from elevation data
          </label>
          {useElevation && (
            <label className="field">
              <span>Hills</span>
              <select value={relief} onChange={(e) => setRelief(e.target.value as Relief)}>
                <option value="local">Show this region’s own hills</option>
                <option value="real">Only hills that are big by world standards</option>
              </select>
            </label>
          )}
          <label className="field">
            <span>Rivers</span>
            <select value={riverChoice} disabled={!!geo && !geo.riverDetail} onChange={(e) => setRiverChoice(Number(e.target.value))}>
              <option value={0}>
                Automatic: {RIVER_LEVELS.find((l) => l.rank === riverRank)?.label.toLowerCase() ?? 'by size'}
              </option>
              {RIVER_LEVELS.map((l) => (
                <option key={l.rank} value={l.rank}>
                  {l.label}
                </option>
              ))}
            </select>
          </label>
          <label className="check">
            <input type="checkbox" checked={stateBorders} onChange={(e) => setStateBorders(e.target.checked)} />
            Draw state and province borders
          </label>
          <label className="check">
            <input type="checkbox" checked={climate} onChange={(e) => setClimate(e.target.checked)} />
            Deserts and tundra where the climate has them
          </label>
          {error && (
            <p className="notice" role="alert">
              {error}
            </p>
          )}
          <button type="button" disabled={!geo || !box || !!boxProblem || busy !== null} onClick={() => void generate()}>
            {busy ?? 'Make the board'}
          </button>

          <h3>Or</h3>
          <div className="row-form">
            <label className="field grow">
              <span>Blank sea, columns × rows</span>
              <span className="row-form">
                <input type="number" min={5} max={120} value={blank.cols} onChange={(e) => setBlank({ ...blank, cols: num(e.target.value, 5, 120) })} />
                <input type="number" min={5} max={100} value={blank.rows} onChange={(e) => setBlank({ ...blank, rows: num(e.target.value, 5, 100) })} />
              </span>
            </label>
          </div>
          <button
            type="button"
            className="secondary"
            onClick={() => {
              const n = name.trim() || 'My map';
              onStart(blankMap(blank.cols, blank.rows, n, `${slug(n)}-${Date.now().toString(36)}`));
            }}
          >
            Start from a blank sea
          </button>
          <OpenSaved onOpen={onStart} onError={setError} />
          <label className="button-like secondary">
            Open a map file…
            <input type="file" accept=".json,.lrmap,application/json" hidden onChange={(e) => void openFile(e.target.files?.[0])} />
          </label>
          <p className="hint">{REAL_MAP_ATTRIBUTION}</p>
        </div>
      </aside>
    </div>
  );
}

/** Open a map saved on this server: your own to change, anyone else's as a copy. */
function OpenSaved({
  onOpen,
  onError,
}: {
  onOpen: (d: EditDoc, savedAs?: string | null) => void;
  onError: (msg: string | null) => void;
}) {
  const [maps, setMaps] = useState<ServerMapInfo[] | null>(null);
  const [pick, setPick] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void listMaps()
      .then(setMaps)
      .catch(() => setMaps([]));
  }, []);
  if (!maps || maps.length === 0) return null;
  const chosen = pick || maps[0]!.id;
  const own = ownsMap(chosen);
  const open = async () => {
    onError(null);
    setBusy(true);
    try {
      const d = await fetchMap(chosen);
      if (own) onOpen(d, chosen);
      else onOpen({ ...d, id: `${slug(d.name)}-${Date.now().toString(36)}` }, null);
    } catch (e) {
      onError(`Could not open that map: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="row-form">
      <label className="field grow">
        <span>A map on this server</span>
        <select value={chosen} onChange={(e) => setPick(e.target.value)}>
          {maps.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
              {m.custom ? (ownsMap(m.id) ? ' (yours)' : m.author ? ` (by ${m.author})` : '') : ''}
            </option>
          ))}
        </select>
      </label>
      <button type="button" className="secondary" disabled={busy} onClick={() => void open()}>
        {own ? 'Open' : 'Open a copy'}
      </button>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Step 2: editing                                                     */
/* ------------------------------------------------------------------ */

type Tool = 'select' | 'paint' | 'city';
type Tab = 'edit' | 'cities' | 'cards' | 'picture' | 'map';

/** A picture to trace over, kept in this browser only. */
interface Picture {
  readonly image: ImageBitmap;
  readonly blob: Blob;
  readonly m: Affine;
  readonly opacity: number;
}

/** Lining a picture up: pick a place on it, then where it goes on the board; twice. */
type Pinning =
  | { step: 'pic1' }
  | { step: 'board1'; u1: Point }
  | { step: 'pic2'; u1: Point; w1: Point }
  | { step: 'board2'; u1: Point; w1: Point; u2: Point };

const TERRAINS: readonly { t: Terrain; label: string; color: string }[] = [
  { t: 'plain', label: 'Plain', color: '#3b6a46' },
  { t: 'forest', label: 'Forest', color: '#24543a' },
  { t: 'hill', label: 'Hill', color: '#7a6a3a' },
  { t: 'mountain', label: 'Mountain', color: '#6b6b78' },
  { t: 'alpine', label: 'Alpine', color: '#9aa0ab' },
  { t: 'hot-desert', label: 'Hot desert', color: '#c9a557' },
  { t: 'cold-desert', label: 'Cold desert', color: '#9e9478' },
  { t: 'tundra', label: 'Tundra', color: '#8fb0ab' },
  { t: 'wetland', label: 'Wetland', color: '#496866' },
  { t: 'water', label: 'Water', color: '#1f4f75' },
];

/** The mileposts on a straight line between two (both ends included). */
function hexLine(a: Coord, b: Coord): Coord[] {
  const n = (Math.abs(a.q - b.q) + Math.abs(a.r - b.r) + Math.abs(a.q + a.r - b.q - b.r)) / 2;
  const out: Coord[] = [];
  for (let i = 0; i <= n; i++) {
    const t = n === 0 ? 0 : i / n;
    const q = a.q + (b.q - a.q) * t;
    const r = a.r + (b.r - a.r) * t;
    const s = -q - r;
    let rq = Math.round(q);
    let rr = Math.round(r);
    const rs = Math.round(s);
    const dq = Math.abs(rq - q);
    const dr = Math.abs(rr - r);
    const ds = Math.abs(rs - s);
    if (dq > dr && dq > ds) rq = -rr - rs;
    else if (dr > ds) rr = -rq - rs;
    out.push({ q: rq, r: rr });
  }
  return out;
}

interface EditProps {
  readonly doc: EditDoc;
  readonly commit: (d: EditDoc) => void;
  readonly amend: (d: EditDoc) => void;
  readonly undo: () => void;
  readonly redo: () => void;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly onNew: () => void;
  readonly onClose: () => void;
  readonly serverId: string | null;
  readonly setServerId: (id: string | null) => void;
  readonly savedDoc: EditDoc | null;
  readonly setSavedDoc: (d: EditDoc | null) => void;
  readonly onPlay: (mapId: string) => void;
}

function EditMap(props: EditProps) {
  const { doc, commit, amend } = props;
  const [tool, setTool] = useState<Tool>('select');
  const [tab, setTab] = useState<Tab>('edit');
  const [terrain, setTerrain] = useState<Terrain>('plain');
  const [brush, setBrush] = useState(0);
  const [selected, setSelected] = useState<Coord | null>(null);
  const [focus, setFocus] = useState<BoardFocus | null>(null);
  const lastPaint = useRef<Coord | null>(null);
  const docRef = useRef(doc);
  docRef.current = doc;

  const board = useMemo(() => viewBoard(doc), [doc]);
  const index = useMemo(() => new BoardIndex(board), [board]);
  const game = useMemo(
    () =>
      createGame({
        id: asGameId('editor'),
        board,
        players: [{ id: 'editor', name: 'Editor', color: '#4aa3ff' }],
      }),
    [board],
  );

  const onPoint = useCallback(
    (c: Coord, kind: 'start' | 'extend') => {
      const cur = docRef.current;
      if (tool === 'paint') {
        const from = kind === 'extend' && lastPaint.current ? lastPaint.current : c;
        lastPaint.current = c;
        const spots = hexLine(from, c).flatMap((p) => disk(p, brush));
        const next = paintTerrain(cur, spots, terrain);
        if (next === cur) return;
        if (kind === 'start') commit(next);
        else amend(next);
        return;
      }
      setSelected(c);
      setTab('edit');
      if (tool === 'city') {
        const m = milepostOf(cur, c);
        if (m && !m.city) {
          const place = placeOf(cur, c);
          const produces = place ? goodsAt(place, 1) : [];
          commit(setCity(cur, c, { name: newCityName(cur), size: 'small', produces }));
        }
      }
    },
    [tool, terrain, brush, commit, amend],
  );

  // Undo and redo from the keyboard.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT')) return;
      if (!(e.ctrlKey || e.metaKey)) return;
      if (e.key.toLowerCase() === 'z' && !e.shiftKey) {
        e.preventDefault();
        props.undo();
      } else if (e.key.toLowerCase() === 'y' || (e.key.toLowerCase() === 'z' && e.shiftKey)) {
        e.preventDefault();
        props.redo();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [props.undo, props.redo]);

  /* ---- a picture to trace ---- */
  const [picture, setPictureState] = useState<Picture | null>(null);
  const [showPicture, setShowPicture] = useState(true);
  const [pinning, setPinning] = useState<Pinning | null>(null);
  const storeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  /** Change the picture, and keep it (and where it sits) a moment later. */
  const setPicture = useCallback(
    (p: Picture | null) => {
      setPictureState(p);
      clearTimeout(storeTimer.current);
      const mapId = doc.id;
      storeTimer.current = setTimeout(() => {
        void storePicture(p ? { mapId, blob: p.blob, m: p.m, opacity: p.opacity } : null);
      }, 400);
    },
    [doc.id],
  );
  useEffect(() => {
    setPictureState(null);
    setPinning(null);
    let gone = false;
    void loadPicture(doc.id).then(async (p) => {
      if (!p || gone) return;
      try {
        const image = await createImageBitmap(p.blob);
        if (!gone) setPictureState({ image, blob: p.blob, m: p.m, opacity: p.opacity });
      } catch {
        /* unreadable: forget it */
      }
    });
    return () => {
      gone = true;
    };
  }, [doc.id]);

  const boardBox = useMemo(() => {
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (const m of board.mileposts) {
      const w = toWorld(m.coord, board.layout ?? 'pointy');
      x0 = Math.min(x0, w.x);
      y0 = Math.min(y0, w.y);
      x1 = Math.max(x1, w.x);
      y1 = Math.max(y1, w.y);
    }
    return { x0, y0, x1, y1 };
  }, [board]);

  const choosePicture = async (file: File | undefined) => {
    if (!file) return;
    try {
      const image = await createImageBitmap(file);
      setPicture({ image, blob: file, m: fitTransform(image.width, image.height, boardBox), opacity: 0.5 });
      setShowPicture(true);
      setPinning({ step: 'pic1' });
    } catch {
      window.alert('That file is not a picture this browser can read.');
    }
  };

  /** A tap while lining up the picture. Board taps snap to the milepost under them. */
  const onPinTap = useCallback(
    (w: Point) => {
      if (!picture || !pinning) return;
      const near = index.nearest(w);
      const snapped = near ? toWorld(near.coord, board.layout ?? 'pointy') : w;
      switch (pinning.step) {
        case 'pic1': {
          const u1 = unapply(picture.m, w);
          if (u1) setPinning({ step: 'board1', u1 });
          return;
        }
        case 'board1': {
          // Slide the picture so the place sits where it was put, to judge the next pin by.
          const at = apply(picture.m, pinning.u1);
          const m = picture.m;
          setPicture({ ...picture, m: [m[0], m[1], m[2], m[3], m[4] + snapped.x - at.x, m[5] + snapped.y - at.y] });
          setPinning({ step: 'pic2', u1: pinning.u1, w1: snapped });
          return;
        }
        case 'pic2': {
          const u2 = unapply(picture.m, w);
          if (u2) setPinning({ step: 'board2', u1: pinning.u1, w1: pinning.w1, u2 });
          return;
        }
        case 'board2': {
          const m = twoPinTransform(pinning.u1, pinning.w1, pinning.u2, snapped);
          if (m) setPicture({ ...picture, m });
          setPinning(null);
          return;
        }
      }
    },
    [picture, pinning, index, board.layout, setPicture],
  );

  const marks = useMemo<Point[]>(() => {
    if (!picture || !pinning) return [];
    switch (pinning.step) {
      case 'pic1':
        return [];
      case 'board1':
        return [apply(picture.m, pinning.u1)];
      case 'pic2':
        return [pinning.w1];
      case 'board2':
        return [pinning.w1, apply(picture.m, pinning.u2)];
    }
  }, [picture, pinning]);

  const underlay = useMemo(
    () => (picture && showPicture ? { image: picture.image, m: picture.m, opacity: picture.opacity } : null),
    [picture, showPicture],
  );

  const check = useMemo(() => checkMap(doc), [doc]);
  const flags = useMemo<BoardFlag[]>(
    () =>
      check.unreachable.map((u) => ({
        at: u.coord,
        severe: u.severity === 'error',
        label: u.severity === 'error' ? `${u.name}: no track can reach` : `${u.name}: unreachable`,
      })),
    [check],
  );
  const goTo = (c: Coord) => {
    setSelected(c);
    setFocus({ at: c, key: `${c.q},${c.r}/${Date.now()}` });
    setTab('edit');
  };

  return (
    <div className="editor">
      <div className="ed-board">
        <Board
          game={game}
          index={index}
          mode="edit"
          me={null}
          plan={[]}
          trackPreview={null}
          movePreview={null}
          onPlanPoint={onPoint}
          selected={selected}
          dragEdits={tool === 'paint' && !pinning}
          focus={focus}
          underlay={underlay}
          marks={marks}
          flags={flags}
          onWorldTap={pinning ? onPinTap : null}
        />
        {pinning && (
          <div className="ed-pinbar" role="status">
            <span>
              {pinning.step === 'pic1' || pinning.step === 'pic2'
                ? `Tap a place you can find on the board, on the picture (${pinning.step === 'pic1' ? 'first' : 'second'} of two).`
                : 'Now tap where that place is on the board.'}
            </span>
            <button type="button" className="ghost" onClick={() => setPinning(null)}>
              Cancel
            </button>
          </div>
        )}
        <div className="ed-toolbar">
          {(
            [
              ['select', 'Select'],
              ['paint', 'Paint'],
              ['city', 'Add city'],
            ] as const
          ).map(([t, label]) => (
            <button
              key={t}
              type="button"
              className={tool === t ? '' : 'secondary'}
              onClick={() => {
                setTool(t);
                setTab('edit');
              }}
            >
              {label}
            </button>
          ))}
          <button type="button" className="secondary" disabled={!props.canUndo} onClick={props.undo} title="Undo (Ctrl+Z)">
            Undo
          </button>
          <button type="button" className="secondary" disabled={!props.canRedo} onClick={props.redo} title="Redo (Ctrl+Y)">
            Redo
          </button>
        </div>
      </div>
      <aside className="ed-panel">
        <nav className="tabs" role="tablist">
          {(
            [
              ['edit', 'Edit'],
              ['cities', 'Cities'],
              ['cards', 'Contracts'],
              ['picture', 'Picture'],
              ['map', 'Map'],
            ] as const
          ).map(([t, label]) => (
            <button
              key={t}
              type="button"
              role="tab"
              aria-selected={tab === t}
              className={tab === t ? 'tab active' : 'tab'}
              onClick={() => setTab(t)}
            >
              {label}
              {t === 'map' && check.errors.length > 0 && <span className="count">!</span>}
            </button>
          ))}
        </nav>
        <div className="ed-panel-body">
          {tab === 'edit' && (
            <EditTab
              doc={doc}
              commit={commit}
              tool={tool}
              terrain={terrain}
              setTerrain={setTerrain}
              brush={brush}
              setBrush={setBrush}
              selected={selected}
            />
          )}
          {tab === 'cities' && <CitiesTab doc={doc} onPick={goTo} />}
          {tab === 'cards' && <CardsTab doc={doc} commit={commit} />}
          {tab === 'picture' && (
            <PictureTab
              picture={picture}
              show={showPicture}
              setShow={setShowPicture}
              onChoose={(f) => void choosePicture(f)}
              setOpacity={(opacity) => picture && setPicture({ ...picture, opacity })}
              onPin={() => {
                setShowPicture(true);
                setPinning({ step: 'pic1' });
              }}
              pinning={pinning !== null}
              onFit={() =>
                picture &&
                setPicture({ ...picture, m: fitTransform(picture.image.width, picture.image.height, boardBox) })
              }
              onRemove={() => {
                setPicture(null);
                setPinning(null);
              }}
            />
          )}
          {tab === 'map' && (
            <MapTab
              doc={doc}
              commit={commit}
              check={check}
              onPick={goTo}
              onNew={props.onNew}
              onClose={props.onClose}
              serverId={props.serverId}
              setServerId={props.setServerId}
              savedDoc={props.savedDoc}
              setSavedDoc={props.setSavedDoc}
              onPlay={props.onPlay}
            />
          )}
        </div>
      </aside>
    </div>
  );
}

/* ---- Edit tab: tools and the selected milepost ---- */

function EditTab(props: {
  doc: EditDoc;
  commit: (d: EditDoc) => void;
  tool: Tool;
  terrain: Terrain;
  setTerrain: (t: Terrain) => void;
  brush: number;
  setBrush: (n: number) => void;
  selected: Coord | null;
}) {
  const { doc, commit, selected } = props;
  const m = selected ? milepostOf(doc, selected) : undefined;
  return (
    <div className="stack">
      {props.tool === 'paint' && (
        <>
          <h3>Paint terrain</h3>
          <div className="chips">
            {TERRAINS.map(({ t, label, color }) => (
              <button
                key={t}
                type="button"
                className={props.terrain === t ? 'chip terrain on' : 'chip terrain'}
                onClick={() => props.setTerrain(t)}
              >
                <span className="swatch" style={{ background: color }} /> {label}
              </button>
            ))}
          </div>
          <label className="field">
            <span>Brush: {props.brush === 0 ? 'one milepost' : `${props.brush} around`}</span>
            <input type="range" min={0} max={3} value={props.brush} onChange={(e) => props.setBrush(Number(e.target.value))} />
          </label>
          <p className="hint">Drag across the board to paint. Water never covers a city.</p>
        </>
      )}
      {props.tool === 'city' && <p className="hint">Tap a milepost to put a new city there, or tap a city to change it.</p>}
      {props.tool === 'select' && !m && <p className="hint">Tap a milepost to see and change it.</p>}
      {m && (
        <MilepostForm
          key={`${m.q},${m.r}`}
          doc={doc}
          at={{ q: m.q, r: m.r }}
          commit={commit}
        />
      )}
    </div>
  );
}

function MilepostForm({ doc, at, commit }: { doc: EditDoc; at: Coord; commit: (d: EditDoc) => void }) {
  const m = milepostOf(doc, at)!;
  const place = placeOf(doc, at);
  useGeo(); // so goodsAt can use the places' own goods
  const suggested = place ? goodsAt(place, 5) : [];
  const city = m.city;
  const [name, setName] = useState(city?.name ?? '');
  const [good, setGood] = useState('');
  useEffect(() => setName(city?.name ?? ''), [city?.name]);

  const update = (c: Partial<LrCity>) => city && commit(setCity(doc, at, { ...city, ...c }));
  const addGood = (g: string) => {
    const v = g.trim();
    if (!city || !v || city.produces?.includes(v)) return;
    update({ produces: [...(city.produces ?? []), v] });
    setGood('');
  };
  const saveName = () => {
    const v = name.trim();
    if (!city || !v || v === city.name) return setName(city?.name ?? '');
    if (citiesOnMap(doc).includes(v)) {
      window.alert(`There is already a city called ${v}.`);
      return setName(city.name);
    }
    update({ name: v });
  };

  return (
    <div className="stack">
      <h3>
        Milepost {at.q}, {at.r}
        {place && (
          <span className="muted">
            {' '}
            · {place.lat.toFixed(2)}°, {place.lon.toFixed(2)}°
          </span>
        )}
      </h3>
      <label className="field">
        <span>Terrain</span>
        <select
          value={m.terrain}
          onChange={(e) => commit(paintTerrain(doc, [at], e.target.value as Terrain))}
        >
          {TERRAINS.map(({ t, label }) => (
            <option key={t} value={t} disabled={t === 'water' && !!city}>
              {label}
            </option>
          ))}
        </select>
      </label>
      {!city && (
        <button
          type="button"
          className="secondary"
          onClick={() =>
            commit(setCity(doc, at, { name: newCityName(doc), size: 'small', produces: suggested.slice(0, 1) }))
          }
        >
          Put a city here
        </button>
      )}
      {city && (
        <>
          <label className="field">
            <span>City name</span>
            <input
              value={name}
              maxLength={40}
              onChange={(e) => setName(e.target.value)}
              onBlur={saveName}
              onKeyDown={(e) => e.key === 'Enter' && saveName()}
            />
          </label>
          <div className="row-form">
            <label className="field grow">
              <span>Size</span>
              <select
                value={city.size}
                onChange={(e) => {
                  const size = e.target.value as CitySize;
                  update({ size, great: size === 'major' ? true : city.great ?? false });
                }}
              >
                <option value="small">Small</option>
                <option value="medium">Medium</option>
                <option value="major">Major</option>
              </select>
            </label>
            <label className="check">
              <input type="checkbox" checked={city.great ?? false} onChange={(e) => update({ great: e.target.checked })} />
              Counts toward winning
            </label>
          </div>
          <div className="field">
            <span>Produces</span>
            <div className="chips">
              {(city.produces ?? []).map((g) => (
                <span key={g} className="chip">
                  {g}
                  <button
                    type="button"
                    className="chip-x ghost"
                    aria-label={`Remove ${g}`}
                    onClick={() => update({ produces: (city.produces ?? []).filter((x) => x !== g) })}
                  >
                    ×
                  </button>
                </span>
              ))}
              {(city.produces ?? []).length === 0 && <span className="muted">nothing yet</span>}
            </div>
          </div>
          <div className="row-form">
            <input
              list="goods-list"
              value={good}
              placeholder="Add a good…"
              onChange={(e) => setGood(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && addGood(good)}
            />
            <button type="button" className="secondary" onClick={() => addGood(good)} disabled={!good.trim()}>
              Add
            </button>
          </div>
          <datalist id="goods-list">
            {[...new Set([...goodsOnMap(doc), ...GOODS.map((g) => g.name)])].map((g) => (
              <option key={g} value={g} />
            ))}
          </datalist>
          {suggested.filter((g) => !city.produces?.includes(g)).length > 0 && (
            <div className="field">
              <span>Typical of this area</span>
              <div className="chips">
                {suggested
                  .filter((g) => !city.produces?.includes(g))
                  .map((g) => (
                    <button key={g} type="button" className="chip" onClick={() => addGood(g)}>
                      + {g}
                    </button>
                  ))}
              </div>
            </div>
          )}
          <button type="button" className="danger" onClick={() => commit(setCity(doc, at, null))}>
            Remove city
          </button>
        </>
      )}
    </div>
  );
}

/* ---- Cities tab ---- */

const SIZE_ORDER: Record<CitySize, number> = { major: 0, medium: 1, small: 2 };

function CitiesTab({ doc, onPick }: { doc: EditDoc; onPick: (c: Coord) => void }) {
  const cities = doc.mileposts
    .filter((m) => m.city)
    .sort((a, b) => SIZE_ORDER[a.city!.size] - SIZE_ORDER[b.city!.size] || a.city!.name.localeCompare(b.city!.name));
  const goods = goodsOnMap(doc);
  return (
    <div className="stack">
      <p className="hint">
        {cities.length} cities, {goods.length} goods. Tap a city to go to it.
      </p>
      <ul className="ed-list">
        {cities.map((m) => (
          <li key={`${m.q},${m.r}`}>
            <button type="button" className="ghost ed-row" onClick={() => onPick({ q: m.q, r: m.r })}>
              <span className={`badge size-${m.city!.size}`}>{m.city!.size}</span>
              <span className="grow">{m.city!.name}</span>
              <span className="muted">{(m.city!.produces ?? []).join(', ') || '—'}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/* ---- Contracts tab ---- */

function CardsTab({ doc, commit }: { doc: EditDoc; commit: (d: EditDoc) => void }) {
  const demand = doc.demand;
  const cards = demand?.cards ?? [];
  const gen = demand?.generate;
  const useGen = cards.length === 0 || gen !== undefined;
  const goods = goodsOnMap(doc);
  const cities = citiesOnMap(doc);
  const [sample, setSample] = useState<DemandCard[] | null>(null);
  const [sampleError, setSampleError] = useState<string | null>(null);

  const board = useMemo(() => {
    try {
      return parseLrMap(forPlay({ ...doc, demand: undefined }));
    } catch {
      return null;
    }
  }, [doc]);

  const setDemand = (cardsNext: readonly LrCard[], genNext: DemandSettings | undefined) => {
    const { demand: _d, ...rest } = doc;
    const d = {
      ...(cardsNext.length > 0 ? { cards: cardsNext } : {}),
      ...(genNext && (cardsNext.length > 0 || Object.keys(genNext).length > 0) ? { generate: genNext } : {}),
    };
    commit(Object.keys(d).length > 0 ? { ...rest, demand: d } : rest);
    setSample(null);
  };
  const setGen = (patch: Partial<Record<keyof DemandSettings, number | undefined>>) => {
    const next: Record<string, number> = { ...(gen ?? {}) };
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined || !Number.isFinite(v) || v <= 0) delete next[k];
      else next[k] = v;
    }
    setDemand(cards, next as DemandSettings);
  };
  const numOr = (v: string): number | undefined => (v.trim() === '' ? undefined : Number(v));

  const suggest = (commodity: string, city: string): number =>
    (board && payoutFor(board, commodity, city, gen ?? {})) ?? 20;

  const nextId = () => {
    const ids = new Set(cards.map((c) => c.id));
    for (let i = cards.length + 1; ; i++) if (!ids.has(`c${i}`)) return `c${i}`;
  };
  const addCard = () => {
    const commodity = goods[0];
    const city = cities.find((c) => c !== undefined);
    if (!commodity || !city) return;
    // The first written card joins the generated ones rather than replacing them.
    const keep = cards.length === 0 && gen === undefined ? {} : gen;
    setDemand([...cards, { id: nextId(), offers: [{ commodity, city, payout: suggest(commodity, city) }] }], keep);
  };
  const updateCard = (i: number, card: LrCard | null) => {
    const next = cards.slice();
    if (card) next[i] = card;
    else next.splice(i, 1);
    setDemand(next, gen);
  };

  const deal = () => {
    setSampleError(null);
    try {
      const b = parseLrMap(forPlay(doc));
      const deck = buildDemandDeck(b, Math.floor(Math.random() * 1e9), Math.max(24, 2 * cities.length));
      setSample(deck.sort(() => Math.random() - 0.5).slice(0, 6));
    } catch (e) {
      setSampleError((e as Error).message.replace(/^invalid \.lrmap: /, ''));
    }
  };
  const broken = checkMap(doc).errors.some((e) => e.startsWith('demand'));

  return (
    <div className="stack">
      <p className="hint">
        Contracts pay by distance: the shortest land route from the nearest city that makes the good. Use generated
        cards, write your own, or both.
      </p>
      <label className="check">
        <input
          type="checkbox"
          checked={useGen}
          disabled={cards.length === 0}
          onChange={(e) => setDemand(cards, e.target.checked ? {} : undefined)}
        />
        Generated cards{cards.length > 0 ? ' (top up the written ones)' : ''}
      </label>
      {useGen && (
        <div className="ed-box">
          <label className="field">
            <span>Cards in the deck</span>
            <input type="number" min={1} placeholder="auto" value={gen?.size ?? ''} onChange={(e) => setGen({ size: numOr(e.target.value) })} />
          </label>
          <label className="field">
            <span>Offers per card</span>
            <input type="number" min={1} max={6} placeholder="3" value={gen?.offersPerCard ?? ''} onChange={(e) => setGen({ offersPerCard: numOr(e.target.value) })} />
          </label>
          <label className="field">
            <span>Lowest payout</span>
            <input type="number" min={1} placeholder="10" value={gen?.minPayout ?? ''} onChange={(e) => setGen({ minPayout: numOr(e.target.value) })} />
          </label>
          <label className="field">
            <span>Highest payout</span>
            <input type="number" min={1} placeholder="48 or more" value={gen?.maxPayout ?? ''} onChange={(e) => setGen({ maxPayout: numOr(e.target.value) })} />
          </label>
          <label className="field">
            <span>Fixed $ per milepost</span>
            <input type="number" min={0.1} step={0.1} placeholder="scaled to the map" value={gen?.perMilepost ?? ''} onChange={(e) => setGen({ perMilepost: numOr(e.target.value) })} />
          </label>
        </div>
      )}

      <div className="actions">
        <h3>Written cards ({cards.length})</h3>
        <button type="button" className="secondary" onClick={addCard} disabled={goods.length === 0 || cities.length < 2}>
          Add card
        </button>
      </div>
      {broken && (
        <div className="notice">
          Some written cards name a city or good that is no longer on the map.{' '}
          <button type="button" className="secondary" onClick={() => commit(dropBrokenOffers(doc))}>
            Remove those offers
          </button>
        </div>
      )}
      {cards.map((card, i) => (
        <div key={card.id} className="contract stack">
          {card.offers.map((o, j) => {
            const setOffer = (patch: Partial<typeof o> | null) => {
              const offers = card.offers.slice();
              if (patch) offers[j] = { ...o, ...patch };
              else offers.splice(j, 1);
              updateCard(i, offers.length > 0 ? { ...card, offers } : null);
            };
            return (
              <div key={j} className="ed-offer">
                <select value={o.commodity} onChange={(e) => setOffer({ commodity: e.target.value })} aria-label="Good">
                  {[...new Set([o.commodity, ...goods])].map((g) => (
                    <option key={g}>{g}</option>
                  ))}
                </select>
                <span className="muted">to</span>
                <select value={o.city} onChange={(e) => setOffer({ city: e.target.value })} aria-label="City">
                  {[...new Set([o.city, ...cities])].map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </select>
                <span className="ed-offer-pay">
                  <span className="muted">$</span>
                  <input
                    type="number"
                    min={1}
                    value={o.payout}
                    aria-label="Payout"
                    onChange={(e) => setOffer({ payout: Math.max(1, Math.round(Number(e.target.value) || 1)) })}
                  />
                  <button type="button" className="ghost" onClick={() => setOffer({ payout: suggest(o.commodity, o.city) })}>
                    Pay by distance
                  </button>
                  <button type="button" className="ghost" aria-label="Remove offer" onClick={() => setOffer(null)}>
                    ×
                  </button>
                </span>
              </div>
            );
          })}
          {card.offers.length < 3 && (
            <button
              type="button"
              className="ghost"
              onClick={() => {
                const commodity = goods.find((g) => !card.offers.some((o) => o.commodity === g)) ?? goods[0]!;
                const city = cities[(i + card.offers.length) % cities.length]!;
                updateCard(i, { ...card, offers: [...card.offers, { commodity, city, payout: suggest(commodity, city) }] });
              }}
            >
              + offer
            </button>
          )}
        </div>
      ))}

      <div className="actions">
        <h3>Try a hand</h3>
        <button type="button" className="secondary" onClick={deal}>
          Deal 6 cards
        </button>
      </div>
      {sampleError && <p className="notice">{sampleError}</p>}
      {sample?.map((c) => (
        <div key={c.id} className="contract">
          {c.offers.map((o, j) => (
            <div key={j} className="offer">
              <span className="grow">
                {o.commodity} → {o.city}
              </span>
              <strong>${o.payout}</strong>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

/* ---- Picture tab: trace over a picture ---- */

function PictureTab(props: {
  picture: Picture | null;
  show: boolean;
  setShow: (v: boolean) => void;
  onChoose: (f: File | undefined) => void;
  setOpacity: (v: number) => void;
  onPin: () => void;
  pinning: boolean;
  onFit: () => void;
  onRemove: () => void;
}) {
  const { picture } = props;
  return (
    <div className="stack">
      <p className="hint">
        Lay a picture of a map under the board and paint and place cities over it. Pin two places on the picture to
        where they are on the board, and it is moved, turned and sized to match.
      </p>
      <label className="button-like secondary">
        {picture ? 'Choose another picture…' : 'Choose a picture…'}
        <input type="file" accept="image/*" hidden onChange={(e) => props.onChoose(e.target.files?.[0])} />
      </label>
      {picture && (
        <>
          <label className="check">
            <input type="checkbox" checked={props.show} onChange={(e) => props.setShow(e.target.checked)} />
            Show the picture
          </label>
          <label className="field">
            <span>See-through: {Math.round((1 - picture.opacity) * 100)}%</span>
            <input
              type="range"
              min={0.1}
              max={1}
              step={0.05}
              value={picture.opacity}
              onChange={(e) => props.setOpacity(Number(e.target.value))}
            />
          </label>
          <button type="button" disabled={props.pinning} onClick={props.onPin}>
            {props.pinning ? 'Pinning: tap on the board…' : 'Line up with two places'}
          </button>
          <div className="actions">
            <button type="button" className="secondary" onClick={props.onFit}>
              Fit to the board
            </button>
            <button type="button" className="ghost" onClick={props.onRemove}>
              Remove picture
            </button>
          </div>
        </>
      )}
      <p className="hint">
        The picture stays in this browser: it is never uploaded or saved with the map. Trace only pictures you may
        use, and draw the map in your own way; a map copied line for line from someone else&rsquo;s work is not yours
        to share.
      </p>
    </div>
  );
}

/* ---- Map tab: name, checks, files ---- */

function MapTab(props: {
  doc: EditDoc;
  commit: (d: EditDoc) => void;
  check: ReturnType<typeof checkMap>;
  /** Show a milepost on the board. */
  onPick: (c: Coord) => void;
  onNew: () => void;
  onClose: () => void;
  serverId: string | null;
  setServerId: (id: string | null) => void;
  savedDoc: EditDoc | null;
  setSavedDoc: (d: EditDoc | null) => void;
  onPlay: (mapId: string) => void;
}) {
  const { doc, commit, check, serverId, savedDoc, setSavedDoc } = props;
  const [busy, setBusy] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const mine = serverId !== null && ownsMap(serverId);
  const upToDate = mine && savedDoc === doc;

  const save = async (): Promise<string | null> => {
    setFailed(null);
    setStatus(null);
    setBusy('Saving…');
    try {
      const saved = await saveMap(doc, serverId);
      props.setServerId(saved.id);
      setSavedDoc(doc);
      setStatus(saved.id === serverId ? 'Saved.' : 'Saved. Everyone on this server can now play it.');
      return saved.id;
    } catch (e) {
      setFailed((e as Error).message);
      return null;
    } finally {
      setBusy(null);
    }
  };
  // Maps this browser saved before, that this one could be saved over (say, a region generated again).
  const [replaceable, setReplaceable] = useState<ServerMapInfo[]>([]);
  const [target, setTarget] = useState('');
  useEffect(() => {
    if (mine) return;
    let live = true;
    ownedMaps().then(
      (list) => {
        if (!live) return;
        setReplaceable(list);
        // Suggest the saved map with the same name, if there is one.
        setTarget((t) => (list.some((m) => m.id === t) ? t : (list.find((m) => m.name === doc.name)?.id ?? '')));
      },
      () => live && setReplaceable([]),
    );
    return () => {
      live = false;
    };
  }, [mine, doc.name]);
  const replace = async () => {
    const old = replaceable.find((m) => m.id === target);
    if (!old) return;
    if (!window.confirm(`Replace “${old.name}” on the server with this map? Games already started on it carry on with the old one.`)) {
      return;
    }
    setFailed(null);
    setStatus(null);
    setBusy('Saving…');
    try {
      const saved = await replaceMap(doc, old.id);
      props.setServerId(saved.id);
      setSavedDoc(doc);
      setStatus(`Saved over “${old.name}”. New games on it use this map.`);
    } catch (e) {
      setFailed((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const play = async () => {
    const id = upToDate ? serverId : await save();
    if (id) props.onPlay(id);
  };
  const remove = async () => {
    if (!serverId || !window.confirm('Delete this map from the server? Games already started on it carry on.')) return;
    setFailed(null);
    setBusy('Deleting…');
    try {
      await deleteMap(serverId);
      props.setServerId(null);
      setSavedDoc(null);
      setStatus('Deleted from the server. Your draft is still here.');
    } catch (e) {
      setFailed((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const [name, setName] = useState(doc.name);
  useEffect(() => setName(doc.name), [doc.name]);
  const land = doc.mileposts.filter((m) => m.terrain !== 'water').length;

  // Deliveries the deck asks for at cities track cannot reach: the file is not fit to share either.
  const cutOff = unreachableError(check.unreachable);
  const download = () => {
    if (cutOff) return;
    const file = forPlay(doc);
    const blob = new Blob([JSON.stringify(file)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${slug(doc.name)}.lrmap.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div className="stack">
      <label className="field">
        <span>Map name</span>
        <input
          value={name}
          maxLength={60}
          onChange={(e) => setName(e.target.value)}
          onBlur={() => name.trim() && name.trim() !== doc.name && commit({ ...doc, name: name.trim() })}
        />
      </label>
      <p className="hint">
        {land.toLocaleString()} land mileposts, {citiesOnMap(doc).length} cities, {goodsOnMap(doc).length} goods
        {doc.geo ? `; mileposts ${doc.geo.spacingKm} km apart` : ''}.
      </p>
      {check.errors.length > 0 && (
        <div className="notice" role="alert">
          <strong>Not playable yet:</strong>
          <ul>
            {check.errors.map((e) => (
              <li key={e}>{e}</li>
            ))}
          </ul>
        </div>
      )}
      {check.warnings.length > 0 && (
        <ul className="hint">
          {check.warnings.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      )}
      {check.unreachable.length > 0 && (
        <>
          <h3>Cities track cannot reach</h3>
          <p className="hint">
            Marked on the board. Join each to a major city with land track can be built on, move it, or take it off
            the cards. Tap one to go to it.
          </p>
          <ul className="ed-list">
            {check.unreachable.map((u) => (
              <li key={`${u.coord.q},${u.coord.r}`}>
                <button type="button" className="ghost ed-row" onClick={() => props.onPick(u.coord)}>
                  <span className={`badge ${u.severity === 'error' ? 'bad' : 'warn'}`}>
                    {u.severity === 'error' ? 'on the cards' : 'not on the cards'}
                  </span>
                  <span className="grow">{u.name}</span>
                  <span className="muted">{u.reason}</span>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      {check.errors.length === 0 && <p className="hint">Ready to play.</p>}
      <h3>On this server</h3>
      <p className="hint">
        {mine
          ? upToDate
            ? 'Saved; no changes since.'
            : 'Saved here before. Save again to share your latest changes.'
          : 'Save the map here to play it, and to let others play it too.'}
      </p>
      <div className="actions">
        <button type="button" disabled={check.errors.length > 0 || busy !== null} onClick={() => void play()}>
          {upToDate ? 'Play it' : 'Save and play'}
        </button>
        <button
          type="button"
          className="secondary"
          disabled={check.errors.length > 0 || busy !== null || upToDate}
          onClick={() => void save()}
        >
          {busy ?? (mine ? 'Save changes' : 'Save to this server')}
        </button>
      </div>
      {!mine && replaceable.length > 0 && (
        <div className="stack">
          <label className="field">
            <span>Or replace a map you saved</span>
            <select value={target} onChange={(e) => setTarget(e.target.value)}>
              <option value="">Choose a map…</option>
              {replaceable.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </label>
          <div className="actions">
            <button
              type="button"
              className="secondary"
              disabled={check.errors.length > 0 || busy !== null || !target}
              onClick={() => void replace()}
            >
              Save over it
            </button>
          </div>
        </div>
      )}
      {status && <p className="hint" role="status">{status}</p>}
      {failed && (
        <p className="notice" role="alert">
          {failed}
        </p>
      )}
      <p className="hint">
        Saved maps can be seen and played by everyone on this server. Only save maps you made yourself: do not trace
        over maps you have no right to share.
      </p>
      {mine && (
        <button type="button" className="ghost" disabled={busy !== null} onClick={() => void remove()}>
          Delete from the server
        </button>
      )}
      <h3>File</h3>
      <button type="button" className="secondary" disabled={cutOff !== null} onClick={download}>
        Download map file
      </button>
      {cutOff && <p className="notice">Can’t download yet: {cutOff}.</p>}
      <p className="hint">Your work is kept in this browser as you go. Download the file to keep a copy of your own.</p>
      <button type="button" className="secondary" onClick={props.onNew}>
        New map…
      </button>
      <button type="button" className="ghost" onClick={props.onClose}>
        Back to menu
      </button>
      {doc.attribution && <p className="hint">{doc.attribution}</p>}
      <p className="hint">The file is marked with the licence {doc.license ?? 'CC-BY-SA-4.0'}.</p>
    </div>
  );
}
