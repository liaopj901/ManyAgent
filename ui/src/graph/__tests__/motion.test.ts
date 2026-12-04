import { describe, expect, it, vi } from 'vitest';
import { createDevHost } from '../../app/devHost';
import { createSampleHost } from '../../bridge/sampleHost';
import { DEFAULT_GRAPH_THEME, resolveMotionSpec } from '../constants';
import { ManyAgentRoutedEdge, computeEdgeFlowPlan } from '../edges';
import { buildSingleTaskScenario, buildSourceBScenario } from '../fixtures';
import { ManyAgentCardNode, computeStatusRingSpec } from '../nodes';
import { GraphStore } from '../state';
import type { GraphNodeRecord } from '../types';

function makeJobNode(overrides: Partial<GraphNodeRecord> & { id: string }): GraphNodeRecord {
  const active =
    overrides.active ??
    (overrides.runState === 'running' || overrides.runState === 'stopping');
  return {
    x: 421,
    y: 47.5,
    col: 1,
    kind: 'job',
    kindTitle: '派单',
    runState: 'running',
    title: overrides.id,
    sub: 'Claude Code · claude-sonnet-4.5',
    executor: 'Claude Code',
    model: 'claude-sonnet-4.5',
    modelUnknown: false,
    effort: 'medium',
    effortChip: '思考 medium',
    meta: '执行中 · 10:00:00',
    metaClock: '10:00:00',
    preview: '正在执行',
    active,
    ...overrides,
  };
}

describe('topology motion: edge data flow, node spinner/breathing, and one-shot feedback', () => {
  it('plays the first live task arrival after an empty source has completed its baseline scan', () => {
    const store = new GraphStore();

    store.applyPatch(
      {
        seq: 1,
        reset: true,
        sourceId: 'src-empty',
        replay: false,
        upsertNodes: [],
        upsertEdges: [],
        animating: false,
        baselineReady: false,
      },
      1,
      DEFAULT_GRAPH_THEME
    );

    const emptyScan = store.applyPatch(
      {
        seq: 2,
        reset: false,
        sourceId: 'src-empty',
        replay: false,
        upsertNodes: [],
        upsertEdges: [],
        animating: false,
        baselineReady: true,
      },
      1,
      DEFAULT_GRAPH_THEME
    )!;
    expect(emptyScan.fullNodes).toHaveLength(0);

    const arrival = store.applyPatch(
      {
        seq: 3,
        reset: false,
        sourceId: 'src-empty',
        replay: false,
        upsertNodes: [makeJobNode({ id: 'job/first-live', runState: 'running', active: true })],
        upsertEdges: [],
        animating: true,
        baselineReady: true,
        openScene: true,
      },
      1,
      DEFAULT_GRAPH_THEME
    )!;

    expect(arrival.addNodes[0].data.feedback?.kind).toBe('job-added');
  });

  it('computes layered comet edge flow plans for live, stopping, replay, dimmed, overview, and paused states', () => {
    const liveSpec = resolveMotionSpec(undefined, 'running', false);
    const stopSpec = resolveMotionSpec(undefined, 'stopping', false);
    const replaySpec = resolveMotionSpec(undefined, 'running', true);

    const live = computeEdgeFlowPlan({
      active: true,
      animating: true,
      span: 240,
      scale: 1,
      baseWidth: 1.45,
      dimmed: false,
      replay: false,
      spec: liveSpec,
    });
    expect(live.active).toBe(true);
    expect(live.layers.map((l) => l.name)).toEqual([
      'flow-glow',
      'flow-tail-far',
      'flow-tail-mid',
      'flow-tail-core',
      'flow-head',
      'flow-glint',
    ]);
    const far = live.layers.find((l) => l.name === 'flow-tail-far')!;
    const mid = live.layers.find((l) => l.name === 'flow-tail-mid')!;
    const core = live.layers.find((l) => l.name === 'flow-tail-core')!;
    const head = live.layers.find((l) => l.name === 'flow-head')!;
    expect(far.dashLen).toBeGreaterThan(mid.dashLen);
    expect(mid.dashLen).toBeGreaterThan(core.dashLen);
    expect(core.dashLen).toBeGreaterThan(head.dashLen);
    // 各尾层前缘对齐到亮头：startOffset === dashLen
    expect(far.startOffset).toBe(far.dashLen);
    expect(mid.startOffset).toBe(mid.dashLen);
    expect(core.startOffset).toBe(core.dashLen);
    expect(head.startOffset).toBe(head.dashLen);

    // 停止中：琥珀、更慢、无外晕与强高光
    const stopping = computeEdgeFlowPlan({
      active: true,
      animating: true,
      span: 240,
      scale: 1,
      baseWidth: 1.45,
      dimmed: false,
      replay: false,
      spec: stopSpec,
    });
    expect(stopping.duration).toBeGreaterThan(live.duration);
    expect(stopping.layers.some((l) => l.name === 'flow-glow')).toBe(false);
    expect(stopping.layers.some((l) => l.name === 'flow-glint')).toBe(false);

    // 回放中：靛色且较弱、无强白高光、速度低于实时
    const replay = computeEdgeFlowPlan({
      active: true,
      animating: true,
      span: 240,
      scale: 1,
      baseWidth: 1.45,
      dimmed: false,
      replay: true,
      spec: replaySpec,
    });
    expect(replay.duration).toBeGreaterThan(live.duration);
    expect(replay.layers.some((l) => l.name === 'flow-glint')).toBe(false);

    // 焦点弱化：整体透明度下降
    const dimmed = computeEdgeFlowPlan({
      active: true,
      animating: true,
      span: 240,
      scale: 1,
      baseWidth: 1.45,
      dimmed: true,
      replay: false,
      spec: liveSpec,
    });
    expect(dimmed.layers.find((l) => l.name === 'flow-tail-core')!.stroke).not.toBe(core.stroke);

    // 小倍率概览：仅保留清晰方向所需的核尾与亮头
    const overview = computeEdgeFlowPlan({
      active: true,
      animating: true,
      span: 240,
      scale: 0.25,
      baseWidth: 2.0,
      dimmed: false,
      replay: false,
      spec: liveSpec,
    });
    expect(overview.layers.map((l) => l.name)).toEqual(['flow-tail-core', 'flow-head']);

    // 空闲或暂停：不产生流光层
    expect(
      computeEdgeFlowPlan({
        active: false,
        animating: true,
        span: 240,
        scale: 1,
        baseWidth: 1.15,
        dimmed: false,
        replay: false,
        spec: liveSpec,
      }).active
    ).toBe(false);
    expect(
      computeEdgeFlowPlan({
        active: true,
        animating: false,
        span: 240,
        scale: 1,
        baseWidth: 1.45,
        dimmed: false,
        replay: false,
        spec: liveSpec,
      }).active
    ).toBe(false);
  });

  it('computes centered circle-dash status ring specs for live arc, stopping square, and replay ring', () => {
    const live = computeStatusRingSpec({
      glyph: 'dot',
      r: 3.6,
      fg: '#1856ac',
      spinSpeed: 1.05,
      animating: true,
    });
    expect(live.glyph).toBe('arc');
    expect(live.arcLen + live.gapLen).toBeCloseTo(live.circ, 6);
    expect(live.startOffset).toBeCloseTo(live.circ * 0.25, 6);
    expect(live.showPausedDot).toBe(false);

    const livePaused = computeStatusRingSpec({
      glyph: 'dot',
      r: 3.6,
      fg: '#1856ac',
      spinSpeed: 1.05,
      animating: false,
    });
    expect(livePaused.showPausedDot).toBe(true);

    const stopping = computeStatusRingSpec({
      glyph: 'square',
      r: 3.6,
      fg: '#ffffff',
      spinSpeed: 0.45,
      animating: true,
    });
    expect(stopping.showCenterSquare).toBe(true);
    expect(stopping.showArc).toBe(true);
    expect(stopping.spinDuration).toBeGreaterThan(live.spinDuration);

    const stoppingPaused = computeStatusRingSpec({
      glyph: 'square',
      r: 3.6,
      fg: '#ffffff',
      spinSpeed: 0.45,
      animating: false,
    });
    expect(stoppingPaused.showCenterSquare).toBe(true);
    expect(stoppingPaused.showArc).toBe(false);

    const replayPlaying = computeStatusRingSpec({
      glyph: 'ring',
      r: 3.6,
      fg: '#ffffff',
      spinSpeed: 0.72,
      animating: true,
    });
    expect(replayPlaying.isFullRing).toBe(false);
    expect(replayPlaying.spinDuration).toBeGreaterThan(live.spinDuration);

    const replayPaused = computeStatusRingSpec({
      glyph: 'ring',
      r: 3.6,
      fg: '#ffffff',
      spinSpeed: 0.72,
      animating: false,
    });
    expect(replayPaused.isFullRing).toBe(true);
  });

  it('triggers one-shot live event feedback only on real additions and state transitions, including when the last running node finishes', () => {
    const store = new GraphStore();
    const single = buildSingleTaskScenario('src-live');

    // 1. 首次加载：不触发一次性反馈
    const initBatch = store.applyPatch(single.initial, 1, DEFAULT_GRAPH_THEME)!;
    expect(initBatch.fullNodes.every((n) => n.data.feedback === null)).toBe(true);

    // 2. 相同节点状态不变的重复补丁：不触发反馈
    const dupBatch = store.applyPatch(
      {
        seq: 2,
        reset: false,
        sourceId: 'src-live',
        replay: false,
        upsertNodes: [single.initial.upsertNodes![1]],
        animating: true,
      },
      1,
      DEFAULT_GRAPH_THEME
    )!;
    expect(dupBatch.fullNodes.every((n) => n.data.feedback === null)).toBe(true);

    // 3. 实时新增任务卡：触发 job-added（仅新任务卡）
    const newJob = makeJobNode({ id: 'job/task-2', y: 170.5, runState: 'running', active: true });
    const addBatch = store.applyPatch(
      {
        seq: 3,
        reset: false,
        sourceId: 'src-live',
        replay: false,
        upsertNodes: [newJob],
        animating: true,
      },
      1,
      DEFAULT_GRAPH_THEME
    )!;
    const addedPayload = addBatch.addNodes.find((n) => n.id === 'job/task-2')!;
    expect(addedPayload.data.feedback?.kind).toBe('job-added');
    const addedToken = addedPayload.data.feedback!.token;

    // 4. 缩放/选中刷新不会生成新令牌
    const refreshBatch = store.buildRefreshBatch(0.75, DEFAULT_GRAPH_THEME);
    const refreshedTask2 = refreshBatch.updateNodes.find((n) => n.id === 'job/task-2')!;
    expect(refreshedTask2.data.feedback?.token).toBe(addedToken);

    // 5. 已有任务进入 needs_input 和 failed：触发语义色描边提示
    const needsInputBatch = store.applyPatch(
      {
        seq: 4,
        reset: false,
        sourceId: 'src-live',
        replay: false,
        upsertNodes: [makeJobNode({ id: 'job/task-2', y: 170.5, runState: 'needs_input', active: false })],
        animating: true,
      },
      1,
      DEFAULT_GRAPH_THEME
    )!;
    expect(needsInputBatch.updateNodes.find((n) => n.id === 'job/task-2')!.data.feedback?.kind).toBe(
      'job-needs-input'
    );

    const failedBatch = store.applyPatch(
      {
        seq: 5,
        reset: false,
        sourceId: 'src-live',
        replay: false,
        upsertNodes: [makeJobNode({ id: 'job/task-2', y: 170.5, runState: 'failed', active: false })],
        animating: true,
      },
      1,
      DEFAULT_GRAPH_THEME
    )!;
    expect(failedBatch.updateNodes.find((n) => n.id === 'job/task-2')!.data.feedback?.kind).toBe(
      'job-failed'
    );

    // 6. 最后一个运行节点（job/task-1）交回，且 patch.animating=false：仍须触发 job-returned 反馈！
    const lastFinishBatch = store.applyPatch(
      {
        ...single.withReceipt,
        seq: 6,
        animating: false,
      },
      1,
      DEFAULT_GRAPH_THEME
    )!;
    expect(store.effectiveAnimating).toBe(false);
    expect(lastFinishBatch.updateNodes.find((n) => n.id === 'job/task-1')!.data.feedback?.kind).toBe(
      'job-returned'
    );
    // 新增的 result 节点不是任务卡，不触发 job-added
    expect(lastFinishBatch.addNodes.find((n) => n.id === 'result/task-1')!.data.feedback).toBeNull();

    // 7. 回放模式进入/拖动/退出均不触发反馈
    const replayBatch = store.applyPatch(
      {
        seq: 7,
        reset: false,
        sourceId: 'src-live',
        replay: true,
        upsertNodes: [makeJobNode({ id: 'job/task-1', runState: 'running', active: true })],
        animating: false,
      },
      1,
      DEFAULT_GRAPH_THEME
    )!;
    expect(replayBatch.fullNodes.every((n) => n.data.feedback === null)).toBe(true);

    const exitReplayBatch = store.applyPatch(
      {
        seq: 8,
        reset: false,
        sourceId: 'src-live',
        replay: false,
        upsertNodes: [makeJobNode({ id: 'job/task-1', runState: 'returned', active: false })],
        animating: false,
      },
      1,
      DEFAULT_GRAPH_THEME
    )!;
    expect(exitReplayBatch.fullNodes.every((n) => n.data.feedback === null)).toBe(true);

    // 8. 切换来源（含 Go 两段式空重置 + openScene 扫描）：绝不触发反馈
    const emptySwitch = store.applyPatch(
      {
        seq: 9,
        reset: true,
        sourceId: 'src-b',
        replay: false,
        upsertNodes: [],
        upsertEdges: [],
        animating: false,
        openScene: false,
      },
      1,
      DEFAULT_GRAPH_THEME
    )!;
    expect(emptySwitch.fullNodes).toHaveLength(0);

    const srcB = buildSourceBScenario('src-b');
    const scanAfterSwitch = store.applyPatch(
      {
        ...srcB,
        seq: 10,
        reset: false,
        openScene: true,
      },
      1,
      DEFAULT_GRAPH_THEME
    )!;
    expect(scanAfterSwitch.fullNodes.every((n) => n.data.feedback === null)).toBe(true);

    // 9. 减少动态效果时直接呈现最终态，不生成反馈
    store.reducedMotion = true;
    const reducedBatch = store.applyPatch(
      {
        seq: 11,
        reset: false,
        sourceId: 'src-b',
        replay: false,
        upsertNodes: [makeJobNode({ id: 'job/b-new', y: 170.5, runState: 'running', active: true })],
        animating: true,
      },
      1,
      DEFAULT_GRAPH_THEME
    )!;
    expect(reducedBatch.fullNodes.every((n) => n.data.feedback === null)).toBe(true);
  });

  it('plays node one-shot feedback at most once per token and cancels all node/edge animations on pause or destroy', () => {
    const cancelSpy = vi.fn();
    const animateCalls: Array<{ shapeName: string; keyframes: any[]; options: any }> = [];

    const makeMockUpsert = (store: Map<string, any>) =>
      function (name: string, type: string, style: any) {
        if (style === false) {
          store.delete(name);
          return undefined;
        }
        let shape = store.get(name);
        if (!shape || shape.type !== type) {
          shape = {
            name,
            type,
            style,
            animate: vi.fn((keyframes: any[], options: any) => {
              animateCalls.push({ shapeName: name, keyframes, options });
              return { cancel: cancelSpy, onfinish: null };
            }),
          };
          store.set(name, shape);
        } else {
          shape.style = { ...shape.style, ...style };
        }
        return shape;
      };

    // Node lifecycle: spin + breathing + one-shot feedback
    const nodeShapes = new Map<string, any>();
    const node = Object.create(ManyAgentCardNode.prototype) as ManyAgentCardNode;
    Object.assign(node as any, {
      spinAnim: null,
      spinAnimKey: '',
      breatheAnim: null,
      breatheAnimKey: '',
      feedbackRingAnim: null,
      feedbackWashAnim: null,
      feedbackCleanupTimer: null,
      lastFeedbackToken: 0,
      isDestroyed: false,
      upsert: makeMockUpsert(nodeShapes),
    });
    const superRender = vi.spyOn(Object.getPrototypeOf(ManyAgentCardNode.prototype), 'render').mockImplementation(() => {});
    const superDestroy = vi.spyOn(Object.getPrototypeOf(ManyAgentCardNode.prototype), 'destroy').mockImplementation(() => {});

    const runningRecord = makeJobNode({ id: 'job/a', runState: 'running', active: true });
    const baseData = {
      record: runningRecord,
      focused: false,
      directSelected: false,
      edgeEndpointRole: '' as const,
      hovered: false,
      animating: true,
      replay: false,
      reducedMotion: false,
      pageHidden: false,
      feedback: { kind: 'job-added' as const, token: 1, expiresAt: performance.now() + 800 },
      scale: 1,
      dataVersion: 1,
      theme: DEFAULT_GRAPH_THEME,
    };

    node.render({ maData: baseData }, node);
    expect(nodeShapes.get('status-arc')?.type).toBe('circle');
    expect(nodeShapes.has('active-accent-bar')).toBe(true);
    expect(animateCalls.filter((c) => c.shapeName === 'status-arc')).toHaveLength(1);
    expect(animateCalls.filter((c) => c.shapeName === 'active-accent-bar')).toHaveLength(1);
    expect(animateCalls.filter((c) => c.shapeName === 'feedback-ring')).toHaveLength(1);

    // 同一令牌再次 render（例如悬停/选中/缩放）：绝不重播一次性反馈，也不重启正在运行的旋转与呼吸
    node.render({ maData: { ...baseData, hovered: true, dataVersion: 2 } }, node);
    expect(animateCalls.filter((c) => c.shapeName === 'feedback-ring')).toHaveLength(1);
    expect(animateCalls.filter((c) => c.shapeName === 'status-arc')).toHaveLength(1);
    expect(animateCalls.filter((c) => c.shapeName === 'active-accent-bar')).toHaveLength(1);

    // 暂停动效：立即取消旋转与呼吸
    const cancelsBeforePause = cancelSpy.mock.calls.length;
    node.render({ maData: { ...baseData, animating: false, dataVersion: 3 } }, node);
    expect(cancelSpy.mock.calls.length).toBeGreaterThanOrEqual(cancelsBeforePause + 2);
    expect(nodeShapes.has('status-paused-dot')).toBe(true);

    // 销毁清理
    node.destroy();
    superRender.mockRestore();
    superDestroy.mockRestore();

    // Edge lifecycle: layered comet flow starts and cancels cleanly
    const edgeShapes = new Map<string, any>();
    const edgeCalls: Array<{ shapeName: string; keyframes: any[]; options: any }> = [];
    const edgeCancelSpy = vi.fn();
    const edge = Object.create(ManyAgentRoutedEdge.prototype) as ManyAgentRoutedEdge;
    Object.assign(edge as any, {
      flowAnims: [],
      flowAnimKey: '',
      upsert: (name: string, type: string, style: any) => {
        if (style === false) {
          edgeShapes.delete(name);
          return undefined;
        }
        let shape = edgeShapes.get(name);
        if (!shape || shape.type !== type) {
          shape = {
            name,
            type,
            style,
            animate: vi.fn((keyframes: any[], options: any) => {
              edgeCalls.push({ shapeName: name, keyframes, options });
              return { cancel: edgeCancelSpy };
            }),
          };
          edgeShapes.set(name, shape);
        } else {
          shape.style = { ...shape.style, ...style };
        }
        return shape;
      },
    });
    const superEdgeRender = vi.spyOn(Object.getPrototypeOf(ManyAgentRoutedEdge.prototype), 'render').mockImplementation(() => {});
    const superEdgeDestroy = vi.spyOn(Object.getPrototypeOf(ManyAgentRoutedEdge.prototype), 'destroy').mockImplementation(() => {});

    const store = new GraphStore();
    const single = buildSingleTaskScenario('src-edge');
    const batch = store.applyPatch(single.initial, 1, DEFAULT_GRAPH_THEME)!;
    const edgePayload = batch.fullEdges[0];

    edge.render({ maData: edgePayload.data }, edge);
    expect(edgeCalls.length).toBe(6); // glow + 3 tails + head + glint

    // 切到暂停：所有流光动画被立即取消，并切回静态方向标
    edge.render({ maData: { ...edgePayload.data, animating: false } }, edge);
    expect(edgeCancelSpy).toHaveBeenCalledTimes(6);
    expect(edgeShapes.has('flow-head')).toBe(false);
    expect(edgeShapes.has('trace-chevrons')).toBe(true);

    edge.destroy();
    superEdgeRender.mockRestore();
    superEdgeDestroy.mockRestore();
  });

  it('enables animating on live/playing replay and disables it on pause/seek in both devHost and sampleHost', async () => {
    // devHost
    const dev = createDevHost();
    const devPatches: Array<{ animating: boolean; replay: boolean }> = [];
    dev.subscribe((ev) => {
      if (ev.type === 'graph') {
        devPatches.push({ animating: ev.patch.animating, replay: ev.patch.replay });
      }
    });
    const devSnap = await dev.requestSnapshot('initial');
    expect(devSnap.graph.animating).toBe(true);
    expect(devSnap.graph.upsertEdges?.some((e) => e.active)).toBe(true);

    await dev.invoke({ type: 'replay.enter' });
    expect(devPatches[devPatches.length - 1]).toEqual({ animating: true, replay: true });
    await dev.invoke({ type: 'replay.pause' });
    expect(devPatches[devPatches.length - 1]).toEqual({ animating: false, replay: true });
    await dev.invoke({ type: 'replay.play' });
    expect(devPatches[devPatches.length - 1]).toEqual({ animating: true, replay: true });
    await dev.invoke({ type: 'replay.seek', frame: 1 });
    expect(devPatches[devPatches.length - 1]).toEqual({ animating: false, replay: true });
    dev.dispose();

    // sampleHost
    const sample = createSampleHost({ latencyMs: 0 });
    const samplePatches: Array<{ animating: boolean; replay: boolean; hasActiveEdge: boolean }> = [];
    sample.subscribe((ev) => {
      if (ev.type === 'graph') {
        samplePatches.push({
          animating: ev.patch.animating,
          replay: ev.patch.replay,
          hasActiveEdge: Boolean(ev.patch.upsertEdges?.some((e) => e.active)),
        });
      }
    });
    await sample.connect();
    const initRes = await sample.invoke({ type: 'host.initialize', reason: 'initial' });
    expect(initRes.ok && initRes.data?.graph.animating).toBe(true);

    await sample.invoke({ type: 'replay.enter' });
    expect(samplePatches[samplePatches.length - 1]).toMatchObject({
      animating: true,
      replay: true,
      hasActiveEdge: true,
    });
    await sample.invoke({ type: 'replay.pause' });
    expect(samplePatches[samplePatches.length - 1]).toMatchObject({
      animating: false,
      replay: true,
    });
    await sample.invoke({ type: 'replay.play' });
    expect(samplePatches[samplePatches.length - 1]).toMatchObject({
      animating: true,
      replay: true,
    });
    await sample.invoke({ type: 'replay.seek', frame: 1 });
    expect(samplePatches[samplePatches.length - 1]).toMatchObject({
      animating: false,
      replay: true,
    });
    sample.dispose();
  });
});
