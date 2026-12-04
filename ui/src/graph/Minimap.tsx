import React, { useCallback, useEffect, useRef } from 'react';
import {
  CARD_H,
  CARD_W,
  MINIMAP_CANVAS_H,
  MINIMAP_CANVAS_W,
  formatZoomPercent,
  hexAlpha,
  resolveActiveVisual,
  resolveNodePalette,
} from './constants';
import {
  computeMinimapTransform,
  minimapPointToWorld,
  worldBoundsToMinimapViewportRect,
  type MinimapTransform,
} from './viewport';
import type { GraphEdgeRecord, GraphNodeRecord, Point2D, SceneBounds } from './types';
import type { ComputedRoute } from './routing';

export interface MinimapProps {
  visible: boolean;
  nodes: readonly GraphNodeRecord[];
  edges: readonly GraphEdgeRecord[];
  nodeMap: ReadonlyMap<string, GraphNodeRecord>;
  /** 主画布已计算的折点，让导航图里的连线也沿相同的卡片间隙行走。 */
  routes?: ReadonlyMap<string, ComputedRoute>;
  bounds: SceneBounds | null;
  selectedNode: string;
  selectedEdge: string;
  dataVersion: number;
  scale: number;
  topLeftWorld: Point2D;
  bottomRightWorld: Point2D;
  onJumpToWorld: (world: Point2D) => void;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

/**
 * Interactive high-DPI navigation minimap synced with the G6 camera.
 * Click or drag anywhere on the minimap to pan the G6 viewport while preserving zoom scale.
 */
export const Minimap: React.FC<MinimapProps> = ({
  visible,
  nodes,
  edges,
  nodeMap,
  routes,
  bounds,
  selectedNode,
  selectedEdge,
  dataVersion,
  scale,
  topLeftWorld,
  bottomRightWorld,
  onJumpToWorld,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const baseCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const baseKeyRef = useRef<string>('');
  const transformRef = useRef<MinimapTransform | null>(null);
  const draggingRef = useRef(false);

  const zoomLabel = formatZoomPercent(scale);

  useEffect(() => {
    if (!visible || !bounds) {
      transformRef.current = null;
      return;
    }
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.max(1, typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1);
    const cssW = canvas.clientWidth || MINIMAP_CANVAS_W;
    const cssH = canvas.clientHeight || MINIMAP_CANVAS_H;
    const pxW = Math.round(cssW * dpr);
    const pxH = Math.round(cssH * dpr);

    if (canvas.width !== pxW || canvas.height !== pxH) {
      canvas.width = pxW;
      canvas.height = pxH;
    }

    if (!baseCanvasRef.current && typeof document !== 'undefined') {
      baseCanvasRef.current = document.createElement('canvas');
    }
    const baseCanvas = baseCanvasRef.current;
    const baseKey = `${dataVersion}|${selectedNode}|${selectedEdge}|${cssW}x${cssH}@${dpr}`;

    if (baseCanvas && baseKeyRef.current !== baseKey) {
      const baseCtx = baseCanvas.getContext('2d');
      if (baseCtx) {
        if (baseCanvas.width !== pxW || baseCanvas.height !== pxH) {
          baseCanvas.width = pxW;
          baseCanvas.height = pxH;
        }
        const transform = computeMinimapTransform(bounds, cssW, cssH);
        transformRef.current = transform;

        baseCtx.save();
        baseCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
        baseCtx.clearRect(0, 0, cssW, cssH);

        for (let i = 0; i < edges.length; i++) {
          const e = edges[i];
          const a = nodeMap.get(e.from);
          const b = nodeMap.get(e.to);
          if (!a || !b) continue;
          baseCtx.beginPath();
          const points = routes?.get(e.id)?.waypoints ?? [a, b];
          baseCtx.moveTo(points[0].x * transform.sc + transform.ox, points[0].y * transform.sc + transform.oy);
          for (const p of points.slice(1)) {
            baseCtx.lineTo(p.x * transform.sc + transform.ox, p.y * transform.sc + transform.oy);
          }
          baseCtx.strokeStyle = e.active ? e.accent || '#2563eb' : '#cbd5e1';
          baseCtx.lineWidth = e.active ? 1.3 : 0.85;
          baseCtx.stroke();
        }

        for (let i = 0; i < nodes.length; i++) {
          const n = nodes[i];
          const pal = resolveNodePalette(n);
          const av = resolveActiveVisual(n, n.av?.glyph === 'ring');
          let nw = Math.max(2.4, CARD_W * transform.sc);
          let nh = Math.max(2.0, CARD_H * transform.sc);
          if (n.active) {
            nw = Math.max(4.4, nw);
            nh = Math.max(3.4, nh);
          }
          const nx = n.x * transform.sc + transform.ox - nw / 2;
          const ny = n.y * transform.sc + transform.oy - nh / 2;

          let fill = pal.accent;
          if (n.active) {
            fill = av.miniFill;
            drawRoundedRect(baseCtx, nx - 1.8, ny - 1.8, nw + 3.6, nh + 3.6, 2.2);
            baseCtx.fillStyle = hexAlpha(av.halo, 0.25);
            baseCtx.fill();
          } else if (n.kind === 'job') {
            fill = n.runState === 'failed' ? '#fca5a5' : '#94b8eb';
          }

          drawRoundedRect(baseCtx, nx, ny, nw, nh, 1.5);
          baseCtx.fillStyle = fill;
          baseCtx.fill();

          if (n.id === selectedNode && !selectedEdge) {
            drawRoundedRect(baseCtx, nx - 1.2, ny - 1.2, nw + 2.4, nh + 2.4, 2);
            baseCtx.strokeStyle = '#0f172a';
            baseCtx.lineWidth = 1.2;
            baseCtx.stroke();
          }
        }

        baseCtx.restore();
        baseKeyRef.current = baseKey;
      }
    } else if (!transformRef.current) {
      transformRef.current = computeMinimapTransform(bounds, cssW, cssH);
    }

    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, pxW, pxH);
    if (baseCanvas && baseCanvas.width > 0 && baseCanvas.height > 0) {
      ctx.drawImage(baseCanvas, 0, 0);
    }

    const transform = transformRef.current;
    if (transform) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const vpRect = worldBoundsToMinimapViewportRect(
        topLeftWorld,
        bottomRightWorld,
        transform,
        cssW,
        cssH
      );
      if (vpRect) {
        drawRoundedRect(ctx, vpRect.left, vpRect.top, vpRect.width, vpRect.height, 3);
        ctx.fillStyle = 'rgba(37,99,235,0.09)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(37,99,235,0.9)';
        ctx.lineWidth = 1.35;
        ctx.stroke();
      }
    }
    ctx.restore();
  }, [
    visible,
    nodes,
    edges,
    nodeMap,
    routes,
    bounds,
    selectedNode,
    selectedEdge,
    dataVersion,
    topLeftWorld,
    bottomRightWorld,
  ]);

  const jumpFromPointer = useCallback(
    (ev: React.PointerEvent<HTMLCanvasElement>) => {
      const transform = transformRef.current;
      const canvas = canvasRef.current;
      if (!transform || !canvas) return;
      const rect = canvas.getBoundingClientRect();
      const mx = ev.clientX - rect.left;
      const my = ev.clientY - rect.top;
      onJumpToWorld(minimapPointToWorld(mx, my, transform));
    },
    [onJumpToWorld]
  );

  const handlePointerDown = useCallback(
    (ev: React.PointerEvent<HTMLCanvasElement>) => {
      if (ev.button !== 0) return;
      ev.preventDefault();
      ev.stopPropagation();
      draggingRef.current = true;
      if (typeof ev.currentTarget.setPointerCapture === 'function') {
        try {
          ev.currentTarget.setPointerCapture(ev.pointerId);
        } catch {
          // Ignore environments without pointer capture support.
        }
      }
      jumpFromPointer(ev);
    },
    [jumpFromPointer]
  );

  const handlePointerMove = useCallback(
    (ev: React.PointerEvent<HTMLCanvasElement>) => {
      if (!draggingRef.current) return;
      ev.preventDefault();
      jumpFromPointer(ev);
    },
    [jumpFromPointer]
  );

  const handlePointerEnd = useCallback((ev: React.PointerEvent<HTMLCanvasElement>) => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    if (typeof ev.currentTarget.releasePointerCapture === 'function') {
      try {
        ev.currentTarget.releasePointerCapture(ev.pointerId);
      } catch {
        // Ignore if capture already released.
      }
    }
  }, []);

  if (!visible) return null;

  return (
    <div className="ma-graph-minimap" data-testid="graph-minimap">
      <div className="ma-graph-minimap-header">
        <span className="ma-graph-minimap-title">导航</span>
        <span className="ma-graph-minimap-zoom" data-testid="graph-minimap-zoom">
          {zoomLabel}
        </span>
      </div>
      <canvas
        ref={canvasRef}
        className="ma-graph-minimap-canvas"
        width={MINIMAP_CANVAS_W}
        height={MINIMAP_CANVAS_H}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerEnd}
        onPointerCancel={handlePointerEnd}
      />
    </div>
  );
};
