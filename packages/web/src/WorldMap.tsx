// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

/**
 * A plain world map (Natural Earth coastlines, lakes and borders) to pick a
 * region on: drag to draw a box, or with the "Pick" tool tap countries or
 * states; right-drag, space+drag, scroll or the "Move" tool to move around;
 * wheel or pinch to zoom.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import type { GeoBox, GeoData, RegionPick } from '@librerails/mapfmt';
import { readWheel } from './geometry';

interface View {
  /** Centre, degrees. */
  readonly lon: number;
  readonly lat: number;
  /** Screen pixels per degree. */
  readonly k: number;
}

export type WorldTool = 'draw' | 'move' | 'pick';

interface Props {
  readonly geo: GeoData;
  readonly box: GeoBox | null;
  readonly onBox: (box: GeoBox) => void;
  readonly tool: WorldTool;
  /** Bump to fly the view to the current box. */
  readonly flyKey?: number;
  /** Picked countries or states, shaded. */
  readonly picks?: readonly RegionPick[];
  /** With the "pick" tool: a tap at a place. */
  readonly onPick?: (at: { lat: number; lon: number }) => void;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

function buildPaths(geo: GeoData) {
  const poly = (polys: GeoData['land']) => {
    const p = new Path2D();
    for (const rings of polys) {
      for (const r of rings) {
        for (let i = 0; i + 1 < r.length; i += 2) {
          if (i === 0) p.moveTo(r[i]!, r[i + 1]!);
          else p.lineTo(r[i]!, r[i + 1]!);
        }
        p.closePath();
      }
    }
    return p;
  };
  const lines = (ls: GeoData['rivers']) => {
    const p = new Path2D();
    for (const r of ls) {
      for (let i = 0; i + 1 < r.length; i += 2) {
        if (i === 0) p.moveTo(r[i]!, r[i + 1]!);
        else p.lineTo(r[i]!, r[i + 1]!);
      }
    }
    return p;
  };
  return {
    land: poly(geo.land),
    lakes: poly(geo.lakes),
    borders: lines(geo.borders),
    states: lines(geo.states),
    rivers: lines(geo.rivers),
  };
}

function pickPath(picks: readonly RegionPick[]): Path2D {
  const p = new Path2D();
  for (const { region, parts } of picks) {
    for (const i of parts) {
      for (const r of region.polys[i] ?? []) {
        for (let j = 0; j + 1 < r.length; j += 2) {
          if (j === 0) p.moveTo(r[j]!, r[j + 1]!);
          else p.lineTo(r[j]!, r[j + 1]!);
        }
        p.closePath();
      }
    }
  }
  return p;
}

export function WorldMap({ geo, box, onBox, tool, flyKey, picks = [], onPick }: Props) {
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [view, setView] = useState<View>({ lon: 0, lat: 20, k: 2 });
  const [draft, setDraft] = useState<GeoBox | null>(null);
  const paths = useMemo(() => buildPaths(geo), [geo]);
  const picked = useMemo(() => pickPath(picks), [picks]);
  const drag = useRef<{ kind: 'pan' | 'box'; x: number; y: number; lon: number; lat: number } | null>(null);
  const space = useRef(false);
  const tap = useRef<{ x: number; y: number; lon: number; lat: number } | null>(null);
  const lastTouchpad = useRef(0);
  const viewRef = useRef(view);
  viewRef.current = view;

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      setSize({ w: Math.floor(r.width), h: Math.floor(r.height) });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Start with the whole world in view; fly to the box when asked.
  const fitted = useRef(false);
  useEffect(() => {
    if (size.w === 0) return;
    if (!fitted.current) {
      fitted.current = true;
      setView({ lon: 10, lat: 15, k: Math.max(1, Math.min(size.w / 360, size.h / 150)) });
    }
  }, [size.w, size.h]);
  useEffect(() => {
    if (!box || size.w === 0 || flyKey === undefined || flyKey === 0) return;
    const k = Math.min((size.w * 0.8) / (box.east - box.west), (size.h * 0.8) / (box.north - box.south));
    setView({ lon: (box.west + box.east) / 2, lat: (box.south + box.north) / 2, k: clamp(k, 1, 400) });
    // Only on request: the user draws boxes without the map jumping.
  }, [flyKey]);

  const toGeo = (x: number, y: number, v = viewRef.current) => ({
    lon: clamp(v.lon + (x - size.w / 2) / v.k, -180, 180),
    lat: clamp(v.lat - (y - size.h / 2) / v.k, -85, 85),
  });

  // Draw.
  useEffect(() => {
    const c = canvas.current;
    if (!c || size.w === 0) return;
    const dpr = window.devicePixelRatio || 1;
    c.width = size.w * dpr;
    c.height = size.h * dpr;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    const { lon, lat, k } = view;
    const s = geo.scale;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#0d2233';
    ctx.fillRect(0, 0, size.w, size.h);
    // Packed units → screen.
    ctx.setTransform((dpr * k) / s, 0, 0, (-dpr * k) / s, dpr * (size.w / 2 - lon * k), dpr * (size.h / 2 + lat * k));
    const px = s / k; // one screen pixel in packed units
    ctx.fillStyle = '#2c4632';
    ctx.fill(paths.land, 'evenodd');
    ctx.fillStyle = '#0d2233';
    ctx.fill(paths.lakes, 'evenodd');
    ctx.lineJoin = 'round';
    if (k > 6) {
      ctx.strokeStyle = 'rgba(95, 168, 224, 0.55)';
      ctx.lineWidth = px;
      ctx.stroke(paths.rivers);
    }
    if (k > 4) {
      ctx.strokeStyle = 'rgba(230, 237, 243, 0.18)';
      ctx.lineWidth = px;
      ctx.stroke(paths.states);
    }
    ctx.strokeStyle = 'rgba(230, 237, 243, 0.45)';
    ctx.lineWidth = px * 1.2;
    ctx.stroke(paths.borders);
    if (picks.length > 0) {
      // Picked outlines share the packed scale of the world map.
      ctx.fillStyle = 'rgba(255, 196, 61, 0.28)';
      ctx.fill(picked, 'evenodd');
      ctx.strokeStyle = '#ffc43d';
      ctx.lineWidth = px * 1.6;
      ctx.stroke(picked);
    }

    // Back to screen space for cities and the box.
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const sx = (lo: number) => size.w / 2 + (lo - lon) * k;
    const sy = (la: number) => size.h / 2 - (la - lat) * k;
    const minPop = k > 60 ? 50_000 : k > 25 ? 250_000 : k > 10 ? 1_000_000 : k > 5 ? 3_000_000 : 8_000_000;
    ctx.font = '12px system-ui, sans-serif';
    ctx.textBaseline = 'middle';
    const taken: { x: number; y: number }[] = [];
    for (const [name, la, lo, pop] of geo.places) {
      if (pop < minPop) break;
      const x = sx(lo);
      const y = sy(la);
      if (x < -50 || y < -20 || x > size.w + 50 || y > size.h + 20) continue;
      if (taken.some((t) => Math.abs(t.x - x) < 70 && Math.abs(t.y - y) < 16)) continue;
      taken.push({ x, y });
      ctx.fillStyle = '#e6edf3';
      ctx.beginPath();
      ctx.arc(x, y, 2.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.lineWidth = 3;
      ctx.strokeStyle = '#0b0e13';
      ctx.strokeText(name, x + 5, y);
      ctx.fillStyle = '#c9d4de';
      ctx.fillText(name, x + 5, y);
    }
    const b = draft ?? box;
    if (b) {
      const x0 = sx(b.west);
      const x1 = sx(b.east);
      const y0 = sy(b.north);
      const y1 = sy(b.south);
      ctx.fillStyle = 'rgba(74, 163, 255, 0.14)';
      ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
      ctx.strokeStyle = '#4aa3ff';
      ctx.lineWidth = 2;
      ctx.setLineDash(draft ? [6, 4] : []);
      ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
      ctx.setLineDash([]);
    }
  }, [view, size, paths, geo, box, draft, picks, picked]);

  // Wheel: zoom at the cursor; a touchpad's two-finger scroll moves the map.
  useEffect(() => {
    const c = canvas.current;
    if (!c) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = c.getBoundingClientRect();
      const x = e.clientX - r.left;
      const y = e.clientY - r.top;
      const now = performance.now();
      const { intent, touchpad } = readWheel(e, now - lastTouchpad.current < 400);
      if (touchpad) lastTouchpad.current = now;
      setView((v) => {
        if (intent.kind === 'pan') {
          return { ...v, lon: clamp(v.lon - intent.dx / v.k, -200, 200), lat: clamp(v.lat + intent.dy / v.k, -85, 85) };
        }
        const k = clamp(v.k * intent.factor, 1, 400);
        const at = { lon: v.lon + (x - c.clientWidth / 2) / v.k, lat: v.lat - (y - c.clientHeight / 2) / v.k };
        return { k, lon: at.lon - (x - c.clientWidth / 2) / k, lat: at.lat + (y - c.clientHeight / 2) / k };
      });
    };
    c.addEventListener('wheel', onWheel, { passive: false });
    return () => c.removeEventListener('wheel', onWheel);
  }, []);

  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.key === ' ' && !(e.target instanceof HTMLInputElement) && !(e.target instanceof HTMLButtonElement)) {
        space.current = true;
      }
    };
    const up = (e: KeyboardEvent) => {
      if (e.key === ' ') space.current = false;
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
    };
  }, []);

  const local = (e: React.PointerEvent) => {
    const r = canvas.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  const onDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    canvas.current?.setPointerCapture(e.pointerId);
    const p = local(e);
    // Picking pans when dragged, and picks on a tap.
    const pan = tool === 'move' || tool === 'pick' || e.button === 1 || e.button === 2 || space.current;
    const g = toGeo(p.x, p.y);
    drag.current = { kind: pan ? 'pan' : 'box', x: p.x, y: p.y, lon: g.lon, lat: g.lat };
    tap.current = tool === 'pick' && e.button === 0 && !space.current ? { x: p.x, y: p.y, lon: g.lon, lat: g.lat } : null;
  };
  const onMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const d = drag.current;
    if (!d) return;
    const p = local(e);
    if (tap.current && Math.hypot(p.x - tap.current.x, p.y - tap.current.y) > 6) tap.current = null;
    if (d.kind === 'pan') {
      const dx = p.x - d.x;
      const dy = p.y - d.y;
      d.x = p.x;
      d.y = p.y;
      setView((v) => ({ ...v, lon: clamp(v.lon - dx / v.k, -200, 200), lat: clamp(v.lat + dy / v.k, -85, 85) }));
      return;
    }
    const g = toGeo(p.x, p.y);
    setDraft({
      west: Math.min(d.lon, g.lon),
      east: Math.max(d.lon, g.lon),
      south: Math.min(d.lat, g.lat),
      north: Math.max(d.lat, g.lat),
    });
  };
  const onUp = () => {
    drag.current = null;
    const t = tap.current;
    tap.current = null;
    if (t && onPick) onPick({ lat: t.lat, lon: t.lon });
    if (draft && draft.east - draft.west > 0.2 && draft.north - draft.south > 0.2) {
      const r = (v: number) => Math.round(v * 100) / 100;
      onBox({ south: r(draft.south), west: r(draft.west), north: r(draft.north), east: r(draft.east) });
    }
    setDraft(null);
  };

  const zoom = (f: number) => setView((v) => ({ ...v, k: clamp(v.k * f, 1, 400) }));

  return (
    <div className="board world-map" ref={wrap}>
      <canvas
        ref={canvas}
        style={{ width: size.w, height: size.h, cursor: tool === 'move' ? 'grab' : tool === 'pick' ? 'pointer' : 'crosshair' }}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        onContextMenu={(e) => e.preventDefault()}
        role="img"
        aria-label="World map: drag to choose a region"
      />
      <div className="zoom-controls">
        <button type="button" aria-label="Zoom in" onClick={() => zoom(1.5)}>
          +
        </button>
        <button type="button" aria-label="Zoom out" onClick={() => zoom(1 / 1.5)}>
          −
        </button>
      </div>
    </div>
  );
}
