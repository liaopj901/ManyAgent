import {
  CARD_H,
  CARD_W,
  HALF_CARD_H,
  HALF_CARD_W,
  MANYAGENT_EDGE_TYPE,
  MANYAGENT_NODE_TYPE,
} from './constants';
import {
  computeFocusState,
  computeRoutes,
  edgeFromId,
  edgeToId,
  getEdgeVisualStyle,
  type ComputedRoute,
  type EdgeVisualStyle,
  type FocusState,
  type RoutingResult,
} from './routing';
import type {
  ColumnStageStat,
  GraphEdgeRecord,
  GraphNodeRecord,
  GraphPatch,
  GraphThemeTokens,
  NodeFeedbackEvent,
  NodeFeedbackKind,
  SceneBounds,
} from './types';

export const NODE_FEEDBACK_DURATION_MS: Record<NodeFeedbackKind, number> = {
  'job-added': 780,
  'job-returned': 640,
  'job-needs-input': 740,
  'job-failed': 740,
};

export interface G6NodePayload {
  id: string;
  type: string;
  style: {
    x: number;
    y: number;
    size: [number, number];
    zIndex: number;
  };
  data: {
    record: GraphNodeRecord;
    focused: boolean;
    directSelected: boolean;
    edgeEndpointRole: '' | 'source' | 'target' | 'both';
    hovered: boolean;
    animating: boolean;
    replay: boolean;
    reducedMotion: boolean;
    pageHidden: boolean;
    feedback: NodeFeedbackEvent | null;
    scale: number;
    dataVersion: number;
    theme: GraphThemeTokens;
  };
}

export interface G6EdgePayload {
  id: string;
  source: string;
  target: string;
  type: string;
  style: {
    zIndex: number;
  };
  data: {
    record: GraphEdgeRecord;
    route: ComputedRoute;
    visual: EdgeVisualStyle;
    animating: boolean;
    replay: boolean;
    scale: number;
    dataVersion: number;
    theme: GraphThemeTokens;
  };
}

export interface GraphMutationBatch {
  reset: boolean;
  openScene: boolean;
  sourceChanged: boolean;
  previousSourceId: string;
  sourceId: string;
  generation: number;
  removeEdgeIds: string[];
  removeNodeIds: string[];
  addNodes: G6NodePayload[];
  updateNodes: G6NodePayload[];
  addEdges: G6EdgePayload[];
  updateEdges: G6EdgePayload[];
  fullNodes: G6NodePayload[];
  fullEdges: G6EdgePayload[];
  hasGraphChanges: boolean;
}

export function computeSceneBounds(nodes: readonly GraphNodeRecord[]): SceneBounds | null {
  if (nodes.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    if (n.x - HALF_CARD_W < minX) minX = n.x - HALF_CARD_W;
    if (n.y - HALF_CARD_H < minY) minY = n.y - HALF_CARD_H;
    if (n.x + HALF_CARD_W > maxX) maxX = n.x + HALF_CARD_W;
    if (n.y + HALF_CARD_H > maxY) maxY = n.y + HALF_CARD_H;
  }
  return {
    minX,
    minY,
    maxX,
    maxY,
    width: Math.max(1, maxX - minX),
    height: Math.max(1, maxY - minY),
  };
}

export function computeColumnStageStats(
  nodes: readonly GraphNodeRecord[],
  replay: boolean
): ColumnStageStat[] {
  const layers = new Map<
    number,
    { col: number; total: number; running: number; stopping: number }
  >();
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    let entry = layers.get(n.col);
    if (!entry) {
      entry = { col: n.col, total: 0, running: 0, stopping: 0 };
      layers.set(n.col, entry);
    }
    entry.total++;
    if (n.kind === 'job') {
      if (n.runState === 'stopping') entry.stopping++;
      else if (n.runState === 'running') entry.running++;
    }
  }

  const cols = Array.from(layers.values()).sort((a, b) => a.col - b.col);
  return cols.map((v) => {
    let label = '产物与交互';
    let shortLabel = '产物';
    let dotCol = '#059669';
    if (v.col === 0) {
      label = '调度入口';
      shortLabel = '入口';
      dotCol = '#0d9488';
    } else if (v.col % 2 === 1) {
      const layerNum = (v.col + 1) / 2;
      label = `第 ${layerNum} 层派单`;
      shortLabel = `第${layerNum}层`;
      dotCol = '#2563eb';
    }

    let pillBg = '#e9eef5';
    let pillBorder = '#d6dfe9';
    let pillText = '#475569';
    let longStatus = '';
    let shortStatus = '';

    if (v.running > 0 || v.stopping > 0) {
      dotCol = '#1d4ed8';
      pillBg = '#e2edfe';
      pillBorder = '#93c5fd';
      pillText = '#1e40af';
    }
    if (replay && v.running > 0) {
      dotCol = '#4f46e5';
      pillBg = '#eef2ff';
      pillBorder = '#a5b4fc';
      pillText = '#3730a3';
      longStatus = `${v.running} 回放执行中`;
      shortStatus = `${v.running}回`;
    } else if (v.running > 0 && v.stopping > 0) {
      longStatus = `${v.running} 执行中 · ${v.stopping} 停止中`;
      shortStatus = `${v.running}执/${v.stopping}停`;
    } else if (v.running > 0) {
      longStatus = `${v.running} 执行中`;
      shortStatus = `${v.running}执`;
    } else if (v.stopping > 0) {
      dotCol = '#d97706';
      pillBg = '#fef4d8';
      pillBorder = '#fcd34d';
      pillText = '#92400e';
      longStatus = `${v.stopping} 停止中`;
      shortStatus = `${v.stopping}停`;
    }

    let longTitle = `${label} · ${v.total}`;
    let shortTitle = `${shortLabel}·${v.total}`;
    let minTitle = String(v.total);
    if (shortStatus) {
      longTitle += `（${longStatus}）`;
      shortTitle += ` ${shortStatus}`;
      minTitle = shortStatus;
    }

    return {
      col: v.col,
      total: v.total,
      running: v.running,
      stopping: v.stopping,
      longTitle,
      shortTitle,
      minTitle,
      dotCol,
      pillBg,
      pillBorder,
      pillText,
    };
  });
}

function normalizeEdge(edge: GraphEdgeRecord): GraphEdgeRecord {
  const from = edgeFromId(edge);
  const to = edgeToId(edge);
  if (edge.from === from && edge.to === to && edge.source === from && edge.target === to) {
    return edge;
  }
  return {
    ...edge,
    from,
    to,
    source: from,
    target: to,
  };
}

/**
 * Authoritative client-side projection store for the G6 topology board.
 * Owns ordered patch application, stable ID/coordinate retention, focus resolution,
 * deterministic routing recomputation, and strict G6 mutation ordering
 * (remove edges -> remove nodes -> add/update nodes -> add/update edges).
 */
export class GraphStore {
  sourceId = '';
  generation = 0;
  lastAppliedSeq = -1;
  replay = false;
  emptyTitle = '还没有对话';
  emptyHint = '点击左侧「＋ 目录」导入派单记录';
  selectedNode = '';
  selectedEdge = '';
  hoveredNode = '';
  hoveredEdge = '';
  hostAnimating = false;
  reducedMotion = false;
  pageHidden = false;
  dataVersion = 0;

  readonly nodeMap = new Map<string, GraphNodeRecord>();
  readonly edgeMap = new Map<string, GraphEdgeRecord>();
  /** 仅针对实时增量新增任务或终态跃迁生成的一次性反馈令牌。 */
  readonly activeFeedbacks = new Map<string, NodeFeedbackEvent>();
  /** Set after the host finishes its first source scan, even when the result is empty. */
  private sourceBaselineReady = false;
  private feedbackSeq = 0;

  nodeList: GraphNodeRecord[] = [];
  edgeList: GraphEdgeRecord[] = [];
  activeEdges: GraphEdgeRecord[] = [];
  hasActiveNodes = false;
  sceneBounds: SceneBounds | null = null;
  columnStats: ColumnStageStat[] = [];
  routing: RoutingResult = {
    routes: new Map(),
    stats: {
      edgeCount: 0,
      crossColumnCount: 0,
      cardCollisionCount: 0,
      maxFanOut: 0,
      maxFanIn: 0,
    },
  };

  /** IDs currently materialized in the G6 Graph instance. */
  private readonly materializedNodeIds = new Set<string>();
  private readonly materializedEdgeIds = new Set<string>();

  get hasScene(): boolean {
    return this.nodeList.length > 0;
  }

  get effectiveAnimating(): boolean {
    return this.hostAnimating && this.hasActiveNodes && !this.reducedMotion && !this.pageHidden;
  }

  /**
   * 一次性事件反馈不依赖 hostAnimating：最后一个运行节点结束时 hostAnimating 已变为 false，
   * 但仍须在非减少动态效果且页面可见时播放本次交回/异常反馈。
   */
  get feedbackAllowed(): boolean {
    return !this.reducedMotion && !this.pageHidden;
  }

  clearFeedbacks(): void {
    this.activeFeedbacks.clear();
  }

  private nowMs(): number {
    return typeof performance !== 'undefined' ? performance.now() : Date.now();
  }

  private pruneExpiredFeedbacks(now: number): void {
    for (const [id, ev] of this.activeFeedbacks.entries()) {
      if (now >= ev.expiresAt) {
        this.activeFeedbacks.delete(id);
      }
    }
  }

  private triggerFeedback(nodeId: string, kind: NodeFeedbackKind, now: number): void {
    this.feedbackSeq += 1;
    this.activeFeedbacks.set(nodeId, {
      kind,
      token: this.feedbackSeq,
      expiresAt: now + NODE_FEEDBACK_DURATION_MS[kind],
    });
  }

  private getActiveFeedback(nodeId: string, now: number): NodeFeedbackEvent | null {
    if (!this.feedbackAllowed) return null;
    const ev = this.activeFeedbacks.get(nodeId);
    if (!ev) return null;
    if (now >= ev.expiresAt) {
      this.activeFeedbacks.delete(nodeId);
      return null;
    }
    return ev;
  }

  private rebuildDerived(): void {
    this.nodeList = Array.from(this.nodeMap.values());
    this.edgeList = Array.from(this.edgeMap.values());

    let activeCount = 0;
    for (let i = 0; i < this.nodeList.length; i++) {
      if (this.nodeList[i].active) activeCount++;
    }
    this.hasActiveNodes = activeCount > 0;

    const activeEdges: GraphEdgeRecord[] = [];
    for (let i = 0; i < this.edgeList.length; i++) {
      if (this.edgeList[i].active) activeEdges.push(this.edgeList[i]);
    }
    this.activeEdges = activeEdges;

    this.sceneBounds = computeSceneBounds(this.nodeList);
    this.columnStats = computeColumnStageStats(this.nodeList, this.replay);

    if (this.hoveredNode && !this.nodeMap.has(this.hoveredNode)) {
      this.hoveredNode = '';
    }
    if (this.hoveredEdge && !this.edgeMap.has(this.hoveredEdge)) {
      this.hoveredEdge = '';
    }
    if (this.selectedNode && !this.nodeMap.has(this.selectedNode)) {
      this.selectedNode = '';
    }
    if (this.selectedEdge && !this.edgeMap.has(this.selectedEdge)) {
      this.selectedEdge = '';
    }

    this.routing = computeRoutes(this.nodeList, this.edgeList);
    this.dataVersion++;
  }

  getFocusState(): FocusState {
    return computeFocusState({
      nodeMap: this.nodeMap,
      edgeMap: this.edgeMap,
      edgeList: this.edgeList,
      hoveredEdge: this.hoveredEdge,
      hoveredNode: this.hoveredNode,
      selectedEdge: this.selectedEdge,
      selectedNode: this.selectedNode,
    });
  }

  buildNodePayload(
    record: GraphNodeRecord,
    focus: FocusState,
    scale: number,
    theme: GraphThemeTokens
  ): G6NodePayload {
    const directSelected = record.id === this.selectedNode && !this.selectedEdge;
    let selectedEndpoint = false;
    if (this.selectedEdge) {
      const selEdge = this.edgeMap.get(this.selectedEdge);
      if (selEdge && (selEdge.from === record.id || selEdge.to === record.id)) {
        selectedEndpoint = true;
      }
    }
    const focused = directSelected || selectedEndpoint;
    const hovered = record.id === this.hoveredNode;
    const edgeEndpointRole = focus.endpointNodes.get(record.id) ?? '';
    const zIndex = hovered ? 16 : focused ? 15 : record.active ? 13 : 12;

    const now = this.nowMs();
    return {
      id: record.id,
      type: MANYAGENT_NODE_TYPE,
      style: {
        x: record.x,
        y: record.y,
        size: [CARD_W, CARD_H],
        zIndex,
      },
      data: {
        record,
        focused,
        directSelected,
        edgeEndpointRole,
        hovered,
        animating: Boolean(record.active && this.effectiveAnimating),
        replay: this.replay,
        reducedMotion: this.reducedMotion,
        pageHidden: this.pageHidden,
        feedback: this.getActiveFeedback(record.id, now),
        scale,
        dataVersion: this.dataVersion,
        theme,
      },
    };
  }

  buildEdgePayload(
    record: GraphEdgeRecord,
    route: ComputedRoute,
    focus: FocusState,
    scale: number,
    theme: GraphThemeTokens
  ): G6EdgePayload {
    const dense = this.edgeList.length >= 10;
    const visual = getEdgeVisualStyle(record, route, focus, scale, dense, theme);
    return {
      id: record.id,
      source: record.from,
      target: record.to,
      type: MANYAGENT_EDGE_TYPE,
      style: {
        zIndex: visual.zIndex,
      },
      data: {
        record,
        route,
        visual,
        animating: Boolean(record.active && this.effectiveAnimating),
        replay: this.replay,
        scale,
        dataVersion: this.dataVersion,
        theme,
      },
    };
  }

  /**
   * Applies an ordered `GraphPatch` and produces a single-batch G6 mutation plan.
   * Returns `null` if the patch is stale (out-of-order seq/generation).
   */
  applyPatch(
    patch: GraphPatch,
    scale: number,
    theme: GraphThemeTokens
  ): GraphMutationBatch | null {
    if (!patch || typeof patch !== 'object') return null;

    const incomingSource = typeof patch.sourceId === 'string' ? patch.sourceId : this.sourceId;
    const sourceChanged = Boolean(patch.reset) || incomingSource !== this.sourceId;

    if (
      !sourceChanged &&
      typeof patch.seq === 'number' &&
      Number.isFinite(patch.seq) &&
      patch.seq <= this.lastAppliedSeq
    ) {
      return null;
    }

    const previousSourceId = this.sourceId;
    const isReset = Boolean(patch.reset);
    const wasReplay = this.replay;
    const hadBaseline = this.sourceBaselineReady;
    const prevNodes = new Map(this.nodeMap);

    if (isReset) {
      this.generation++;
      this.lastAppliedSeq = typeof patch.seq === 'number' ? patch.seq : -1;
      this.nodeMap.clear();
      this.edgeMap.clear();
      this.activeFeedbacks.clear();
      this.sourceBaselineReady = false;
      this.hoveredNode = '';
      this.hoveredEdge = '';
      this.selectedNode = '';
      this.selectedEdge = '';
    } else if (typeof patch.seq === 'number' && Number.isFinite(patch.seq)) {
      this.lastAppliedSeq = patch.seq;
    }

    if (sourceChanged) {
      this.activeFeedbacks.clear();
      this.sourceBaselineReady = false;
    }

    this.sourceId = incomingSource;
    if (typeof patch.replay === 'boolean') this.replay = patch.replay;
    if (typeof patch.emptyTitle === 'string') this.emptyTitle = patch.emptyTitle;
    if (typeof patch.emptyHint === 'string') this.emptyHint = patch.emptyHint;
    if (typeof patch.animating === 'boolean') this.hostAnimating = patch.animating;

    const explicitRemoveEdgeIds = new Set<string>();
    const explicitRemoveNodeIds = new Set<string>();

    // 1. Remove edges first.
    if (Array.isArray(patch.removeEdges)) {
      for (let i = 0; i < patch.removeEdges.length; i++) {
        const id = patch.removeEdges[i];
        if (this.edgeMap.delete(id)) {
          explicitRemoveEdgeIds.add(id);
        }
      }
    }

    // 2. Remove nodes second, automatically detaching any dangling edges referencing removed nodes.
    if (Array.isArray(patch.removeNodes)) {
      for (let i = 0; i < patch.removeNodes.length; i++) {
        const nodeId = patch.removeNodes[i];
        if (this.nodeMap.delete(nodeId)) {
          explicitRemoveNodeIds.add(nodeId);
        }
      }
      if (explicitRemoveNodeIds.size > 0) {
        for (const [edgeId, edge] of this.edgeMap.entries()) {
          if (explicitRemoveNodeIds.has(edge.from) || explicitRemoveNodeIds.has(edge.to)) {
            this.edgeMap.delete(edgeId);
            explicitRemoveEdgeIds.add(edgeId);
          }
        }
      }
    }

    // 3. Upsert nodes third (preserving stable IDs and Go center coordinates).
    const now = this.nowMs();
    this.pruneExpiredFeedbacks(now);
    for (const removedId of explicitRemoveNodeIds) {
      this.activeFeedbacks.delete(removedId);
    }

    // 仅在已完成基线加载的实时视图里检测增量变化；首次加载、切源（含两段式空重置 + openScene）、
    // 回放进出/拖动、减少动态效果或页面隐藏时绝不触发一次性反馈。
    const canDetectLiveFeedback =
      !isReset &&
      !sourceChanged &&
      (!Boolean(patch.openScene) || hadBaseline) &&
      hadBaseline &&
      !wasReplay &&
      !this.replay &&
      this.feedbackAllowed;

    if (this.replay || !this.feedbackAllowed) {
      this.activeFeedbacks.clear();
    }

    if (Array.isArray(patch.upsertNodes)) {
      for (let i = 0; i < patch.upsertNodes.length; i++) {
        const n = patch.upsertNodes[i];
        if (!n || !n.id) continue;
        this.nodeMap.set(n.id, n);
        explicitRemoveNodeIds.delete(n.id);

        if (canDetectLiveFeedback && n.kind === 'job') {
          const prev = prevNodes.get(n.id);
          if (!prev) {
            this.triggerFeedback(n.id, 'job-added', now);
          } else if (prev.runState !== n.runState) {
            if (n.runState === 'returned') {
              this.triggerFeedback(n.id, 'job-returned', now);
            } else if (n.runState === 'needs_input') {
              this.triggerFeedback(n.id, 'job-needs-input', now);
            } else if (n.runState === 'failed') {
              this.triggerFeedback(n.id, 'job-failed', now);
            }
          }
        }
      }
    }

    if (typeof patch.baselineReady === 'boolean') {
      this.sourceBaselineReady = patch.baselineReady;
    } else if (this.nodeMap.size > 0) {
      // Older bridges do not send baselineReady, so a populated snapshot remains a safe fallback.
      this.sourceBaselineReady = true;
    }

    // 4. Upsert edges fourth (mapping from/to -> source/target, skipping edges missing endpoints).
    if (Array.isArray(patch.upsertEdges)) {
      for (let i = 0; i < patch.upsertEdges.length; i++) {
        const raw = patch.upsertEdges[i];
        if (!raw || !raw.id) continue;
        const normalized = normalizeEdge(raw);
        if (!this.nodeMap.has(normalized.from) || !this.nodeMap.has(normalized.to)) {
          continue;
        }
        this.edgeMap.set(normalized.id, normalized);
        explicitRemoveEdgeIds.delete(normalized.id);
      }
    }

    if (typeof patch.selectedNode === 'string') {
      this.selectedNode = patch.selectedNode;
    }
    if (typeof patch.selectedEdge === 'string') {
      this.selectedEdge = patch.selectedEdge;
    }

    this.rebuildDerived();
    return this.buildMutationBatch({
      reset: isReset,
      openScene: Boolean(patch.openScene),
      sourceChanged,
      previousSourceId,
      scale,
      theme,
    });
  }

  /**
   * Produces a visual-refresh batch after focus/hover/selection/animating/scale changes
   * without altering topology coordinates.
   */
  buildRefreshBatch(scale: number, theme: GraphThemeTokens): GraphMutationBatch {
    this.dataVersion++;
    return this.buildMutationBatch({
      reset: false,
      openScene: false,
      sourceChanged: false,
      previousSourceId: this.sourceId,
      scale,
      theme,
    });
  }

  private buildMutationBatch(opts: {
    reset: boolean;
    openScene: boolean;
    sourceChanged: boolean;
    previousSourceId: string;
    scale: number;
    theme: GraphThemeTokens;
  }): GraphMutationBatch {
    const focus = this.getFocusState();

    // Compute exact removals against what is currently materialized in G6.
    const removeEdgeIds: string[] = [];
    const removeNodeIds: string[] = [];

    if (!opts.reset) {
      for (const edgeId of this.materializedEdgeIds) {
        if (!this.edgeMap.has(edgeId)) {
          removeEdgeIds.push(edgeId);
        }
      }
      for (const nodeId of this.materializedNodeIds) {
        if (!this.nodeMap.has(nodeId)) {
          removeNodeIds.push(nodeId);
        }
      }
    }

    const addNodes: G6NodePayload[] = [];
    const updateNodes: G6NodePayload[] = [];
    const fullNodes: G6NodePayload[] = [];

    for (let i = 0; i < this.nodeList.length; i++) {
      const payload = this.buildNodePayload(this.nodeList[i], focus, opts.scale, opts.theme);
      fullNodes.push(payload);
      if (opts.reset || !this.materializedNodeIds.has(payload.id)) {
        addNodes.push(payload);
      } else {
        updateNodes.push(payload);
      }
    }

    const addEdges: G6EdgePayload[] = [];
    const updateEdges: G6EdgePayload[] = [];
    const fullEdges: G6EdgePayload[] = [];

    for (let i = 0; i < this.edgeList.length; i++) {
      const edge = this.edgeList[i];
      const route = this.routing.routes.get(edge.id);
      if (!route) continue;
      if (!this.nodeMap.has(edge.from) || !this.nodeMap.has(edge.to)) continue;
      const payload = this.buildEdgePayload(edge, route, focus, opts.scale, opts.theme);
      fullEdges.push(payload);
      if (opts.reset || !this.materializedEdgeIds.has(payload.id)) {
        addEdges.push(payload);
      } else {
        updateEdges.push(payload);
      }
    }

    // Update materialized tracker to match the post-batch G6 state.
    if (opts.reset) {
      this.materializedEdgeIds.clear();
      this.materializedNodeIds.clear();
    } else {
      for (let i = 0; i < removeEdgeIds.length; i++) {
        this.materializedEdgeIds.delete(removeEdgeIds[i]);
      }
      for (let i = 0; i < removeNodeIds.length; i++) {
        this.materializedNodeIds.delete(removeNodeIds[i]);
      }
    }
    for (let i = 0; i < fullNodes.length; i++) {
      this.materializedNodeIds.add(fullNodes[i].id);
    }
    for (let i = 0; i < fullEdges.length; i++) {
      this.materializedEdgeIds.add(fullEdges[i].id);
    }

    const hasGraphChanges =
      opts.reset ||
      removeEdgeIds.length > 0 ||
      removeNodeIds.length > 0 ||
      addNodes.length > 0 ||
      updateNodes.length > 0 ||
      addEdges.length > 0 ||
      updateEdges.length > 0;

    return {
      reset: opts.reset,
      openScene: opts.openScene,
      sourceChanged: opts.sourceChanged,
      previousSourceId: opts.previousSourceId,
      sourceId: this.sourceId,
      generation: this.generation,
      removeEdgeIds,
      removeNodeIds,
      addNodes,
      updateNodes,
      addEdges,
      updateEdges,
      fullNodes,
      fullEdges,
      hasGraphChanges,
    };
  }

  /** Clears materialized ID tracking (e.g. if the G6 instance is recreated after DPR change). */
  resetMaterializedTracking(): void {
    this.materializedEdgeIds.clear();
    this.materializedNodeIds.clear();
  }
}

/**
 * Serializes asynchronous G6 render/draw calls so rapid patches, replay scrubs, and
 * A -> B -> A source switches never race or apply stale post-draw side effects.
 * Multiple enqueued tasks while a draw is in flight are coalesced into a single follow-up draw.
 */
export class AsyncRenderScheduler {
  private running = false;
  private disposed = false;
  private pendingFn: (() => Promise<void> | void) | null = null;
  private currentGeneration = 0;
  private drawCount = 0;

  get isRunning(): boolean {
    return this.running;
  }

  get generation(): number {
    return this.currentGeneration;
  }

  get completedDraws(): number {
    return this.drawCount;
  }

  bumpGeneration(): number {
    this.currentGeneration++;
    return this.currentGeneration;
  }

  isCurrent(gen: number): boolean {
    return !this.disposed && gen === this.currentGeneration;
  }

  enqueue(fn: () => Promise<void> | void): Promise<void> {
    if (this.disposed) return Promise.resolve();
    this.pendingFn = fn;
    if (this.running) {
      return Promise.resolve();
    }
    return this.drain();
  }

  private async drain(): Promise<void> {
    this.running = true;
    try {
      while (!this.disposed && this.pendingFn) {
        const next = this.pendingFn;
        this.pendingFn = null;
        await next();
        if (!this.disposed) {
          this.drawCount++;
        }
      }
    } finally {
      this.running = false;
    }
  }

  dispose(): void {
    this.disposed = true;
    this.pendingFn = null;
    this.currentGeneration++;
  }
}
