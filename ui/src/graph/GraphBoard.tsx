import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  CanvasEvent,
  EdgeEvent,
  Graph,
  GraphEvent,
  NodeEvent,
  type GraphOptions,
} from '@antv/g6';
import {
  ACTIVE_LOCATE_GRACE_MS,
  CARD_H,
  CARD_W,
  COLUMN_GAP,
  COLUMN_PILL_MIN_SCALE,
  COLUMN_PILL_Y,
  MANYAGENT_EDGE_TYPE,
  MANYAGENT_NODE_TYPE,
  MAX_SCALE,
  MIN_SCALE,
  clamp,
  formatZoomPercent,
  resolveGraphTheme,
} from './constants';
import { ensureManyAgentEdgeRegistered } from './edges';
import { Minimap } from './Minimap';
import { ensureManyAgentNodeRegistered } from './nodes';
import {
  buildRoutingDiagnostics,
  hitTestEdge,
  hitTestNode,
  pointAtLen,
} from './routing';
import { AsyncRenderScheduler, GraphStore, type GraphMutationBatch } from './state';
import { computeColumnPillLayout, snapFontSizeForDpr } from './typography';
import {
  ViewportMemory,
  computeFitViewport,
  computeLocateViewport,
  computeOpenSceneViewport,
  computePannedCenter,
  computeResizePreservedViewport,
  computeZoomScale,
  resolveWheelGesture,
  shouldShowMinimap,
  type ActiveLocateWindow,
} from './viewport';
import type {
  ColumnStageStat,
  GraphBoardHandle,
  GraphBoardProps,
  GraphDiagnostics,
  GraphHitResult,
  GraphPatch,
  GraphSelection,
  GraphViewportEvent,
  Point2D,
  RoutingDiagnostics,
  SavedViewport,
} from './types';
import './graph.css';

interface ViewportUiSnapshot {
  scale: number;
  centerX: number;
  centerY: number;
  topLeftWorld: Point2D;
  bottomRightWorld: Point2D;
  canvasWidth: number;
  canvasHeight: number;
  dpr: number;
  dataVersion: number;
  hasScene: boolean;
  emptyTitle: string;
  emptyHint: string;
  selectedNode: string;
  selectedEdge: string;
  columns: ColumnStageStat[];
  originViewport: Point2D;
}

interface DebugBridge {
  getDiagnostics: () => GraphDiagnostics;
  getRoutingDiagnostics: () => RoutingDiagnostics;
  hitTestWorld: (worldX: number, worldY: number) => GraphHitResult;
  handle: GraphBoardHandle;
}

declare global {
  interface Window {
    __manyagentGraphDebug?: DebugBridge;
  }
}

function isEditableEventTarget(target: EventTarget | null): boolean {
  if (!target || typeof (target as HTMLElement).tagName !== 'string') return false;
  const el = target as HTMLElement;
  const tag = el.tagName.toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (el.isContentEditable) return true;
  return Boolean(el.closest?.('[contenteditable="true"], [role="dialog"]'));
}

function readOsReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

function readPageHidden(): boolean {
  if (typeof document === 'undefined') return false;
  return Boolean(document.hidden || document.visibilityState === 'hidden');
}

function scaleBucketFor(scale: number): string {
  if (scale < 0.34) return 'ov';
  if (scale < 0.4) return 'low';
  if (scale < 0.48) return 'mid';
  return 'full';
}

function readDpr(): number {
  if (typeof window === 'undefined') return 1;
  return Math.max(1, Number.isFinite(window.devicePixelRatio) ? window.devicePixelRatio : 1);
}

function toPoint2D(pt: unknown): Point2D {
  if (Array.isArray(pt) && pt.length >= 2) {
    return {
      x: Number.isFinite(pt[0]) ? Number(pt[0]) : 0,
      y: Number.isFinite(pt[1]) ? Number(pt[1]) : 0,
    };
  }
  if (pt && typeof pt === 'object' && 'x' in pt && 'y' in pt) {
    const o = pt as { x: number; y: number };
    return {
      x: Number.isFinite(o.x) ? o.x : 0,
      y: Number.isFinite(o.y) ? o.y : 0,
    };
  }
  return { x: 0, y: 0 };
}

function extractEventElementId(evt: unknown): string {
  if (!evt || typeof evt !== 'object') return '';
  const e = evt as {
    target?: { id?: string; parentNode?: { id?: string } };
    itemId?: string;
    id?: string;
  };
  if (typeof e.itemId === 'string' && e.itemId) return e.itemId;
  if (typeof e.target?.id === 'string' && e.target.id) return e.target.id;
  if (typeof e.target?.parentNode?.id === 'string' && e.target.parentNode.id) {
    return e.target.parentNode.id;
  }
  if (typeof e.id === 'string' && e.id) return e.id;
  return '';
}

function extractEventCanvasPoint(evt: unknown): Point2D | null {
  if (!evt || typeof evt !== 'object') return null;
  const e = evt as {
    canvas?: { x?: number; y?: number } | [number, number];
    canvasX?: number;
    canvasY?: number;
  };
  if (e.canvas) {
    const p = toPoint2D(e.canvas);
    if (Number.isFinite(p.x) && Number.isFinite(p.y)) return p;
  }
  if (typeof e.canvasX === 'number' && typeof e.canvasY === 'number') {
    return { x: e.canvasX, y: e.canvasY };
  }
  return null;
}

/**
 * AntV G6 5.x central workflow topology board for ManyAgent.
 *
 * Preserves a single G6 Graph instance & camera across incremental patches, detail panel
 * toggles, window resizes, and A -> B -> A workflow switches while keeping per-workflow
 * viewport memory, deterministic column-gutter routing, and crisp high-DPI rendering.
 */
export const GraphBoard = forwardRef<GraphBoardHandle, GraphBoardProps>(function GraphBoard(
  props,
  ref
) {
  const {
    sourceId: sourceIdProp,
    theme: themeProp,
    reducedMotion: reducedMotionProp = false,
    onSelect,
    onViewport,
    onViewportChange,
    onReady,
    onError,
    patch: patchProp,
    patches: patchesProp,
    animating: animatingProp,
    selectedNode: selectedNodeProp,
    selectedEdge: selectedEdgeProp,
    command: commandProp,
    className,
    showEmptyState = false,
    enableDebugHook = true,
    onKeyCommand,
  } = props;

  const sourceIdPropRef = useRef(sourceIdProp ?? '');
  sourceIdPropRef.current = sourceIdProp ?? '';

  const resolvedTheme = useMemo(() => resolveGraphTheme(themeProp), [themeProp]);
  const themeRef = useRef(resolvedTheme);
  themeRef.current = resolvedTheme;

  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  const onViewportRef = useRef(onViewport);
  onViewportRef.current = onViewport;
  const onViewportChangeRef = useRef(onViewportChange);
  onViewportChangeRef.current = onViewportChange;
  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  const onKeyCommandRef = useRef(onKeyCommand);
  onKeyCommandRef.current = onKeyCommand;

  const rootRef = useRef<HTMLDivElement | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const graphRef = useRef<Graph | null>(null);
  const readyRef = useRef(false);
  const mountedRef = useRef(false);

  const storeRef = useRef<GraphStore>(new GraphStore());
  const schedulerRef = useRef<AsyncRenderScheduler>(new AsyncRenderScheduler());
  const viewportMemoryRef = useRef<ViewportMemory>(new ViewportMemory());

  const osReducedMotionRef = useRef<boolean>(readOsReducedMotion());
  const reducedMotionPropRef = useRef<boolean>(reducedMotionProp);
  reducedMotionPropRef.current = reducedMotionProp;

  const canvasSizeRef = useRef<{ width: number; height: number; dpr: number }>({
    width: 0,
    height: 0,
    dpr: readDpr(),
  });
  const viewportReadyRef = useRef(false);
  const pendingOpenSceneRef = useRef(false);
  const pendingLocateIdRef = useRef('');
  const pendingPatchesRef = useRef<GraphPatch[]>([]);
  const activeLocateRef = useRef<ActiveLocateWindow | null>(null);
  const activeTransitionScaleRef = useRef<number | null>(null);
  const inProgrammaticCameraRef = useRef(false);
  const lastReportedScaleRef = useRef(-1);
  const lastReportedPctRef = useRef(-1);
  const lastReportedSourceRef = useRef('');
  const lastScaleBucketRef = useRef<string>('');
  const lastCommandSeqRef = useRef<number>(-1);
  const lastPatchObjRef = useRef<GraphPatch | null>(null);
  const lastPatchesRef = useRef<readonly GraphPatch[] | null>(null);
  const hoverRafRef = useRef<number>(0);

  const [uiSnapshot, setUiSnapshot] = useState<ViewportUiSnapshot>(() => ({
    scale: 1,
    centerX: 0,
    centerY: 0,
    topLeftWorld: { x: 0, y: 0 },
    bottomRightWorld: { x: 800, y: 600 },
    canvasWidth: 0,
    canvasHeight: 0,
    dpr: readDpr(),
    dataVersion: 0,
    hasScene: false,
    emptyTitle: storeRef.current.emptyTitle,
    emptyHint: storeRef.current.emptyHint,
    selectedNode: '',
    selectedEdge: '',
    columns: [],
    originViewport: { x: 0, y: 0 },
  }));

  const measureContainer = useCallback(() => {
    const el = rootRef.current;
    const width = el ? Math.round(el.clientWidth) : 0;
    const height = el ? Math.round(el.clientHeight) : 0;
    const dpr = readDpr();
    return { width, height, dpr };
  }, []);

  const readCurrentScale = useCallback((): number => {
    const g = graphRef.current;
    if (!g) return 1;
    try {
      const z = g.getZoom();
      return Number.isFinite(z) && z > 0 ? clamp(z, MIN_SCALE, MAX_SCALE) : 1;
    } catch {
      return 1;
    }
  }, []);

  const readCurrentWorldCenter = useCallback((): Point2D => {
    const g = graphRef.current;
    const { width, height } = canvasSizeRef.current;
    if (!g || width <= 0 || height <= 0) return { x: 0, y: 0 };
    try {
      return toPoint2D(g.getCanvasByViewport([width * 0.5, height * 0.5]));
    } catch {
      return { x: 0, y: 0 };
    }
  }, []);

  const readCurrentTopLeftWorld = useCallback((): Point2D => {
    const g = graphRef.current;
    if (!g) return { x: 0, y: 0 };
    try {
      return toPoint2D(g.getCanvasByViewport([0, 0]));
    } catch {
      return { x: 0, y: 0 };
    }
  }, []);

  const readCurrentBottomRightWorld = useCallback((): Point2D => {
    const g = graphRef.current;
    const { width, height } = canvasSizeRef.current;
    if (!g || width <= 0 || height <= 0) return { x: width || 800, y: height || 600 };
    try {
      return toPoint2D(g.getCanvasByViewport([width, height]));
    } catch {
      return { x: width, y: height };
    }
  }, []);

  const saveViewportForSource = useCallback(
    (sourceIdOverride?: string) => {
      const store = storeRef.current;
      const targetSource = sourceIdOverride ?? store.sourceId;
      if (!targetSource || !store.hasScene || !viewportReadyRef.current) return;
      const scale =
        activeTransitionScaleRef.current && activeTransitionScaleRef.current > 0
          ? activeTransitionScaleRef.current
          : readCurrentScale();
      const center = readCurrentWorldCenter();
      viewportMemoryRef.current.save(targetSource, {
        scale,
        centerX: center.x,
        centerY: center.y,
      });
    },
    [readCurrentScale, readCurrentWorldCenter]
  );

  const syncUiAndReportViewport = useCallback(
    (forceReport = false) => {
      if (!mountedRef.current) return;
      const store = storeRef.current;
      const g = graphRef.current;
      const { width, height, dpr } = canvasSizeRef.current;
      const scale = readCurrentScale();
      const center = readCurrentWorldCenter();
      const topLeftWorld = readCurrentTopLeftWorld();
      const bottomRightWorld = readCurrentBottomRightWorld();
      let originViewport: Point2D = { x: 0, y: 0 };
      if (g) {
        try {
          originViewport = toPoint2D(g.getViewportByCanvas([0, 0]));
        } catch {
          originViewport = { x: 0, y: 0 };
        }
      }

      setUiSnapshot({
        scale,
        centerX: center.x,
        centerY: center.y,
        topLeftWorld,
        bottomRightWorld,
        canvasWidth: width,
        canvasHeight: height,
        dpr,
        dataVersion: store.dataVersion,
        hasScene: store.hasScene,
        emptyTitle: store.emptyTitle,
        emptyHint: store.emptyHint,
        selectedNode: store.selectedNode,
        selectedEdge: store.selectedEdge,
        columns: store.columnStats,
        originViewport,
      });

      const pct = Math.round(scale * 100);
      const sourceChanged = store.sourceId !== lastReportedSourceRef.current;
      if (
        forceReport ||
        sourceChanged ||
        lastReportedPctRef.current !== pct ||
        Math.abs(scale - lastReportedScaleRef.current) >= 0.005
      ) {
        lastReportedScaleRef.current = scale;
        lastReportedPctRef.current = pct;
        lastReportedSourceRef.current = store.sourceId;
        onViewportRef.current?.(scale);
        onViewportChangeRef.current?.({
          sourceId: store.sourceId,
          scale,
          zoomPercent: pct,
          center,
        });
      }
    },
    [readCurrentBottomRightWorld, readCurrentScale, readCurrentTopLeftWorld, readCurrentWorldCenter]
  );

  /**
   * Moves the G6 camera to an exact target world center + zoom scale using only
   * G6 v5's public `zoomTo`, `getViewportByCanvas`, and `translateBy` APIs.
   */
  const moveCameraTo = useCallback(
    async (viewport: SavedViewport, animated: boolean): Promise<void> => {
      const g = graphRef.current;
      const { width, height } = canvasSizeRef.current;
      if (!g || width <= 0 || height <= 0) return;

      const targetScale = clamp(viewport.scale, MIN_SCALE, MAX_SCALE);
      const useAnim =
        animated &&
        !storeRef.current.reducedMotion &&
        typeof document !== 'undefined' &&
        !document.hidden;
      const animOpt = useAnim ? { duration: 150, easing: 'ease-out' } : false;

      inProgrammaticCameraRef.current = true;
      activeTransitionScaleRef.current = targetScale;
      try {
        await g.zoomTo(targetScale, false);
        const curVp = toPoint2D(g.getViewportByCanvas([viewport.centerX, viewport.centerY]));
        const dx = width * 0.5 - curVp.x;
        const dy = height * 0.5 - curVp.y;
        if (Math.abs(dx) > 0.25 || Math.abs(dy) > 0.25) {
          await g.translateBy([dx, dy], animOpt);
        }
      } catch (err) {
        onErrorRef.current?.(err instanceof Error ? err.message : String(err));
      } finally {
        activeTransitionScaleRef.current = null;
        inProgrammaticCameraRef.current = false;
      }
    },
    []
  );

  const applyMutationBatchToGraph = useCallback(
    async (batch: GraphMutationBatch): Promise<void> => {
      const g = graphRef.current;
      if (!g) return;
      if (!batch.hasGraphChanges) return;

      try {
        if (batch.reset) {
          g.setData({
            nodes: batch.fullNodes as any,
            edges: batch.fullEdges as any,
          });
        } else {
          // Strict G6 mutation order:
          // 1. Remove edges first -> 2. Remove nodes -> 3. Add/Update nodes -> 4. Add/Update edges.
          if (batch.removeEdgeIds.length > 0) {
            g.removeEdgeData(batch.removeEdgeIds);
          }
          if (batch.removeNodeIds.length > 0) {
            g.removeNodeData(batch.removeNodeIds);
          }
          if (batch.addNodes.length > 0) {
            g.addNodeData(batch.addNodes as any);
          }
          if (batch.updateNodes.length > 0) {
            g.updateNodeData(batch.updateNodes as any);
          }
          if (batch.addEdges.length > 0) {
            g.addEdgeData(batch.addEdges as any);
          }
          if (batch.updateEdges.length > 0) {
            g.updateEdgeData(batch.updateEdges as any);
          }
        }
        await g.draw();
      } catch (err) {
        onErrorRef.current?.(err instanceof Error ? err.message : String(err));
      }
    },
    []
  );

  const scheduleVisualRefresh = useCallback(() => {
    if (!graphRef.current || !readyRef.current) return;
    const gen = schedulerRef.current.generation;
    void schedulerRef.current.enqueue(async () => {
      if (!schedulerRef.current.isCurrent(gen)) return;
      const store = storeRef.current;
      const batch = store.buildRefreshBatch(readCurrentScale(), themeRef.current);
      await applyMutationBatchToGraph(batch);
      if (!schedulerRef.current.isCurrent(gen)) return;
      syncUiAndReportViewport(false);
    });
  }, [applyMutationBatchToGraph, readCurrentScale, syncUiAndReportViewport]);

  const locateTargetImpl = useCallback(
    (id: string, animated = true) => {
      if (!id) return;
      const store = storeRef.current;
      let target: Point2D | null = null;
      const node = store.nodeMap.get(id);
      if (node) {
        target = { x: node.x, y: node.y };
      } else {
        const route = store.routing.routes.get(id);
        if (route && route.totalLen > 0) {
          const mid = pointAtLen(route, route.totalLen * 0.5);
          target = { x: mid.x, y: mid.y };
        }
      }
      if (!target) {
        pendingLocateIdRef.current = id;
        return;
      }

      const sz = measureContainer();
      if (sz.width <= 0 || sz.height <= 0) {
        pendingLocateIdRef.current = id;
        return;
      }
      canvasSizeRef.current = sz;

      const curScale =
        activeTransitionScaleRef.current && activeTransitionScaleRef.current > 0
          ? activeTransitionScaleRef.current
          : readCurrentScale();
      const nextVp = computeLocateViewport(target, curScale);
      pendingLocateIdRef.current = '';
      activeLocateRef.current = {
        id,
        scale: nextVp.scale,
        expiresAt: performance.now() + ACTIVE_LOCATE_GRACE_MS,
      };
      viewportReadyRef.current = true;

      const gen = schedulerRef.current.generation;
      void schedulerRef.current.enqueue(async () => {
        if (!schedulerRef.current.isCurrent(gen)) return;
        await moveCameraTo(nextVp, animated);
        if (!schedulerRef.current.isCurrent(gen)) return;
        saveViewportForSource();
        syncUiAndReportViewport(true);
      });
    },
    [measureContainer, moveCameraTo, readCurrentScale, saveViewportForSource, syncUiAndReportViewport]
  );

  const openSceneViewport = useCallback(
    async (gen: number): Promise<void> => {
      const store = storeRef.current;
      const bounds = store.sceneBounds;
      if (!bounds) return;

      const sz = measureContainer();
      if (sz.width <= 0 || sz.height <= 0) {
        pendingOpenSceneRef.current = true;
        return;
      }
      canvasSizeRef.current = sz;
      pendingOpenSceneRef.current = false;

      const targetVp = computeOpenSceneViewport(
        store.sourceId,
        bounds,
        sz.width,
        sz.height,
        viewportMemoryRef.current
      );
      activeLocateRef.current = null;
      await moveCameraTo(targetVp, false);
      if (!schedulerRef.current.isCurrent(gen)) return;

      viewportReadyRef.current = true;
      saveViewportForSource();

      // Re-sync detail tier if opening scale crossed overview/chip thresholds.
      const scaleBucket = scaleBucketFor(targetVp.scale);
      if (lastScaleBucketRef.current !== scaleBucket) {
        lastScaleBucketRef.current = scaleBucket;
        const refresh = store.buildRefreshBatch(targetVp.scale, themeRef.current);
        await applyMutationBatchToGraph(refresh);
        if (!schedulerRef.current.isCurrent(gen)) return;
      }

      if (pendingLocateIdRef.current) {
        const pendingId = pendingLocateIdRef.current;
        pendingLocateIdRef.current = '';
        locateTargetImpl(pendingId, true);
        return;
      }
      syncUiAndReportViewport(true);
    },
    [
      applyMutationBatchToGraph,
      locateTargetImpl,
      measureContainer,
      moveCameraTo,
      saveViewportForSource,
      syncUiAndReportViewport,
    ]
  );

  const applyPatchImpl = useCallback(
    (patch: GraphPatch) => {
      if (!patch || typeof patch !== 'object') return;
      if (!readyRef.current || !graphRef.current) {
        if (patch.reset) {
          pendingPatchesRef.current = [patch];
        } else {
          pendingPatchesRef.current.push(patch);
        }
        return;
      }

      const store = storeRef.current;
      const willReset = Boolean(patch.reset);
      if (willReset) {
        // Save the outgoing workflow's viewport BEFORE clearing or switching.
        saveViewportForSource(store.sourceId);
        activeLocateRef.current = null;
        activeTransitionScaleRef.current = null;
        pendingLocateIdRef.current = '';
        viewportReadyRef.current = false;
        pendingOpenSceneRef.current = false;
      }

      const currentScale = readCurrentScale();
      const batch = store.applyPatch(patch, currentScale, themeRef.current);
      if (!batch) return;

      const gen = willReset ? schedulerRef.current.bumpGeneration() : schedulerRef.current.generation;
      const shouldOpenScene =
        batch.openScene || (batch.reset && store.hasScene) || (pendingOpenSceneRef.current && store.hasScene);

      if (batch.reset && !store.hasScene) {
        pendingOpenSceneRef.current = true;
      }

      void schedulerRef.current.enqueue(async () => {
        if (!schedulerRef.current.isCurrent(gen)) return;
        await applyMutationBatchToGraph(batch);
        if (!schedulerRef.current.isCurrent(gen)) return;

        if (shouldOpenScene && store.hasScene) {
          await openSceneViewport(gen);
        } else if (batch.reset && !store.hasScene) {
          const saved = viewportMemoryRef.current.get(store.sourceId);
          if (saved) {
            await moveCameraTo(saved, false);
          } else if (graphRef.current) {
            inProgrammaticCameraRef.current = true;
            try {
              await graphRef.current.zoomTo(1.0, false);
            } finally {
              inProgrammaticCameraRef.current = false;
            }
          }
          if (!schedulerRef.current.isCurrent(gen)) return;
          syncUiAndReportViewport(true);
        } else {
          // Incremental update: strictly preserve existing camera & old node coordinates.
          if (pendingLocateIdRef.current && store.nodeMap.has(pendingLocateIdRef.current)) {
            const targetId = pendingLocateIdRef.current;
            pendingLocateIdRef.current = '';
            locateTargetImpl(targetId, true);
            return;
          }
          syncUiAndReportViewport(false);
        }
      });
    },
    [
      applyMutationBatchToGraph,
      locateTargetImpl,
      moveCameraTo,
      openSceneViewport,
      readCurrentScale,
      saveViewportForSource,
      syncUiAndReportViewport,
    ]
  );

  const fitImpl = useCallback(
    (animated = true) => {
      const store = storeRef.current;
      const bounds = store.sceneBounds;
      if (!bounds || !graphRef.current) return;
      const sz = measureContainer();
      if (sz.width <= 0 || sz.height <= 0) return;
      canvasSizeRef.current = sz;

      const targetVp = computeFitViewport(bounds, sz.width, sz.height);
      pendingOpenSceneRef.current = false;
      pendingLocateIdRef.current = '';
      activeLocateRef.current = null;
      viewportReadyRef.current = true;
      activeTransitionScaleRef.current = targetVp.scale;

      const gen = schedulerRef.current.generation;
      void schedulerRef.current.enqueue(async () => {
        if (!schedulerRef.current.isCurrent(gen)) return;
        await moveCameraTo(targetVp, animated);
        if (!schedulerRef.current.isCurrent(gen)) return;
        saveViewportForSource();
        const refresh = store.buildRefreshBatch(targetVp.scale, themeRef.current);
        await applyMutationBatchToGraph(refresh);
        if (!schedulerRef.current.isCurrent(gen)) return;
        syncUiAndReportViewport(true);
      });
    },
    [applyMutationBatchToGraph, measureContainer, moveCameraTo, saveViewportForSource, syncUiAndReportViewport]
  );

  const zoomToImpl = useCallback(
    (targetScale: number, animated = true, anchor?: Point2D) => {
      const g = graphRef.current;
      if (!g) return;
      const nextScale = clamp(targetScale, MIN_SCALE, MAX_SCALE);
      // G6 5.0.x ViewportController.transform only honors `origin` via setZoomByViewportPoint
      // when animation is false; keep animated zoom for unanchored toolbar buttons only.
      const useAnim =
        animated &&
        !anchor &&
        !storeRef.current.reducedMotion &&
        typeof document !== 'undefined' &&
        !document.hidden;
      activeLocateRef.current = null;
      activeTransitionScaleRef.current = nextScale;

      const gen = schedulerRef.current.generation;
      void schedulerRef.current.enqueue(async () => {
        if (!schedulerRef.current.isCurrent(gen)) return;
        inProgrammaticCameraRef.current = true;
        activeTransitionScaleRef.current = nextScale;
        try {
          const origin = anchor ? ([anchor.x, anchor.y] as [number, number]) : undefined;
          await g.zoomTo(
            nextScale,
            useAnim ? { duration: 110, easing: 'ease-out' } : false,
            origin
          );
        } catch (err) {
          onErrorRef.current?.(err instanceof Error ? err.message : String(err));
        } finally {
          activeTransitionScaleRef.current = null;
          inProgrammaticCameraRef.current = false;
        }
        if (!schedulerRef.current.isCurrent(gen)) return;
        saveViewportForSource();
        const finalScale = readCurrentScale();
        const bucket = scaleBucketFor(finalScale);
        if (lastScaleBucketRef.current !== bucket) {
          lastScaleBucketRef.current = bucket;
          const refresh = storeRef.current.buildRefreshBatch(finalScale, themeRef.current);
          await applyMutationBatchToGraph(refresh);
        }
        if (!schedulerRef.current.isCurrent(gen)) return;
        syncUiAndReportViewport(true);
      });
    },
    [applyMutationBatchToGraph, readCurrentScale, saveViewportForSource, syncUiAndReportViewport]
  );

  const zoomByImpl = useCallback(
    (factor: number, animated = true, anchor?: Point2D) => {
      const baseScale =
        activeTransitionScaleRef.current && activeTransitionScaleRef.current > 0
          ? activeTransitionScaleRef.current
          : readCurrentScale();
      zoomToImpl(computeZoomScale(baseScale, factor), animated, anchor);
    },
    [readCurrentScale, zoomToImpl]
  );

  const panByImpl = useCallback(
    (dxScreen: number, dyScreen: number) => {
      const g = graphRef.current;
      if (!g) return;
      if (!Number.isFinite(dxScreen) || !Number.isFinite(dyScreen)) return;
      activeLocateRef.current = null;

      const curScale = readCurrentScale();
      const curCenter = readCurrentWorldCenter();
      const nextCenter = computePannedCenter(curCenter, curScale, dxScreen, dyScreen);

      const gen = schedulerRef.current.generation;
      void schedulerRef.current.enqueue(async () => {
        if (!schedulerRef.current.isCurrent(gen)) return;
        await moveCameraTo(
          { scale: curScale, centerX: nextCenter.x, centerY: nextCenter.y },
          false
        );
        if (!schedulerRef.current.isCurrent(gen)) return;
        saveViewportForSource();
        syncUiAndReportViewport(false);
      });
    },
    [moveCameraTo, readCurrentScale, readCurrentWorldCenter, saveViewportForSource, syncUiAndReportViewport]
  );

  const handleMinimapJump = useCallback(
    (world: Point2D) => {
      const scale = readCurrentScale();
      activeLocateRef.current = null;
      const gen = schedulerRef.current.generation;
      void schedulerRef.current.enqueue(async () => {
        if (!schedulerRef.current.isCurrent(gen)) return;
        await moveCameraTo({ scale, centerX: world.x, centerY: world.y }, false);
        if (!schedulerRef.current.isCurrent(gen)) return;
        saveViewportForSource();
        syncUiAndReportViewport(false);
      });
    },
    [moveCameraTo, readCurrentScale, saveViewportForSource, syncUiAndReportViewport]
  );

  const setAnimatingImpl = useCallback(
    (animating: boolean) => {
      const store = storeRef.current;
      if (store.hostAnimating === animating) return;
      store.hostAnimating = animating;
      scheduleVisualRefresh();
    },
    [scheduleVisualRefresh]
  );

  const setSelectionImpl = useCallback(
    (selectedNode: string, selectedEdge: string) => {
      const store = storeRef.current;
      if (store.selectedNode === selectedNode && store.selectedEdge === selectedEdge) return;
      store.selectedNode = selectedNode;
      store.selectedEdge = selectedEdge;
      scheduleVisualRefresh();
    },
    [scheduleVisualRefresh]
  );

  const hitTestWorldImpl = useCallback((worldX: number, worldY: number): GraphHitResult => {
    const store = storeRef.current;
    const node = hitTestNode(store.nodeList, worldX, worldY);
    if (node) {
      return { node, edge: '' };
    }
    const scale = readCurrentScale();
    const tol = Math.max(8, Math.min(18, 10 / Math.max(scale, 0.35)));
    const focus = store.getFocusState();
    const edge = hitTestEdge(store.routing.routes, worldX, worldY, tol, focus.primaryEdges);
    return { node: '', edge };
  }, [readCurrentScale]);

  const getViewportImpl = useCallback((): GraphViewportEvent => {
    const scale = readCurrentScale();
    return {
      sourceId: storeRef.current.sourceId,
      scale,
      zoomPercent: Math.round(scale * 100),
      center: readCurrentWorldCenter(),
    };
  }, [readCurrentScale, readCurrentWorldCenter]);

  const getDiagnosticsImpl = useCallback((): GraphDiagnostics => {
    const store = storeRef.current;
    const scale = readCurrentScale();
    const center = readCurrentWorldCenter();
    const { width, height, dpr } = canvasSizeRef.current;
    return {
      engine: 'antv-g6',
      ready: readyRef.current,
      sourceId: store.sourceId,
      generation: store.generation,
      nodeCount: store.nodeList.length,
      edgeCount: store.edgeList.length,
      hasActiveNodes: store.hasActiveNodes,
      animating: store.effectiveAnimating,
      hostAnimating: store.hostAnimating,
      reducedMotion: store.reducedMotion,
      pageHidden: store.pageHidden,
      replay: store.replay,
      scale,
      zoomPercent: Math.round(scale * 100),
      minimapZoom: formatZoomPercent(scale),
      minimapVisible: shouldShowMinimap(width, height, store.hasScene),
      viewX: center.x,
      viewY: center.y,
      canvasWidth: width,
      canvasHeight: height,
      dpr,
      selectedNode: store.selectedNode,
      selectedEdge: store.selectedEdge,
      hoveredNode: store.hoveredNode,
      hoveredEdge: store.hoveredEdge,
      columnCount: store.columnStats.length,
      routing: store.routing.stats,
    };
  }, [readCurrentScale, readCurrentWorldCenter]);

  const getRoutingDiagnosticsImpl = useCallback((): RoutingDiagnostics => {
    return buildRoutingDiagnostics(storeRef.current.routing);
  }, []);

  const readEffectiveScale = useCallback((): number => {
    if (
      activeTransitionScaleRef.current !== null &&
      Number.isFinite(activeTransitionScaleRef.current) &&
      activeTransitionScaleRef.current > 0
    ) {
      return activeTransitionScaleRef.current;
    }
    return readCurrentScale();
  }, [readCurrentScale]);

  const handleObject = useMemo<GraphBoardHandle>(
    () => ({
      applyPatch: applyPatchImpl,
      fit: fitImpl,
      zoom: (factor, anchor) => zoomByImpl(factor, true, anchor),
      zoomBy: zoomByImpl,
      zoomTo: zoomToImpl,
      locate: locateTargetImpl,
      pan: panByImpl,
      panBy: panByImpl,
      scale: readEffectiveScale,
      setAnimating: setAnimatingImpl,
      setSelection: setSelectionImpl,
      getViewport: getViewportImpl,
      getDiagnostics: getDiagnosticsImpl,
      getRoutingDiagnostics: getRoutingDiagnosticsImpl,
      hitTestWorld: hitTestWorldImpl,
    }),
    [
      applyPatchImpl,
      fitImpl,
      getDiagnosticsImpl,
      getRoutingDiagnosticsImpl,
      getViewportImpl,
      hitTestWorldImpl,
      locateTargetImpl,
      panByImpl,
      readEffectiveScale,
      setAnimatingImpl,
      setSelectionImpl,
      zoomByImpl,
      zoomToImpl,
    ]
  );

  useImperativeHandle(ref, () => handleObject, [handleObject]);

  // Preserve viewport across container resizes (detail drawer open/close, window resize, DPI change).
  const handleContainerResize = useCallback(() => {
    const g = graphRef.current;
    if (!g || !readyRef.current) return;
    const sz = measureContainer();
    if (sz.width <= 0 || sz.height <= 0) return;

    const prevSz = canvasSizeRef.current;
    const sizeChanged = prevSz.width !== sz.width || prevSz.height !== sz.height;
    const dprChanged = Math.abs(prevSz.dpr - sz.dpr) > 0.01;

    if (pendingOpenSceneRef.current && storeRef.current.hasScene) {
      canvasSizeRef.current = sz;
      if (sizeChanged) {
        try {
          g.resize(sz.width, sz.height);
        } catch {
          g.setSize(sz.width, sz.height);
        }
      }
      const gen = schedulerRef.current.generation;
      void schedulerRef.current.enqueue(async () => {
        if (!schedulerRef.current.isCurrent(gen)) return;
        await openSceneViewport(gen);
      });
      return;
    }

    if (!sizeChanged && !dprChanged) {
      syncUiAndReportViewport(false);
      return;
    }

    const prevScale =
      activeTransitionScaleRef.current && activeTransitionScaleRef.current > 0
        ? activeTransitionScaleRef.current
        : readCurrentScale();
    const prevTopLeftWorld = readCurrentTopLeftWorld();
    const now = performance.now();
    const activeLoc =
      activeLocateRef.current && now <= activeLocateRef.current.expiresAt
        ? activeLocateRef.current
        : null;

    let locateTarget: Point2D | null = null;
    if (activeLoc) {
      const node = storeRef.current.nodeMap.get(activeLoc.id);
      if (node) {
        locateTarget = { x: node.x, y: node.y };
      }
    }

    canvasSizeRef.current = sz;

    try {
      g.resize(sz.width, sz.height);
    } catch {
      try {
        g.setSize(sz.width, sz.height);
      } catch {
        // Ignore if graph is mid-teardown.
      }
    }

    if (storeRef.current.hasScene && viewportReadyRef.current) {
      const preserved = computeResizePreservedViewport({
        prevScale,
        prevTopLeftWorld,
        nextWidth: sz.width,
        nextHeight: sz.height,
        activeLocateTarget: locateTarget,
      });

      const gen = schedulerRef.current.generation;
      void schedulerRef.current.enqueue(async () => {
        if (!schedulerRef.current.isCurrent(gen)) return;
        await moveCameraTo(preserved, false);
        if (!schedulerRef.current.isCurrent(gen)) return;
        saveViewportForSource();
        syncUiAndReportViewport(false);
      });
    } else {
      syncUiAndReportViewport(false);
    }
  }, [
    measureContainer,
    moveCameraTo,
    openSceneViewport,
    readCurrentScale,
    readCurrentTopLeftWorld,
    saveViewportForSource,
    syncUiAndReportViewport,
  ]);

  // Mount single G6 5.x Graph instance, event bindings, ResizeObserver, and DPI watcher.
  useEffect(() => {
    mountedRef.current = true;
    ensureManyAgentNodeRegistered();
    ensureManyAgentEdgeRegistered();

    const hostEl = hostRef.current;
    const rootEl = rootRef.current;
    if (!hostEl || !rootEl) return;

    const initSz = measureContainer();
    const initialW = initSz.width > 0 ? initSz.width : 800;
    const initialH = initSz.height > 0 ? initSz.height : 600;
    canvasSizeRef.current = { width: initSz.width, height: initSz.height, dpr: initSz.dpr };

    storeRef.current.reducedMotion = Boolean(
      reducedMotionPropRef.current || osReducedMotionRef.current
    );
    storeRef.current.pageHidden = readPageHidden();

    const options: GraphOptions = {
      container: hostEl,
      width: initialW,
      height: initialH,
      autoResize: false,
      animation: false,
      zoomRange: [MIN_SCALE, MAX_SCALE],
      devicePixelRatio: initSz.dpr,
      // Keep only drag-canvas in G6 behaviors. Wheel panning and Ctrl+wheel anchored zooming
      // are handled by a single native wheel listener on rootEl so G6's built-in zoom-canvas /
      // scroll-canvas never double-process ticks or get stuck on cached Shortcut.recordKey state.
      behaviors: [
        {
          type: 'drag-canvas',
          enable: true,
        },
      ],
      node: {
        type: MANYAGENT_NODE_TYPE,
        style: (datum: any) => ({
          x: datum?.style?.x ?? 0,
          y: datum?.style?.y ?? 0,
          size: [CARD_W, CARD_H] as [number, number],
          zIndex: datum?.style?.zIndex ?? 12,
          maData: datum?.data,
        }),
      },
      edge: {
        type: MANYAGENT_EDGE_TYPE,
        style: (datum: any) => ({
          zIndex: datum?.style?.zIndex ?? 2,
          maData: datum?.data,
        }),
      },
      data: { nodes: [], edges: [] },
    };

    let graph: Graph;
    try {
      graph = new Graph(options);
    } catch (err) {
      onErrorRef.current?.(err instanceof Error ? err.message : String(err));
      return;
    }
    graphRef.current = graph;

    const emitSelection = (kind: 'node' | 'edge', id: string) => {
      const store = storeRef.current;
      if (!id) return;
      if (kind === 'node') {
        store.selectedNode = id;
        store.selectedEdge = '';
      } else {
        store.selectedNode = '';
        store.selectedEdge = id;
      }
      scheduleVisualRefresh();
      const selection: GraphSelection = {
        kind,
        id,
        sourceId: store.sourceId || sourceIdPropRef.current,
      };
      onSelectRef.current?.(selection);
    };

    const scheduleHoverUpdate = (nextNode: string, nextEdge: string) => {
      const store = storeRef.current;
      if (store.hoveredNode === nextNode && store.hoveredEdge === nextEdge) return;
      store.hoveredNode = nextNode;
      store.hoveredEdge = nextEdge;
      hostEl.style.cursor = nextNode || nextEdge ? 'pointer' : 'default';
      if (hoverRafRef.current) return;
      hoverRafRef.current = requestAnimationFrame(() => {
        hoverRafRef.current = 0;
        scheduleVisualRefresh();
      });
    };

    const onNodeClick = (evt: unknown) => {
      const id = extractEventElementId(evt);
      if (id && storeRef.current.nodeMap.has(id)) {
        emitSelection('node', id);
      }
    };

    const onEdgeClick = (evt: unknown) => {
      const store = storeRef.current;
      const canvasPt = extractEventCanvasPoint(evt);
      let id = extractEventElementId(evt);
      // Disambiguate dense parallel handoffs using exact geometric distance to routed wire.
      if (canvasPt) {
        const scale = readCurrentScale();
        const tol = Math.max(8, Math.min(18, 10 / Math.max(scale, 0.35)));
        const focus = store.getFocusState();
        const nearest = hitTestEdge(
          store.routing.routes,
          canvasPt.x,
          canvasPt.y,
          tol,
          focus.primaryEdges
        );
        if (nearest) {
          id = nearest;
        }
      }
      if (id && store.edgeMap.has(id)) {
        emitSelection('edge', id);
      }
    };

    const onCanvasClick = (evt: unknown) => {
      const canvasPt = extractEventCanvasPoint(evt);
      if (!canvasPt) return;
      const hit = hitTestWorldImpl(canvasPt.x, canvasPt.y);
      if (hit.node) {
        emitSelection('node', hit.node);
      } else if (hit.edge) {
        emitSelection('edge', hit.edge);
      }
    };

    const onNodeEnter = (evt: unknown) => {
      const id = extractEventElementId(evt);
      if (id && storeRef.current.nodeMap.has(id)) {
        scheduleHoverUpdate(id, '');
      }
    };

    const onNodeLeave = (evt: unknown) => {
      const id = extractEventElementId(evt);
      if (!id || storeRef.current.hoveredNode === id) {
        scheduleHoverUpdate('', storeRef.current.hoveredEdge);
      }
    };

    const onEdgeEnter = (evt: unknown) => {
      const id = extractEventElementId(evt);
      if (id && storeRef.current.edgeMap.has(id)) {
        scheduleHoverUpdate('', id);
      }
    };

    const onEdgeLeave = (evt: unknown) => {
      const id = extractEventElementId(evt);
      if (!id || storeRef.current.hoveredEdge === id) {
        scheduleHoverUpdate(storeRef.current.hoveredNode, '');
      }
    };

    const onAfterTransform = () => {
      if (inProgrammaticCameraRef.current) {
        syncUiAndReportViewport(false);
        return;
      }
      activeLocateRef.current = null;
      const scale = readCurrentScale();
      saveViewportForSource();
      const bucket = scaleBucketFor(scale);
      if (lastScaleBucketRef.current !== bucket) {
        lastScaleBucketRef.current = bucket;
        scheduleVisualRefresh();
      } else {
        syncUiAndReportViewport(false);
      }
    };

    graph.on(NodeEvent.CLICK, onNodeClick);
    graph.on(EdgeEvent.CLICK, onEdgeClick);
    graph.on(CanvasEvent.CLICK, onCanvasClick);
    graph.on(NodeEvent.POINTER_ENTER, onNodeEnter);
    graph.on(NodeEvent.POINTER_LEAVE, onNodeLeave);
    graph.on(EdgeEvent.POINTER_ENTER, onEdgeEnter);
    graph.on(EdgeEvent.POINTER_LEAVE, onEdgeLeave);
    graph.on(GraphEvent.AFTER_TRANSFORM, onAfterTransform);

    const onMouseLeave = () => {
      if (storeRef.current.hoveredNode || storeRef.current.hoveredEdge) {
        scheduleHoverUpdate('', '');
      }
    };
    hostEl.addEventListener('mouseleave', onMouseLeave);

    const onWheel = (ev: WheelEvent) => {
      if (ev.defaultPrevented) return;
      const targetEl = ev.target instanceof Element ? ev.target : null;
      if (targetEl?.closest('.ma-graph-minimap')) {
        if (ev.ctrlKey) {
          ev.preventDefault();
        }
        return;
      }
      if (isEditableEventTarget(ev.target)) return;

      // Consume canvas wheel events so the page does not scroll or browser-zoom on Ctrl+wheel.
      ev.preventDefault();

      const g = graphRef.current;
      if (!g || !readyRef.current) return;

      const { width, height } = canvasSizeRef.current;
      const curScale = readCurrentScale();
      const action = resolveWheelGesture(
        {
          deltaX: ev.deltaX,
          deltaY: ev.deltaY,
          deltaMode: ev.deltaMode,
          ctrlKey: ev.ctrlKey,
          shiftKey: ev.shiftKey,
        },
        curScale,
        width > 0 ? width : hostEl.clientWidth,
        height > 0 ? height : hostEl.clientHeight
      );
      if (action.kind === 'none') return;

      inProgrammaticCameraRef.current = false;
      activeTransitionScaleRef.current = null;
      activeLocateRef.current = null;

      if (action.kind === 'zoom') {
        if (Math.abs(action.nextScale - curScale) < 1e-6) return;
        const rect = hostEl.getBoundingClientRect();
        const anchorX = ev.clientX - rect.left;
        const anchorY = ev.clientY - rect.top;
        const origin: [number, number] | undefined =
          Number.isFinite(anchorX) && Number.isFinite(anchorY)
            ? [anchorX, anchorY]
            : undefined;
        // Pass animation=false so G6 5.0.x calls camera.setZoomByViewportPoint with exact origin.
        void g.zoomTo(action.nextScale, false, origin).catch((err: unknown) => {
          onErrorRef.current?.(err instanceof Error ? err.message : String(err));
        });
        return;
      }

      void g.translateBy([action.dxScreen, action.dyScreen], false).catch((err: unknown) => {
        onErrorRef.current?.(err instanceof Error ? err.message : String(err));
      });
    };
    rootEl.addEventListener('wheel', onWheel, { passive: false });

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver === 'function') {
      resizeObserver = new ResizeObserver(() => {
        handleContainerResize();
      });
      resizeObserver.observe(rootEl);
    }

    const onWinResize = () => handleContainerResize();
    window.addEventListener('resize', onWinResize);

    // Watch prefers-reduced-motion dynamically.
    const motionQuery =
      typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)')
        : null;
    const onMotionChange = (ev: MediaQueryListEvent) => {
      osReducedMotionRef.current = Boolean(ev.matches);
      const nextReduced = Boolean(reducedMotionPropRef.current || osReducedMotionRef.current);
      if (storeRef.current.reducedMotion !== nextReduced) {
        storeRef.current.reducedMotion = nextReduced;
        if (nextReduced) {
          storeRef.current.clearFeedbacks();
        }
        scheduleVisualRefresh();
      }
    };
    if (motionQuery) {
      if (typeof motionQuery.addEventListener === 'function') {
        motionQuery.addEventListener('change', onMotionChange);
      } else if (typeof motionQuery.addListener === 'function') {
        motionQuery.addListener(onMotionChange);
      }
    }

    // 页面隐藏时立即停止所有活跃动效循环，恢复可见后按当前状态重绘。
    const onVisibilityChange = () => {
      const hidden = readPageHidden();
      if (storeRef.current.pageHidden !== hidden) {
        storeRef.current.pageHidden = hidden;
        if (hidden) {
          storeRef.current.clearFeedbacks();
        }
        scheduleVisualRefresh();
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }

    // Watch display DPI changes when dragging window across Windows monitors (e.g. 100% <-> 150%).
    let dprQuery: MediaQueryList | null = null;
    let dprCleanup: (() => void) | null = null;
    const watchDpr = () => {
      if (dprCleanup) {
        dprCleanup();
        dprCleanup = null;
      }
      if (typeof window.matchMedia !== 'function' || !mountedRef.current) return;
      try {
        dprQuery = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
        const onDprChange = () => {
          handleContainerResize();
          watchDpr();
        };
        if (typeof dprQuery.addEventListener === 'function') {
          dprQuery.addEventListener('change', onDprChange, { once: true });
          const boundQuery = dprQuery;
          dprCleanup = () => boundQuery.removeEventListener('change', onDprChange);
        }
      } catch {
        // Ignore unsupported media queries in headless DOM.
      }
    };
    watchDpr();

    // Initial render & readiness handshake.
    void graph
      .render()
      .then(() => {
        if (!mountedRef.current) return;
        readyRef.current = true;
        if (pendingPatchesRef.current.length > 0) {
          const queued = pendingPatchesRef.current.slice();
          pendingPatchesRef.current = [];
          for (let i = 0; i < queued.length; i++) {
            applyPatchImpl(queued[i]);
          }
        }
        syncUiAndReportViewport(true);
        onReadyRef.current?.();
      })
      .catch((err: unknown) => {
        onErrorRef.current?.(err instanceof Error ? err.message : String(err));
      });

    return () => {
      mountedRef.current = false;
      readyRef.current = false;
      schedulerRef.current.dispose();
      if (hoverRafRef.current) {
        cancelAnimationFrame(hoverRafRef.current);
        hoverRafRef.current = 0;
      }
      hostEl.removeEventListener('mouseleave', onMouseLeave);
      rootEl.removeEventListener('wheel', onWheel);
      window.removeEventListener('resize', onWinResize);
      if (resizeObserver) resizeObserver.disconnect();
      if (dprCleanup) {
        dprCleanup();
        dprCleanup = null;
      }
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
      if (motionQuery) {
        if (typeof motionQuery.removeEventListener === 'function') {
          motionQuery.removeEventListener('change', onMotionChange);
        } else if (typeof motionQuery.removeListener === 'function') {
          motionQuery.removeListener(onMotionChange);
        }
      }
      try {
        graph.destroy();
      } catch {
        // Ignore teardown errors if container already unmounted.
      }
      graphRef.current = null;
      storeRef.current.resetMaterializedTracking();
    };
  }, [
    applyPatchImpl,
    handleContainerResize,
    hitTestWorldImpl,
    measureContainer,
    readCurrentScale,
    saveViewportForSource,
    scheduleVisualRefresh,
    syncUiAndReportViewport,
  ]);

  // Expose debug hook cleanly when enabled (for WebView2 / Playwright assertions).
  useEffect(() => {
    if (!enableDebugHook || typeof window === 'undefined') return;
    const bridge: DebugBridge = {
      getDiagnostics: getDiagnosticsImpl,
      getRoutingDiagnostics: getRoutingDiagnosticsImpl,
      hitTestWorld: hitTestWorldImpl,
      handle: handleObject,
    };
    window.__manyagentGraphDebug = bridge;
    return () => {
      if (window.__manyagentGraphDebug === bridge) {
        delete window.__manyagentGraphDebug;
      }
    };
  }, [enableDebugHook, getDiagnosticsImpl, getRoutingDiagnosticsImpl, handleObject, hitTestWorldImpl]);

  // Sync reducedMotion prop with store & animations.
  useEffect(() => {
    const nextReduced = Boolean(reducedMotionProp || osReducedMotionRef.current);
    if (storeRef.current.reducedMotion !== nextReduced) {
      storeRef.current.reducedMotion = nextReduced;
      if (nextReduced) {
        storeRef.current.clearFeedbacks();
      }
      scheduleVisualRefresh();
    }
  }, [reducedMotionProp, scheduleVisualRefresh]);

  // Sync sourceId prop if shell updates it before a patch arrives.
  useEffect(() => {
    if (typeof sourceIdProp === 'string' && sourceIdProp && !storeRef.current.sourceId) {
      storeRef.current.sourceId = sourceIdProp;
    }
  }, [sourceIdProp]);

  // Sync optional declarative patch / patches props.
  useEffect(() => {
    if (patchProp && patchProp !== lastPatchObjRef.current) {
      lastPatchObjRef.current = patchProp;
      applyPatchImpl(patchProp);
    }
  }, [patchProp, applyPatchImpl]);

  useEffect(() => {
    if (patchesProp && patchesProp !== lastPatchesRef.current) {
      lastPatchesRef.current = patchesProp;
      for (let i = 0; i < patchesProp.length; i++) {
        applyPatchImpl(patchesProp[i]);
      }
    }
  }, [patchesProp, applyPatchImpl]);

  // Sync optional declarative animating / selection / command props.
  useEffect(() => {
    if (typeof animatingProp === 'boolean') {
      setAnimatingImpl(animatingProp);
    }
  }, [animatingProp, setAnimatingImpl]);

  useEffect(() => {
    if (typeof selectedNodeProp === 'string' || typeof selectedEdgeProp === 'string') {
      setSelectionImpl(selectedNodeProp ?? '', selectedEdgeProp ?? '');
    }
  }, [selectedNodeProp, selectedEdgeProp, setSelectionImpl]);

  useEffect(() => {
    if (!commandProp || commandProp.seq === lastCommandSeqRef.current) return;
    lastCommandSeqRef.current = commandProp.seq;
    switch (commandProp.type) {
      case 'fit':
        fitImpl(commandProp.animated ?? true);
        break;
      case 'zoomBy':
        zoomByImpl(commandProp.factor, commandProp.animated ?? true, commandProp.anchor);
        break;
      case 'zoomTo':
        zoomToImpl(commandProp.scale, commandProp.animated ?? true);
        break;
      case 'locate':
        locateTargetImpl(commandProp.id, commandProp.animated ?? true);
        break;
      case 'panBy':
        panByImpl(commandProp.dx, commandProp.dy);
        break;
      case 'motion':
        setAnimatingImpl(commandProp.animating);
        break;
    }
  }, [commandProp, fitImpl, locateTargetImpl, panByImpl, setAnimatingImpl, zoomByImpl, zoomToImpl]);

  // Re-style graph when theme tokens change.
  useEffect(() => {
    if (readyRef.current && storeRef.current.hasScene) {
      scheduleVisualRefresh();
    }
  }, [resolvedTheme, scheduleVisualRefresh]);

  const handleKeyDown = useCallback(
    (ev: React.KeyboardEvent<HTMLDivElement>) => {
      if (isEditableEventTarget(ev.target)) return;
      switch (ev.key) {
        case 'Home':
          ev.preventDefault();
          ev.stopPropagation();
          fitImpl(true);
          break;
        case 'ArrowLeft':
          ev.preventDefault();
          ev.stopPropagation();
          panByImpl(72, 0);
          break;
        case 'ArrowRight':
          ev.preventDefault();
          ev.stopPropagation();
          panByImpl(-72, 0);
          break;
        case 'ArrowUp':
          ev.preventDefault();
          ev.stopPropagation();
          panByImpl(0, 72);
          break;
        case 'ArrowDown':
          ev.preventDefault();
          ev.stopPropagation();
          panByImpl(0, -72);
          break;
        case 'Escape':
          ev.preventDefault();
          onKeyCommandRef.current?.('Escape');
          break;
      }
    },
    [fitImpl, panByImpl]
  );

  // World-synced subtle dot grid rendered via CSS background (zero per-frame canvas overhead).
  const gridStyle = useMemo<React.CSSProperties>(() => {
    const scale = uiSnapshot.scale;
    let stepWorld = 36;
    while (stepWorld * scale < 22) stepWorld *= 2;
    const stepPx = Math.max(16, stepWorld * scale);
    const dotR = scale >= 0.78 ? 1.15 : 0.85;
    const offsetX = ((uiSnapshot.originViewport.x % stepPx) + stepPx) % stepPx;
    const offsetY = ((uiSnapshot.originViewport.y % stepPx) + stepPx) % stepPx;
    return {
      backgroundColor: resolvedTheme.canvasBg,
      backgroundImage: `radial-gradient(${resolvedTheme.dotColor} ${dotR}px, transparent ${dotR}px)`,
      backgroundSize: `${stepPx.toFixed(2)}px ${stepPx.toFixed(2)}px`,
      backgroundPosition: `${offsetX.toFixed(2)}px ${offsetY.toFixed(2)}px`,
      fontFamily: resolvedTheme.fontFamily,
    };
  }, [resolvedTheme.canvasBg, resolvedTheme.dotColor, resolvedTheme.fontFamily, uiSnapshot.originViewport.x, uiSnapshot.originViewport.y, uiSnapshot.scale]);

  const visibleColumns = useMemo(() => {
    if (!uiSnapshot.hasScene || uiSnapshot.scale < COLUMN_PILL_MIN_SCALE) return [];
    const { scale, dpr, originViewport, canvasWidth, canvasHeight, columns } = uiSnapshot;
    const fontCss = snapFontSizeForDpr(11, scale, dpr);
    const ph = Math.max(14, Math.round(22 * scale));
    const dotD = Math.max(4, Math.round(6 * scale));

    return columns
      .map((col) => {
        const layout = computeColumnPillLayout(col, resolvedTheme.fontFamily);
        const pw = Math.round(layout.width * scale);
        const left = Math.round(col.col * COLUMN_GAP * scale + originViewport.x);
        const top = Math.round(COLUMN_PILL_Y * scale + originViewport.y);
        if (
          canvasWidth > 0 &&
          canvasHeight > 0 &&
          (left > canvasWidth + 40 || left + pw < -40 || top > canvasHeight + 40 || top + ph < -40)
        ) {
          return null;
        }
        return {
          col: col.col,
          text: layout.text,
          left,
          top,
          width: pw,
          height: ph,
          fontCss,
          dotD,
          dotCol: col.dotCol,
          pillBg: col.pillBg,
          pillBorder: col.pillBorder,
          pillText: col.pillText,
        };
      })
      .filter((item): item is NonNullable<typeof item> => item !== null);
  }, [resolvedTheme.fontFamily, uiSnapshot]);

  const minimapVisible = shouldShowMinimap(
    uiSnapshot.canvasWidth,
    uiSnapshot.canvasHeight,
    uiSnapshot.hasScene
  );

  return (
    <div
      ref={rootRef}
      className={className ? `ma-graph-board ${className}` : 'ma-graph-board'}
      style={gridStyle}
      tabIndex={0}
      role="application"
      aria-label="ManyAgent 任务拓扑画布"
      data-testid="graph-board"
      onKeyDown={handleKeyDown}
    >
      <div ref={hostRef} className="ma-graph-canvas-host" data-testid="graph-canvas-host" />

      {visibleColumns.length > 0 && (
        <div className="ma-graph-columns-layer" aria-hidden="true">
          {visibleColumns.map((c) => (
            <div
              key={c.col}
              className="ma-graph-col-pill"
              style={{
                transform: `translate(${c.left}px, ${c.top}px)`,
                width: `${c.width}px`,
                height: `${c.height}px`,
                fontSize: `${Number(c.fontCss.toFixed(3))}px`,
                background: c.pillBg,
                border: `1px solid ${c.pillBorder}`,
                color: c.pillText,
              }}
            >
              <span
                className="ma-graph-col-dot"
                style={{ width: `${c.dotD}px`, height: `${c.dotD}px`, background: c.dotCol }}
              />
              <span className="ma-graph-col-label">{c.text}</span>
            </div>
          ))}
        </div>
      )}

      {showEmptyState && !uiSnapshot.hasScene && (
        <div className="ma-graph-empty" data-testid="graph-empty-state">
          <div className="ma-graph-empty-card">
            <div className="ma-graph-empty-title">{uiSnapshot.emptyTitle}</div>
            <div className="ma-graph-empty-hint">{uiSnapshot.emptyHint}</div>
          </div>
        </div>
      )}

      <Minimap
        visible={minimapVisible}
        nodes={storeRef.current.nodeList}
        edges={storeRef.current.edgeList}
        nodeMap={storeRef.current.nodeMap}
        routes={storeRef.current.routing.routes}
        bounds={storeRef.current.sceneBounds}
        selectedNode={uiSnapshot.selectedNode}
        selectedEdge={uiSnapshot.selectedEdge}
        dataVersion={uiSnapshot.dataVersion}
        scale={uiSnapshot.scale}
        topLeftWorld={uiSnapshot.topLeftWorld}
        bottomRightWorld={uiSnapshot.bottomRightWorld}
        onJumpToWorld={handleMinimapJump}
      />
    </div>
  );
});
