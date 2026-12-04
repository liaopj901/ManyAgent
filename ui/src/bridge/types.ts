/**
 * ManyAgent 桌面宿主 ↔ 整窗前端的权威协议类型。
 *
 * 线上格式是 JSON，字段名即 Go 结构体的 json 标签，两边必须逐字一致：
 *   - 图投影：graph_projection_windows.go 的 graphNodeRecord / graphEdgeRecord / graphPatchPayload
 *   - 宿主信封：ui_host_windows.go 的 hostEnvelope
 *   - 命令载荷：ui_commands_windows.go 的 *Cmd 结构
 * 改任何一方都要同步改另一方；类型检查发现不了 JSON 标签的漂移，
 * Go 侧的 TestBridgeProtocolMatchesTypes 用反射核对字段名。
 *
 * 三条不变量，所有消费方都可以依赖：
 *   1. 每条宿主消息带 seq，按发送顺序递增；补丁按 seq 应用即可与宿主状态一致。
 *   2. 每条命令的响应回显同一个 requestId。没有 requestId 的响应不存在。
 *   3. 工作流相关的响应与事件带 sourceId 和 generation。A→B→A 时 generation
 *      已经不同，前端据此丢弃旧 A 的迟到结果。
 */

export const PROTOCOL_VERSION = 1 as const

/** 宿主给前端的每条消息。seq 严格递增。 */
export interface HostEnvelope<T = unknown> {
  /** 线上是数字 1。 */
  v: number
  seq: number
  kind: 'result' | 'graph' | 'state' | 'selection' | 'replay' | 'locate' | 'notice'
  /** 与触发它的命令 requestId 相同；宿主主动推送时为空。 */
  requestId?: string
  sourceId?: string
  /**
   * 来源切换代次，总是存在（首次切源前为 0）。不要用是否存在来判断新旧，
   * 用数值是否等于前端当前代次。
   */
  generation: number
  payload: T
}

/** 前端给宿主的每条命令。type 决定 payload 的形状。 */
export interface ClientEnvelope<T = unknown> {
  type: ClientCommandType
  /** 调用方生成的唯一标识；宿主在响应里原样回显。 */
  requestId: string
  /** 发出命令时前端认为的来源与代次。与宿主当前值不符即返回 stale-source。 */
  sourceId?: string
  generation?: number
  payload?: T
}

// ---------------------------------------------------------------------------
// 基础数据
// ---------------------------------------------------------------------------

export type HostStatus = 'idle' | 'connecting' | 'ready' | 'error' | 'closed'
export type SnapshotReason = 'initial' | 'reconnect' | 'refresh'
export type SelectionKind = 'node' | 'edge'
export type DetailAction = 'handoff' | 'retry' | 'stop'
export type AgentId = 'claude' | 'agy' | 'codex' | 'deepseek'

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
  /** 节点键（job/<id>、result/<id>、file/<id>/<n>、step/<id>/<n>、root）或稳定边 ID。 */
  id: string
  sourceId: string
  jobId?: string
  /** 该选择被宿主确认时的回放帧；非回放时为 0。 */
  frame?: number
}

export interface ReplayState {
  active: boolean
  playing: boolean
  frame: number
  frameCount: number
  /** 当前帧事件的本地时刻 HH:MM:SS。 */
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
// 图投影：只含绘图所需字段，绝不携带任务或回执长文。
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
  /** 卡片中心的世界坐标，沿用 Go Placement 的输出。 */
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
  /** 所属任务 ID；root 为空串。按任务筛选、高亮与预取详情时直接用它，不必解析 id。 */
  jobId: string
  effort: string
  effortChip: string
  meta: string
  metaClock: string
  preview: string
  active: boolean
  pal: Palette
  av: ActiveVisual
  spec: MotionSpec
  effortColors: EffortColors
  statusStyle: StatusStyle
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
  spec: MotionSpec
}

/**
 * 图补丁。reset 为 true 时 upsert* 即完整场景，前端先清空再应用；
 * 否则是相对上一条已应用补丁的增量。先删边再删点，先加点再加边。
 */
export interface GraphPatch {
  reset?: boolean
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
  /** 本来源本轮首次出现节点：图组件可在此刻取景，之后保留用户视口。 */
  openScene?: boolean
}

/** host.initialize 的返回：一轮完整状态。 */
export interface WorkspaceSnapshot {
  protocolVersion: typeof PROTOCOL_VERSION
  /** 宿主状态修订号，每次状态变化加一；仅用于诊断。 */
  revision: number
  generation: number
  sourceId: string
  sources: Source[]
  /** 项目分组折叠状态，键是 Go projectHeader 的稳定键。 */
  collapsed: Record<string, boolean>
  /** 当前完整场景，reset 恒为 true。 */
  graph: GraphPatch
  summary: WorkspaceSummary
  selection: Selection | null
  replay: ReplayState
  canDispatch: boolean
  workspace: string
  status: string
}

export interface StatePayload {
  revision: number
  sourceId: string
  sources: Source[]
  collapsed: Record<string, boolean>
  summary: WorkspaceSummary
  canDispatch: boolean
  status: string
}

// ---------------------------------------------------------------------------
// 详情：按需读取，正文只出现在这里。
// ---------------------------------------------------------------------------

export interface DetailMaterial {
  name: string
  size: number
  from?: string
}

export interface DetailProgress {
  phase: string
  done: number
  total: number
  finished: number
  failed: number
  summary: string
}

export interface DetailMeta {
  jobId?: string
  kind?: string
  runState?: string
  status?: string
  stopping?: boolean
  /** 执行者显示名，如 Codex CLI。 */
  executor?: string
  model?: string
  modelUnknown?: boolean
  modelSource?: string
  effort?: string
  effortSource?: string
  /** 交接边：上游回执的生产模型与强度证据。 */
  senderModel?: string
  senderModelSource?: string
  senderEffort?: string
  senderEffortSource?: string
  /** 交接边两端的显示名。 */
  fromTitle?: string
  toTitle?: string
  permission?: string
  coordinator?: string
  startedAt?: string
  updatedAt?: string
  started?: string
  duration?: string
  workspace?: string
  sourcePath?: string
  materials?: DetailMaterial[]
  progress?: DetailProgress
}

export interface DetailPayload {
  selection: Selection
  /** 面板顶部标题，如「材料交接 · 交互详情」。 */
  title: string
  /** 节点或边的显示名。 */
  name: string
  subtitle?: string
  kind: string
  /** 正文能否按安全 Markdown 预览；false 时只能按纯文本展示。 */
  markdown: boolean
  /** 原文：复制与原文视图使用它，永远是未经加工的落盘内容。 */
  body: string
  /** 可展示的预览正文（工具事件解包后）；缺省等于 body。 */
  preview?: string
  meta?: DetailMeta
  actions?: DetailAction[]
}

// ---------------------------------------------------------------------------
// 执行记录与回放
// ---------------------------------------------------------------------------

export interface ActivityItem {
  at: string
  key: string
  label: string
  job: string
  agent: string
  /** dispatch / material / model / plan / tool / result / error。 */
  kind: string
  stage: string
  call?: string
  action: string
  effort?: string
  meta?: string
  /** 仅选中事件时由宿主读取；列表请求不带正文。 */
  detail?: string
}

export interface EventsListResult {
  /** 按时间倒序（最新在前），与原生表格一致。 */
  items: ActivityItem[]
  scopeSummary: string
  title: string
  replay: boolean
  frame?: number
  frameCount?: number
  frameAt?: string
}

export interface ReplayEvent {
  at: string
  key: string
  label: string
  job: string
  kind: string
}

/** replay.enter 的返回：完整时间线，供回放条显示刻度。 */
export interface ReplayTimeline {
  replay: ReplayState
  events: ReplayEvent[]
}

// ---------------------------------------------------------------------------
// 派单
// ---------------------------------------------------------------------------

export interface SearchResult {
  hits: string[]
  total: number
}

export interface ReturnedJobOption {
  id: string
  agent: string
  model: string
  workspace: string
}

export interface DispatchJobSeed {
  id: string
  agent: string
  workspace: string
  /** 去掉派工器指令头之后的用户简报，作为重试表单的初始正文。 */
  brief: string
  edit: boolean
  status: string
}

export interface DispatchContextResult {
  mode: 'new' | 'handoff' | 'retry'
  sourceName: string
  defaultWorkspace: string
  returnedJobs: ReturnedJobOption[]
  handoffJob?: DispatchJobSeed
  retryJob?: DispatchJobSeed
}

export interface DispatchResult {
  /** 新建任务目录名。 */
  id: string
}

export interface ChooseDirectoryResult {
  /** 用户取消时为空串。 */
  path: string
}

export interface Ack {
  accepted: boolean
}

// ---------------------------------------------------------------------------
// 命令：前端 → 宿主
// ---------------------------------------------------------------------------

interface CommandBase {
  type: string
}

export interface InitializeCmd extends CommandBase {
  type: 'host.initialize'
  reason: SnapshotReason
}
export interface SelectSourceCmd extends CommandBase {
  type: 'source.select'
  sourceId: string
}
/** 打开系统目录选择框。宿主窗口线程处理；取消返回空 path，不算失败。 */
export interface ChooseDirectoryCmd extends CommandBase {
  type: 'source.chooseDirectory'
}
export interface ImportSourceCmd extends CommandBase {
  type: 'source.import'
  path: string
  name?: string
}
export interface RenameSourceCmd extends CommandBase {
  type: 'source.rename'
  sourceId: string
  name: string
}
export interface RemoveSourceCmd extends CommandBase {
  type: 'source.remove'
  sourceId: string
}
export interface SetCollapsedCmd extends CommandBase {
  type: 'project.setCollapsed'
  projectKey: string
  collapsed: boolean
}
export interface SearchCmd extends CommandBase {
  type: 'search'
  query: string
}
/**
 * 定位节点。宿主先选中并（必要时）投影该节点，再发新图和 locate；
 * 前端只需发这一条命令，不要自己移动视口。
 */
export interface LocateCmd extends CommandBase {
  type: 'locate'
  nodeId: string
}
export interface SelectCmd extends CommandBase {
  type: 'selection.select'
  selection: Selection
}
export interface GetDetailCmd extends CommandBase {
  type: 'detail.get'
  selection: Selection
}
export interface ListEventsCmd extends CommandBase {
  type: 'events.list'
  scope: 'workflow' | 'job'
  jobId?: string
}
export interface EnterReplayCmd extends CommandBase {
  type: 'replay.enter'
}
export interface PlayReplayCmd extends CommandBase {
  type: 'replay.play'
}
export interface PauseReplayCmd extends CommandBase {
  type: 'replay.pause'
}
export interface SeekReplayCmd extends CommandBase {
  type: 'replay.seek'
  frame: number
}
export interface ExitReplayCmd extends CommandBase {
  type: 'replay.exit'
}
export interface DispatchContextCmd extends CommandBase {
  type: 'dispatch.context'
  mode: 'new' | 'handoff' | 'retry'
  /** handoff / retry 的目标任务。 */
  jobId?: string
}
export interface CreateDispatchCmd extends CommandBase {
  type: 'dispatch.create'
  agent: AgentId
  workspace: string
  brief: string
  edit: boolean
  /** 随单发送的上游任务 ID；每一项必须已有成功回执。 */
  attach: string[]
}
export interface StopJobCmd extends CommandBase {
  type: 'job.stop'
  jobId: string
}

/**
 * 宿主处理的全部命令。
 *
 * 视口命令（graph.fit / zoom / pan）不在这里：它们由图组件在本地完成，
 * 不经过宿主，避免一次缩放跨一次消息桥再回来。
 */
export type HostCommand =
  | InitializeCmd
  | SelectSourceCmd
  | ChooseDirectoryCmd
  | ImportSourceCmd
  | RenameSourceCmd
  | RemoveSourceCmd
  | SetCollapsedCmd
  | SearchCmd
  | LocateCmd
  | SelectCmd
  | GetDetailCmd
  | ListEventsCmd
  | EnterReplayCmd
  | PlayReplayCmd
  | PauseReplayCmd
  | SeekReplayCmd
  | ExitReplayCmd
  | DispatchContextCmd
  | CreateDispatchCmd
  | StopJobCmd

export type ClientCommandType = HostCommand['type']

/** 每种命令成功时的载荷类型。 */
export interface CommandResults {
  'host.initialize': WorkspaceSnapshot
  'source.select': Ack
  'source.chooseDirectory': ChooseDirectoryResult
  'source.import': Ack
  'source.rename': Ack
  'source.remove': Ack
  'project.setCollapsed': Ack
  search: SearchResult
  locate: Ack
  'selection.select': Ack
  'detail.get': DetailPayload
  'events.list': EventsListResult
  'replay.enter': ReplayTimeline
  'replay.play': Ack
  'replay.pause': Ack
  'replay.seek': ReplayTimeline
  'replay.exit': Ack
  'dispatch.context': DispatchContextResult
  'dispatch.create': DispatchResult
  'job.stop': Ack
}

// ---------------------------------------------------------------------------
// 结果与事件
// ---------------------------------------------------------------------------

/** 稳定的错误码；message 是给用户看的中文。 */
export type HostErrorCode =
  | 'bad-request' // 载荷不符合类型
  | 'unknown-command'
  | 'stale-source' // sourceId 或 generation 与宿主当前值不符
  | 'not-found' // 来源、节点、任务不存在
  | 'invalid-input' // 业务校验失败（空名称、相对路径……）
  | 'io' // 磁盘读写失败
  | 'dispatch' // 派工器启动失败
  | 'not-running' // 停止目标任务已结束
  | 'denied' // 宿主拒绝（例如回放中禁止写操作）
  | 'transport' // 桥本身故障或超时
  | 'internal'

export interface HostError {
  code: HostErrorCode
  message: string
  retryable: boolean
}

export interface HostResult<T> {
  ok: boolean
  requestId: string
  sourceId: string
  generation: number
  data?: T
  error?: HostError
}

export type HostEvent =
  | { type: 'connection'; status: HostStatus; message?: string }
  | { type: 'snapshot'; snapshot: WorkspaceSnapshot }
  | { type: 'graph'; patch: GraphPatch; generation?: number }
  | {
      type: 'selection'
      selection: Selection | null
      sourceId: string
      generation: number
    }
  | { type: 'replay'; replay: ReplayState; sourceId: string; generation: number }
  | { type: 'state'; state: StatePayload; generation: number }
  | { type: 'notice'; level: 'info' | 'warning' | 'error'; message: string }
  /**
   * 让图把某个节点移到视野中央，保留当前倍率。
   * 宿主保证它排在本轮 graph 补丁之后：收到时该节点一定已在图里。
   * 用户点“适应”才主动全图取景，定位不改变倍率。
   */
  | { type: 'locate'; nodeId: string; x: number; y: number; sourceId: string; generation: number }

/** locate 推送的载荷。 */
export interface LocatePayload {
  /** 卡片中心的世界坐标，图组件用它直接定位，不必等布局完成。 */
  nodeId: string
  x: number
  y: number
}

export interface CommandContext {
  sourceId?: string
  generation?: number
}

/**
 * 前端各模块唯一依赖的宿主接口。
 *
 * 顺序要求：先 subscribe，再 connect，再 invoke('host.initialize')。
 * 生产适配器在 initialize 的响应到达前缓存期间的 graph 事件，不会丢补丁。
 */
export interface HostClient {
  connect(): Promise<void>
  subscribe(listener: (event: HostEvent) => void): () => void
  invoke<K extends keyof CommandResults>(
    command: Extract<HostCommand, { type: K }>,
    context?: CommandContext,
  ): Promise<HostResult<CommandResults[K]>>
  dispose(): void
}
