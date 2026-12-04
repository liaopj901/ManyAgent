import {
  COLUMN_GAP,
  HALF_CARD_H,
  HALF_CARD_W,
  ROW_GAP,
  resolveActiveVisual,
  resolveEffortColors,
  resolveMotionSpec,
  resolveNodePalette,
  resolveStatusStyle,
} from './constants';
import type { GraphEdgeRecord, GraphNodeRecord, GraphPatch } from './types';

function cellCenter(col: number, row: number): { x: number; y: number } {
  return {
    x: col * COLUMN_GAP + HALF_CARD_W,
    y: row * ROW_GAP + HALF_CARD_H,
  };
}

export function makeNode(
  partial: Partial<GraphNodeRecord> & {
    id: string;
    col: number;
    row?: number;
    kind: GraphNodeRecord['kind'];
    title: string;
  }
): GraphNodeRecord {
  const pos = cellCenter(partial.col, partial.row ?? 0);
  const runState = partial.runState ?? '';
  const active = partial.active ?? (partial.kind === 'job' && (runState === 'running' || runState === 'stopping'));
  const effort = partial.effort ?? '';
  const replay = partial.av?.glyph === 'ring';

  const base: GraphNodeRecord = {
    id: partial.id,
    x: partial.x ?? pos.x,
    y: partial.y ?? pos.y,
    col: partial.col,
    kind: partial.kind,
    kindTitle: partial.kindTitle ?? partial.kind,
    runState,
    title: partial.title,
    sub: partial.sub ?? '',
    executor: partial.executor ?? '',
    model: partial.model ?? '',
    modelUnknown: partial.modelUnknown ?? false,
    effort,
    effortChip: partial.effortChip ?? (effort ? (effort === '未上报' ? '强度未上报' : `思考 ${effort}`) : ''),
    meta: partial.meta ?? '',
    metaClock: partial.metaClock ?? '12:00:00',
    preview: partial.preview ?? '',
    active,
  };

  base.pal = partial.pal ?? resolveNodePalette(base);
  base.av = partial.av ?? (active ? resolveActiveVisual(base, replay) : resolveActiveVisual({ runState: '', active: false }, false));
  base.spec = partial.spec ?? (active ? resolveMotionSpec(undefined, runState, replay) : undefined);
  base.effortColors = partial.effortColors ?? resolveEffortColors(base);
  base.statusStyle = partial.statusStyle ?? resolveStatusStyle(base);
  return base;
}

export function makeEdge(
  partial: Partial<GraphEdgeRecord> & {
    id: string;
    from: string;
    to: string;
    kind: string;
  }
): GraphEdgeRecord {
  const active = partial.active ?? false;
  return {
    id: partial.id,
    from: partial.from,
    to: partial.to,
    kind: partial.kind,
    active,
    directSelected: partial.directSelected ?? false,
    connected: partial.connected ?? false,
    edgeColor: partial.edgeColor ?? (partial.kind === 'error' ? '#dc8e8e' : '#98b4de'),
    accent: partial.accent ?? (partial.kind === 'error' ? '#dc2626' : '#2563eb'),
    spec: partial.spec ?? (active ? resolveMotionSpec(undefined, 'running', false) : undefined),
  };
}

/**
 * Single running task fixture + incremental completion patch that adds a receipt node
 * without moving any existing node coordinates.
 */
export function buildSingleTaskScenario(sourceId = 'src-single'): {
  initial: GraphPatch;
  withReceipt: GraphPatch;
  dispatchEdgeId: string;
  receiptEdgeId: string;
} {
  const root = makeNode({
    id: 'root',
    col: 0,
    row: 1,
    kind: 'root',
    kindTitle: '调度',
    title: '本机调度',
    sub: 'local-agent-dispatch',
    meta: '1 张派单',
    preview: '分发任务与上游材料',
  });
  const jobRunning = makeNode({
    id: 'job/task-1',
    col: 1,
    row: 0,
    kind: 'job',
    kindTitle: '派单',
    runState: 'running',
    active: true,
    title: '重构支付网关鉴权链路并补充超时重试与边界回归测试',
    executor: 'Codex CLI',
    model: 'gpt-5.3-codex-very-long-model-identifier',
    effort: 'xhigh',
    meta: '执行中 · 12:00:01',
    metaClock: '12:00:01',
    preview: '已完成 2/4 步，正在运行鉴权单元测试',
  });
  const dispatchEdgeId = 'e:"root":"job/task-1":"dispatch"#0';
  const dispatchEdge = makeEdge({
    id: dispatchEdgeId,
    from: 'root',
    to: 'job/task-1',
    kind: 'dispatch',
    active: true,
  });

  const jobReturned = makeNode({
    ...jobRunning,
    runState: 'returned',
    active: false,
    meta: '已交回 · 12:00:10',
    metaClock: '12:00:10',
    preview: '已交回完整改动与测试依据',
  });
  const receipt = makeNode({
    id: 'result/task-1',
    col: 2,
    row: 0,
    kind: 'result',
    kindTitle: '回执',
    runState: 'returned',
    title: 'result.md',
    sub: 'task-1',
    meta: '已交回 · 12:00:10',
    metaClock: '12:00:10',
    preview: '支付网关鉴权链路已完成迁移，12 项测试全部通过',
  });
  const receiptEdgeId = 'e:"job/task-1":"result/task-1":"result"#0';
  const receiptEdge = makeEdge({
    id: receiptEdgeId,
    from: 'job/task-1',
    to: 'result/task-1',
    kind: 'result',
    active: false,
    edgeColor: '#8cc2ae',
    accent: '#059669',
  });

  return {
    dispatchEdgeId,
    receiptEdgeId,
    initial: {
      seq: 1,
      reset: true,
      openScene: true,
      sourceId,
      replay: false,
      emptyTitle: '等待派单记录',
      emptyHint: '点击「新建派单」开始协作',
      upsertNodes: [root, jobRunning],
      upsertEdges: [dispatchEdge],
      selectedNode: 'job/task-1',
      selectedEdge: '',
      animating: true,
    },
    withReceipt: {
      seq: 2,
      reset: false,
      openScene: false,
      sourceId,
      replay: false,
      upsertNodes: [jobReturned, receipt],
      upsertEdges: [
        makeEdge({ ...dispatchEdge, active: false }),
        receiptEdge,
      ],
      selectedNode: 'job/task-1',
      selectedEdge: '',
      animating: false,
    },
  };
}

/**
 * Parallel fan-out + cross-column handoff scenario with an intermediate blocking card.
 */
export function buildParallelCrossColumnScenario(sourceId = 'src-a'): {
  patch: GraphPatch;
  crossEdgeId: string;
  adjacentEdgeId: string;
  blockingNodeId: string;
} {
  const root = makeNode({ id: 'root', col: 0, row: 1, kind: 'root', kindTitle: '调度', title: '本机调度', meta: '6 张派单' });
  const fanA = makeNode({ id: 'job/fan-a', col: 1, row: 0, kind: 'job', kindTitle: '派单', runState: 'returned', title: 'fan-a', executor: 'Codex CLI', model: 'gpt-5.3-codex', effort: 'high' });
  const resA = makeNode({ id: 'result/fan-a', col: 2, row: 0, kind: 'result', kindTitle: '回执', runState: 'returned', title: 'result.md', sub: 'fan-a' });
  const fanB = makeNode({ id: 'job/fan-b', col: 1, row: 1, kind: 'job', kindTitle: '派单', runState: 'returned', title: 'fan-b', executor: 'Claude Code', model: 'claude-sonnet-4', effort: 'medium' });
  const resB = makeNode({ id: 'result/fan-b', col: 2, row: 1, kind: 'result', kindTitle: '回执', runState: 'returned', title: 'result.md', sub: 'fan-b' });
  const fanC = makeNode({ id: 'job/fan-c', col: 1, row: 2, kind: 'job', kindTitle: '派单', runState: 'returned', title: 'fan-c', executor: 'Antigravity', model: 'gemini-2.5-pro', effort: '未上报' });
  const resC = makeNode({ id: 'result/fan-c', col: 2, row: 2, kind: 'result', kindTitle: '回执', runState: 'returned', title: 'result.md', sub: 'fan-c' });

  const blockJob = makeNode({ id: 'job/block-step', col: 3, row: 0, kind: 'job', kindTitle: '派单', runState: 'returned', title: 'block-step', executor: 'Antigravity', model: 'gemini-2.5-pro', effort: 'medium' });
  const blockRes = makeNode({ id: 'result/block-step', col: 4, row: 0, kind: 'result', kindTitle: '回执', runState: 'returned', title: 'result.md', sub: 'block-step' });
  const midJob = makeNode({ id: 'job/mid-step', col: 3, row: 1, kind: 'job', kindTitle: '派单', runState: 'returned', title: 'mid-step', executor: 'Codex CLI', model: 'gpt-5.3-codex', effort: 'high' });
  const midRes = makeNode({ id: 'result/mid-step', col: 4, row: 1, kind: 'result', kindTitle: '回执', runState: 'returned', title: 'result.md', sub: 'mid-step' });

  const mergeJob = makeNode({
    id: 'job/merge-step',
    col: 5,
    row: 0,
    kind: 'job',
    kindTitle: '派单',
    runState: 'running',
    active: true,
    title: 'merge-step',
    executor: 'Codex CLI',
    model: 'gpt-5.3-codex',
    effort: 'xhigh',
    preview: '汇总多路并行产物并执行集成验收',
  });

  const crossEdgeId = 'e:"result/fan-a":"job/merge-step":"transfer"#0';
  const adjacentEdgeId = 'e:"result/mid-step":"job/merge-step":"transfer"#0';

  const nodes = [root, fanA, resA, fanB, resB, fanC, resC, blockJob, blockRes, midJob, midRes, mergeJob];
  const edges = [
    makeEdge({ id: 'e:"root":"job/fan-a":"dispatch"#0', from: 'root', to: 'job/fan-a', kind: 'dispatch' }),
    makeEdge({ id: 'e:"root":"job/fan-b":"dispatch"#0', from: 'root', to: 'job/fan-b', kind: 'dispatch' }),
    makeEdge({ id: 'e:"root":"job/fan-c":"dispatch"#0', from: 'root', to: 'job/fan-c', kind: 'dispatch' }),
    makeEdge({ id: 'e:"job/fan-a":"result/fan-a":"result"#0', from: 'job/fan-a', to: 'result/fan-a', kind: 'result' }),
    makeEdge({ id: 'e:"job/fan-b":"result/fan-b":"result"#0', from: 'job/fan-b', to: 'result/fan-b', kind: 'result' }),
    makeEdge({ id: 'e:"job/fan-c":"result/fan-c":"result"#0', from: 'job/fan-c', to: 'result/fan-c', kind: 'result' }),
    makeEdge({ id: 'e:"result/fan-a":"job/block-step":"transfer"#0', from: 'result/fan-a', to: 'job/block-step', kind: 'transfer' }),
    makeEdge({ id: 'e:"job/block-step":"result/block-step":"result"#0', from: 'job/block-step', to: 'result/block-step', kind: 'result' }),
    makeEdge({ id: 'e:"result/fan-b":"job/mid-step":"transfer"#0', from: 'result/fan-b', to: 'job/mid-step', kind: 'transfer' }),
    makeEdge({ id: 'e:"job/mid-step":"result/mid-step":"result"#0', from: 'job/mid-step', to: 'result/mid-step', kind: 'result' }),
    makeEdge({ id: crossEdgeId, from: 'result/fan-a', to: 'job/merge-step', kind: 'transfer', active: true }),
    makeEdge({ id: adjacentEdgeId, from: 'result/mid-step', to: 'job/merge-step', kind: 'transfer', active: true }),
  ];

  return {
    crossEdgeId,
    adjacentEdgeId,
    blockingNodeId: 'job/block-step',
    patch: {
      seq: 1,
      reset: true,
      openScene: true,
      sourceId,
      replay: false,
      emptyTitle: '等待派单记录',
      emptyHint: '点击「新建派单」开始协作',
      upsertNodes: nodes,
      upsertEdges: edges,
      selectedNode: 'job/merge-step',
      selectedEdge: '',
      animating: true,
    },
  };
}

/**
 * Second workflow source (`src-b`) for A -> B -> A viewport memory & stale-response tests.
 */
export function buildSourceBScenario(sourceId = 'src-b'): GraphPatch {
  const root = makeNode({ id: 'root', col: 0, row: 1, kind: 'root', kindTitle: '调度', title: '本机调度', meta: '2 张派单' });
  const inputFile = makeNode({ id: 'file/b-1/0', col: 0, row: 0, kind: 'file', kindTitle: '输入文件', title: '接口规范.md', sub: '输入快照', meta: '2048 B', preview: '# 接口规范' });
  const job1 = makeNode({ id: 'job/b-1', col: 1, row: 0, kind: 'job', kindTitle: '派单', runState: 'failed', title: 'b-1', executor: 'DeepSeek', model: 'deepseek-reasoner', effort: 'high', meta: '失败 · 13:10:02' });
  const err1 = makeNode({ id: 'result/b-1', col: 2, row: 0, kind: 'error', kindTitle: '异常', runState: 'failed', title: '失败', sub: 'b-1', meta: '失败 · 13:10:02', preview: 'exit status 1: permission denied' });
  const tool1 = makeNode({ id: 'step/b-1/0', col: 2, row: 1, kind: 'tool', kindTitle: '工具事件', title: 'run_command', sub: 'b-1', meta: 'done · 13:10:01', preview: 'go test ./...' });
  const q1 = makeNode({ id: 'result/b-2', col: 2, row: 2, kind: 'question', kindTitle: '提问', runState: 'needs_input', title: '提交问题给主 agent', sub: 'b-2', meta: '待主 agent 决定 · 13:11:00', preview: '请确认是否保留旧兼容入口' });

  return {
    seq: 1,
    reset: true,
    openScene: true,
    sourceId,
    replay: false,
    emptyTitle: '等待派单记录',
    emptyHint: '点击「新建派单」开始协作',
    upsertNodes: [root, inputFile, job1, err1, tool1, q1],
    upsertEdges: [
      makeEdge({ id: 'e:"root":"job/b-1":"dispatch"#0', from: 'root', to: 'job/b-1', kind: 'dispatch' }),
      makeEdge({ id: 'e:"file/b-1/0":"job/b-1":"transfer"#0', from: 'file/b-1/0', to: 'job/b-1', kind: 'transfer' }),
      makeEdge({ id: 'e:"job/b-1":"result/b-1":"error"#0', from: 'job/b-1', to: 'result/b-1', kind: 'error' }),
      makeEdge({ id: 'e:"job/b-1":"step/b-1/0":"tool"#0', from: 'job/b-1', to: 'step/b-1/0', kind: 'tool' }),
    ],
    selectedNode: '',
    selectedEdge: '',
    animating: false,
  };
}
