import {
  FIT_MAX_SCALE,
  MAX_SCALE,
  MINIMAP_MIN_CANVAS_H,
  MINIMAP_MIN_CANVAS_W,
  MIN_SCALE,
  READABLE_FIT_THRESHOLD,
  clamp,
} from './constants';
import type { Point2D, SavedViewport, SceneBounds } from './types';

export interface ActiveLocateWindow {
  id: string;
  scale: number;
  expiresAt: number;
}

export interface MinimapTransform {
  sc: number;
  ox: number;
  oy: number;
}

export interface MinimapViewportRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * In-memory per-workflow viewport memory for the current desktop session.
 * Preserves each workflow's zoom scale and world center across A -> B -> A switches.
 */
export class ViewportMemory {
  private readonly store = new Map<string, SavedViewport>();

  save(sourceId: string, viewport: SavedViewport): void {
    if (!sourceId) return;
    if (
      !Number.isFinite(viewport.scale) ||
      !(viewport.scale > 0) ||
      !Number.isFinite(viewport.centerX) ||
      !Number.isFinite(viewport.centerY)
    ) {
      return;
    }
    this.store.set(sourceId, {
      scale: clamp(viewport.scale, MIN_SCALE, MAX_SCALE),
      centerX: viewport.centerX,
      centerY: viewport.centerY,
    });
  }

  get(sourceId: string): SavedViewport | null {
    if (!sourceId) return null;
    const hit = this.store.get(sourceId);
    if (!hit) return null;
    return { ...hit };
  }

  has(sourceId: string): boolean {
    return this.store.has(sourceId);
  }

  delete(sourceId: string): void {
    this.store.delete(sourceId);
  }

  clear(): void {
    this.store.clear();
  }
}

export function computeFitViewport(
  bounds: SceneBounds,
  canvasWidth: number,
  canvasHeight: number
): SavedViewport {
  const scale = clamp(
    Math.min(
      Math.max(1, canvasWidth - 84) / Math.max(1, bounds.width),
      Math.max(1, canvasHeight - 100) / Math.max(1, bounds.height)
    ),
    MIN_SCALE,
    FIT_MAX_SCALE
  );
  return {
    scale,
    centerX: (bounds.minX + bounds.maxX) * 0.5,
    centerY: (bounds.minY + bounds.maxY) * 0.5,
  };
}

/**
 * Computes initial viewport for opening a workflow:
 * 1. If a saved viewport exists for `sourceId` in this session, restore it verbatim.
 * 2. Otherwise compute `fitScale`; if `fitScale < 0.86` (wide workflow), start at crisp
 *    100% scale anchored near top-left so Chinese card text is immediately legible.
 * 3. Otherwise center the full workflow at `fitScale`.
 */
export function computeOpenSceneViewport(
  sourceId: string,
  bounds: SceneBounds,
  canvasWidth: number,
  canvasHeight: number,
  memory: ViewportMemory
): SavedViewport {
  const saved = memory.get(sourceId);
  if (saved) {
    return saved;
  }

  const fit = computeFitViewport(bounds, canvasWidth, canvasHeight);
  if (fit.scale < READABLE_FIT_THRESHOLD) {
    const scale = 1.0;
    return {
      scale,
      centerX: bounds.minX + (canvasWidth * 0.5 - 36) / scale,
      centerY: bounds.minY + (canvasHeight * 0.5 - 54) / scale,
    };
  }
  return fit;
}

/**
 * Computes preserved viewport across container resizes (e.g. detail drawer toggle or window resize).
 * - Never drifts zoom scale.
 * - If a locate command was issued within the grace window, re-centers the located target
 *   in the resized viewport.
 * - Otherwise keeps the top-left world coordinate pinned so cards do not jump horizontally/vertically.
 */
export function computeResizePreservedViewport(params: {
  prevScale: number;
  prevTopLeftWorld: Point2D;
  nextWidth: number;
  nextHeight: number;
  activeLocateTarget?: Point2D | null;
}): SavedViewport {
  const scale = clamp(
    Number.isFinite(params.prevScale) && params.prevScale > 0 ? params.prevScale : 1.0,
    MIN_SCALE,
    MAX_SCALE
  );

  if (
    params.activeLocateTarget &&
    Number.isFinite(params.activeLocateTarget.x) &&
    Number.isFinite(params.activeLocateTarget.y)
  ) {
    return {
      scale,
      centerX: params.activeLocateTarget.x,
      centerY: params.activeLocateTarget.y,
    };
  }

  return {
    scale,
    centerX: params.prevTopLeftWorld.x + (params.nextWidth * 0.5) / scale,
    centerY: params.prevTopLeftWorld.y + (params.nextHeight * 0.5) / scale,
  };
}

/**
 * Locating a node or edge moves camera center to target while strictly preserving user zoom scale.
 */
export function computeLocateViewport(target: Point2D, currentScale: number): SavedViewport {
  const safeScale = clamp(
    Number.isFinite(currentScale) && currentScale > 0 ? currentScale : 1.0,
    MIN_SCALE,
    MAX_SCALE
  );
  return {
    scale: safeScale,
    centerX: target.x,
    centerY: target.y,
  };
}

export function computeZoomScale(currentScale: number, factor: number): number {
  const safeCur = Number.isFinite(currentScale) && currentScale > 0 ? currentScale : 1.0;
  const safeFactor = Number.isFinite(factor) && factor > 0 ? factor : 1.0;
  return clamp(safeCur * safeFactor, MIN_SCALE, MAX_SCALE);
}

export const WHEEL_LINE_PX = 32;
export const WHEEL_ZOOM_BASE = 1.2;
export const WHEEL_ZOOM_DELTA_UNIT = 100;
export const WHEEL_ZOOM_MAX_STEP_PX = 240;

export interface WheelEventLike {
  deltaX: number;
  deltaY: number;
  deltaMode?: number;
  ctrlKey?: boolean;
  shiftKey?: boolean;
}

export type WheelGestureAction =
  | { kind: 'none' }
  | { kind: 'pan'; dxScreen: number; dyScreen: number }
  | { kind: 'zoom'; factor: number; nextScale: number };

export function normalizeWheelDelta(
  delta: number,
  deltaMode: number | undefined,
  pageSize: number
): number {
  if (!Number.isFinite(delta) || delta === 0) return 0;
  if (deltaMode === 1) {
    return delta * WHEEL_LINE_PX;
  }
  if (deltaMode === 2) {
    const safePage = Number.isFinite(pageSize) && pageSize > 0 ? pageSize : 600;
    return delta * Math.max(240, safePage * 0.85);
  }
  return delta;
}

/**
 * Resolves a canvas wheel event into either a pan (normal wheel) or a cursor-anchored
 * zoom (Ctrl+wheel). Reads `ctrlKey` directly from each event so releasing Ctrl can
 * never get stuck in zoom mode.
 */
export function resolveWheelGesture(
  ev: WheelEventLike,
  currentScale: number,
  canvasWidth: number,
  canvasHeight: number
): WheelGestureAction {
  const normX = normalizeWheelDelta(ev.deltaX, ev.deltaMode, canvasWidth);
  const normY = normalizeWheelDelta(ev.deltaY, ev.deltaMode, canvasHeight);

  if (ev.ctrlKey) {
    const rawZoomDelta = normY !== 0 ? normY : normX;
    if (rawZoomDelta === 0) return { kind: 'none' };
    const clampedDelta = clamp(rawZoomDelta, -WHEEL_ZOOM_MAX_STEP_PX, WHEEL_ZOOM_MAX_STEP_PX);
    const factor = Math.pow(WHEEL_ZOOM_BASE, -clampedDelta / WHEEL_ZOOM_DELTA_UNIT);
    const nextScale = computeZoomScale(currentScale, factor);
    return { kind: 'zoom', factor, nextScale };
  }

  let dx = normX;
  let dy = normY;
  // Support Shift + vertical wheel for horizontal panning when the browser did not swap axes.
  if (ev.shiftKey && dx === 0 && dy !== 0) {
    dx = dy;
    dy = 0;
  }
  if (dx === 0 && dy === 0) return { kind: 'none' };

  // Wheel down (deltaY > 0) reveals lower content -> canvas shifts upward (dyScreen < 0).
  // Wheel up (deltaY < 0) reveals upper content -> canvas shifts downward (dyScreen > 0).
  return {
    kind: 'pan',
    dxScreen: -dx,
    dyScreen: -dy,
  };
}

export function computePannedCenter(
  currentCenter: Point2D,
  currentScale: number,
  dxScreen: number,
  dyScreen: number
): Point2D {
  const safeScale = Math.max(MIN_SCALE, Number.isFinite(currentScale) ? currentScale : 1.0);
  return {
    x: currentCenter.x - dxScreen / safeScale,
    y: currentCenter.y - dyScreen / safeScale,
  };
}

/**
 * Pure affine coordinate helpers matching G6 v5 viewport math:
 * viewport = world * scale + originPos, where originPos = [w/2 - centerX*scale, h/2 - centerY*scale].
 */
export function worldToViewportPoint(
  world: Point2D,
  viewport: SavedViewport,
  canvasWidth: number,
  canvasHeight: number
): Point2D {
  return {
    x: (world.x - viewport.centerX) * viewport.scale + canvasWidth * 0.5,
    y: (world.y - viewport.centerY) * viewport.scale + canvasHeight * 0.5,
  };
}

export function viewportToWorldPoint(
  vp: Point2D,
  viewport: SavedViewport,
  canvasWidth: number,
  canvasHeight: number
): Point2D {
  const safeScale = Math.max(MIN_SCALE, viewport.scale);
  return {
    x: viewport.centerX + (vp.x - canvasWidth * 0.5) / safeScale,
    y: viewport.centerY + (vp.y - canvasHeight * 0.5) / safeScale,
  };
}

export function shouldShowMinimap(
  canvasWidth: number,
  canvasHeight: number,
  hasScene: boolean
): boolean {
  return hasScene && canvasWidth > MINIMAP_MIN_CANVAS_W && canvasHeight > MINIMAP_MIN_CANVAS_H;
}

export function computeMinimapTransform(
  bounds: SceneBounds,
  minimapCssW: number,
  minimapCssH: number,
  padX = 10,
  padY = 8
): MinimapTransform {
  const sc = Math.min(
    Math.max(1, minimapCssW - padX * 2) / Math.max(1, bounds.width),
    Math.max(1, minimapCssH - padY * 2) / Math.max(1, bounds.height)
  );
  const ox = (minimapCssW - bounds.width * sc) * 0.5 - bounds.minX * sc;
  const oy = (minimapCssH - bounds.height * sc) * 0.5 - bounds.minY * sc;
  return { sc, ox, oy };
}

export function minimapPointToWorld(
  minimapX: number,
  minimapY: number,
  transform: MinimapTransform
): Point2D {
  const sc = transform.sc > 0 ? transform.sc : 1;
  return {
    x: (minimapX - transform.ox) / sc,
    y: (minimapY - transform.oy) / sc,
  };
}

export function worldBoundsToMinimapViewportRect(
  topLeftWorld: Point2D,
  bottomRightWorld: Point2D,
  transform: MinimapTransform,
  minimapCssW: number,
  minimapCssH: number
): MinimapViewportRect | null {
  const left = clamp(topLeftWorld.x * transform.sc + transform.ox, 1.5, minimapCssW - 1.5);
  const top = clamp(topLeftWorld.y * transform.sc + transform.oy, 1.5, minimapCssH - 1.5);
  const right = clamp(bottomRightWorld.x * transform.sc + transform.ox, 1.5, minimapCssW - 1.5);
  const bottom = clamp(bottomRightWorld.y * transform.sc + transform.oy, 1.5, minimapCssH - 1.5);
  if (right <= left || bottom <= top) return null;
  return {
    left,
    top,
    width: right - left,
    height: bottom - top,
  };
}
