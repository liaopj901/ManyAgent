import {
  CARD_H,
  CARD_W,
  COLUMN_GAP,
  DEFAULT_GRAPH_THEME,
  HALF_CARD_H,
  HALF_CARD_W,
  clamp,
} from './constants';
import type {
  GraphEdgeRecord,
  GraphNodeRecord,
  GraphThemeTokens,
  Point2D,
  RoutingDiagnostics,
  RoutingEdgeSummary,
  RoutingStats,
} from './types';

export type PathCommand =
  | ['M', number, number]
  | ['L', number, number]
  | ['Q', number, number, number, number]
  | ['Z'];

export type PathArray = PathCommand[];

export interface CardRect {
  id: string;
  left: number;
  right: number;
  top: number;
  bottom: number;
  cx: number;
  cy: number;
  col: number;
}

export interface SampledPoint extends Point2D {
  tx: number;
  ty: number;
}

export interface PolylineSample {
  pts: Point2D[];
  cum: Float64Array;
  totalLen: number;
  bbox: { minX: number; minY: number; maxX: number; maxY: number };
}

export interface ComputedRoute extends PolylineSample {
  id: string;
  from: string;
  to: string;
  isCrossColumn: boolean;
  isAdjacent: boolean;
  waypoints: Point2D[];
  startPt: Point2D;
  arrowTip: Point2D;
  arrowAngle: number;
  arrowLen: number;
  arrowCoreLen: number;
  corridorY: number | null;
  laneX: number;
  hitsCard: boolean;
  /** Full rounded SVG/G6 path from source port to target arrow tip (used for hit testing). */
  fullPath: PathArray;
  /** Rounded SVG/G6 path stopping cleanly at the arrow core (used for stroke, halo, and flow). */
  strokePath: PathArray;
}

export interface FocusState {
  activeFocus: boolean;
  hoveredEdge: string;
  hoveredNode: string;
  selectedEdge: string;
  selectedNode: string;
  primaryEdges: Set<string>;
  secondaryEdges: Set<string>;
  endpointNodes: Map<string, 'source' | 'target' | 'both'>;
}

export interface EdgeVisualStyle {
  strokeColor: string;
  alpha: number;
  width: number;
  halo: boolean;
  elevated: boolean;
  zIndex: number;
  showSourceDot: boolean;
  sourceDotRing: boolean;
  showTraceChevrons: boolean;
  arrowScale: number;
  dimmed: boolean;
}

export interface RoutingResult {
  routes: Map<string, ComputedRoute>;
  stats: RoutingStats;
}

export interface RouterOptions {
  cardW?: number;
  cardH?: number;
  columnGap?: number;
}

export function edgeFromId(edge: GraphEdgeRecord): string {
  return edge.from || edge.source || '';
}

export function edgeToId(edge: GraphEdgeRecord): string {
  return edge.to || edge.target || '';
}

export function arrowLengthFor(width: number, scaleFactor = 0.5): number {
  const sf = Number.isFinite(scaleFactor) ? Math.abs(scaleFactor) : 0.5;
  const w = Number.isFinite(width) && width > 0 ? width : 1.15;
  return 15 * sf + 3 * w;
}

export function arrowCoreFor(width: number, scaleFactor = 0.5): number {
  return 0.9 * arrowLengthFor(width, scaleFactor);
}

export function distToSegment(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-9) {
    return Math.hypot(px - ax, py - ay);
  }
  const t = clamp(((px - ax) * dx + (py - ay) * dy) / lenSq, 0, 1);
  return Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
}

export function intervalsOverlap(
  a0: number,
  a1: number,
  b0: number,
  b1: number,
  pad: number
): boolean {
  return a0 - pad < b1 && b0 - pad < a1;
}

interface IntervalItem {
  key: string;
  lo: number;
  hi: number;
}

export function packIntervals<T extends IntervalItem>(
  items: readonly T[],
  pad: number,
  preferHighIndex: boolean
): { assigned: Map<string, number>; trackCount: number } {
  const tracks: T[][] = [];
  const assigned = new Map<string, number>();
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    let chosen = -1;
    for (let t = 0; t < tracks.length; t++) {
      const list = tracks[t];
      let conflict = false;
      for (let j = 0; j < list.length; j++) {
        if (intervalsOverlap(item.lo, item.hi, list[j].lo, list[j].hi, pad)) {
          conflict = true;
          break;
        }
      }
      if (!conflict) {
        chosen = t;
        break;
      }
    }
    if (chosen < 0) {
      chosen = tracks.length;
      tracks.push([]);
    }
    tracks[chosen].push(item);
    assigned.set(item.key, chosen);
  }

  const trackCount = tracks.length;
  if (preferHighIndex && trackCount > 1) {
    for (const [k, idx] of assigned.entries()) {
      assigned.set(k, trackCount - 1 - idx);
    }
  }
  return { assigned, trackCount };
}

export function simplifyWaypoints(raw: readonly Point2D[]): Point2D[] {
  if (!raw || raw.length <= 2) return raw ? raw.slice() : [];
  const dedup: Point2D[] = [raw[0]];
  for (let i = 1; i < raw.length; i++) {
    const prev = dedup[dedup.length - 1];
    const cur = raw[i];
    if (Math.hypot(cur.x - prev.x, cur.y - prev.y) > 0.35) {
      dedup.push(cur);
    }
  }
  if (dedup.length <= 2) return dedup;

  const out: Point2D[] = [dedup[0]];
  for (let i = 1; i < dedup.length - 1; i++) {
    const a = out[out.length - 1];
    const b = dedup[i];
    const c = dedup[i + 1];
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    const dot = (b.x - a.x) * (c.x - b.x) + (b.y - a.y) * (c.y - b.y);
    if (Math.abs(cross) < 0.25 && dot >= 0) {
      continue;
    }
    out.push(b);
  }
  out.push(dedup[dedup.length - 1]);
  return out;
}

interface CornerGeometry {
  pts: Point2D[];
  path: PathArray;
}

function computeRoundedCornerGeometry(
  waypoints: readonly Point2D[],
  maxRadius: number,
  minEndStraight: number
): CornerGeometry {
  const pts = simplifyWaypoints(waypoints);
  if (pts.length === 0) {
    return { pts: [], path: [] };
  }
  if (pts.length === 1) {
    return { pts: [{ x: pts[0].x, y: pts[0].y }], path: [['M', pts[0].x, pts[0].y]] };
  }

  const sampled: Point2D[] = [{ x: pts[0].x, y: pts[0].y }];
  const path: PathArray = [['M', pts[0].x, pts[0].y]];
  const arcSteps = 6;

  for (let i = 1; i < pts.length - 1; i++) {
    const prev = pts[i - 1];
    const cur = pts[i];
    const next = pts[i + 1];
    const dx1 = cur.x - prev.x;
    const dy1 = cur.y - prev.y;
    const len1 = Math.hypot(dx1, dy1);
    const dx2 = next.x - cur.x;
    const dy2 = next.y - cur.y;
    const len2 = Math.hypot(dx2, dy2);

    if (len1 < 0.8 || len2 < 0.8) {
      sampled.push({ x: cur.x, y: cur.y });
      path.push(['L', cur.x, cur.y]);
      continue;
    }

    let capNext = len2 * 0.45;
    if (i === pts.length - 2 && minEndStraight > 0) {
      capNext = Math.min(capNext, Math.max(0, len2 - minEndStraight));
    }
    let capPrev = len1 * 0.45;
    if (i === 1) {
      capPrev = Math.min(capPrev, Math.max(0, len1 - 3));
    }
    const r = Math.min(maxRadius, capPrev, capNext);
    if (r < 1.0) {
      sampled.push({ x: cur.x, y: cur.y });
      path.push(['L', cur.x, cur.y]);
      continue;
    }

    const ux1 = dx1 / len1;
    const uy1 = dy1 / len1;
    const ux2 = dx2 / len2;
    const uy2 = dy2 / len2;

    const pIn = { x: cur.x - ux1 * r, y: cur.y - uy1 * r };
    const pOut = { x: cur.x + ux2 * r, y: cur.y + uy2 * r };

    const last = sampled[sampled.length - 1];
    if (Math.hypot(pIn.x - last.x, pIn.y - last.y) > 0.2) {
      sampled.push(pIn);
      path.push(['L', pIn.x, pIn.y]);
    }
    path.push(['Q', cur.x, cur.y, pOut.x, pOut.y]);
    for (let k = 1; k <= arcSteps; k++) {
      const t = k / arcSteps;
      const u = 1 - t;
      sampled.push({
        x: u * u * pIn.x + 2 * u * t * cur.x + t * t * pOut.x,
        y: u * u * pIn.y + 2 * u * t * cur.y + t * t * pOut.y,
      });
    }
  }

  const endPt = pts[pts.length - 1];
  const last = sampled[sampled.length - 1];
  if (Math.hypot(endPt.x - last.x, endPt.y - last.y) > 0.2) {
    sampled.push({ x: endPt.x, y: endPt.y });
    path.push(['L', endPt.x, endPt.y]);
  } else {
    sampled[sampled.length - 1] = { x: endPt.x, y: endPt.y };
  }

  return { pts: sampled, path };
}

export function buildRoundedPolyline(
  waypoints: readonly Point2D[],
  maxRadius = 8,
  minEndStraight = 13.5
): PolylineSample & { fullPath: PathArray } {
  const { pts: sampled, path: fullPath } = computeRoundedCornerGeometry(
    waypoints,
    maxRadius,
    minEndStraight
  );

  if (sampled.length < 2) {
    const p = sampled[0] || { x: 0, y: 0 };
    return {
      pts: sampled,
      cum: new Float64Array(sampled.length),
      totalLen: 0,
      bbox: { minX: p.x, minY: p.y, maxX: p.x, maxY: p.y },
      fullPath,
    };
  }

  const cum = new Float64Array(sampled.length);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < sampled.length; i++) {
    const p = sampled[i];
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
    if (i > 0) {
      cum[i] = cum[i - 1] + Math.hypot(p.x - sampled[i - 1].x, p.y - sampled[i - 1].y);
    }
  }

  return {
    pts: sampled,
    cum,
    totalLen: cum[sampled.length - 1] || 0,
    bbox: { minX, minY, maxX, maxY },
    fullPath,
  };
}

/**
 * Truncates a rounded path cleanly before the arrowhead core so stroke, halo, and flow
 * terminate behind the dart arrow without protruding past the tip.
 */
export function buildTruncatedStrokePath(
  fullPath: PathArray,
  sample: PolylineSample,
  stopShortLen: number
): PathArray {
  if (fullPath.length < 2 || sample.totalLen <= 1) return fullPath;
  const trim = clamp(stopShortLen, 0, Math.max(0, sample.totalLen - 1));
  if (trim <= 0.1) return fullPath;

  const lastCmd = fullPath[fullPath.length - 1];
  const prevCmd = fullPath[fullPath.length - 2];
  if (lastCmd[0] === 'L') {
    const prevX = prevCmd[0] === 'Q' ? prevCmd[3] : prevCmd[0] === 'Z' ? 0 : prevCmd[1];
    const prevY = prevCmd[0] === 'Q' ? prevCmd[4] : prevCmd[0] === 'Z' ? 0 : prevCmd[2];
    const segLen = Math.hypot(lastCmd[1] - prevX, lastCmd[2] - prevY);
    if (segLen > trim + 0.4) {
      const ratio = (segLen - trim) / segLen;
      const nx = prevX + (lastCmd[1] - prevX) * ratio;
      const ny = prevY + (lastCmd[2] - prevY) * ratio;
      const out = fullPath.slice(0, -1);
      out.push(['L', nx, ny]);
      return out;
    }
  }

  // Fallback for ultra-short edges: build polyline path up to exact arc length.
  const endLen = Math.max(1, sample.totalLen - trim);
  const out: PathArray = [['M', sample.pts[0].x, sample.pts[0].y]];
  for (let i = 1; i < sample.pts.length; i++) {
    if (sample.cum[i] < endLen) {
      out.push(['L', sample.pts[i].x, sample.pts[i].y]);
    } else {
      const seg = sample.cum[i] - sample.cum[i - 1];
      if (seg > 1e-6) {
        const f = clamp((endLen - sample.cum[i - 1]) / seg, 0, 1);
        out.push([
          'L',
          sample.pts[i - 1].x + (sample.pts[i].x - sample.pts[i - 1].x) * f,
          sample.pts[i - 1].y + (sample.pts[i].y - sample.pts[i - 1].y) * f,
        ]);
      }
      break;
    }
  }
  return out;
}

export function pointAtLen(sample: PolylineSample, s: number): SampledPoint {
  const { pts, cum, totalLen } = sample;
  if (!pts || pts.length === 0) return { x: 0, y: 0, tx: 1, ty: 0 };
  if (pts.length === 1 || totalLen <= 0) return { x: pts[0].x, y: pts[0].y, tx: 1, ty: 0 };
  const clamped = clamp(s, 0, totalLen);
  let lo = 1;
  let hi = pts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] < clamped) lo = mid + 1;
    else hi = mid;
  }
  const a = pts[lo - 1];
  const b = pts[lo];
  const seg = cum[lo] - cum[lo - 1];
  if (seg <= 1e-6) return { x: b.x, y: b.y, tx: 1, ty: 0 };
  const frac = clamp((clamped - cum[lo - 1]) / seg, 0, 1);
  return {
    x: a.x + (b.x - a.x) * frac,
    y: a.y + (b.y - a.y) * frac,
    tx: (b.x - a.x) / seg,
    ty: (b.y - a.y) / seg,
  };
}

export function isSmoothTangentAt(sample: PolylineSample, s: number): boolean {
  if (s < 10 || s > sample.totalLen - 10) return false;
  const a = pointAtLen(sample, s - 6);
  const b = pointAtLen(sample, s + 6);
  return Math.abs(a.tx - b.tx) + Math.abs(a.ty - b.ty) < 0.22;
}

export function findClearChevronS(
  sample: PolylineSample,
  desiredS: number,
  minS: number,
  maxS: number
): number {
  if (desiredS < minS || desiredS > maxS) return -1;
  if (isSmoothTangentAt(sample, desiredS)) return desiredS;
  for (let d = 8; d <= 36; d += 8) {
    if (desiredS + d <= maxS && isSmoothTangentAt(sample, desiredS + d)) {
      return desiredS + d;
    }
    if (desiredS - d >= minS && isSmoothTangentAt(sample, desiredS - d)) {
      return desiredS - d;
    }
  }
  return desiredS;
}

/**
 * Generates a crisp dart-arrow PathArray anchored at exact `tip` with angle `angle`.
 * Geometry matches existing ManyAgent dart arrow vertices: [{0,0}, {-1,0.3}, {-0.9,0}, {-1,-0.3}].
 */
export function buildDartArrowPath(
  tipX: number,
  tipY: number,
  angle: number,
  length: number
): PathArray {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const tx = (lx: number, ly: number) => tipX + (lx * cos - ly * sin) * length;
  const ty = (lx: number, ly: number) => tipY + (lx * sin + ly * cos) * length;

  return [
    ['M', tipX, tipY],
    ['L', tx(-1, 0.3), ty(-1, 0.3)],
    ['L', tx(-0.9, 0), ty(-0.9, 0)],
    ['L', tx(-1, -0.3), ty(-1, -0.3)],
    ['Z'],
  ];
}

export function buildChevronPath(p: SampledPoint, mLen = 4.8, mHalf = 2.6): PathArray {
  const nx = -p.ty;
  const ny = p.tx;
  return [
    ['M', p.x - p.tx * mLen + nx * mHalf, p.y - p.ty * mLen + ny * mHalf],
    ['L', p.x, p.y],
    ['L', p.x - p.tx * mLen - nx * mHalf, p.y - p.ty * mLen - ny * mHalf],
  ];
}

export function buildPausedChevronPaths(
  sample: PolylineSample,
  startPad: number,
  endS: number
): PathArray {
  const span = endS - startPad;
  if (span < 40) return [];
  const count = span >= 540 ? 4 : span >= 300 ? 3 : span >= 120 ? 2 : 1;
  const combined: PathArray = [];
  for (let i = 1; i <= count; i++) {
    const desired = startPad + (span * i) / (count + 1);
    const s = findClearChevronS(sample, desired, startPad + 10, endS - 10);
    if (s > 0) {
      combined.push(...buildChevronPath(pointAtLen(sample, s)));
    }
  }
  return combined;
}

export function segmentIntersectsRect(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  r: CardRect,
  pad: number
): boolean {
  const left = r.left - pad;
  const right = r.right + pad;
  const top = r.top - pad;
  const bottom = r.bottom + pad;
  if (Math.max(ax, bx) < left || Math.min(ax, bx) > right) return false;
  if (Math.max(ay, by) < top || Math.min(ay, by) > bottom) return false;

  const dx = bx - ax;
  const dy = by - ay;
  let t0 = 0;
  let t1 = 1;
  const p = [-dx, dx, -dy, dy];
  const q = [ax - left, right - ax, ay - top, bottom - ay];
  for (let i = 0; i < 4; i++) {
    if (Math.abs(p[i]) < 1e-9) {
      if (q[i] < 0) return false;
    } else {
      const t = q[i] / p[i];
      if (p[i] < 0) {
        if (t > t1) return false;
        if (t > t0) t0 = t;
      } else {
        if (t < t0) return false;
        if (t < t1) t1 = t;
      }
    }
  }
  return t0 <= t1;
}

interface CorridorGap {
  lo: number;
  hi: number;
  kind: 'open' | 'top' | 'between' | 'bottom';
  center: number;
}

function findFreeCorridors(
  allRects: readonly CardRect[],
  xLo: number,
  xHi: number,
  excludeIds: Set<string> | null
): CorridorGap[] {
  const blocked: Array<{ lo: number; hi: number }> = [];
  const padX = 4;
  const padY = 5.5;
  for (let i = 0; i < allRects.length; i++) {
    const r = allRects[i];
    if (excludeIds && excludeIds.has(r.id)) continue;
    if (r.right + padX <= xLo || r.left - padX >= xHi) continue;
    blocked.push({ lo: r.top - padY, hi: r.bottom + padY });
  }

  if (blocked.length === 0) {
    return [{ lo: -1e5, hi: 1e5, kind: 'open', center: 0 }];
  }

  blocked.sort((a, b) => a.lo - b.lo);
  const merged = [blocked[0]];
  for (let i = 1; i < blocked.length; i++) {
    const cur = blocked[i];
    const prev = merged[merged.length - 1];
    if (cur.lo <= prev.hi + 2) {
      if (cur.hi > prev.hi) prev.hi = cur.hi;
    } else {
      merged.push({ lo: cur.lo, hi: cur.hi });
    }
  }

  const gaps: CorridorGap[] = [];
  const topCardTop = merged[0].lo;
  const topGapHi = topCardTop;
  const topGapLo = topCardTop >= -8 ? Math.max(-13, topCardTop - 8) : topCardTop - 20;
  if (topGapHi - topGapLo >= 4) {
    gaps.push({
      lo: topGapLo,
      hi: topGapHi,
      kind: 'top',
      center: (topGapLo + topGapHi) * 0.5,
    });
  }

  for (let i = 0; i < merged.length - 1; i++) {
    const lo = merged[i].hi;
    const hi = merged[i + 1].lo;
    if (hi - lo >= 6) {
      gaps.push({
        lo,
        hi,
        kind: 'between',
        center: (lo + hi) * 0.5,
      });
    }
  }

  const botLo = merged[merged.length - 1].hi;
  gaps.push({
    lo: botLo,
    hi: botLo + 48,
    kind: 'bottom',
    center: botLo + 10,
  });

  return gaps;
}

function isDirectHorizontalClear(
  allRects: readonly CardRect[],
  xLo: number,
  xHi: number,
  y: number,
  excludeIds: Set<string> | null
): boolean {
  const halfBand = 6;
  for (let i = 0; i < allRects.length; i++) {
    const r = allRects[i];
    if (excludeIds && excludeIds.has(r.id)) continue;
    if (r.right + 4 <= xLo || r.left - 4 >= xHi) continue;
    if (y + halfBand >= r.top - 4 && y - halfBand <= r.bottom + 4) {
      return false;
    }
  }
  return true;
}

function distributePorts(
  center: number,
  count: number,
  halfSize: number,
  straightIdx = -1
): number[] {
  if (count <= 0) return [];
  if (count === 1) return [center];

  // 留出卡片圆角。优先让同行主线居中，端口过多时整组平移，保留线间距。
  const room = Math.max(0, halfSize - 11);
  const pitch = Math.min(12, 2 * room / (count - 1));
  const span = (count - 1) * pitch;
  const offset = straightIdx >= 0 ? straightIdx * pitch : span / 2;
  const start = clamp(center - offset, center - room, center + room - span);
  return Array.from({ length: count }, (_, i) => start + i * pitch);
}

interface WorkItem {
  id: string;
  edge: GraphEdgeRecord;
  fromId: string;
  toId: string;
  fr: CardRect;
  tr: CardRect;
  colDelta: number;
  isSelf: boolean;
  isAdjacent: boolean;
  isCrossColumn: boolean;
  directStraight: boolean;
  directDogleg: '' | 'depart' | 'arrive';
  srcY: number;
  dstY: number;
  corridorKey: string;
  corridorGap: CorridorGap | null;
  corridorY: number | null;
  corridorXLo: number;
  corridorXHi: number;
  departX: number;
  arriveX: number;
  laneX: number;
}

interface GutterSeg {
  key: string;
  item: WorkItem;
  role: 'adjacent' | 'depart' | 'arrive';
  lo: number;
  hi: number;
  dir: number;
}

/** 同列上下相邻的卡片共用一个空隙。双向交接也要各占一个端口，才能单独点选。 */
function verticalPorts(items: readonly WorkItem[], rects: readonly CardRect[]): Map<string, number> {
  const groups = new Map<CardRect, WorkItem[]>();
  for (const item of items) {
    const { fr, tr } = item;
    if (fr.col !== tr.col || fr.cx !== tr.cx || item.isSelf) continue;
    const [upper, lower] = fr.cy < tr.cy ? [fr, tr] : [tr, fr];
    if (lower.top - upper.bottom < 16) continue; // 箭头需要足够的直线段。
    const blocked = rects.some(r =>
      r.top < lower.top && r.bottom > upper.bottom && r.left < upper.right && r.right > upper.left
    );
    if (blocked) continue;
    const group = groups.get(upper) ?? [];
    group.push(item);
    groups.set(upper, group);
  }

  const ports = new Map<string, number>();
  for (const [upper, group] of groups) {
    group.sort((a, b) => a.id.localeCompare(b.id));
    const xs = distributePorts(upper.cx, group.length, (upper.right - upper.left) / 2);
    group.forEach((item, i) => ports.set(item.id, xs[i]));
  }
  return ports;
}

// 同向线路按两端的高低嵌套转弯。即使纵向跨度相同，也不会因输入顺序制造交叉。
function gutterOrder(a: GutterSeg, b: GutterSeg): number {
  if (a.dir !== b.dir) return a.dir - b.dir;
  const offset = b.lo - a.lo || b.hi - a.hi;
  return a.dir * offset || a.key.localeCompare(b.key);
}

function assignGutterLanes(items: readonly WorkItem[], rects: readonly CardRect[], gap: number): void {
  const columns = new Map<number, { left: number; right: number }>();
  for (const rect of rects) {
    const bounds = columns.get(rect.col) ?? { left: rect.left, right: rect.right };
    bounds.left = Math.min(bounds.left, rect.left);
    bounds.right = Math.max(bounds.right, rect.right);
    columns.set(rect.col, bounds);
  }

  const gutters = new Map<number, GutterSeg[]>();
  function add(col: number, item: WorkItem, role: GutterSeg['role'], start: number, end: number) {
    if (start === end) return;
    const segments = gutters.get(col) ?? [];
    segments.push({
      key: `${role}:${item.id}`, item, role,
      lo: Math.min(start, end), hi: Math.max(start, end), dir: Math.sign(end - start),
    });
    gutters.set(col, segments);
  }

  for (const it of items) {
    if (it.isSelf || it.directStraight) continue;
    if (it.isAdjacent) {
      add(it.fr.col, it, 'adjacent', it.srcY, it.dstY);
      continue;
    }
    const cy = it.corridorY ?? (it.srcY + it.dstY) / 2;
    add(it.fr.col, it, 'depart', it.srcY, cy);
    add(it.tr.col - 1, it, 'arrive', cy, it.dstY);
  }

  for (const [col, segments] of gutters) {
    const { assigned, trackCount } = packIntervals(segments.sort(gutterOrder), 3, false);
    const left = columns.get(col)?.right;
    const right = columns.get(col + 1)?.left;
    // 进出卡片各留一段直线供圆角和箭头使用。跨列和相邻线共用这次分配的轨道。
    const minX = (left ?? right! - gap) + 10;
    const maxX = (right ?? left! + gap) - 20;
    const pitch = Math.min(12, Math.max(0, maxX - minX) / Math.max(1, trackCount - 1));
    const start = (minX + maxX - pitch * (trackCount - 1)) / 2;
    for (const seg of segments) {
      const x = start + assigned.get(seg.key)! * pitch;
      if (seg.role === 'adjacent') seg.item.laneX = x;
      else if (seg.role === 'depart') seg.item.departX = x;
      else seg.item.arriveX = x;
    }
  }
}

export function computeRoutes(
  nodes: readonly GraphNodeRecord[],
  edges: readonly GraphEdgeRecord[],
  opts?: RouterOptions
): RoutingResult {
  const cardW = opts?.cardW ?? CARD_W;
  const cardH = opts?.cardH ?? CARD_H;
  const columnGap = opts?.columnGap ?? COLUMN_GAP;
  const halfW = cardW / 2;
  const halfH = cardH / 2;

  const routes = new Map<string, ComputedRoute>();
  if (nodes.length === 0 || edges.length === 0) {
    return {
      routes,
      stats: {
        edgeCount: 0,
        crossColumnCount: 0,
        cardCollisionCount: 0,
        maxFanOut: 0,
        maxFanIn: 0,
      },
    };
  }

  const rectMap = new Map<string, CardRect>();
  const allRects: CardRect[] = [];
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    const col = Number.isFinite(n.col) ? n.col : Math.round((n.x - halfW) / columnGap);
    const r: CardRect = {
      id: n.id,
      left: n.x - halfW,
      right: n.x + halfW,
      top: n.y - halfH,
      bottom: n.y + halfH,
      cx: n.x,
      cy: n.y,
      col,
    };
    rectMap.set(r.id, r);
    allRects.push(r);
  }

  const items: WorkItem[] = [];
  const outMap = new Map<string, WorkItem[]>();
  const inMap = new Map<string, WorkItem[]>();

  for (let i = 0; i < edges.length; i++) {
    const e = edges[i];
    const fromId = edgeFromId(e);
    const toId = edgeToId(e);
    const fr = rectMap.get(fromId);
    const tr = rectMap.get(toId);
    if (!fr || !tr) continue;

    const colDelta = tr.col - fr.col;
    const isSelf = fromId === toId;
    const isAdjacent = !isSelf && colDelta === 1 && tr.left > fr.right + 20;
    const isCrossColumn = !isSelf && !isAdjacent;

    const item: WorkItem = {
      id: e.id,
      edge: e,
      fromId,
      toId,
      fr,
      tr,
      colDelta,
      isSelf,
      isAdjacent,
      isCrossColumn,
      directStraight: false,
      directDogleg: '',
      srcY: fr.cy,
      dstY: tr.cy,
      corridorKey: '',
      corridorGap: null,
      corridorY: null,
      corridorXLo: 0,
      corridorXHi: 0,
      departX: fr.right + 30,
      arriveX: tr.left - 30,
      laneX: (fr.right + tr.left) * 0.5,
    };
    items.push(item);

    let outArr = outMap.get(fromId);
    if (!outArr) {
      outArr = [];
      outMap.set(fromId, outArr);
    }
    outArr.push(item);

    let inArr = inMap.get(toId);
    if (!inArr) {
      inArr = [];
      inMap.set(toId, inArr);
    }
    inArr.push(item);
  }

  let maxFanOut = 0;
  let maxFanIn = 0;
  for (const arr of outMap.values()) {
    if (arr.length > maxFanOut) maxFanOut = arr.length;
  }
  for (const arr of inMap.values()) {
    if (arr.length > maxFanIn) maxFanIn = arr.length;
  }

  const vertical = verticalPorts(items, allRects);
  // 顶边和底边使用独立端口，不占用左右两侧的分支位置。
  for (const sides of [outMap, inMap]) {
    for (const [id, group] of sides) sides.set(id, group.filter(it => !vertical.has(it.id)));
  }

  // Pass 1: Clear horizontal corridors for cross-column / non-adjacent edges.
  const corridorUsage = new Map<
    string,
    Array<{ key: string; lo: number; hi: number; item: WorkItem }>
  >();

  const crossItems = items
    .filter((it) => it.isCrossColumn && !vertical.has(it.id))
    .sort((a, b) => {
      const spanA = Math.abs(a.tr.cx - a.fr.cx);
      const spanB = Math.abs(b.tr.cx - b.fr.cx);
      if (spanA !== spanB) return spanA - spanB;
      const midA = (a.fr.cy + a.tr.cy) * 0.5;
      const midB = (b.fr.cy + b.tr.cy) * 0.5;
      if (midA !== midB) return midA - midB;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });

  for (let i = 0; i < crossItems.length; i++) {
    const it = crossItems[i];
    const exclude = new Set([it.fromId, it.toId]);
    const xLo = Math.min(it.fr.right + 8, it.tr.left - 18);
    const xHi = Math.max(it.fr.right + 8, it.tr.left - 18);
    it.corridorXLo = xLo;
    it.corridorXHi = xHi;

    if (
      it.colDelta >= 2 &&
      Math.abs(it.fr.cy - it.tr.cy) < 1.5 &&
      isDirectHorizontalClear(allRects, it.fr.right + 4, it.tr.left - 4, it.fr.cy, exclude)
    ) {
      it.directStraight = true;
      it.corridorY = it.fr.cy;
      continue;
    }

    const corridorExclude = it.colDelta >= 2 ? exclude : null;
    const gaps = findFreeCorridors(allRects, xLo, xHi, corridorExclude);
    const targetMidY = (it.fr.cy + it.tr.cy) * 0.5;

    let bestGap = gaps[0];
    let bestY = bestGap.center;
    let bestScore = Infinity;

    for (let g = 0; g < gaps.length; g++) {
      const gap = gaps[g];
      const margin = Math.min(4, (gap.hi - gap.lo) * 0.25);
      const candY =
        gap.kind === 'open'
          ? targetMidY
          : gap.kind === 'bottom'
            ? gap.lo + 10
            : gap.hi - gap.lo > 34
              ? clamp(targetMidY, gap.lo + 10, gap.hi - 10)
              : gap.center;

      const key = `${gap.kind}:${Math.round(gap.lo)}:${Math.round(gap.hi)}`;
      const usedList = corridorUsage.get(key) || [];
      let overlapCount = 0;
      for (let u = 0; u < usedList.length; u++) {
        if (intervalsOverlap(xLo, xHi, usedList[u].lo, usedList[u].hi, 6)) {
          overlapCount++;
        }
      }

      const detour = Math.abs(candY - it.fr.cy) + Math.abs(it.tr.cy - candY);
      const topPenalty = gap.kind === 'top' ? 55 : 0;
      const capacity = Math.max(1, Math.floor((gap.hi - gap.lo - margin * 2) / 5));
      const congestionPenalty = overlapCount * 36 + (overlapCount >= capacity ? 180 : 0);
      const score = detour + topPenalty + congestionPenalty;

      if (score < bestScore) {
        bestScore = score;
        bestGap = gap;
        bestY = candY;
      }
    }

    const chosenKey = `${bestGap.kind}:${Math.round(bestGap.lo)}:${Math.round(bestGap.hi)}`;
    it.corridorKey = chosenKey;
    it.corridorGap = bestGap;
    it.corridorY = bestY;
    let used = corridorUsage.get(chosenKey);
    if (!used) {
      used = [];
      corridorUsage.set(chosenKey, used);
    }
    used.push({ key: it.id, lo: xLo, hi: xHi, item: it });
  }

  for (const list of corridorUsage.values()) {
    if (list.length <= 1) continue;
    list.sort((a, b) => {
      const ay = (a.item.fr.cy + a.item.tr.cy) * 0.5;
      const by = (b.item.fr.cy + b.item.tr.cy) * 0.5;
      if (ay !== by) return ay - by;
      return a.key < b.key ? -1 : 1;
    });
    const { assigned, trackCount } = packIntervals(list, 6, false);
    const gap = list[0].item.corridorGap;
    if (trackCount <= 1 || !gap) continue;

    if (gap.kind === 'bottom') {
      for (let i = 0; i < list.length; i++) {
        const idx = assigned.get(list[i].key) ?? 0;
        list[i].item.corridorY = gap.lo + 8 + idx * 7;
      }
    } else if (gap.kind === 'open') {
      for (let i = 0; i < list.length; i++) {
        const idx = assigned.get(list[i].key) ?? 0;
        list[i].item.corridorY = (list[i].item.corridorY ?? 0) + (idx - (trackCount - 1) * 0.5) * 6;
      }
    } else {
      const pad = Math.min(3, (gap.hi - gap.lo) * 0.16);
      const span = Math.max(4, gap.hi - gap.lo - pad * 2);
      const pitch = Math.min(6.5, span / (trackCount - 1));
      const usedSpan = pitch * (trackCount - 1);
      const startY = (gap.lo + gap.hi) * 0.5 - usedSpan * 0.5;
      for (let i = 0; i < list.length; i++) {
        const idx = assigned.get(list[i].key) ?? 0;
        list[i].item.corridorY = startY + idx * pitch;
      }
    }
  }

  // Pass 2: Order and distribute right/left ports deterministically to minimize crossings.
  for (const [nodeId, list] of outMap.entries()) {
    const rect = rectMap.get(nodeId);
    if (!rect) continue;
    list.sort((a, b) => {
      const ay = a.isCrossColumn && a.corridorY !== null ? a.corridorY : a.tr.cy;
      const by = b.isCrossColumn && b.corridorY !== null ? b.corridorY : b.tr.cy;
      if (Math.abs(ay - by) > 0.5) return ay - by;
      if (a.tr.cy !== b.tr.cy) return a.tr.cy - b.tr.cy;
      if (a.tr.cx !== b.tr.cx) return a.tr.cx - b.tr.cx;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
    let straightIdx = -1;
    for (let i = 0; i < list.length; i++) {
      if (
        (list[i].isAdjacent || list[i].directStraight) &&
        Math.abs(list[i].tr.cy - rect.cy) < 1.5
      ) {
        straightIdx = i;
        break;
      }
    }
    const ys = distributePorts(rect.cy, list.length, halfH, straightIdx);
    for (let i = 0; i < list.length; i++) {
      list[i].srcY = ys[i];
    }
  }

  for (const [nodeId, list] of inMap.entries()) {
    const rect = rectMap.get(nodeId);
    if (!rect) continue;
    list.sort((a, b) => {
      const ay = a.isCrossColumn && a.corridorY !== null ? a.corridorY : a.fr.cy;
      const by = b.isCrossColumn && b.corridorY !== null ? b.corridorY : b.fr.cy;
      if (Math.abs(ay - by) > 0.5) return ay - by;
      if (a.fr.cy !== b.fr.cy) return a.fr.cy - b.fr.cy;
      if (a.fr.cx !== b.fr.cx) return b.fr.cx - a.fr.cx;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
    let straightIdx = -1;
    for (let i = 0; i < list.length; i++) {
      if (
        (list[i].isAdjacent || list[i].directStraight) &&
        Math.abs(list[i].fr.cy - rect.cy) < 1.5
      ) {
        straightIdx = i;
        break;
      }
    }
    const ys = distributePorts(rect.cy, list.length, halfH, straightIdx);
    for (let i = 0; i < list.length; i++) {
      list[i].dstY = ys[i];
    }
  }

  // Re-validate directStraight after port offsets so fan-out/fan-in never produces diagonal cross-column wires.
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    // 同一行只有一端参与分流时，让空闲端口对齐另一端，省去两个短折角。
    if ((it.isAdjacent || it.directStraight) && it.fr.cy === it.tr.cy) {
      if (outMap.get(it.fromId)?.length === 1) it.srcY = it.dstY;
      else if (inMap.get(it.toId)?.length === 1) it.dstY = it.srcY;
    }
    if (!it.directStraight) continue;
    const exclude = new Set([it.fromId, it.toId]);
    if (
      Math.abs(it.dstY - it.srcY) <= 1.2 &&
      isDirectHorizontalClear(
        allRects,
        it.fr.right + 4,
        it.tr.left - 4,
        (it.srcY + it.dstY) * 0.5,
        exclude
      )
    ) {
      continue;
    }
    it.directStraight = false;
    if (isDirectHorizontalClear(allRects, it.fr.right + 4, it.tr.left - 4, it.dstY, exclude)) {
      it.directDogleg = 'depart';
      it.corridorY = it.dstY;
    } else if (
      isDirectHorizontalClear(allRects, it.fr.right + 4, it.tr.left - 4, it.srcY, exclude)
    ) {
      it.directDogleg = 'arrive';
      it.corridorY = it.srcY;
    }
  }

  assignGutterLanes(items.filter(it => !vertical.has(it.id)), allRects, columnGap - cardW);

  // Pass 4: Build rounded polylines, G6 PathArrays, arc-length tables, and collision stats.
  let crossColumnCount = 0;
  let cardCollisionCount = 0;

  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const portX = vertical.get(it.id);
    const down = it.fr.cy < it.tr.cy;
    const startPt = portX === undefined ? { x: it.fr.right + 0.5, y: it.srcY }
      : { x: portX, y: down ? it.fr.bottom + 0.5 : it.fr.top - 0.5 };
    const arrowTip = portX === undefined ? { x: it.tr.left - 1, y: it.dstY }
      : { x: portX, y: down ? it.tr.top - 1 : it.tr.bottom + 1 };
    let waypoints: Point2D[];
    let arrowAngle = 0;

    if (it.isCrossColumn) crossColumnCount++;

    if (portX !== undefined) {
      waypoints = [startPt, arrowTip];
    } else if (it.isSelf) {
      const loopX = it.fr.right + 22;
      const loopY = it.fr.top - 16;
      const enterX = it.fr.left - 18;
      waypoints = [
        startPt,
        { x: loopX, y: it.srcY },
        { x: loopX, y: loopY },
        { x: enterX, y: loopY },
        { x: enterX, y: it.dstY },
        arrowTip,
      ];
    } else if (it.directStraight || (it.isAdjacent && Math.abs(it.dstY - it.srcY) <= 1.2)) {
      waypoints = [startPt, arrowTip];
    } else if (it.isAdjacent) {
      const lx = clamp(it.laneX, it.fr.right + 8, it.tr.left - 16);
      waypoints = [
        startPt,
        { x: lx, y: it.srcY },
        { x: lx, y: it.dstY },
        arrowTip,
      ];
    } else if (it.directDogleg === 'depart') {
      const dx = it.departX;
      waypoints = [
        startPt,
        { x: dx, y: it.srcY },
        { x: dx, y: it.dstY },
        arrowTip,
      ];
    } else if (it.directDogleg === 'arrive') {
      const ax = it.arriveX;
      waypoints = [
        startPt,
        { x: ax, y: it.srcY },
        { x: ax, y: it.dstY },
        arrowTip,
      ];
    } else {
      const cy = it.corridorY !== null ? it.corridorY : (it.srcY + it.dstY) * 0.5;
      const dx = it.departX;
      const ax = it.arriveX;
      waypoints = [
        startPt,
        { x: dx, y: it.srcY },
        { x: dx, y: cy },
        { x: ax, y: cy },
        { x: ax, y: it.dstY },
        arrowTip,
      ];
    }

    const geom = buildRoundedPolyline(waypoints, 8, 13.5);
    const pts = geom.pts;

    if (pts.length >= 2) {
      const a = pts[pts.length - 2];
      const b = pts[pts.length - 1];
      if (Math.hypot(b.x - a.x, b.y - a.y) > 1e-4) {
        arrowAngle = Math.atan2(b.y - a.y, b.x - a.x);
      }
    }

    let hitsCard = false;
    for (let sIdx = 1; sIdx < pts.length; sIdx++) {
      const p0 = pts[sIdx - 1];
      const p1 = pts[sIdx];
      for (let rIdx = 0; rIdx < allRects.length; rIdx++) {
        if (segmentIntersectsRect(p0.x, p0.y, p1.x, p1.y, allRects[rIdx], -0.8)) {
          hitsCard = true;
          break;
        }
      }
      if (hitsCard) break;
    }
    if (hitsCard) cardCollisionCount++;

    const baseWidth = it.edge.directSelected ? 2.1 : it.edge.active ? 1.45 : 1.15;
    const arrowLen = arrowLengthFor(baseWidth, 0.5);
    const arrowCoreLen = 0.9 * arrowLen;
    const strokePath = buildTruncatedStrokePath(geom.fullPath, geom, Math.max(0, arrowCoreLen - 0.6));

    routes.set(it.id, {
      id: it.id,
      from: it.fromId,
      to: it.toId,
      isCrossColumn: it.isCrossColumn,
      isAdjacent: it.isAdjacent,
      waypoints,
      startPt,
      arrowTip,
      arrowAngle,
      pts: geom.pts,
      cum: geom.cum,
      totalLen: geom.totalLen,
      bbox: geom.bbox,
      arrowLen,
      arrowCoreLen,
      corridorY: it.corridorY,
      laneX: portX ?? (it.isAdjacent ? it.laneX : it.departX),
      hitsCard,
      fullPath: geom.fullPath,
      strokePath,
    });
  }

  return {
    routes,
    stats: {
      edgeCount: routes.size,
      crossColumnCount,
      cardCollisionCount,
      maxFanOut,
      maxFanIn,
    },
  };
}

export function distanceToRoute(route: ComputedRoute, x: number, y: number): number {
  const bb = route.bbox;
  if (x < bb.minX - 24 || x > bb.maxX + 24 || y < bb.minY - 24 || y > bb.maxY + 24) {
    return Infinity;
  }
  const pts = route.pts;
  let best = Infinity;
  for (let i = 1; i < pts.length; i++) {
    const d = distToSegment(x, y, pts[i - 1].x, pts[i - 1].y, pts[i].x, pts[i].y);
    if (d < best) {
      best = d;
      if (best < 0.25) break;
    }
  }
  return best;
}

/**
 * Hit-tests a world coordinate against node cards first (cards occlude edges).
 */
export function hitTestNode(
  nodes: readonly GraphNodeRecord[],
  worldX: number,
  worldY: number,
  halfW = HALF_CARD_W,
  halfH = HALF_CARD_H
): string {
  for (let i = nodes.length - 1; i >= 0; i--) {
    const n = nodes[i];
    if (Math.abs(worldX - n.x) <= halfW && Math.abs(worldY - n.y) <= halfH) {
      return n.id;
    }
  }
  return '';
}

/**
 * Exact distance-based edge disambiguator for dense parallel handoffs.
 * Picks the closest routed wire within `toleranceWorld`, breaking ties in favor of
 * already-focused/hovered edges so overlapping or adjacent parallel lanes stay selectable.
 */
export function hitTestEdge(
  routes: ReadonlyMap<string, ComputedRoute>,
  worldX: number,
  worldY: number,
  toleranceWorld: number,
  preferredIds?: ReadonlySet<string>
): string {
  let bestId = '';
  let bestScore = Infinity;

  for (const route of routes.values()) {
    const dist = distanceToRoute(route, worldX, worldY);
    if (dist > toleranceWorld) continue;
    const bonus = preferredIds && preferredIds.has(route.id) ? 0.6 : 0;
    const score = dist - bonus;
    if (score < bestScore || (Math.abs(score - bestScore) < 1e-4 && route.id < bestId)) {
      bestScore = score;
      bestId = route.id;
    }
  }
  return bestId;
}

export function computeFocusState(params: {
  nodeMap: ReadonlyMap<string, GraphNodeRecord>;
  edgeMap: ReadonlyMap<string, GraphEdgeRecord>;
  edgeList: readonly GraphEdgeRecord[];
  hoveredEdge: string;
  hoveredNode: string;
  selectedEdge: string;
  selectedNode: string;
}): FocusState {
  const hoveredEdge =
    params.hoveredEdge && params.edgeMap.has(params.hoveredEdge) ? params.hoveredEdge : '';
  const hoveredNode =
    !hoveredEdge && params.hoveredNode && params.nodeMap.has(params.hoveredNode)
      ? params.hoveredNode
      : '';
  const selectedEdge =
    params.selectedEdge && params.edgeMap.has(params.selectedEdge) ? params.selectedEdge : '';
  const selectedNode =
    !selectedEdge && params.selectedNode && params.nodeMap.has(params.selectedNode)
      ? params.selectedNode
      : '';

  const activeFocus = Boolean(hoveredEdge || hoveredNode || selectedEdge || selectedNode);
  const primaryEdges = new Set<string>();
  const secondaryEdges = new Set<string>();
  const endpointNodes = new Map<string, 'source' | 'target' | 'both'>();

  const markNodeRole = (nodeId: string, role: 'source' | 'target') => {
    const prev = endpointNodes.get(nodeId);
    if (!prev) endpointNodes.set(nodeId, role);
    else if (prev !== role) endpointNodes.set(nodeId, 'both');
  };

  if (hoveredEdge) {
    primaryEdges.add(hoveredEdge);
    const e = params.edgeMap.get(hoveredEdge);
    if (e) {
      markNodeRole(edgeFromId(e), 'source');
      markNodeRole(edgeToId(e), 'target');
    }
    if (selectedEdge && selectedEdge !== hoveredEdge) {
      secondaryEdges.add(selectedEdge);
    } else if (selectedNode) {
      for (let i = 0; i < params.edgeList.length; i++) {
        const e2 = params.edgeList[i];
        if (
          e2.id !== hoveredEdge &&
          (edgeFromId(e2) === selectedNode || edgeToId(e2) === selectedNode)
        ) {
          secondaryEdges.add(e2.id);
        }
      }
    }
  } else if (hoveredNode) {
    for (let i = 0; i < params.edgeList.length; i++) {
      const e = params.edgeList[i];
      if (edgeFromId(e) === hoveredNode) {
        primaryEdges.add(e.id);
        markNodeRole(edgeToId(e), 'target');
      } else if (edgeToId(e) === hoveredNode) {
        primaryEdges.add(e.id);
        markNodeRole(edgeFromId(e), 'source');
      }
    }
    if (selectedEdge && !primaryEdges.has(selectedEdge)) {
      secondaryEdges.add(selectedEdge);
    }
  } else if (selectedEdge) {
    primaryEdges.add(selectedEdge);
    const e = params.edgeMap.get(selectedEdge);
    if (e) {
      markNodeRole(edgeFromId(e), 'source');
      markNodeRole(edgeToId(e), 'target');
    }
  } else if (selectedNode) {
    for (let i = 0; i < params.edgeList.length; i++) {
      const e = params.edgeList[i];
      if (edgeFromId(e) === selectedNode || edgeToId(e) === selectedNode) {
        primaryEdges.add(e.id);
      }
    }
  }

  return {
    activeFocus,
    hoveredEdge,
    hoveredNode,
    selectedEdge,
    selectedNode,
    primaryEdges,
    secondaryEdges,
    endpointNodes,
  };
}

export function getEdgeVisualStyle(
  edge: GraphEdgeRecord,
  route: ComputedRoute | undefined,
  focus: FocusState,
  scale: number,
  dense: boolean,
  theme: GraphThemeTokens = DEFAULT_GRAPH_THEME
): EdgeVisualStyle {
  const isError = edge.kind === 'error';
  const isActive = Boolean(edge.active);
  const isCross = Boolean(route?.isCrossColumn);
  const isPrimary = focus.primaryEdges.has(edge.id);
  const isSecondary = !isPrimary && focus.secondaryEdges.has(edge.id);
  const isDirectHover = edge.id === focus.hoveredEdge;
  const isDirectSelected = edge.id === focus.selectedEdge;
  const isDirectHoverOrSel = isDirectHover || isDirectSelected;

  const scaleFloor = 0.42 / Math.max(scale, 0.14);

  if (isPrimary) {
    let color = isError ? theme.edgeErrorColor : theme.edgeSelectedColor;
    if (isActive && !isDirectHoverOrSel) {
      color = edge.spec?.flowColor || edge.accent || theme.edgeSelectedColor;
    } else if (!isDirectHoverOrSel && focus.hoveredNode) {
      if (edgeToId(edge) === focus.hoveredNode && !isError) {
        color = theme.edgeIncomingColor;
      } else if (edgeFromId(edge) === focus.hoveredNode && !isError) {
        color = theme.edgeOutgoingColor;
      }
    }
    const baseW = isDirectHoverOrSel ? 2.35 : 1.9;
    return {
      strokeColor: color,
      alpha: 1.0,
      width: Math.min(5.2, Math.max(baseW, scaleFloor * 1.15)),
      halo: true,
      elevated: true,
      zIndex: isDirectHover ? 10 : isDirectSelected ? 8 : 6,
      showSourceDot: true,
      sourceDotRing: true,
      showTraceChevrons: isDirectHoverOrSel,
      arrowScale: isDirectHoverOrSel ? 0.56 : 0.52,
      dimmed: false,
    };
  }

  if (isSecondary) {
    const color = isError
      ? theme.edgeErrorColor
      : isActive
        ? edge.spec?.edgeRail || edge.accent
        : '#3b6fd8';
    return {
      strokeColor: color,
      alpha: 0.65,
      width: Math.min(4.2, Math.max(1.45, scaleFloor)),
      halo: false,
      elevated: false,
      zIndex: 4,
      showSourceDot: true,
      sourceDotRing: false,
      showTraceChevrons: false,
      arrowScale: 0.5,
      dimmed: false,
    };
  }

  if (focus.activeFocus) {
    if (isActive) {
      return {
        strokeColor: edge.spec?.edgeRail || edge.accent || '#60a5fa',
        alpha: 0.46,
        width: Math.min(3.5, Math.max(1.25, scaleFloor * 0.9)),
        halo: false,
        elevated: false,
        zIndex: 2,
        showSourceDot: false,
        sourceDotRing: false,
        showTraceChevrons: false,
        arrowScale: 0.46,
        dimmed: true,
      };
    }
    return {
      strokeColor: edge.edgeColor || '#94a3b8',
      alpha: dense ? 0.16 : 0.22,
      width: Math.min(2.6, Math.max(0.95, scaleFloor * 0.72)),
      halo: false,
      elevated: false,
      zIndex: 1,
      showSourceDot: false,
      sourceDotRing: false,
      showTraceChevrons: false,
      arrowScale: 0.42,
      dimmed: true,
    };
  }

  if (isActive) {
    return {
      strokeColor: edge.spec?.edgeRail || edge.accent || '#3b82f6',
      alpha: 0.94,
      width: Math.min(4.2, Math.max(1.45, scaleFloor)),
      halo: true,
      elevated: isCross,
      zIndex: isCross ? 5 : 3,
      showSourceDot: true,
      sourceDotRing: isCross,
      showTraceChevrons: false,
      arrowScale: 0.52,
      dimmed: false,
    };
  }

  const idleAlpha = dense ? (isCross ? 0.72 : 0.62) : 0.8;
  const idleW = isCross ? 1.2 : 1.1;
  return {
    strokeColor: edge.edgeColor || '#94a3b8',
    alpha: idleAlpha,
    width: Math.min(3.6, Math.max(idleW, scaleFloor * 0.85)),
    halo: isCross,
    elevated: false,
    zIndex: isCross ? 2 : 1,
    showSourceDot: !dense,
    sourceDotRing: false,
    showTraceChevrons: false,
    arrowScale: 0.48,
    dimmed: false,
  };
}

export function buildRoutingDiagnostics(result: RoutingResult): RoutingDiagnostics {
  const edges: RoutingEdgeSummary[] = [];
  for (const route of result.routes.values()) {
    edges.push({
      id: route.id,
      from: route.from,
      to: route.to,
      isCrossColumn: route.isCrossColumn,
      startPt: route.startPt,
      arrowTip: route.arrowTip,
      arrowAngle: route.arrowAngle,
      totalLen: route.totalLen,
      arrowCoreLen: route.arrowCoreLen,
      laneX: route.laneX,
      corridorY: route.corridorY,
      hitsCard: route.hitsCard,
      waypointCount: route.waypoints.length,
      waypoints: route.waypoints,
    });
  }
  return {
    stats: result.stats,
    edges,
  };
}
