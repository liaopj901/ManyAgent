/**
 * 工作台组件使用的应用级契约。
 *
 * WebView2 线协议由 bridge/types.ts 定义；bridgeAdapter.ts 将它映射为
 * 页面组件需要的命令、事件和投影数据。字段保留 Go 图投影器的语义。
 */

export type HostStatus = 'idle' | 'connecting' | 'ready' | 'error' | 'closed'
export type SnapshotReason = 'initial' | 'reconnect' | 'refresh'
export type SelectionKind = 'node' | 'edge'
export type DetailAction = 'handoff' | 'retry' | 'stop'

export interface Source {
  id: string
  name: string
  path: string
  removed?: boolean
  projectPath?: string
  projectMixed?: boolean
}

export interface Selection {
  kind: SelectionKind
  /** 节点键或稳定边 ID（e:"from":"to":"kind"#n）。 */
  id: string
  sourceId: string
  jobId?: string
  /** 该选择被观察时的回放帧，用于丢弃旧帧的详情回复。 */
  frame?: number
}

export interface ReplayState {
  active: boolean
  playing: boolean
  frame: number
  frameCount: number
  at?: string
  label?: string
}

export interface WorkspaceSummary {
  jobs: number
  running: number
  stopping: number
  nodes: number
  edges: number
  warnings: string[]
}

// ---------------------------------------------------------------------------
// 图投影：字段与 Go 的 graphNodeRecord / graphEdgeRecord 一致。
// ---------------------------------------------------------------------------

export interface Palette {
  accent: string
  headerBg: string
  divider: string
  badgeBg: string
  badgeText: string
  border: string
}

export interface ActiveVisual {
  accent: string
  halo: string
  headerBg: string
  divider: string
  badgeBg: string
  badgeText: string
  metaText: string
  previewFg: string
  miniFill: string
  label: string
  shortLabel: string
  glyph: string
}

export interface MotionSpec {
  edgeRail: string
  flowColor: string
  flowGlow: string
  flowHead: string
  flowGlint: string
  flowSpeed: number
  spinSpeed: number
  subdued: boolean
}

export interface EffortColors {
  fill: string
  border: string
  fg: string
}

export interface StatusStyle {
  color: string
  bold: boolean
  dotted: boolean
}

export interface GraphNode {
  id: string
  /** 卡片中心的世界坐标，沿用 Go 的 Placement 输出。 */
  x: number
  y: number
  col: number
  kind: string
  kindTitle: string
  runState: string
  title: string
  sub: string
  executor: string
  model: string
  modelUnknown: boolean
  effort: string
  effortChip: string
  meta: string
  metaClock: string
  preview: string
  active: boolean
  pal?: Palette
  av?: ActiveVisual
  spec?: MotionSpec
  effortColors?: EffortColors
  statusStyle?: StatusStyle
}

export interface GraphEdge {
  id: string
  from: string
  to: string
  kind: string
  active: boolean
  directSelected: boolean
  connected: boolean
  edgeColor: string
  accent: string
  spec?: MotionSpec
}

/** Go 每轮先发一次完整快照（reset），随后按序发增量。 */
export interface GraphPatch {
  reset?: boolean
  /** Whether the host completed its first successful scan for this source, even when empty. */
  baselineReady?: boolean
  sourceId: string
  replay: boolean
  emptyTitle: string
  emptyHint: string
  upsertNodes?: GraphNode[]
  removeNodes?: string[]
  upsertEdges?: GraphEdge[]
  removeEdges?: string[]
  selectedNode: string
  selectedEdge: string
  animating: boolean
  openScene?: boolean
}

export interface StatePayload {
  revision: number
  sourceId: string
  sources: Source[]
  collapsed: Record<string, boolean>
  summary: WorkspaceSummary
  canDispatch: boolean
  status?: string
}

export interface WorkspaceSnapshot {
  protocolVersion: number
  /** 宿主单调递增的投影修订号；用于诊断和丢弃旧快照。 */
  revision: number
  /** 与切换代次一起回显；A→B→A 时用于丢弃旧 A 的迟到快照。 */
  generation?: number
  sourceId: string
  sources: Source[]
  collapsed: Record<string, boolean>
  graph: GraphPatch
  summary: WorkspaceSummary
  selection: Selection | null
  replay: ReplayState
  canDispatch: boolean
}

// ---------------------------------------------------------------------------
// 详情使用宿主确认后的 Selection，并按需拉取正文。
// ---------------------------------------------------------------------------

export interface DetailMaterial {
  name: string
  size: number
  from?: string
}

export interface DetailMeta {
  executor?: string
  model?: string
  effort?: string
  status?: string
  permission?: string
  started?: string
  duration?: string
  workspace?: string
  sourcePath?: string
  materials?: DetailMaterial[]
  progress?: { done: number; total: number; summary: string }
}

export interface DetailPayload {
  selection: Selection
  title: string
  subtitle?: string
  kind: string
  /** 正文是否可作为安全 Markdown 预览；false 时只能按纯文本展示。 */
  markdown: boolean
  body: string
  meta?: DetailMeta
  actions?: DetailAction[]
}

// ---------------------------------------------------------------------------
// 命令与事件
// ---------------------------------------------------------------------------

export interface Ack {
  accepted: boolean
}

export interface SearchResult {
  hits: string[]
  total: number
}

export type HostCommand =
  | { type: 'host.initialize' }
  | { type: 'source.select'; sourceId: string }
  | { type: 'source.chooseDirectory' }
  | { type: 'source.import'; path: string; name?: string }
  | { type: 'source.rename'; sourceId: string; name: string }
  | { type: 'source.remove'; sourceId: string }
  | { type: 'project.setCollapsed'; projectKey: string; collapsed: boolean }
  | { type: 'search'; query: string; cursor: number }
  | { type: 'locate'; nodeId: string }
  | { type: 'graph.fit' }
  | { type: 'graph.zoom'; factor: number; anchor?: { x: number; y: number } }
  | { type: 'graph.pan'; dx: number; dy: number }
  | { type: 'selection.select'; selection: Selection }
  | { type: 'detail.get'; selection: Selection }
  | { type: 'events.list'; scope: 'workflow' | 'job'; jobId?: string; frame?: number }
  | { type: 'dispatch.context'; mode: 'new' | 'handoff' | 'retry'; attach?: string; jobId?: string }
  | { type: 'replay.enter' }
  | { type: 'replay.play' }
  | { type: 'replay.pause' }
  | { type: 'replay.seek'; frame: number }
  | { type: 'replay.exit' }
  | {
      type: 'dispatch.create'
      agent: string
      workspace: string
      brief: string
      edit: boolean
      attach: string[]
    }
  | { type: 'job.stop'; jobId: string }

export interface HostError {
  code: string
  message: string
  retryable?: boolean
}

export type HostResult<T> =
  | {
      ok: true
      data: T
      requestId?: string
      sourceId?: string
      generation?: number
    }
  | {
      ok: false
      error: HostError
      requestId?: string
      sourceId?: string
      generation?: number
    }

export type HostEvent =
  | { type: 'connection'; status: HostStatus; message?: string }
  | { type: 'snapshot'; snapshot: WorkspaceSnapshot }
  | { type: 'state'; state: StatePayload; sourceId: string; generation?: number }
  | { type: 'graph'; patch: GraphPatch; generation?: number }
  | {
      type: 'selection'
      selection: Selection | null
      sourceId: string
      generation?: number
    }
  | {
      type: 'replay'
      replay: ReplayState
      sourceId: string
      generation?: number
    }
  | { type: 'locate'; nodeId: string; sourceId: string; generation?: number }
  | { type: 'notice'; level: 'info' | 'warning' | 'error'; message: string }

export interface CommandContext {
  sourceId?: string
  generation?: number
}

export interface HostClient {
  /** 建立传输并发出 host.initialize；成功后由调用方请求首次快照。 */
  connect(): Promise<void>
  /** 必须先于 requestSnapshot 调用，重连时订阅保持不变。 */
  subscribe(listener: (event: HostEvent) => void): () => void
  requestSnapshot(reason: SnapshotReason, context?: CommandContext): Promise<WorkspaceSnapshot>
  invoke<T = Ack>(command: HostCommand, context?: CommandContext): Promise<HostResult<T>>
  dispose(): void
}

// ---------------------------------------------------------------------------
// 图组件的挂载契约
// ---------------------------------------------------------------------------

export interface GraphTheme {
  fontFamily: string
  fontSize: {
    nodeTitle: number
    nodeMeta: number
    nodePreview: number
    badge: number
    edge: number
  }
  tone: {
    text: string
    muted: string
    border: string
    surface: string
    canvas: string
    grid: string
    selection: string
    edge: string
    edgeActive: string
  }
  status: Record<string, string>
}

export interface GraphBoardProps {
  sourceId: string
  theme: GraphTheme
  reducedMotion: boolean
  onSelect: (selection: Selection) => void
  onViewport?: (scale: number) => void
  onReady?: () => void
  onError?: (message: string) => void
}

export interface GraphBoardHandle {
  /** 应用一批有序补丁；reset 时清空旧场景。 */
  applyPatch: (patch: GraphPatch) => void
  fit: () => void
  zoom: (factor: number, anchor?: { x: number; y: number }) => void
  locate: (id: string) => void
  pan: (dx: number, dy: number) => void
  /** 当前倍率，供状态栏和缩放按钮显示。 */
  scale: () => number
}

// ---------------------------------------------------------------------------
// 详情、回放与派单组件的挂载契约
// ---------------------------------------------------------------------------

export interface DetailPanelProps {
  selection: Selection
  host: HostClient
  replay: ReplayState
  onClose: () => void
  onAction?: (action: DetailAction, selection: Selection) => void
}

export interface ReplayBarProps {
  replay: ReplayState
  host: HostClient
  sourceId: string
  disabled?: boolean
  onExit: () => void
  onError?: (message: string) => void
}

export interface DispatchPreset {
  attach?: string
  jobId?: string
  mode?: 'new' | 'handoff' | 'retry'
}

export interface DispatchDialogProps {
  open: boolean
  host: HostClient
  sourceId: string
  canDispatch: boolean
  preset?: DispatchPreset
  onClose: () => void
  onSubmitted?: (jobId: string) => void
}
