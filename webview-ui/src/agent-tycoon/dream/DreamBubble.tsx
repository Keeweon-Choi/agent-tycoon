/**
 * T-255: the dream bubble (꿈 풍선). While the owner looks at something other than the office (any
 * desktop window, a phone page), a character's level-up, rebirth or rest plays small in front of
 * what he reads: a pixel cloud (office world, `.ui-world`: the same in both screen styles) around a
 * live view of the office centred on that character, with a caption (face, name, what happened).
 * It moves as the chosen mockup (M3 톡, pixel): it rises from the character's party card on the
 * cell grid while its cells grow, sways one cell, has three square trail bubbles to the card (or to
 * where a card would be) and a ring round a card seen, and leaves with the pop (pop.ts, recipe B).
 *
 * Mounted once (agty, not in the editor); it sets the director's gate. With no
 * bubble showing it renders nothing and runs nothing: its animation frames run only while one
 * shows (and stop with the page hidden). Only the cloud's body and its caption take a press (T-257:
 * it pops the bubble, never moves focus and is consumed); the trail, the pop and the box's empty
 * corners take none and nothing is focusable. Never over the composer being typed in (the place is
 * chosen once, when it opens).
 */
import './dream.css';

import { type SyntheticEvent, useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';

import { CharacterMugShot } from '../../components/CharacterMugShot.js';
import {
  DREAM_CELL_PX,
  DREAM_COLORS,
  DREAM_EDGE_PX,
  DREAM_FACE_PX,
  DREAM_FPS,
  DREAM_LOOK_UP_PX,
  DREAM_MOTION,
  DREAM_PHONE_LIFT_PX,
  DREAM_POP,
  DREAM_SIZE,
  DREAM_TRAIL,
  DREAM_TRAIL_GAP_PX,
  DREAM_Z,
  DREAM_ZOOM_PER_DPR,
  HUD_BOTTOM_RESERVE_PX,
  LOUNGE_FIGURE_PX,
  MAX_DELTA_TIME_SEC,
  OWNER_CHARACTER_ID,
} from '../../constants.js';
import { t } from '../../i18n/index.js';
import { createFramePacer } from '../../office/engine/framePacer.js';
import { isEditable, officeOnScreen } from '../../office/engine/gameLoop.js';
import { characterDrawn, type OfficeState } from '../../office/engine/officeState.js';
import { director, titleReach } from '../director/actions.js';
import { figureHeight } from '../ez/drawVisuals.js';
import { gameMotion } from '../game/gameMotion.js';
import { hudGetSnapshot } from '../hud/hudStore.js';
import { activeTab } from '../hud/windowModel.js';
import { isoViewDone } from '../iso/render.js';
import { characterName } from '../kinds.js';
import { agtyGetSnapshot } from '../officeStore.js';
import {
  bandStep,
  captionRoom,
  drawCloud,
  drawGlint,
  drawMask,
  dreamCells,
  dreamFeetY,
  type DreamOn,
  dreamPose,
  type DreamSize,
  grownCells,
  trailAnchor,
  trailSquares,
} from './cloud.js';
import { dreamBubbleOn } from './dreamOption.js';
import { paintPop, popCanvasSize, popCaption, popCells, type PopPlan, popPlan } from './pop.js';
import { type DreamKind, DreamQueue, type DreamShow } from './queue.js';
import { drawDreamScene } from './scene.js';

type Box = { x: number; y: number; w: number; h: number };

interface Place {
  x: number;
  y: number;
  size: DreamSize;
  phone: boolean;
  /** Where the trail goes (CSS px): its party card when it shows, else a zero-size box where a card
   *  would be (trailAnchor), or null for no trail (a phone with no room below). */
  anchor: Box | null;
  /** The ring round the card: only when the card shows. */
  ring: boolean;
}

let office: OfficeState | null = null;
let phoneShell = false;

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const meets = (a: DOMRect, x: number, y: number, w: number, h: number) =>
  a.left < x + w && a.right > x && a.top < y + h && a.bottom > y;

/** Where a bubble for character `id` goes, or null (not drawn, or no room clear of the composer). */
function place(id: number): Place | null {
  const ch = office?.characters.get(id);
  if (!ch || !characterDrawn(ch)) return null;
  const phone = phoneShell;
  const size = phone ? DREAM_SIZE.phone : DREAM_SIZE.desktop;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  let x: number;
  let y: number;
  let card: Box | null = null;
  if (phone) {
    x = (vw - size.w) / 2;
    y = (vh - size.h) / 2 - DREAM_PHONE_LIFT_PX;
  } else {
    // beside its party card when the card shows (not scrolled out, not under a window), else
    // beside the party, on the room's middle
    const el = document.querySelector(`[data-portrait][data-agent-id="${id}"]`);
    const r = el?.getBoundingClientRect();
    const seen =
      !!r &&
      r.width > 0 &&
      document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest('[data-portrait]') === el;
    const party = document.querySelector('[data-testid="party-head"]')?.getBoundingClientRect();
    x = (seen ? r.left : (party?.left ?? vw)) - DREAM_TRAIL_GAP_PX - size.w;
    y = seen ? r.top + r.height / 2 - size.h : (vh - size.h) / 2;
    if (seen) card = { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) };
  }
  const top = DREAM_EDGE_PX;
  const bottom = vh - HUD_BOTTOM_RESERVE_PX;
  if (bottom - size.h < top) return null;
  x = clamp(x, DREAM_EDGE_PX, vw - size.w - DREAM_EDGE_PX);
  y = clamp(y, top, bottom - size.h);
  // the composer he types in stays clear: above it, or no bubble
  // ponytail: chosen once when it opens; a composer that grows meanwhile can be covered
  const typing = document.activeElement;
  let limit = bottom;
  if (isEditable(typing)) {
    const c = typing.getBoundingClientRect();
    if (meets(c, x, y, size.w, size.h)) y = c.top - DREAM_EDGE_PX - size.h;
    if (y < top) return null;
    limit = Math.min(limit, c.top - DREAM_EDGE_PX);
  }
  [x, y] = [Math.round(x), Math.round(y)];
  const anchor = card ?? trailAnchor(x, y, size, phone, { w: vw, limit });
  return { x, y, size, phone, anchor, ring: !!card };
}

const queue = new DreamQueue<Place>({
  // ponytail: on a desktop any window shown counts as looking elsewhere; refine to "the
  // character's spot is under a window" if a bubble beside a small window gets in the way
  away: () => dreamBubbleOn() && (!officeOnScreen() || activeTab(hudGetSnapshot()) !== 'office'),
  place: (id) => place(id),
  active: (id) => director.active(id),
  playing: (id) => director.playing(id),
  now: () => performance.now() / 1000,
});

const what = (kind: DreamKind, count: number | undefined): { title: string; sub: string } => {
  const n = { count: count ?? 1 };
  if (kind === 'levelUp') return { title: t('fx.levelUp.title'), sub: t('fx.levelUp.sub', n) };
  if (kind === 'rebirth') return { title: t('fx.rebirth.title'), sub: t('fx.rebirth.sub', n) };
  return { title: t('fx.coffee.plus'), sub: '' };
};

/**
 * A press on the cloud or the caption pops the bubble (T-257). It is consumed and must not move
 * focus (a composer being typed in keeps its caret, a phone its keyboard): the mouse's and the
 * pointer's down are cancelled, the pop comes with the click that ends the press, so the press never
 * leaks to the page below even when the bubble starts to leave.
 */
const press = {
  onPointerDown: (e: SyntheticEvent) => e.preventDefault(),
  onMouseDown: (e: SyntheticEvent) => e.preventDefault(),
  onClick: (e: SyntheticEvent) => {
    e.preventDefault();
    e.stopPropagation();
    queue.skip();
  },
};

/** The bubble showing now, if any; mounts the director's gate while it is mounted. */
export function DreamBubble({ officeState, phone }: { officeState: OfficeState; phone: boolean }) {
  useEffect(() => {
    office = officeState;
    phoneShell = phone;
  }, [officeState, phone]);
  useEffect(() => {
    director.gate = queue.gate;
    return () => {
      director.gate = null;
    };
  }, []);
  const phase = useSyncExternalStore(queue.subscribe, () => queue.show()?.phase ?? null);
  const show = queue.show();
  if (!phase || !show) return null;
  return <Bubble key={show.n} show={show} phase={phase} />;
}

function Bubble({ show, phase }: { show: DreamShow<Place>; phase: DreamShow['phase'] }) {
  const rootRef = useRef<HTMLDivElement>(null);
  const cloudRef = useRef<HTMLCanvasElement>(null);
  const sceneRef = useRef<HTMLCanvasElement>(null);
  const capRef = useRef<HTMLDivElement>(null);
  const popRef = useRef<HTMLCanvasElement>(null);
  const trailRef = useRef<HTMLCanvasElement>(null);
  const { size, x, y, phone, anchor, ring: ringOn } = show.place;
  const ch = office?.characters.get(show.id);
  const name =
    show.id === OWNER_CHARACTER_ID
      ? t('owner.me')
      : ch
        ? characterName(ch, agtyGetSnapshot().officeSnapshot, null)
        : '';
  const { title, sub } = what(show.kind, show.req.count);
  // the trail's squares and the ring round the card, on a canvas of their own over both
  const { trail, tbox } = useMemo(() => {
    const tr = anchor && trailSquares(x, y, size, anchor);
    return { trail: tr, tbox: tr && anchor && trailBox(tr, anchor) };
  }, [x, y, size, anchor]);
  const pop = popCanvasSize(size);

  // the caption centred on a whole CSS px
  useLayoutEffect(() => {
    const cap = capRef.current;
    if (cap) cap.style.left = `${Math.round((size.w - cap.offsetWidth) / 2)}px`;
  }, [size.w, name, title, sub]);

  useEffect(() => {
    const root = rootRef.current;
    const cloud = cloudRef.current;
    const scene = sceneRef.current;
    const cap = capRef.current;
    const os = office;
    if (!root || !cloud || !scene || !cap || !os) return;
    const dpr = window.devicePixelRatio || 1;
    const cells = dreamCells(size);
    cloud.width = Math.round((size.w + DREAM_CELL_PX) * dpr);
    cloud.height = Math.round((size.h + DREAM_CELL_PX) * dpr);
    scene.width = Math.round(size.w * dpr);
    scene.height = Math.round(size.h * dpr);
    const cctx = cloud.getContext('2d');
    const sctx = scene.getContext('2d');
    const mask = document.createElement('canvas');
    mask.width = scene.width;
    mask.height = scene.height;
    const mctx = mask.getContext('2d');
    const tcv = trailRef.current;
    if (tcv && tbox) {
      tcv.width = Math.round(tbox.w * dpr);
      tcv.height = Math.round(tbox.h * dpr);
    }
    const tctx = tcv?.getContext('2d') ?? null;
    if (!cctx || !sctx || !mctx) return;
    const zoom = Math.max(1, Math.round(DREAM_ZOOM_PER_DPR[phone ? 'phone' : 'desktop'] * dpr));
    const lookX = Math.round((size.w / 2) * dpr);
    // framed by what must show: the highest title inside the cloud, the feet above the caption
    const ch0 = os.characters.get(show.id);
    const reach = titleReach(ch0 ? figureHeight(ch0) : LOUNGE_FIGURE_PX, zoom, dpr);
    const lookY = Math.round(dreamFeetY(size, zoom / dpr, reach) * dpr - DREAM_LOOK_UP_PX * zoom);
    // from its middle to the card's point (or straight below, without a trail)
    const toCard: [number, number] = trail
      ? [trail.from[0] - x - size.w / 2, trail.from[1] - y - size.h / 2]
      : [0, DREAM_MOTION.rise];
    const pacer = createFramePacer(DREAM_FPS);
    let plan: PopPlan | null = null;
    let on: DreamOn = null;
    let clock = 0;
    let last = 0;
    let raf = 0;
    let [rootKey, cloudKey, trailKey] = ['', '', ''];
    const frame = (ts: number) => {
      raf = 0;
      const dt = last ? Math.min((ts - last) / 1000, MAX_DELTA_TIME_SEC) : 0;
      last = ts;
      queue.tick(dt);
      if (queue.show() !== show) return; // it left: nothing more runs
      const motion = gameMotion();
      clock += dt;
      const p = dreamPose(show.phase, show.t, show.age, motion, toCard);
      const nextRoot = `${p.dx}|${p.dy}|${p.hidden}`;
      if (nextRoot !== rootKey) {
        rootKey = nextRoot;
        root.style.transform = p.dx || p.dy ? `translate(${p.dx}px, ${p.dy}px)` : '';
        // hidden (dream.css) until this, the first pose: never a caption alone before the cloud
        root.style.visibility = p.hidden ? 'hidden' : 'visible';
        if (tcv) tcv.style.visibility = p.hidden ? 'hidden' : 'visible';
      }
      // the cloud, its mask and the pop: drawn again only when a step changes them
      const step = motion ? bandStep(clock) : 0;
      // (the pop's canvas mounts with the exit's render, a frame after the phase)
      const nextCloud = `${p.grow}|${p.pop}|${p.squash}|${step}|${!!popRef.current}`;
      const changed = nextCloud !== cloudKey;
      if (changed) {
        cloudKey = nextCloud;
        let capOn = p.cap;
        on = p.grow !== null && p.grow < 1 ? grownCells(cells, p.grow) : null;
        if (p.pop !== null) {
          plan ??= popPlan(cells, size, { x: cap.offsetLeft, y: cap.offsetTop, w: cap.offsetWidth, h: cap.offsetHeight });
          on = popCells(plan, cells, p.pop);
          capOn = popCaption(plan, p.pop);
          const pctx = popRef.current?.getContext('2d');
          if (pctx) paintPop(pctx, plan, cells, p.pop, dpr, step);
        }
        drawCloud(cctx, cells, dpr, step, on, on !== null, p.squash);
        drawMask(mctx, cells, dpr, on);
        cap.style.visibility = capOn ? '' : 'hidden';
      }
      const nextTrail = JSON.stringify([p.trail, p.ring]);
      if (tctx && trail && tbox && anchor && nextTrail !== trailKey) {
        trailKey = nextTrail;
        drawTrail(tctx, dpr, tbox, trail, anchor, x, y, p.trail, p.ring && ringOn);
      }
      const ch = os.characters.get(show.id);
      const due = pacer(ts);
      if (ch && !p.hidden && (due || changed)) {
        drawDreamScene(sctx, os, ch, zoom, lookX, lookY, !officeOnScreen());
        sctx.globalCompositeOperation = 'destination-in';
        sctx.drawImage(mask, 0, 0);
        sctx.globalCompositeOperation = 'source-over';
        drawGlint(sctx, cells, dpr, on);
      }
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      isoViewDone();
    };
  }, [show, size, phone, x, y, anchor, ringOn, trail, tbox]);

  // the pop's effect canvas, only while it pops (sized here: the loop draws into it)
  useLayoutEffect(() => {
    const c = popRef.current;
    if (!c) return;
    const dpr = window.devicePixelRatio || 1;
    c.width = Math.round(pop.w * dpr);
    c.height = Math.round(pop.h * dpr);
  }, [phase, pop.w, pop.h]);

  const said = phase === 'play' || phase === 'hold' ? t('dream.announce', { name, what: sub ? `${title} ${sub}` : title }) : '';
  return createPortal(
    <>
      <div
        ref={rootRef}
        className="ui-world dream"
        data-testid="dream-bubble"
        data-kind={show.kind}
        data-phase={phase}
        aria-hidden="true"
        style={{ left: x, top: y, width: size.w, height: size.h, zIndex: DREAM_Z }}
      >
        <canvas ref={cloudRef} style={{ width: size.w + DREAM_CELL_PX, height: size.h + DREAM_CELL_PX }} />
        <canvas ref={sceneRef} style={{ width: size.w, height: size.h }} />
        <div className="dream-hit dream-hit-cloud" {...press} />
        <div
          ref={capRef}
          className="dream-cap dream-hit"
          {...press}
          style={{ maxWidth: captionRoom(size), bottom: size.h - size.capB }}
        >
          <span className="dream-face">
            {ch && <CharacterMugShot palette={ch.palette} hueShift={ch.hueShift} size={DREAM_FACE_PX} />}
          </span>
          <span className="dream-name">{name}</span>
          <span className="dream-words">
            <b>{title}</b>
            {sub && <span>·</span>}
            {sub && <span>{sub}</span>}
          </span>
        </div>
        {phase === 'exit' && gameMotion() && (
          <canvas
            ref={popRef}
            style={{ left: -DREAM_POP.pad, top: -DREAM_POP.pad, width: pop.w, height: pop.h }}
          />
        )}
      </div>
      {tbox && (
        <canvas
          ref={trailRef}
          className="ui-world dream dream-trail"
          data-testid="dream-trail"
          aria-hidden="true"
          style={{ left: tbox.x, top: tbox.y, width: tbox.w, height: tbox.h, zIndex: DREAM_Z }}
        />
      )}
      <span role="status" aria-live="polite" className="sr-only">
        {said}
      </span>
    </>,
    document.body,
  );
}

type Trail = ReturnType<typeof trailSquares>;

/** Room round the trail's squares (their side, drop, bob and cross) and the card's ring (CSS px). */
const TRAIL_ROOM = 5 * DREAM_CELL_PX;

/** The trail canvas's box (page CSS px): the squares' way from the card and the card's ring. */
function trailBox(trail: Trail, card: Box): Box {
  const xs = [trail.from[0], ...trail.at.map((a) => a[0]), card.x + card.w];
  const ys = [trail.from[1], ...trail.at.map((a) => a[1]), card.y, card.y + card.h];
  const x = Math.floor(Math.min(...xs) - TRAIL_ROOM);
  const y = Math.floor(Math.min(...ys) - TRAIL_ROOM);
  return { x, y, w: Math.ceil(Math.max(...xs) + TRAIL_ROOM) - x, h: Math.ceil(Math.max(...ys) + TRAIL_ROOM) - y };
}

/**
 * The trail (trailHtml, the pixel branch): three squares on the bubble's grid (a line in its band
 * colour, the inside, a 2x2 glint, a hard drop one cell down-right), each `mv` of the way from the
 * card to its place and `lift` up, popping as a four-dot cross; and a ring round the card.
 */
function drawTrail(
  ctx: CanvasRenderingContext2D,
  dpr: number,
  box: Box,
  trail: Trail,
  card: Box,
  bx: number,
  by: number,
  poses: ReturnType<typeof dreamPose>['trail'],
  ring: boolean,
): void {
  const U = DREAM_CELL_PX;
  const L = DREAM_TRAIL.line;
  const px = (v: number, o: number) => Math.round((v - o) * dpr);
  const rect = (rx: number, ry: number, w: number, h: number, col: string) => {
    ctx.fillStyle = col;
    ctx.fillRect(px(rx, box.x), px(ry, box.y), px(rx + w, box.x) - px(rx, box.x), px(ry + h, box.y) - px(ry, box.y));
  };
  // on the bubble's grid
  const g4 = (v: number, o: number) => o + Math.round((v - o) / U) * U;
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  trail.at.forEach(([sx, sy, q], i) => {
    const p = poses[i];
    if (!p) return;
    const X = trail.from[0] + (sx - trail.from[0]) * p.mv;
    const Y = trail.from[1] + (sy - trail.from[1]) * p.mv - p.lift;
    const col = DREAM_COLORS.band[i];
    if (p.cross) {
      const [cx, cy, k] = [g4(X, bx), g4(Y, by), p.cross * U];
      for (const [a, b] of [
        [k, 0],
        [-k, 0],
        [0, k],
        [0, -k],
      ])
        rect(cx + a - U / 2, cy + b - U / 2, U, U, col);
      return;
    }
    const [X0, Y0] = [g4(X - q / 2, bx), g4(Y - q / 2, by)];
    rect(X0 + U, Y0 + U, q, q, DREAM_COLORS.drop);
    rect(X0, Y0, q, q, col);
    rect(X0 + L, Y0 + L, q - 2 * L, q - 2 * L, DREAM_COLORS.trail);
    rect(X0 + L, Y0 + L, L, L, DREAM_COLORS.white);
  });
  if (!ring) return;
  const { out, w } = DREAM_TRAIL.ring;
  const [x0, y0, x1, y1] = [card.x - out - w / 2, card.y - out - w / 2, card.x + card.w + out - w / 2, card.y + card.h + out - w / 2];
  rect(x0, y0, x1 - x0 + w, w, DREAM_COLORS.edge);
  rect(x0, y1, x1 - x0 + w, w, DREAM_COLORS.edge);
  rect(x0, y0, w, y1 - y0, DREAM_COLORS.edge);
  rect(x1, y0, w, y1 - y0, DREAM_COLORS.edge);
}
