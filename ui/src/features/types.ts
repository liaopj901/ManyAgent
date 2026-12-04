import type {
  CommandContext,
  DetailAction,
  DetailMaterial,
  DetailMeta,
  DetailPanelProps as BaseDetailPanelProps,
  DetailPayload,
  DispatchDialogProps as BaseDispatchDialogProps,
  DispatchPreset,
  HostClient,
  HostCommand,
  HostResult,
  ReplayBarProps as BaseReplayBarProps,
  ReplayState,
  Selection,
} from '../app/contracts'

export type {
  CommandContext,
  DetailAction,
  DetailMaterial,
  DetailMeta,
  DetailPayload,
  DispatchPreset,
  HostClient,
  HostCommand,
  HostResult,
  ReplayState,
  Selection,
}

export type AgentId = 'claude' | 'agy' | 'codex' | 'deepseek'

export interface ExtendedDetailProgress {
  phase?: string
  done: number
  total: number
  finished?: number
  failed?: number
  summary: string
}

/**
 * 兼容 contracts.ts 与后续 bridge 正式协议的详情元数据。
 * 宿主若补充了来源模型、强度证据来源、ISO 时间戳或停止态，详情面板会自动展示。
 */
export interface ExtendedDetailMeta extends Omit<DetailMeta, 'progress'> {
  jobId?: string
  runState?: string
  stopping?: boolean
  startedAt?: string
  updatedAt?: string
  modelUnknown?: boolean
  modelSource?: string
  effortSource?: string
  senderModel?: string
  senderModelSource?: string
  senderEffort?: string
  senderEffortSource?: string
  fromTitle?: string
  toTitle?: string
  progress?: ExtendedDetailProgress
}

export interface ExtendedDetailPayload extends Omit<DetailPayload, 'meta'> {
  /** 节点或边的显示名称（如 job ID、result.md 或材料名）；缺省回退到 title。 */
  name?: string
  /** 面板顶部标题（如「派单详情」「材料交接 · 交互详情」）。 */
  panelTitle?: string
  /** 宿主提供的预览正文（如工具事件解包后，对应 bridge/types.ts DetailPayload.preview）；缺省回退到 body。 */
  preview?: string
  /** 若宿主将预览正文与原文分开提供，rawBody 始终用于原文视图与复制。 */
  rawBody?: string
  meta?: ExtendedDetailMeta
}

export interface ActivityItem {
  id?: string
  at: string
  key: string
  label: string
  job: string
  agent: string
  kind: string
  stage: string
  call?: string
  action: string
  effort?: string
  meta?: string
  detail?: string
}

export interface EventsListResult {
  items: ActivityItem[]
  scopeSummary?: string
  title?: string
  replay?: boolean
  frame?: number
  frameCount?: number
  frameAt?: string
}

export interface ReturnedJobOption {
  id: string
  agent: string
  model?: string
  workspace?: string
}

export interface DispatchJobSeed {
  id: string
  agent: string
  workspace?: string
  brief?: string
  edit?: boolean
  status?: string
}

export interface DispatchContextResult {
  defaultWorkspace?: string
  returnedJobs?: ReturnedJobOption[]
  retryJob?: DispatchJobSeed
  handoffJob?: DispatchJobSeed
  sourceName?: string
}

export interface DetailPanelProps extends BaseDetailPanelProps {
  /** 是否独立渲染外层头部与收起按钮（挂载在 DetailDock 内时默认 false，避免重复头部）。 */
  standalone?: boolean
  /** 打开当前任务执行记录的回调；缺省时由 DetailPanel 内置打开 EventsModal。 */
  onOpenRecords?: (jobId: string) => void
  /** 当宿主通过 onAction 托管停止操作时设为 true；默认由 DetailPanel 直接调用 host.invoke('job.stop')。 */
  delegateStop?: boolean
  /** 错误通知回调。 */
  onError?: (message: string) => void
  /** 轻量状态提示回调（例如复制成功、已请求停止）。 */
  onNotice?: (message: string) => void
  /** 详情面板关闭时归还焦点的目标元素。 */
  returnFocusTo?: HTMLElement | null
  /** 允许父级覆写宽度（仅 standalone 模式生效，默认跟随 --wa-detail-width: 384px）。 */
  width?: number | string
  /** 用于丢弃旧来源代次回复的上下文。 */
  generation?: number
  /** 自定义剪贴板写入器（测试或宿主桥接注入）。 */
  copyText?: (text: string) => Promise<void>
}

export interface ReplayBarProps extends BaseReplayBarProps {
  generation?: number
}

export interface DispatchDialogProps extends BaseDispatchDialogProps {
  sourceName?: string
  defaultWorkspace?: string
  returnedJobs?: ReturnedJobOption[]
  retryJob?: DispatchJobSeed
  handoffJob?: DispatchJobSeed
  replayActive?: boolean
  generation?: number
  returnFocusTo?: HTMLElement | null
  onError?: (message: string) => void
  onNotice?: (message: string) => void
}

export interface EventsModalProps {
  open: boolean
  scope: 'workflow' | 'job'
  sourceId: string
  sourceName?: string
  jobId?: string
  host: HostClient
  replay: ReplayState
  /** 可选直接注入的事件列表（用于测试或壳层已有数据时避免额外请求）。 */
  items?: ActivityItem[]
  /** 可选范围摘要覆写。 */
  scopeSummary?: string
  generation?: number
  returnFocusTo?: HTMLElement | null
  onClose: () => void
  onLocated?: (nodeId: string, item: ActivityItem) => void
  onError?: (message: string) => void
  onNotice?: (message: string) => void
  copyText?: (text: string) => Promise<void>
}
