// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

/**
 * The board: a canvas with a camera. All input goes through Pointer Events so
 * mouse, touch and pen behave the same way:
 *
 * - drag from a milepost: plan a route (snaps to mileposts, gaps auto-routed);
 * - drag from empty space, right- or middle-drag, or space+drag: pan;
 * - two fingers on a touch screen: pinch-zoom and pan;
 * - tap a milepost: start a plan, or extend the plan to it (tap, tap: done);
 * - touchpad: two-finger scroll pans, pinch zooms; mouse wheel zooms;
 * - keys: arrows or WASD pan (shift: further), + and - zoom, 0 fits the board.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import type { Coord, DisasterKind, GameState, MapFeatureKind, Milepost, PlayerId } from '@librerails/core';
import { coordKey, disasterArea, sameCoord } from '@librerails/core';
import {
  BoardIndex,
  fitBoard,
  HEX_SIZE,
  MILEPOST_SPACING,
  panBy,
  readWheel,
  screenToWorld,
  toWorld,
  worldToScreen,
  zoomAt,
  type Camera,
  type Point,
} from './geometry';
import type { MovePreview, TrackPreview } from './planner';

/** `edit`: the map editor; taps (and, with `dragEdits`, drags) over mileposts go to `onPlanPoint`. */
export type PlanMode = 'build' | 'move' | 'view' | 'edit';

export interface BoardProps {
  readonly game: GameState;
  readonly index: BoardIndex;
  readonly mode: PlanMode;
  readonly me: PlayerId | null;
  readonly plan: readonly Coord[];
  readonly trackPreview: TrackPreview | null;
  readonly movePreview: MovePreview | null;
  /** Called with a milepost the user pressed, tapped or dragged onto. */
  readonly onPlanPoint: (c: Coord, kind: 'start' | 'extend') => void;
  /** Cities to make flash, e.g. where a contract's goods come from and go to. */
  readonly highlight?: BoardHighlight | null;
  /** Glide the view to this milepost whenever `key` changes (e.g. a move starts). */
  readonly focus?: BoardFocus | null;
  /** A milepost to ring, e.g. the one open in the map editor. */
  readonly selected?: Coord | null;
  /** In `edit` mode: a drag from a milepost paints across mileposts instead of panning. */
  readonly dragEdits?: boolean;
  /** A picture laid over the terrain, to trace a map from (map editor). */
  readonly underlay?: BoardUnderlay | null;
  /** Points to mark with a cross, in world units (pins while lining up a picture). */
  readonly marks?: readonly Point[];
  /** Mileposts to flag as a problem (map editor: cities track cannot reach); `severe` ones in red. */
  readonly flags?: readonly BoardFlag[];
  /** When set, a tap anywhere reports its world point here instead of picking a milepost. */
  readonly onWorldTap?: ((w: Point) => void) | null;
}

export interface BoardUnderlay {
  readonly image: CanvasImageSource;
  /** Picture pixels → world units, as a canvas transform. */
  readonly m: readonly [number, number, number, number, number, number];
  readonly opacity: number;
}

export interface BoardFlag {
  readonly at: Coord;
  readonly severe: boolean;
  /** A short label drawn under the milepost. */
  readonly label: string;
}

export interface BoardFocus {
  readonly at: Coord;
  readonly key: string;
}

export interface BoardHighlight {
  /** Cities producing the goods. */
  readonly sources: readonly Coord[];
  /** The city that wants them. */
  readonly dest: Coord | null;
}

const TERRAIN_FILL: Record<string, string> = {
  plain: '#26402c',
  forest: '#1b3624',
  hill: '#4a4026',
  mountain: '#3d3d45',
  alpine: '#5e636d',
  'hot-desert': '#a3843f',
  'cold-desert': '#7c7864',
  tundra: '#6f8c88',
  wetland: '#496866',
  water: '#183a55',
};

/** Disaster areas on the board (see also --disaster colours in the stylesheet). */
export const DISASTER_COLOR: Record<DisasterKind, string> = {
  blizzard: '#dce8ff',
  sandstorm: '#f0b74a',
  flood: '#3d8bff',
  derailment: '#ff8a3d',
  strike: '#c77dff',
  conflict: '#ff4a4a',
  outbreak: '#8fd14f',
};
const DISASTER_TINT: Record<DisasterKind, string> = Object.fromEntries(
  Object.entries(DISASTER_COLOR).map(([k, c]) => [k, `${c}55`]),
) as Record<DisasterKind, string>;

/** How each kind of map line is drawn: colour, width in screen px, dashes. */
const FEATURE_STYLE: Record<MapFeatureKind, { color: string; width: number; dash?: number[]; under?: string }> = {
  coast: { color: '#7cc4e8', width: 2.2, under: '#0d2a3d' },
  lake: { color: '#5fa8e0', width: 2 },
  river: { color: '#4c8fd6', width: 1.8 },
  border: { color: '#c9b458', width: 1.2, dash: [6, 5] },
};
const FEATURE_ORDER: readonly MapFeatureKind[] = ['border', 'river', 'lake', 'coast'];

const TAP_SLOP = 8; // screen px a pointer may wander and still be a tap

interface Gesture {
  kind: 'pan' | 'plan' | 'pinch';
  startX: number;
  startY: number;
  moved: boolean;
  lastKey: string | null;
  /** Milepost under the first press, for tap handling. */
  pressed: Milepost | null;
  pinchDist?: number;
  pinchMid?: Point;
}

export function Board(props: BoardProps) {
  const { game, index, mode } = props;
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [cam, setCam] = useState<Camera | null>(null);
  const [hover, setHover] = useState<Coord | null>(null);
  const pointers = useRef(new Map<number, Point>());
  const gesture = useRef<Gesture | null>(null);
  const propsRef = useRef(props);
  propsRef.current = props;
  const camRef = useRef(cam);
  camRef.current = cam;
  /** Space is held: any drag pans. */
  const spaceDown = useRef(false);
  /** When the last touchpad scroll arrived (ms), to keep a gesture panning. */
  const lastTouchpad = useRef(0);
  /** Bumped to cancel a running camera glide (the player took over). */
  const glide = useRef(0);

  /* ---- sizing ---- */
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    // Measure now too: ResizeObserver callbacks are deferred in hidden tabs.
    const r0 = el.getBoundingClientRect();
    setSize({ w: Math.floor(r0.width), h: Math.floor(r0.height) });
    const ro = new ResizeObserver(([entry]) => {
      if (!entry) return;
      const { width, height } = entry.contentRect;
      setSize({ w: Math.floor(width), h: Math.floor(height) });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const fit = useCallback(() => {
    if (size.w === 0 || size.h === 0) return;
    setCam(fitBoard(index.board, size.w, size.h, Math.min(48, size.w / 12), barHeight()));
  }, [index, size.w, size.h]);

  /** Screen height the floating action bar covers, to keep things clear of it. */
  const barHeight = (): number => {
    const bar = wrapRef.current?.parentElement?.querySelector('.action-bar');
    return bar ? bar.getBoundingClientRect().height + 16 : 0;
  };

  // Glide to the focus milepost when it changes, zooming in if the board is
  // too far out to see the track around it.
  const focusKey = props.focus?.key ?? null;
  useEffect(() => {
    const f = propsRef.current.focus;
    const start = camRef.current;
    if (!f || !start || size.w === 0) return;
    const w = toWorld(f.at, index.board.layout ?? 'pointy');
    const zoom = Math.max(start.zoom, Math.min(1, 26 / MILEPOST_SPACING));
    const viewH = Math.max(1, size.h - barHeight());
    const from = { x: start.x + size.w / 2 / start.zoom, y: start.y + viewH / 2 / start.zoom };
    const token = ++glide.current;
    userMoved.current = true;
    const t0 = performance.now();
    const DURATION = 550;
    let raf = 0;
    const step = (t: number): void => {
      if (token !== glide.current) return;
      const k = Math.min(1, (t - t0) / DURATION);
      const e = 1 - Math.pow(1 - k, 3); // ease out
      const z = start.zoom * Math.pow(zoom / start.zoom, e);
      const cx = from.x + (w.x - from.x) * e;
      const cy = from.y + (w.y - from.y) * e;
      setCam({ zoom: z, x: cx - size.w / 2 / z, y: cy - viewH / 2 / z });
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
    // Only a new focus key starts a glide (or the first camera, after a
    // reload mid-move); the rest is read when it does.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusKey, size.w > 0, cam !== null]);

  // Fit when the board or the viewport changes (e.g. rotating a tablet),
  // until the player pans or zooms themselves.
  const userMoved = useRef(false);
  const fittedFor = useRef<string | null>(null);
  useEffect(() => {
    if (size.w === 0) return;
    if (fittedFor.current !== index.board.id) {
      fittedFor.current = index.board.id;
      userMoved.current = false;
    }
    if (!userMoved.current) fit();
  }, [fit, index, size.w, size.h]);

  const fitAndReset = useCallback(() => {
    userMoved.current = false;
    fit();
  }, [fit]);

  /* ---- drawing ---- */
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !cam || size.w === 0) return;
    const dpr = window.devicePixelRatio || 1;
    if (canvas.width !== size.w * dpr || canvas.height !== size.h * dpr) {
      canvas.width = size.w * dpr;
      canvas.height = size.h * dpr;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    // Flashing highlights need a frame loop; otherwise draw once per change.
    let raf = 0;
    const frame = (t: number): void => {
      draw(ctx, dpr, size, cam, propsRef.current, hover, t);
      if (propsRef.current.highlight) raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [
    cam,
    size,
    hover,
    game,
    props.plan,
    props.trackPreview,
    props.movePreview,
    props.highlight,
    props.selected,
    props.underlay,
    props.marks,
    props.flags,
    mode,
  ]);

  /* ---- input ---- */
  const hitRadius = (pointerType: string, c: Camera): number => {
    // Fingers are imprecise: allow a bigger radius, at least ~24 screen px.
    const base = pointerType === 'mouse' ? MILEPOST_SPACING * 0.5 : MILEPOST_SPACING * 0.7;
    return Math.max(base, (pointerType === 'mouse' ? 12 : 24) / c.zoom);
  };

  const localPoint = (e: { clientX: number; clientY: number }): Point => {
    const r = canvasRef.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  const hitTest = (p: Point, pointerType: string): Milepost | undefined => {
    const c = camRef.current;
    if (!c) return undefined;
    return index.nearest(screenToWorld(c, p), hitRadius(pointerType, c));
  };

  const setCursor = (cursor: string) => {
    if (canvasRef.current) canvasRef.current.style.cursor = cursor;
  };

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.pointerType === 'mouse' && e.button > 2) return;
    glide.current++;
    try {
      // Keep receiving moves when a finger slides off the canvas.
      canvasRef.current?.setPointerCapture(e.pointerId);
    } catch {
      /* the pointer is already gone (e.g. a very quick tap): carry on */
    }
    const p = localPoint(e);
    pointers.current.set(e.pointerId, p);

    if (pointers.current.size === 2) {
      // Second finger: switch whatever was going on into a pinch.
      const [a, b] = [...pointers.current.values()] as [Point, Point];
      gesture.current = {
        kind: 'pinch',
        startX: p.x,
        startY: p.y,
        moved: true,
        lastKey: null,
        pressed: null,
        pinchDist: Math.hypot(a.x - b.x, a.y - b.y),
        pinchMid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
      };
      return;
    }
    if (pointers.current.size > 2) return;

    // Middle or right button, or space held: always pan, even over a milepost.
    const panOnly = e.button === 1 || e.button === 2 || spaceDown.current;
    const hit = panOnly ? undefined : hitTest(p, e.pointerType);
    const pr = propsRef.current;
    const canPlan = pr.mode !== 'view' && hit !== undefined && (pr.mode !== 'edit' || !!pr.dragEdits);
    if (panOnly) setCursor('grabbing');
    gesture.current = {
      kind: canPlan ? 'plan' : 'pan',
      startX: p.x,
      startY: p.y,
      moved: false,
      lastKey: hit ? coordKey(hit.coord) : null,
      pressed: hit ?? null,
    };
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const p = localPoint(e);
    if (e.pointerType === 'mouse' && pointers.current.size === 0) {
      const h = hitTest(p, 'mouse');
      setHover((prev) => (h ? (prev && sameCoord(prev, h.coord) ? prev : h.coord) : null));
    }
    const prevP = pointers.current.get(e.pointerId);
    if (!prevP) return;
    pointers.current.set(e.pointerId, p);
    const g = gesture.current;
    if (!g) return;

    if (g.kind === 'pinch' && pointers.current.size >= 2) {
      userMoved.current = true;
      const [a, b] = [...pointers.current.values()] as [Point, Point];
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      // Capture the previous values now: React may run the updater later,
      // after `g` has already been overwritten by newer events.
      const prevMid = g.pinchMid!;
      const prevDist = g.pinchDist ?? 0;
      setCam((c) => {
        if (!c) return c;
        let next = panBy(c, mid.x - prevMid.x, mid.y - prevMid.y);
        if (prevDist > 0 && dist > 0) next = zoomAt(next, mid, dist / prevDist);
        return next;
      });
      g.pinchDist = dist;
      g.pinchMid = mid;
      return;
    }

    if (!g.moved && Math.hypot(p.x - g.startX, p.y - g.startY) > TAP_SLOP) {
      g.moved = true;
      if (g.kind === 'plan' && g.pressed) propsRef.current.onPlanPoint(g.pressed.coord, 'start');
    }
    if (!g.moved) return;

    if (g.kind === 'pan') {
      userMoved.current = true;
      setCam((c) => (c ? panBy(c, p.x - prevP.x, p.y - prevP.y) : c));
    } else if (g.kind === 'plan') {
      const h = hitTest(p, e.pointerType);
      if (h && coordKey(h.coord) !== g.lastKey) {
        g.lastKey = coordKey(h.coord);
        propsRef.current.onPlanPoint(h.coord, 'extend');
      }
    }
  };

  const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    pointers.current.delete(e.pointerId);
    const g = gesture.current;
    if (pointers.current.size > 0) {
      // Lifting one finger of a pinch: keep panning with the other.
      if (g?.kind === 'pinch') {
        const [rest] = [...pointers.current.values()] as [Point];
        gesture.current = { kind: 'pan', startX: rest.x, startY: rest.y, moved: true, lastKey: null, pressed: null };
      }
      return;
    }
    gesture.current = null;
    setCursor(spaceDown.current ? 'grab' : '');
    if (!g || g.moved || e.type === 'pointercancel') return;
    // A tap.
    const onWorldTap = propsRef.current.onWorldTap;
    if (onWorldTap) {
      if (camRef.current) onWorldTap(screenToWorld(camRef.current, localPoint(e)));
      return;
    }
    if (g.pressed && propsRef.current.mode !== 'view') {
      const plan = propsRef.current.plan;
      propsRef.current.onPlanPoint(g.pressed.coord, plan.length === 0 ? 'start' : 'extend');
    }
  };

  // Wheel needs a non-passive listener to stop the page from scrolling.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const p = localPoint(e);
      const now = performance.now();
      const { intent, touchpad } = readWheel(e, now - lastTouchpad.current < 400);
      glide.current++;
      if (touchpad) lastTouchpad.current = now;
      userMoved.current = true;
      if (intent.kind === 'pan') setCam((c) => (c ? panBy(c, intent.dx, intent.dy) : c));
      else setCam((c) => (c ? zoomAt(c, p, intent.factor) : c));
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', onWheel);
  }, []);

  const zoomButton = (factor: number) => {
    userMoved.current = true;
    setCam((c) => (c ? zoomAt(c, { x: size.w / 2, y: size.h / 2 }, factor) : c));
  };

  // Keyboard: arrows/WASD pan, +/- zoom, 0 fits; space held turns drags into pans.
  useEffect(() => {
    const typing = (t: EventTarget | null) => {
      const el = t as HTMLElement | null;
      return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
    };
    const PAN: Record<string, [number, number]> = {
      ArrowLeft: [1, 0], a: [1, 0],
      ArrowRight: [-1, 0], d: [-1, 0],
      ArrowUp: [0, 1], w: [0, 1],
      ArrowDown: [0, -1], s: [0, -1],
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (typing(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === ' ') {
        // Leave space alone on buttons and links, where it presses them.
        const tag = (e.target as HTMLElement | null)?.tagName;
        if (tag === 'BUTTON' || tag === 'A') return;
        e.preventDefault();
        if (!spaceDown.current) {
          spaceDown.current = true;
          if (!gesture.current) setCursor('grab');
        }
        return;
      }
      const dir = PAN[e.key.length === 1 ? e.key.toLowerCase() : e.key];
      if (dir || e.key === '+' || e.key === '=' || e.key === '-' || e.key === '_' || e.key === '0') glide.current++;
      if (dir) {
        e.preventDefault();
        const step = e.shiftKey ? 300 : 100;
        userMoved.current = true;
        setCam((c) => (c ? panBy(c, dir[0] * step, dir[1] * step) : c));
      } else if (e.key === '+' || e.key === '=') zoomButton(1.25);
      else if (e.key === '-' || e.key === '_') zoomButton(0.8);
      else if (e.key === '0') fitAndReset();
    };
    const release = () => {
      if (!spaceDown.current) return;
      spaceDown.current = false;
      if (!gesture.current) setCursor('');
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === ' ') release();
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', release);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', release);
    };
  });

  // A soft ring around the train of the player on turn (a DOM overlay, so the
  // canvas need not redraw every frame).
  const activeTrain = game.players[game.turn.player];
  let pulse: React.CSSProperties | null = null;
  if (cam && activeTrain?.train.at && !game.winner) {
    const s = worldToScreen(cam, toWorld(activeTrain.train.at, index.board.layout ?? 'pointy'));
    const unit = locoScale(cam.zoom) * cam.zoom; // screen px per drawing unit
    const d = Math.round(unit * 30 * 2.1);
    pulse = { left: s.x, top: s.y + LOCO_DROP * unit, width: d, height: d, ['--c' as string]: activeTrain.color };
  }

  return (
    <div className="board" ref={wrapRef}>
      <canvas
        ref={canvasRef}
        style={{ width: size.w, height: size.h }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onPointerLeave={() => setHover(null)}
        onContextMenu={(e) => e.preventDefault()}
        role="img"
        aria-label={`Game board: ${index.board.name}`}
      />
      {pulse && <div className="train-pulse" style={pulse} aria-hidden="true" />}
      <div className="zoom-controls">
        <button type="button" className="zoom-step" aria-label="Zoom in" title="Zoom in (+)" onClick={() => zoomButton(1.25)}>
          +
        </button>
        <button type="button" className="zoom-step" aria-label="Zoom out" title="Zoom out (−)" onClick={() => zoomButton(0.8)}>
          −
        </button>
        <button
          type="button"
          aria-label="Fit board to screen"
          title="Fit board to screen (0). Move the map: two-finger scroll, right-drag, space+drag, or the arrow keys."
          onClick={fitAndReset}
        >
          ⤢
        </button>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Rendering                                                           */
/* ------------------------------------------------------------------ */

function hexPath(ctx: CanvasRenderingContext2D, center: Point, r: number, flat: boolean): void {
  ctx.beginPath();
  for (let i = 0; i < 6; i++) {
    const a = (Math.PI / 180) * (60 * i - (flat ? 0 : 30));
    const x = center.x + r * Math.cos(a);
    const y = center.y + r * Math.sin(a);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
}

function draw(
  ctx: CanvasRenderingContext2D,
  dpr: number,
  size: { w: number; h: number },
  cam: Camera,
  p: BoardProps,
  hover: Coord | null,
  time = 0,
): void {
  const { game } = p;
  const layout = game.board.layout ?? 'pointy';
  const toW = (c: Coord): Point => toWorld(c, layout);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = '#0b0e13';
  ctx.fillRect(0, 0, size.w, size.h);

  // World space from here; text sizes are divided by zoom to stay readable.
  ctx.setTransform(dpr * cam.zoom, 0, 0, dpr * cam.zoom, -cam.x * cam.zoom * dpr, -cam.y * cam.zoom * dpr);
  const px = (n: number): number => n / cam.zoom; // screen px → world units

  // Terrain hexes.
  for (const m of game.board.mileposts) {
    const c = toW(m.coord);
    hexPath(ctx, c, HEX_SIZE * 0.97, layout === 'flat');
    ctx.fillStyle = TERRAIN_FILL[m.terrain] ?? '#333';
    ctx.fill();
  }

  // Disasters in force: their ground, washed in the disaster's colour.
  for (const { disaster } of game.disasters ?? []) {
    ctx.fillStyle = DISASTER_TINT[disaster.kind];
    for (const m of disasterArea(game.board, disaster)) {
      hexPath(ctx, toW(m.coord), HEX_SIZE * 0.97, layout === 'flat');
      ctx.fill();
    }
  }

  // A picture to trace, over the terrain and under everything else.
  if (p.underlay) {
    ctx.save();
    ctx.globalAlpha = p.underlay.opacity;
    ctx.transform(...p.underlay.m);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(p.underlay.image, 0, 0);
    ctx.restore();
  }

  // Coastlines, lakes, rivers and borders: lines in screen pixels, so they
  // stay visible when zoomed out and fine when zoomed in.
  const features = game.board.features ?? [];
  if (features.length > 0) {
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const kind of FEATURE_ORDER) {
      const style = FEATURE_STYLE[kind];
      ctx.beginPath();
      for (const f of features) {
        if (f.kind !== kind) continue;
        for (let i = 0; i + 1 < f.path.length; i += 2) {
          const w = toW({ q: f.path[i]!, r: f.path[i + 1]! });
          if (i === 0) ctx.moveTo(w.x, w.y);
          else ctx.lineTo(w.x, w.y);
        }
      }
      ctx.setLineDash(style.dash ? style.dash.map(px) : []);
      if (style.under) {
        ctx.strokeStyle = style.under;
        ctx.lineWidth = px(style.width + 3);
        ctx.stroke();
      }
      ctx.strokeStyle = style.color;
      ctx.lineWidth = px(style.width);
      ctx.stroke();
    }
    ctx.setLineDash([]);
  }

  // Built track.
  const colorOf = new Map(game.players.map((pl) => [pl.id as string, pl.color]));
  ctx.lineCap = 'round';
  for (const s of game.track) {
    const a = toW(s.a);
    const b = toW(s.b);
    ctx.strokeStyle = '#05070a';
    ctx.lineWidth = 11;
    line(ctx, a, b);
    ctx.strokeStyle = colorOf.get(s.owner) ?? '#888';
    ctx.lineWidth = 7;
    line(ctx, a, b);
  }

  // Planned track: green where the engine accepts it, red from the first refusal.
  if (p.mode === 'build' && p.trackPreview) {
    ctx.setLineDash([10, 8]);
    for (const s of p.trackPreview.segments) {
      ctx.strokeStyle = s.error ? '#f85149' : s.existing ? '#8b949e' : '#3fb950';
      ctx.lineWidth = 6;
      line(ctx, toW(s.a), toW(s.b));
    }
    ctx.setLineDash([]);
    ctx.font = `600 ${px(12)}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const s of p.trackPreview.segments) {
      if (s.existing || s.error) continue;
      const a = toW(s.a);
      const b = toW(s.b);
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      ctx.fillStyle = '#0b0e13';
      ctx.beginPath();
      ctx.arc(mid.x, mid.y, px(10), 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#3fb950';
      ctx.fillText(String(s.cost), mid.x, mid.y);
    }
  }

  // Planned move.
  if (p.mode === 'move' && p.plan.length > 1) {
    ctx.strokeStyle = p.movePreview?.ok ? '#4aa3ff' : '#f85149';
    ctx.lineWidth = 5;
    ctx.setLineDash([4, 8]);
    ctx.beginPath();
    p.plan.forEach((c, i) => {
      const w = toW(c);
      if (i === 0) ctx.moveTo(w.x, w.y);
      else ctx.lineTo(w.x, w.y);
    });
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // Mileposts and cities.
  for (const m of game.board.mileposts) {
    const c = toW(m.coord);
    const isPlanEnd = p.plan.length > 0 && sameCoord(p.plan[p.plan.length - 1]!, m.coord);
    const isHover = hover !== null && sameCoord(hover, m.coord);
    if (m.city?.size === 'major') {
      // Major cities stand out: a red octagon with a light rim (gold when
      // great), never smaller than about 20 screen pixels across.
      const r = Math.max(19, px(10));
      ctx.beginPath();
      for (let i = 0; i < 8; i++) {
        const a = Math.PI / 8 + (i * Math.PI) / 4;
        if (i === 0) ctx.moveTo(c.x + r * Math.cos(a), c.y + r * Math.sin(a));
        else ctx.lineTo(c.x + r * Math.cos(a), c.y + r * Math.sin(a));
      }
      ctx.closePath();
      ctx.fillStyle = '#d7263d';
      ctx.fill();
      ctx.lineWidth = Math.max(m.city.great ? 4 : 2.5, px(m.city.great ? 2.5 : 1.5));
      ctx.strokeStyle = m.city.great ? '#ffd166' : '#f2f4f7';
      ctx.stroke();
    } else if (m.city) {
      const r = m.city.size === 'medium' ? 12 : 10;
      ctx.beginPath();
      ctx.arc(c.x, c.y, r, 0, Math.PI * 2);
      ctx.fillStyle = '#d9dee5';
      ctx.fill();
      ctx.lineWidth = m.city.great ? 4 : 2;
      ctx.strokeStyle = m.city.great ? '#ffd166' : '#0b0e13';
      ctx.stroke();
    } else if (m.terrain === 'mountain') {
      // Mountains are drawn as a triangle instead of a dot.
      ctx.beginPath();
      ctx.moveTo(c.x, c.y - 7);
      ctx.lineTo(c.x + 7, c.y + 5);
      ctx.lineTo(c.x - 7, c.y + 5);
      ctx.closePath();
      ctx.fillStyle = '#c9d1d9';
      ctx.fill();
    } else {
      ctx.beginPath();
      ctx.arc(c.x, c.y, 4, 0, Math.PI * 2);
      ctx.fillStyle = '#c9d1d9';
      ctx.fill();
    }
    if (isPlanEnd || isHover) {
      ctx.beginPath();
      ctx.arc(c.x, c.y, 20, 0, Math.PI * 2);
      ctx.lineWidth = px(2.5);
      ctx.strokeStyle = isPlanEnd ? '#4aa3ff' : 'rgba(255,255,255,0.5)';
      ctx.stroke();
    }
  }

  // City labels on top, sized in screen pixels.
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  // Thin labels out when zoomed out, so big maps stay readable on phones.
  const spacing = MILEPOST_SPACING * cam.zoom; // screen px between mileposts
  const showName = (size: string): boolean => size === 'major' || spacing >= (size === 'medium' ? 26 : 40);
  const showGoods = spacing >= 48;
  for (const m of game.board.mileposts) {
    if (!m.city || !showName(m.city.size)) continue;
    const c = toW(m.coord);
    ctx.font = `600 ${px(13)}px system-ui, sans-serif`;
    ctx.lineWidth = px(3);
    ctx.strokeStyle = '#0b0e13';
    ctx.fillStyle = '#e6edf3';
    const y = c.y - 20 - px(4);
    ctx.strokeText(m.city.name, c.x, y);
    ctx.fillText(m.city.name, c.x, y);
    if (showGoods && m.city.produces.length > 0) {
      ctx.font = `${px(11)}px system-ui, sans-serif`;
      ctx.fillStyle = '#9aa7b4';
      const y2 = c.y + 20 + px(12);
      ctx.strokeText(m.city.produces.join(', '), c.x, y2);
      ctx.fillText(m.city.produces.join(', '), c.x, y2);
    }
  }

  // Trains: locomotives, never smaller than LOCO_MIN_PX on screen. Trains
  // sharing a milepost stand side by side.
  const scale = locoScale(cam.zoom);
  const together = new Map<string, number>();
  for (const pl of game.players) if (pl.train.at) together.set(coordKey(pl.train.at), (together.get(coordKey(pl.train.at)) ?? 0) + 1);
  const placed = new Map<string, number>();
  for (const pl of game.players) {
    if (!pl.train.at) continue;
    const k = coordKey(pl.train.at);
    const n = together.get(k) ?? 1;
    const j = placed.get(k) ?? 0;
    placed.set(k, j + 1);
    const c = toW(pl.train.at);
    const from = pl.train.from ? toW(pl.train.from) : null;
    const facingLeft = !!from && from.x > c.x + 0.5;
    // A little below the milepost, so the city's name above it stays readable.
    const at = { x: c.x + (j - (n - 1) / 2) * 30 * scale, y: c.y + LOCO_DROP * scale - (n > 1 ? j * 6 * scale : 0) };
    drawLoco(ctx, at, scale, pl.color, facingLeft, pl.train.load.length, px(1));
  }

  if (p.highlight) drawHighlight(ctx, game, p.highlight, toW, px, time);

  if (p.selected) {
    const c = toW(p.selected);
    hexPath(ctx, c, HEX_SIZE * 0.97, layout === 'flat');
    ctx.strokeStyle = '#05070a';
    ctx.lineWidth = px(5);
    ctx.stroke();
    ctx.strokeStyle = '#ffd34d';
    ctx.lineWidth = px(2.5);
    ctx.stroke();
  }

  if (p.flags?.length) drawFlags(ctx, p.flags, toW, px, layout === 'flat');

  for (const [i, w] of (p.marks ?? []).entries()) {
    const r = px(11);
    ctx.beginPath();
    ctx.moveTo(w.x - r, w.y);
    ctx.lineTo(w.x + r, w.y);
    ctx.moveTo(w.x, w.y - r);
    ctx.lineTo(w.x, w.y + r);
    ctx.strokeStyle = '#05070a';
    ctx.lineWidth = px(5);
    ctx.stroke();
    ctx.strokeStyle = i % 2 === 0 ? '#ff5d8f' : '#4dffb8';
    ctx.lineWidth = px(2);
    ctx.stroke();
  }
}

/** A thick ring round each flagged milepost, with its label below, sized in screen pixels. */
function drawFlags(
  ctx: CanvasRenderingContext2D,
  flags: readonly BoardFlag[],
  toW: (c: Coord) => Point,
  px: (n: number) => number,
  flat: boolean,
): void {
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.font = `700 ${px(12)}px system-ui, sans-serif`;
  for (const f of flags) {
    const w = toW(f.at);
    const color = f.severe ? '#ff4d4d' : '#ffb020';
    hexPath(ctx, w, Math.max(HEX_SIZE * 1.15, px(16)), flat);
    ctx.strokeStyle = '#05070a';
    ctx.lineWidth = px(6);
    ctx.stroke();
    ctx.strokeStyle = color;
    ctx.lineWidth = px(3);
    ctx.stroke();
    const y = w.y + Math.max(HEX_SIZE * 1.15, px(16)) + px(3);
    ctx.lineWidth = px(3);
    ctx.strokeStyle = '#0b0e13';
    ctx.fillStyle = color;
    ctx.strokeText(f.label, w.x, y);
    ctx.fillText(f.label, w.x, y);
  }
}

const SOURCE_COLOR = '255, 176, 32';
const DEST_COLOR = '74, 163, 255';

/**
 * Pulsing rings, sized in screen pixels so they stand out at any zoom, with
 * the city's name so it can be found even where labels are thinned out.
 */
function drawHighlight(
  ctx: CanvasRenderingContext2D,
  game: GameState,
  h: BoardHighlight,
  toW: (c: Coord) => Point,
  px: (n: number) => number,
  time: number,
): void {
  const phase = (time % 1000) / 1000; // one pulse a second
  const marks = [
    ...h.sources.map((c) => ({ c, color: SOURCE_COLOR })),
    ...(h.dest ? [{ c: h.dest, color: DEST_COLOR }] : []),
  ];
  for (const { c, color } of marks) {
    const w = toW(c);
    for (const lag of [0, 0.5]) {
      const f = (phase + lag) % 1;
      ctx.beginPath();
      ctx.arc(w.x, w.y, px(10 + 26 * f), 0, Math.PI * 2);
      ctx.lineWidth = px(4 * (1 - f) + 1);
      ctx.strokeStyle = `rgba(${color}, ${1 - f})`;
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.arc(w.x, w.y, px(9), 0, Math.PI * 2);
    ctx.lineWidth = px(3);
    ctx.strokeStyle = `rgb(${color})`;
    ctx.stroke();
  }
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  ctx.font = `700 ${px(13)}px system-ui, sans-serif`;
  ctx.lineWidth = px(3);
  for (const { c, color } of marks) {
    const name = game.board.mileposts.find((m) => sameCoord(m.coord, c))?.city?.name;
    if (!name) continue;
    const w = toW(c);
    ctx.strokeStyle = '#0b0e13';
    ctx.fillStyle = `rgb(${color})`;
    ctx.strokeText(name, w.x, w.y - px(40));
    ctx.fillText(name, w.x, w.y - px(40));
  }
}

function line(ctx: CanvasRenderingContext2D, a: Point, b: Point): void {
  ctx.beginPath();
  ctx.moveTo(a.x, a.y);
  ctx.lineTo(b.x, b.y);
  ctx.stroke();
}

/** Smallest locomotive on screen, in px (its height). */
const LOCO_MIN_PX = 26;
/** How far below its milepost a locomotive stands, in drawing units. */
const LOCO_DROP = 8;
/** Locomotive height in world units at normal zoom. */
const LOCO_WORLD = 30;

/** World units per locomotive drawing unit (the drawing is 30 units tall). */
function locoScale(zoom: number): number {
  return Math.max(LOCO_WORLD, LOCO_MIN_PX / zoom) / 30;
}

/**
 * A locomotive in the player's colour: cab, boiler, chimney, wheels, with a
 * dark halo and a light outline so it stands out on any terrain. Drawn in a
 * 44 x 30 box around `at`, facing right unless `facingLeft`. A yellow badge
 * shows how many loads it carries.
 */
function drawLoco(
  ctx: CanvasRenderingContext2D,
  at: Point,
  scale: number,
  color: string,
  facingLeft: boolean,
  loads: number,
  onePx: number,
): void {
  const lw = onePx / scale; // 1 screen px in drawing units
  ctx.save();
  ctx.translate(at.x, at.y);
  ctx.scale(facingLeft ? -scale : scale, scale);

  // Shadow on the ground.
  ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
  ctx.beginPath();
  ctx.ellipse(0, 14, 22, 3.5, 0, 0, Math.PI * 2);
  ctx.fill();

  const body = new Path2D();
  body.rect(-19, -15, 15, 3); // cab roof
  body.rect(-18, -12, 13, 18); // cab
  body.roundRect(-6, -6, 21, 12, 5); // boiler
  body.rect(8, -13, 5, 8); // chimney
  body.rect(6, -15, 9, 2.5); // chimney cap
  body.arc(1, -6, 3.2, Math.PI, 0); // dome
  body.rect(-19, 6, 36, 4); // frame
  body.moveTo(15, 6); // cowcatcher
  body.lineTo(22, 11);
  body.lineTo(15, 11);
  body.closePath();

  ctx.lineJoin = 'round';
  ctx.strokeStyle = 'rgba(5, 7, 10, 0.9)';
  ctx.lineWidth = 5 * lw;
  ctx.stroke(body);
  ctx.fillStyle = color;
  ctx.fill(body);
  ctx.strokeStyle = '#f5f7fa';
  ctx.lineWidth = 1.5 * lw;
  ctx.stroke(body);

  // Cab window and boiler band.
  ctx.fillStyle = 'rgba(230, 237, 243, 0.9)';
  ctx.fillRect(-15, -9, 7, 5);
  ctx.fillStyle = 'rgba(5, 7, 10, 0.35)';
  ctx.fillRect(-6, 2, 21, 2);

  // Wheels.
  for (const x of [-13, -2, 9]) {
    ctx.beginPath();
    ctx.arc(x, 11, 4, 0, Math.PI * 2);
    ctx.fillStyle = '#1a1f27';
    ctx.fill();
    ctx.strokeStyle = '#f5f7fa';
    ctx.lineWidth = 1.2 * lw;
    ctx.stroke();
  }
  ctx.restore();

  if (loads > 0) {
    // Upright, whichever way the train faces.
    const bx = at.x + (facingLeft ? 16 : -16) * scale;
    const by = at.y - 17 * scale;
    ctx.beginPath();
    ctx.arc(bx, by, 7 * scale, 0, Math.PI * 2);
    ctx.fillStyle = '#ffd23f';
    ctx.fill();
    ctx.strokeStyle = '#05070a';
    ctx.lineWidth = 1.5 * onePx;
    ctx.stroke();
    ctx.fillStyle = '#05070a';
    ctx.font = `700 ${10 * scale}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(loads), bx, by + 0.5 * scale);
  }
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
