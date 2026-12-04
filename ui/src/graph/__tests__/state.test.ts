import { describe, expect, it } from 'vitest';
import { DEFAULT_GRAPH_THEME } from '../constants';
import {
  buildParallelCrossColumnScenario,
  buildSingleTaskScenario,
  buildSourceBScenario,
} from '../fixtures';
import { AsyncRenderScheduler, GraphStore } from '../state';

describe('GraphStore ordered patch application & async draw scheduling', () => {
  it('maps from/to -> source/target, preserves Go coordinates on incremental updates, and orders removals before additions', () => {
    const store = new GraphStore();
    const single = buildSingleTaskScenario();

    const batch1 = store.applyPatch(single.initial, 1, DEFAULT_GRAPH_THEME)!;
    expect(batch1.reset).toBe(true);
    expect(batch1.fullNodes).toHaveLength(2);
    expect(batch1.fullEdges).toHaveLength(1);
    expect(batch1.fullEdges[0].source).toBe('root');
    expect(batch1.fullEdges[0].target).toBe('job/task-1');
    expect(store.effectiveAnimating).toBe(true);

    const origTaskPos = {
      x: store.nodeMap.get('job/task-1')!.x,
      y: store.nodeMap.get('job/task-1')!.y,
    };

    // Incremental patch completes job/task-1 and appends result/task-1.
    const batch2 = store.applyPatch(single.withReceipt, 1, DEFAULT_GRAPH_THEME)!;
    expect(batch2.reset).toBe(false);
    expect(batch2.removeEdgeIds).toEqual([]);
    expect(batch2.removeNodeIds).toEqual([]);
    expect(batch2.addNodes.map((n) => n.id)).toEqual(['result/task-1']);
    expect(batch2.updateNodes.map((n) => n.id)).toContain('job/task-1');
    expect(batch2.addEdges.map((e) => e.id)).toEqual([single.receiptEdgeId]);
    expect(store.nodeMap.get('job/task-1')!.x).toBe(origTaskPos.x);
    expect(store.nodeMap.get('job/task-1')!.y).toBe(origTaskPos.y);
    expect(store.effectiveAnimating).toBe(false);

    // Replay backward scrub removes receipt node (and automatically detaches its edge first).
    const batch3 = store.applyPatch(
      {
        seq: 3,
        reset: false,
        sourceId: single.initial.sourceId,
        replay: true,
        removeNodes: ['result/task-1'],
        selectedNode: 'job/task-1',
        selectedEdge: '',
        animating: false,
      },
      1,
      DEFAULT_GRAPH_THEME
    )!;
    expect(batch3.removeEdgeIds).toContain(single.receiptEdgeId);
    expect(batch3.removeNodeIds).toEqual(['result/task-1']);
    expect(store.nodeMap.has('result/task-1')).toBe(false);
    expect(store.edgeMap.has(single.receiptEdgeId)).toBe(false);
  });

  it('drops stale out-of-order patches and cleans stale hover/nodes on reset and rapid source switch', () => {
    const store = new GraphStore();
    const srcA = buildParallelCrossColumnScenario('src-a');
    const srcB = buildSourceBScenario('src-b');

    store.applyPatch(srcA.patch, 1, DEFAULT_GRAPH_THEME);
    store.hoveredNode = 'job/fan-a';
    store.hoveredEdge = srcA.crossEdgeId;

    // Out-of-order seq for same source is ignored.
    const stale = store.applyPatch(
      { ...srcA.patch, reset: false, seq: 1 },
      1,
      DEFAULT_GRAPH_THEME
    );
    expect(stale).toBeNull();

    // Switch A -> B resets nodes, edges, hover, and bumps generation.
    const genBefore = store.generation;
    const batchB = store.applyPatch(srcB, 1, DEFAULT_GRAPH_THEME)!;
    expect(batchB.reset).toBe(true);
    expect(batchB.sourceId).toBe('src-b');
    expect(batchB.previousSourceId).toBe('src-a');
    expect(store.generation).toBeGreaterThan(genBefore);
    expect(store.hoveredNode).toBe('');
    expect(store.hoveredEdge).toBe('');
    expect(store.nodeMap.has('job/fan-a')).toBe(false);
    expect(store.nodeMap.has('job/b-1')).toBe(true);
  });

  it('respects reducedMotion preference and host animating toggle', () => {
    const store = new GraphStore();
    const single = buildSingleTaskScenario();
    store.applyPatch(single.initial, 1, DEFAULT_GRAPH_THEME);
    expect(store.effectiveAnimating).toBe(true);

    store.reducedMotion = true;
    expect(store.effectiveAnimating).toBe(false);

    store.reducedMotion = false;
    store.hostAnimating = false;
    expect(store.effectiveAnimating).toBe(false);

    store.hostAnimating = true;
    expect(store.effectiveAnimating).toBe(true);
  });

  it('coalesces concurrent async draw requests into a single follow-up draw and invalidates superseded generations', async () => {
    const scheduler = new AsyncRenderScheduler();
    const log: string[] = [];

    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    const p1 = scheduler.enqueue(async () => {
      log.push('start-1');
      await firstGate;
      log.push('end-1');
    });

    // While draw 1 is in flight, enqueue 2, 3, 4; only the latest (4) should execute after 1.
    void scheduler.enqueue(() => {
      log.push('run-2');
    });
    void scheduler.enqueue(() => {
      log.push('run-3');
    });
    const genLatest = scheduler.bumpGeneration();
    void scheduler.enqueue(() => {
      log.push(`run-4:${scheduler.isCurrent(genLatest)}`);
    });

    releaseFirst();
    await p1;

    expect(log).toEqual(['start-1', 'end-1', 'run-4:true']);
    expect(scheduler.completedDraws).toBe(2);

    scheduler.dispose();
    expect(scheduler.isCurrent(genLatest)).toBe(false);
  });
});
