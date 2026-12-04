import React from 'react';
import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Listener = (evt?: any) => void;

interface MockGraphInstance {
  options: any;
  zoom: number;
  originX: number;
  originY: number;
  width: number;
  height: number;
  nodes: Map<string, any>;
  edges: Map<string, any>;
  ops: string[];
  drawCount: number;
  destroyed: boolean;
  listeners: Map<string, Set<Listener>>;
  emit: (event: string, payload?: any) => void;
}

const instances: MockGraphInstance[] = [];

vi.mock('@antv/g6', () => {
  class MockRect {
    parsedAttributes: any = {};
    getKeyStyle(attrs: any) {
      return attrs ?? {};
    }
    upsert() {
      return undefined;
    }
    render() {}
    destroy() {}
  }

  class MockBaseEdge {
    parsedAttributes: any = {};
    getEndpoints() {
      return [
        [0, 0],
        [100, 0],
      ];
    }
    getKeyStyle(attrs: any) {
      return attrs ?? {};
    }
    upsert() {
      return undefined;
    }
    render() {}
    destroy() {}
  }

  class MockGraph {
    private state: MockGraphInstance;

    constructor(options: any) {
      this.state = {
        options,
        zoom: 1,
        originX: 0,
        originY: 0,
        width: options.width ?? 1000,
        height: options.height ?? 640,
        nodes: new Map(),
        edges: new Map(),
        ops: [],
        drawCount: 0,
        destroyed: false,
        listeners: new Map(),
        emit: (event: string, payload?: any) => {
          const set = this.state.listeners.get(event);
          if (!set) return;
          for (const fn of set) fn(payload);
        },
      };
      instances.push(this.state);
    }

    on(event: string, fn: Listener) {
      let set = this.state.listeners.get(event);
      if (!set) {
        set = new Set();
        this.state.listeners.set(event, set);
      }
      set.add(fn);
    }

    async render() {
      this.state.ops.push('render');
    }

    async draw() {
      this.state.drawCount++;
      this.state.ops.push('draw');
    }

    setData(data: { nodes?: any[]; edges?: any[] }) {
      this.state.ops.push('setData');
      this.state.nodes.clear();
      this.state.edges.clear();
      for (const n of data.nodes ?? []) this.state.nodes.set(n.id, n);
      for (const e of data.edges ?? []) this.state.edges.set(e.id, e);
    }

    removeEdgeData(ids: string[]) {
      this.state.ops.push(`removeEdgeData:${ids.join(',')}`);
      for (const id of ids) this.state.edges.delete(id);
    }

    removeNodeData(ids: string[]) {
      this.state.ops.push(`removeNodeData:${ids.join(',')}`);
      for (const id of ids) this.state.nodes.delete(id);
    }

    addNodeData(nodes: any[]) {
      this.state.ops.push(`addNodeData:${nodes.map((n) => n.id).join(',')}`);
      for (const n of nodes) this.state.nodes.set(n.id, n);
    }

    updateNodeData(nodes: any[]) {
      this.state.ops.push(`updateNodeData:${nodes.length}`);
      for (const n of nodes) this.state.nodes.set(n.id, n);
    }

    addEdgeData(edges: any[]) {
      this.state.ops.push(`addEdgeData:${edges.map((e) => e.id).join(',')}`);
      for (const e of edges) this.state.edges.set(e.id, e);
    }

    updateEdgeData(edges: any[]) {
      this.state.ops.push(`updateEdgeData:${edges.length}`);
      for (const e of edges) this.state.edges.set(e.id, e);
    }

    getZoom() {
      return this.state.zoom;
    }

    async zoomTo(nextZoom: number, animation?: any, origin?: [number, number]) {
      // Mirrors @antv/g6 5.0.45 ViewportController.transform: origin is only honored
      // via setZoomByViewportPoint when animation is falsy.
      const useOrigin = !animation && Array.isArray(origin) && origin.length >= 2;
      const anchorX = useOrigin ? origin[0] : this.state.width * 0.5;
      const anchorY = useOrigin ? origin[1] : this.state.height * 0.5;
      const worldX = (anchorX - this.state.originX) / this.state.zoom;
      const worldY = (anchorY - this.state.originY) / this.state.zoom;
      this.state.zoom = nextZoom;
      this.state.originX = anchorX - worldX * nextZoom;
      this.state.originY = anchorY - worldY * nextZoom;
      this.state.ops.push(
        `zoomTo:${nextZoom.toFixed(4)}:${useOrigin ? `${anchorX},${anchorY}` : 'center'}`
      );
      this.state.emit('aftertransform');
    }

    async translateBy([dx, dy]: [number, number]) {
      this.state.originX += dx;
      this.state.originY += dy;
      this.state.ops.push(`translateBy:${dx},${dy}`);
      this.state.emit('aftertransform');
    }

    getViewportByCanvas([x, y]: [number, number]): [number, number] {
      return [x * this.state.zoom + this.state.originX, y * this.state.zoom + this.state.originY];
    }

    getCanvasByViewport([vx, vy]: [number, number]): [number, number] {
      return [(vx - this.state.originX) / this.state.zoom, (vy - this.state.originY) / this.state.zoom];
    }

    resize(w: number, h: number) {
      this.state.width = w;
      this.state.height = h;
      this.state.ops.push(`resize:${w}x${h}`);
    }

    setSize(w: number, h: number) {
      this.resize(w, h);
    }

    destroy() {
      this.state.destroyed = true;
      this.state.ops.push('destroy');
    }
  }

  return {
    Graph: MockGraph,
    Rect: MockRect,
    BaseEdge: MockBaseEdge,
    register: vi.fn(),
    ExtensionCategory: { NODE: 'node', EDGE: 'edge' },
    NodeEvent: { CLICK: 'node:click', POINTER_ENTER: 'node:pointerenter', POINTER_LEAVE: 'node:pointerleave' },
    EdgeEvent: { CLICK: 'edge:click', POINTER_ENTER: 'edge:pointerenter', POINTER_LEAVE: 'edge:pointerleave' },
    CanvasEvent: { CLICK: 'canvas:click' },
    GraphEvent: { AFTER_TRANSFORM: 'aftertransform' },
  };
});

import { GraphBoard } from '../GraphBoard';
import {
  buildParallelCrossColumnScenario,
  buildSingleTaskScenario,
  buildSourceBScenario,
} from '../fixtures';
import type { GraphBoardHandle, GraphSelection } from '../types';

async function flushMicrotasks(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe('GraphBoard component end-to-end lifecycle & interactions', () => {
  let boxW = 1120;
  let boxH = 720;
  let resizeCallbacks: Array<() => void> = [];

  beforeEach(() => {
    instances.length = 0;
    boxW = 1120;
    boxH = 720;
    resizeCallbacks = [];

    Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
      configurable: true,
      get() {
        return boxW;
      },
    });
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
      configurable: true,
      get() {
        return boxH;
      },
    });

    (globalThis as any).ResizeObserver = class {
      constructor(cb: () => void) {
        resizeCallbacks.push(cb);
      }
      observe() {}
      disconnect() {}
    };
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('executes full acceptance flow: zoom -> detail resize -> receipt increment -> A/B/A switch -> dual edge click -> replay & motion pause -> unmount', async () => {
    const ref = React.createRef<GraphBoardHandle>();
    const selections: GraphSelection[] = [];
    const viewportScales: number[] = [];
    const onReady = vi.fn();

    const { unmount } = render(
      <GraphBoard
        ref={ref}
        sourceId="src-a"
        reducedMotion={false}
        onReady={onReady}
        onSelect={(sel) => selections.push(sel)}
        onViewport={(scale) => viewportScales.push(scale)}
      />
    );

    await flushMicrotasks();
    expect(onReady).toHaveBeenCalledTimes(1);
    expect(instances).toHaveLength(1);
    const g = instances[0];

    // 1. Load parallel + cross-column workflow A.
    const scenarioA = buildParallelCrossColumnScenario('src-a');
    act(() => {
      ref.current!.applyPatch(scenarioA.patch);
    });
    await flushMicrotasks();

    const diagInit = ref.current!.getDiagnostics();
    expect(diagInit.engine).toBe('antv-g6');
    expect(diagInit.sourceId).toBe('src-a');
    expect(diagInit.nodeCount).toBe(scenarioA.patch.upsertNodes!.length);
    expect(diagInit.edgeCount).toBe(scenarioA.patch.upsertEdges!.length);
    expect(diagInit.scale).toBeCloseTo(1.0, 2);
    expect(diagInit.minimapZoom).toBe('100%');
    expect(diagInit.animating).toBe(true);
    expect(diagInit.routing.cardCollisionCount).toBe(0);

    // 2. Manual zoom to 135%, then open detail drawer (narrow container from 1120 -> 740).
    act(() => {
      ref.current!.zoomTo(1.35, false);
    });
    await flushMicrotasks();
    expect(ref.current!.scale()).toBeCloseTo(1.35, 2);

    boxW = 740;
    act(() => {
      for (const cb of resizeCallbacks) cb();
    });
    await flushMicrotasks();
    const diagAfterDrawer = ref.current!.getDiagnostics();
    expect(diagAfterDrawer.scale).toBeCloseTo(1.35, 2);
    expect(diagAfterDrawer.minimapZoom).toBe('135%');

    // 3. Incremental update: add receipt node while preserving camera & old node coordinates.
    const single = buildSingleTaskScenario('src-a');
    const prevCenter = { x: diagAfterDrawer.viewX, y: diagAfterDrawer.viewY };
    const prevMergePos = {
      x: g.nodes.get('job/merge-step')!.style.x,
      y: g.nodes.get('job/merge-step')!.style.y,
    };
    act(() => {
      ref.current!.applyPatch({
        seq: 2,
        reset: false,
        sourceId: 'src-a',
        replay: false,
        upsertNodes: [single.withReceipt.upsertNodes![1]],
        upsertEdges: [],
        animating: true,
      });
    });
    await flushMicrotasks();
    const diagAfterIncrement = ref.current!.getDiagnostics();
    expect(diagAfterIncrement.scale).toBeCloseTo(1.35, 2);
    expect(diagAfterIncrement.viewX).toBeCloseTo(prevCenter.x, 1);
    expect(diagAfterIncrement.viewY).toBeCloseTo(prevCenter.y, 1);
    expect(g.nodes.get('job/merge-step')!.style.x).toBe(prevMergePos.x);
    expect(g.nodes.get('job/merge-step')!.style.y).toBe(prevMergePos.y);

    // 4. Switch A -> B -> A and verify single Graph instance preserved + A's viewport restored!
    const scenarioB = buildSourceBScenario('src-b');
    act(() => {
      ref.current!.applyPatch(scenarioB);
    });
    await flushMicrotasks();
    expect(instances).toHaveLength(1);
    expect(ref.current!.getDiagnostics().sourceId).toBe('src-b');
    expect(ref.current!.getDiagnostics().nodeCount).toBe(scenarioB.upsertNodes!.length);

    act(() => {
      ref.current!.applyPatch({ ...scenarioA.patch, seq: 10 });
    });
    await flushMicrotasks();
    const diagRestoredA = ref.current!.getDiagnostics();
    expect(diagRestoredA.sourceId).toBe('src-a');
    expect(diagRestoredA.scale).toBeCloseTo(1.35, 2);
    expect(diagRestoredA.viewX).toBeCloseTo(prevCenter.x, 1);
    expect(diagRestoredA.viewY).toBeCloseTo(prevCenter.y, 1);

    // 5. Real pointer clicks on two distinct edges -> verify exact edge IDs & single emission each.
    const routing = ref.current!.getRoutingDiagnostics();
    const crossEdge = routing.edges.find((e) => e.id === scenarioA.crossEdgeId)!;
    const adjEdge = routing.edges.find((e) => e.id === scenarioA.adjacentEdgeId)!;

    act(() => {
      g.emit('edge:click', {
        target: { id: crossEdge.id },
        canvas: { x: (crossEdge.waypoints[2].x + crossEdge.waypoints[3].x) * 0.5, y: crossEdge.waypoints[2].y },
      });
      g.emit('edge:click', {
        target: { id: adjEdge.id },
        canvas: { x: adjEdge.startPt.x + 6, y: adjEdge.startPt.y },
      });
    });
    await flushMicrotasks();
    expect(selections).toEqual([
      { kind: 'edge', id: scenarioA.crossEdgeId, sourceId: 'src-a' },
      { kind: 'edge', id: scenarioA.adjacentEdgeId, sourceId: 'src-a' },
    ]);

    // 6. Replay scrub removes future node & stops motion when animating=false.
    g.ops.length = 0;
    act(() => {
      ref.current!.applyPatch({
        seq: 11,
        reset: false,
        sourceId: 'src-a',
        replay: true,
        removeNodes: ['job/merge-step'],
        animating: false,
      });
    });
    await flushMicrotasks();

    const removeEdgeIdx = g.ops.findIndex((op) => op.startsWith('removeEdgeData:'));
    const removeNodeIdx = g.ops.findIndex((op) => op.startsWith('removeNodeData:'));
    expect(removeEdgeIdx).toBeGreaterThanOrEqual(0);
    expect(removeNodeIdx).toBeGreaterThan(removeEdgeIdx);

    const diagPaused = ref.current!.getDiagnostics();
    expect(diagPaused.replay).toBe(true);
    expect(diagPaused.animating).toBe(false);
    expect(g.nodes.has('job/merge-step')).toBe(false);
    expect(viewportScales.length).toBeGreaterThan(0);

    // 7. Unmount cleanly destroys G6 instance and removes debug hook.
    unmount();
    expect(g.destroyed).toBe(true);
    expect(window.__manyagentGraphDebug).toBeUndefined();
  });

  it('handles wheel scroll panning, Ctrl+wheel cursor-anchored zooming, Ctrl release, and sibling panel isolation without G6 default double-handling', async () => {
    const ref = React.createRef<GraphBoardHandle>();
    const viewportScales: number[] = [];

    const { getByTestId, unmount } = render(
      <div>
        <div data-testid="sibling-history-scroll" />
        <GraphBoard
          ref={ref}
          sourceId="src-wheel"
          reducedMotion={false}
          onViewport={(scale) => viewportScales.push(scale)}
        />
        <div data-testid="sibling-detail-scroll" />
      </div>
    );

    await flushMicrotasks();
    expect(instances).toHaveLength(1);
    const g = instances[0];

    // Verify G6 only registers drag-canvas (no zoom-canvas / scroll-canvas default wheel double-processing).
    const behaviorTypes = (g.options.behaviors ?? []).map((b: any) => (typeof b === 'string' ? b : b.type));
    expect(behaviorTypes).toContain('drag-canvas');
    expect(behaviorTypes).not.toContain('zoom-canvas');
    expect(behaviorTypes).not.toContain('scroll-canvas');

    const scenario = buildParallelCrossColumnScenario('src-wheel');
    act(() => {
      ref.current!.applyPatch(scenario.patch);
    });
    await flushMicrotasks();

    const hostEl = getByTestId('graph-canvas-host');
    vi.spyOn(hostEl, 'getBoundingClientRect').mockReturnValue({
      x: 264,
      y: 98,
      left: 264,
      top: 98,
      right: 264 + 1120,
      bottom: 98 + 720,
      width: 1120,
      height: 720,
      toJSON: () => ({}),
    } as DOMRect);

    const beforeScroll = ref.current!.getDiagnostics();
    g.ops.length = 0;

    // 1. Plain wheel DOWN -> reveals lower content (viewY increases), scale unchanged, single translateBy.
    const wheelDown = new WheelEvent('wheel', {
      bubbles: true,
      cancelable: true,
      deltaY: 100,
      ctrlKey: false,
      clientX: 264 + 400,
      clientY: 98 + 300,
    });
    act(() => {
      hostEl.dispatchEvent(wheelDown);
    });
    await flushMicrotasks();

    expect(wheelDown.defaultPrevented).toBe(true);
    const afterDown = ref.current!.getDiagnostics();
    expect(afterDown.scale).toBeCloseTo(beforeScroll.scale, 6);
    expect(afterDown.viewY).toBeCloseTo(beforeScroll.viewY + 100 / beforeScroll.scale, 4);
    expect(afterDown.viewX).toBeCloseTo(beforeScroll.viewX, 4);
    expect(g.ops.filter((op) => op.startsWith('translateBy:'))).toHaveLength(1);
    expect(g.ops.filter((op) => op.startsWith('zoomTo:'))).toHaveLength(0);

    // 2. Plain wheel UP -> reveals upper content (viewY returns to original), scale unchanged.
    g.ops.length = 0;
    const wheelUp = new WheelEvent('wheel', {
      bubbles: true,
      cancelable: true,
      deltaY: -100,
      ctrlKey: false,
      clientX: 264 + 400,
      clientY: 98 + 300,
    });
    act(() => {
      hostEl.dispatchEvent(wheelUp);
    });
    await flushMicrotasks();

    const afterUp = ref.current!.getDiagnostics();
    expect(afterUp.scale).toBeCloseTo(beforeScroll.scale, 6);
    expect(afterUp.viewY).toBeCloseTo(beforeScroll.viewY, 4);
    expect(g.ops.filter((op) => op.startsWith('translateBy:'))).toHaveLength(1);

    // 3. Ctrl + wheel UP -> zooms IN around exact cursor viewport point with zero anchor drift.
    const anchorVp = { x: 820, y: 180 };
    const worldUnderCursorBefore = {
      x: (anchorVp.x - g.originX) / g.zoom,
      y: (anchorVp.y - g.originY) / g.zoom,
    };
    g.ops.length = 0;
    const ctrlZoomIn = new WheelEvent('wheel', {
      bubbles: true,
      cancelable: true,
      deltaY: -100,
      ctrlKey: true,
      clientX: 264 + anchorVp.x,
      clientY: 98 + anchorVp.y,
    });
    act(() => {
      hostEl.dispatchEvent(ctrlZoomIn);
    });
    await flushMicrotasks();

    expect(ctrlZoomIn.defaultPrevented).toBe(true);
    const afterZoomIn = ref.current!.getDiagnostics();
    expect(afterZoomIn.scale).toBeCloseTo(1.2, 4);
    expect(afterZoomIn.minimapZoom).toBe('120%');
    expect(g.ops.filter((op) => op.startsWith('zoomTo:'))).toHaveLength(1);
    const worldUnderCursorAfter = {
      x: (anchorVp.x - g.originX) / g.zoom,
      y: (anchorVp.y - g.originY) / g.zoom,
    };
    expect(worldUnderCursorAfter.x).toBeCloseTo(worldUnderCursorBefore.x, 4);
    expect(worldUnderCursorAfter.y).toBeCloseTo(worldUnderCursorBefore.y, 4);
    expect(viewportScales[viewportScales.length - 1]).toBeCloseTo(1.2, 4);

    // 4. Release Ctrl (without firing any keyup event!) -> next plain wheel pans and NEVER zooms.
    g.ops.length = 0;
    const afterCtrlRelease = new WheelEvent('wheel', {
      bubbles: true,
      cancelable: true,
      deltaY: 120,
      ctrlKey: false,
      clientX: 264 + anchorVp.x,
      clientY: 98 + anchorVp.y,
    });
    act(() => {
      hostEl.dispatchEvent(afterCtrlRelease);
    });
    await flushMicrotasks();

    const afterPostReleasePan = ref.current!.getDiagnostics();
    expect(afterPostReleasePan.scale).toBeCloseTo(1.2, 6);
    expect(afterPostReleasePan.viewY).toBeCloseTo(afterZoomIn.viewY + 120 / 1.2, 4);
    expect(g.ops.filter((op) => op.startsWith('zoomTo:'))).toHaveLength(0);
    expect(g.ops.filter((op) => op.startsWith('translateBy:'))).toHaveLength(1);

    // 5. Ctrl + wheel DOWN -> zooms OUT around cursor back to 1.0x with zero anchor drift.
    const worldBeforeOut = {
      x: (anchorVp.x - g.originX) / g.zoom,
      y: (anchorVp.y - g.originY) / g.zoom,
    };
    const ctrlZoomOut = new WheelEvent('wheel', {
      bubbles: true,
      cancelable: true,
      deltaY: 100,
      ctrlKey: true,
      clientX: 264 + anchorVp.x,
      clientY: 98 + anchorVp.y,
    });
    act(() => {
      hostEl.dispatchEvent(ctrlZoomOut);
    });
    await flushMicrotasks();

    expect(ref.current!.getDiagnostics().scale).toBeCloseTo(1.0, 4);
    const worldAfterOut = {
      x: (anchorVp.x - g.originX) / g.zoom,
      y: (anchorVp.y - g.originY) / g.zoom,
    };
    expect(worldAfterOut.x).toBeCloseTo(worldBeforeOut.x, 4);
    expect(worldAfterOut.y).toBeCloseTo(worldBeforeOut.y, 4);

    // 6. Imperative anchored zoom via handle.zoom(factor, anchor) also preserves anchor point.
    const worldBeforeHandleZoom = {
      x: (300 - g.originX) / g.zoom,
      y: (220 - g.originY) / g.zoom,
    };
    act(() => {
      ref.current!.zoom(1.25, { x: 300, y: 220 });
    });
    await flushMicrotasks();
    expect(ref.current!.getDiagnostics().scale).toBeCloseTo(1.25, 4);
    expect((300 - g.originX) / g.zoom).toBeCloseTo(worldBeforeHandleZoom.x, 4);
    expect((220 - g.originY) / g.zoom).toBeCloseTo(worldBeforeHandleZoom.y, 4);

    // 7. Wheel events outside canvas (history / detail panels) remain untouched for native scrolling.
    const diagBeforeOutside = ref.current!.getDiagnostics();
    g.ops.length = 0;
    const historyWheel = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 100 });
    const detailWheel = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: -100 });
    act(() => {
      getByTestId('sibling-history-scroll').dispatchEvent(historyWheel);
      getByTestId('sibling-detail-scroll').dispatchEvent(detailWheel);
    });
    await flushMicrotasks();

    expect(historyWheel.defaultPrevented).toBe(false);
    expect(detailWheel.defaultPrevented).toBe(false);
    expect(g.ops).toHaveLength(0);
    expect(ref.current!.getDiagnostics().viewY).toBeCloseTo(diagBeforeOutside.viewY, 6);
    expect(ref.current!.getDiagnostics().scale).toBeCloseTo(diagBeforeOutside.scale, 6);

    unmount();
  });

  it('refreshes all active elements on global animating/visibility toggles and never steals focus or camera on one-shot feedback', async () => {
    const ref = React.createRef<GraphBoardHandle>();
    const selections: GraphSelection[] = [];

    const { rerender, unmount } = render(
      <GraphBoard
        ref={ref}
        sourceId="src-motion"
        reducedMotion={false}
        onSelect={(sel) => selections.push(sel)}
      />
    );
    await flushMicrotasks();
    const g = instances[0];

    const single = buildSingleTaskScenario('src-motion');
    act(() => {
      ref.current!.applyPatch(single.initial);
    });
    await flushMicrotasks();
    expect(ref.current!.getDiagnostics().animating).toBe(true);
    expect(g.nodes.get('job/task-1')!.data.animating).toBe(true);
    expect(g.edges.get(single.dispatchEdgeId)!.data.animating).toBe(true);

    // 1. 仅切换全局 animating=false（无 upsertNodes/upsertEdges）：所有活跃节点与入边均须即时刷新
    act(() => {
      ref.current!.applyPatch({
        seq: 2,
        reset: false,
        sourceId: 'src-motion',
        replay: false,
        animating: false,
      });
    });
    await flushMicrotasks();
    expect(ref.current!.getDiagnostics().animating).toBe(false);
    expect(g.nodes.get('job/task-1')!.data.animating).toBe(false);
    expect(g.edges.get(single.dispatchEdgeId)!.data.animating).toBe(false);

    // 恢复全局 animating=true
    act(() => {
      ref.current!.applyPatch({
        seq: 3,
        reset: false,
        sourceId: 'src-motion',
        replay: false,
        animating: true,
      });
    });
    await flushMicrotasks();
    expect(ref.current!.getDiagnostics().animating).toBe(true);
    expect(g.nodes.get('job/task-1')!.data.animating).toBe(true);

    // 2. 页面隐藏时立即停掉循环，恢复可见后按当前状态重绘
    const hiddenDesc = Object.getOwnPropertyDescriptor(document, 'hidden');
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await flushMicrotasks();
    expect(ref.current!.getDiagnostics().pageHidden).toBe(true);
    expect(ref.current!.getDiagnostics().animating).toBe(false);
    expect(g.nodes.get('job/task-1')!.data.animating).toBe(false);
    expect(g.edges.get(single.dispatchEdgeId)!.data.animating).toBe(false);

    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await flushMicrotasks();
    expect(ref.current!.getDiagnostics().pageHidden).toBe(false);
    expect(ref.current!.getDiagnostics().animating).toBe(true);
    expect(g.nodes.get('job/task-1')!.data.animating).toBe(true);
    if (hiddenDesc) {
      Object.defineProperty(document, 'hidden', hiddenDesc);
    } else {
      delete (document as any).hidden;
    }

    // 3. 最后一个运行节点交回：触发 job-returned 反馈，但不抢焦点、不移动相机、不触发 onSelect
    const beforeFinish = ref.current!.getDiagnostics();
    act(() => {
      ref.current!.applyPatch({
        ...single.withReceipt,
        seq: 4,
        animating: false,
      });
    });
    await flushMicrotasks();
    const afterFinish = ref.current!.getDiagnostics();
    expect(afterFinish.animating).toBe(false);
    expect(afterFinish.selectedNode).toBe(beforeFinish.selectedNode);
    expect(afterFinish.scale).toBeCloseTo(beforeFinish.scale, 6);
    expect(afterFinish.viewX).toBeCloseTo(beforeFinish.viewX, 4);
    expect(afterFinish.viewY).toBeCloseTo(beforeFinish.viewY, 4);
    expect(selections).toHaveLength(0);
    expect(g.nodes.get('job/task-1')!.data.feedback?.kind).toBe('job-returned');

    // 4. 应用切换 reducedMotion=true：立即清除活跃动效与反馈
    rerender(
      <GraphBoard
        ref={ref}
        sourceId="src-motion"
        reducedMotion={true}
        onSelect={(sel) => selections.push(sel)}
      />
    );
    await flushMicrotasks();
    expect(ref.current!.getDiagnostics().reducedMotion).toBe(true);
    expect(g.nodes.get('job/task-1')!.data.feedback).toBeNull();

    unmount();
  });
});
