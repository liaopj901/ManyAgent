/**
 * 开发样例：在没有 WebView2 宿主时（npm run dev、单元测试）提供可重放的工作流。
 *
 * 数据形状严格按 types.ts；坐标、配色与 Go 的 Placement / paletteFor / activeVisualFor
 * 逐值对齐，所以 3、4 在样例上调好的布局与颜色，到真实宿主不会漂移。
 * 这里的场景是手写的简化版；真实补丁序列以 Go 投影器的输出为准。
 */
import type { ActiveVisual, GraphEdge, GraphNode, Palette, Source, StatusStyle } from './types'

/** 与 Go topology.go 一致：卡片 230×95，列距 306，行距 123；节点坐标是卡片中心。 */
export const GRID = { cardW: 230, cardH: 95, columnGap: 306, rowGap: 123 } as const

/** 列、行 → 卡片中心的世界坐标（Go: col*columnGap + cardW/2, row*rowGap + cardH/2）。 */
export function cellCenter(col: number, row: number): { x: number; y: number } {
  return { x: col * GRID.columnGap + GRID.cardW / 2, y: row * GRID.rowGap + GRID.cardH / 2 }
}

/** Go graph_style_windows.go paletteFor 的色值。 */
const PALETTES: Record<string, Palette> = {
  root: hex(0x0d9488, 0xf1fdfa, 0xdcf3ee, 0xd4f7ef, 0x0f766e, 0xcbe3de),
  dispatch: hex(0x0d9488, 0xf1fdfa, 0xdcf3ee, 0xd4f7ef, 0x0f766e, 0xcbe3de),
  job: hex(0x2563eb, 0xf4f8ff, 0xe2ecfb, 0xddeafe, 0x1d4ed8, 0xd0ddf0),
  result: hex(0x059669, 0xedfbf5, 0xd8f2e6, 0xd3f8e6, 0x047857, 0xc8e3d6),
  transfer: hex(0x059669, 0xedfbf5, 0xd8f2e6, 0xd3f8e6, 0x047857, 0xc8e3d6),
  file: hex(0xd97706, 0xfffcf0, 0xf5e9c8, 0xfef3c7, 0xb45309, 0xe6d7b5),
  question: hex(0xd97706, 0xfffcf0, 0xf5e9c8, 0xfef3c7, 0xb45309, 0xe6d7b5),
  error: hex(0xdc2626, 0xfef3f3, 0xf7dddd, 0xfee2e2, 0xb91c1c, 0xedc6c6),
  model: hex(0x4f46e5, 0xf0f3ff, 0xdfe4fb, 0xe2e8ff, 0x4338ca, 0xd3d9f0),
  tool: hex(0x7c3aed, 0xf6f4ff, 0xe7e2fb, 0xeeeafe, 0x6d28d9, 0xdcd6f0),
}
function hex(accent: number, headerBg: number, divider: number, badgeBg: number, badgeText: number, border: number): Palette {
  const c = (v: number): string => `#${v.toString(16).padStart(6, '0')}`
  return { accent: c(accent), headerBg: c(headerBg), divider: c(divider), badgeBg: c(badgeBg), badgeText: c(badgeText), border: c(border) }
}

/** 与 Go stableEdgeKey 完全相同的边 ID 规则，点选回传时宿主才能反查到边。 */
export function edgeKey(from: string, to: string, kind: string, dup = 0): string {
  return `e:${JSON.stringify(from)}:${JSON.stringify(to)}:${JSON.stringify(kind)}#${dup}`
}

export type NodeKind = 'root' | 'job' | 'file' | 'result' | 'question' | 'error' | 'tool' | 'model'
export type RunState = '' | 'running' | 'stopping' | 'returned' | 'needs_input' | 'failed' | 'interrupted' | 'cancelled'

export const KIND_TITLE: Record<NodeKind, string> = {
  root: '调度',
  job: '派单',
  file: '输入文件',
  result: '回执',
  question: '提问',
  error: '异常',
  tool: '工具事件',
  model: '模型',
}

const AGENT_LABEL: Record<string, string> = { claude: 'Claude Code', agy: 'Antigravity', codex: 'Codex CLI', deepseek: 'DeepSeek' }

/** 非活动节点的视觉（Go activeVisualFor 返回的零值里所有色值为 0 → "#000000"）。 */
const IDLE_VISUAL: ActiveVisual = {
  accent: '#000000', halo: '#000000', headerBg: '#000000', divider: '#000000',
  badgeBg: '#000000', badgeText: '#000000', metaText: '#000000', previewFg: '#000000', miniFill: '#000000',
  label: '', shortLabel: '', glyph: '',
}
const RUNNING_VISUAL: ActiveVisual = {
  accent: '#2563eb', halo: '#3b82f6', headerBg: '#f0f6ff', divider: '#bfdbfe',
  badgeBg: '#e0edff', badgeText: '#1856ac', metaText: '#1e40af', previewFg: '#516578', miniFill: '#1d4ed8',
  label: '执行中', shortLabel: '执行中', glyph: 'dot',
}
const STOPPING_VISUAL: ActiveVisual = {
  accent: '#d97706', halo: '#f59e0b', headerBg: '#fef4d8', divider: '#fde68a',
  badgeBg: '#b45309', badgeText: '#ffffff', metaText: '#92400e', previewFg: '#92400e', miniFill: '#d97706',
  label: '正在停止', shortLabel: '停止中', glyph: 'square',
}
/** Go activeVisualFor(n, replay=true)：回放中的执行任务用靛蓝双环，与实时执行一眼可辨。 */
const REPLAY_VISUAL: ActiveVisual = {
  accent: '#4f46e5', halo: '#6366f1', headerBg: '#e8ebff', divider: '#c7d2fe',
  badgeBg: '#4338ca', badgeText: '#ffffff', metaText: '#3730a3', previewFg: '#3730a3', miniFill: '#4f46e5',
  label: '回放·执行中', shortLabel: '回放中', glyph: 'ring',
}
/** Go motionSpecFor(replay)：回放的流速与转速更克制。 */
const REPLAY_MOTION = { edgeRail: '#949cf8', flowColor: '#4f46e5', flowGlow: '#818cf8', flowHead: '#4338ca', flowGlint: '#eef2ff', flowSpeed: 54, spinSpeed: 0.72, subdued: false }
/** Go motionSpecFor：实时执行的流速与转速；颜色供连线流光使用。 */
const LIVE_MOTION = { edgeRail: '#7fb0f5', flowColor: '#2563eb', flowGlow: '#60a5fa', flowHead: '#1d4ed8', flowGlint: '#ffffff', flowSpeed: 84, spinSpeed: 1.05, subdued: false }
const STOP_MOTION = { edgeRail: '#e8aa48', flowColor: '#d97706', flowGlow: '#f59e0b', flowHead: '#b45309', flowGlint: '#fffbeb', flowSpeed: 34, spinSpeed: 0.45, subdued: true }
const NO_MOTION = { edgeRail: '#000000', flowColor: '#000000', flowGlow: '#000000', flowHead: '#000000', flowGlint: '#000000', flowSpeed: 0, spinSpeed: 0, subdued: false }

/** Go nodeStatusStyle。 */
function statusStyle(state: RunState): StatusStyle {
  switch (state) {
    case 'failed': return { color: '#b91c1c', bold: true, dotted: true }
    case 'running': return { color: '#1d4ed8', bold: true, dotted: true }
    case 'stopping': case 'interrupted': case 'cancelled': case 'needs_input': return { color: '#b45309', bold: false, dotted: true }
    case 'returned': return { color: '#047857', bold: false, dotted: true }
    default: return { color: '#64748b', bold: false, dotted: false }
  }
}

/** Go effortChipColors / effortChipText。 */
const EFFORT: Record<string, { fill: string; border: string; fg: string }> = {
  high: { fill: '#fde8e8', border: '#f3b4b4', fg: '#a11010' },
  medium: { fill: '#e8f0fd', border: '#b4cbf3', fg: '#1041a1' },
  low: { fill: '#e9f5ee', border: '#b2dcc4', fg: '#0e6b3c' },
}
const EFFORT_FALLBACK = { fill: '#eef1f5', border: '#d6dde6', fg: '#475569' }

export interface NodeInput {
  id: string
  kind: NodeKind
  /** 回放模式：执行中的任务改用回放视觉。 */
  replay?: boolean
  title: string
  col: number
  row: number
  job?: string
  state?: RunState
  sub?: string
  executor?: string
  model?: string
  effort?: string
  meta?: string
  preview?: string
}

/** 按节点的种类与状态拼出完整绘图记录，规则与 Go graphProjector.diff 一致。 */
export function makeNode(input: NodeInput, replay = false): GraphNode {
  const inReplay = input.replay ?? replay
  const state = input.state ?? (input.kind === 'job' ? 'returned' : '')
  const active = input.kind === 'job' && (state === 'running' || state === 'stopping')
  const effort = input.effort ?? ''
  const visual = !active ? IDLE_VISUAL : inReplay ? REPLAY_VISUAL : state === 'stopping' ? STOPPING_VISUAL : RUNNING_VISUAL
  const motion = !active ? NO_MOTION : inReplay ? REPLAY_MOTION : state === 'stopping' ? STOP_MOTION : LIVE_MOTION
  return {
    id: input.id,
    ...cellCenter(input.col, input.row),
    col: input.col,
    kind: input.kind,
    kindTitle: KIND_TITLE[input.kind],
    runState: input.kind === 'job' ? state : state,
    title: input.title,
    sub: input.sub ?? '',
    executor: input.executor ?? '',
    model: input.model ?? '',
    modelUnknown: input.kind === 'job' && !input.model,
    jobId: input.job ?? '',
    effort,
    effortChip: effort ? `思考 ${effort}` : '',
    meta: input.meta ?? '',
    metaClock: clockOf(input.meta ?? ''),
    preview: input.preview ?? '',
    active,
    pal: PALETTES[input.kind],
    av: visual,
    spec: motion,
    effortColors: EFFORT[effort] ?? EFFORT_FALLBACK,
    statusStyle: statusStyle(input.kind === 'job' ? state : state === 'failed' ? 'failed' : ''),
  }
}

/** Go metaClock：取“·”之后的时间部分。 */
function clockOf(meta: string): string {
  const at = meta.indexOf('·')
  return (at >= 0 ? meta.slice(at + 1) : meta).trim()
}

/** Go 时钟格式 15:04:05。 */
export function clock(h: number, m: number, s = 0): string {
  return [h, m, s].map((v) => String(v).padStart(2, '0')).join(':')
}

/** 边的连线色取自种类调色板的 edge 值（Go paletteFor）。 */
const EDGE_COLORS: Record<string, string> = {
  dispatch: '#8fbab5', transfer: '#8cc2ae', result: '#8cc2ae', error: '#dc8e8e', tool: '#b09de0', model: '#9da3df',
}
export { EDGE_COLORS, REPLAY_MOTION, LIVE_MOTION }

export interface EdgeInput { from: string; to: string; kind: string; dup?: number }

/** 构造一条边。active/selected/connected 三个状态位由场景函数按选择结果填写。 */
export function makeEdge(input: EdgeInput, flags: { active?: boolean; directSelected?: boolean; connected?: boolean; accent?: string } = {}): GraphEdge {
  const color = EDGE_COLORS[input.kind] ?? '#b09de0'
  return {
    id: edgeKey(input.from, input.to, input.kind, input.dup ?? 0),
    from: input.from,
    to: input.to,
    kind: input.kind,
    active: flags.active ?? false,
    directSelected: flags.directSelected ?? false,
    connected: flags.connected ?? false,
    edgeColor: color,
    accent: flags.accent ?? (flags.active ? '#2563eb' : EDGE_ACCENT[input.kind] ?? '#7c3aed'),
    spec: flags.active ? LIVE_MOTION : NO_MOTION,
  }
}
const EDGE_ACCENT: Record<string, string> = { dispatch: '#0d9488', transfer: '#059669', result: '#059669', error: '#dc2626', tool: '#7c3aed', model: '#4f46e5' }

/** 样例里的来源列表：两个项目、四个对话，含一个空目录。 */
export const SAMPLE_SOURCES: Source[] = [
  { id: 'sample-pay', name: '支付重构', path: 'D:\\work\\pay\\jobs', projectPath: 'D:\\work\\pay' },
  { id: 'sample-probe', name: '探针补全', path: 'D:\\work\\pay\\jobs-probe', projectPath: 'D:\\work\\pay' },
  { id: 'sample-docs', name: '文档站', path: 'D:\\work\\docs\\jobs', projectPath: 'D:\\work\\docs' },
  { id: 'sample-empty', name: '空目录', path: 'D:\\work\\empty\\jobs' },
]

/** 供详情与事件样例使用的任务表。键是任务 ID。 */
export interface SampleJob {
  id: string
  agent: string
  status: RunState
  model: string
  effort: string
  brief: string
  result?: string
  detail?: string
  workspace: string
  edit: boolean
  started: string
  updated: string
  steps: { at: string; label: string; state: string; call?: string; data?: string }[]
  materials?: { name: string; from: string; body: string }[]
}

const DAY = '2026-12-03T'

/** 与 Go 样例一致的三个任务：a 已交回、b 接收 a 的回执后运行中、c 失败。 */
export const SAMPLE_JOBS: Record<string, SampleJob> = {
  a: {
    id: 'a', agent: 'codex', status: 'returned', model: 'gpt-5.3-codex', effort: 'high', edit: true,
    brief: '把支付渠道配置从旧的环境变量迁移到新的配置中心。\n\n要求：\n1. 保留旧变量作为回退；\n2. 补充缺失的单元测试；\n3. 在交付说明里列出回滚步骤。',
    result: '# 支付渠道迁移完成\n\n- 新增 `config/provider.go`，按优先级读取配置中心。\n- 旧环境变量仍可回退，默认 TTL 为 5 分钟。\n- 新增 12 个用例，`go test ./...` 通过。\n\n## 回滚\n\n删除 `config/provider.go` 并恢复 `PAY_PROVIDER` 环境变量即可。',
    workspace: 'D:\\work\\pay', started: `${DAY}09:12:00+08:00`, updated: `${DAY}09:54:00+08:00`,
    steps: [
      { at: `${DAY}09:12:02+08:00`, label: 'gpt-5.3-codex', state: 'init', data: '模型初始化' },
      { at: `${DAY}09:12:05+08:00`, label: 'plan', state: 'PLAN', data: '{"done":0,"total":3}' },
      { at: `${DAY}09:12:09+08:00`, label: 'read_file', state: 'DONE', call: 'c1', data: '{"parameters":{"path":"config/env.go"}}' },
      { at: `${DAY}09:43:10+08:00`, label: 'apply_patch', state: 'DONE', call: 'c2', data: '{"parameters":{"path":"config/provider.go"}}' },
      { at: `${DAY}09:52:40+08:00`, label: 'plan', state: 'PLAN', data: '{"done":3,"total":3}' },
    ],
  },
  b: {
    id: 'b', agent: 'claude', status: 'running', model: 'claude-sonnet-4.5', effort: 'medium', edit: false,
    brief: '接收上游迁移结果，补一份面向运维的切换手册。\n\n重点说明灰度顺序、失败判定和回滚窗口。',
    workspace: 'D:\\work\\pay', started: `${DAY}09:55:00+08:00`, updated: `${DAY}09:55:00+08:00`,
    steps: [
      { at: `${DAY}09:55:01+08:00`, label: 'claude-sonnet-4.5', state: 'init', data: '模型初始化' },
      { at: `${DAY}09:56:00+08:00`, label: 'write_file', state: 'ACTIVE', call: 'd1', data: '{"parameters":{"path":"docs/切换手册.md"}}' },
    ],
    materials: [{ name: 'a/result.md', from: 'a', body: '# 支付渠道迁移完成\n\n- 新增 `config/provider.go`，按优先级读取配置中心。' }],
  },
  p: {
    id: 'p', agent: 'deepseek', status: 'returned', model: 'deepseek-v4.1-flash', effort: '', edit: false,
    brief: '为 /health 端点补充就绪探针，区分“进程存活”与“依赖可用”。',
    result: '# 已补充就绪探针\n\n- 新增 `GET /health/ready`。\n- 依赖不可用时返回 503 并列出失败项。\n- `go test ./...` 通过。',
    workspace: 'D:\\work\\pay', started: `${DAY}10:20:00+08:00`, updated: `${DAY}10:31:00+08:00`,
    steps: [
      { at: `${DAY}10:20:01+08:00`, label: 'deepseek-v4.1-flash', state: 'reported' },
      { at: `${DAY}10:24:10+08:00`, label: 'run_shell', state: 'DONE', call: 'f1', data: '{"command":"go test ./..."}' },
    ],
  },
  c: {
    id: 'c', agent: 'agy', status: 'failed', model: 'gemini-3-pro', effort: 'medium', edit: true,
    brief: '为文档站补一页“配置中心故障排查”，引用现有的错误码表。\n\n只改 docs/ 下的 Markdown。',
    detail: '客户端返回空答案：写文件需要交互确认，agy 在非交互派单中拒绝了该工具。',
    workspace: 'D:\\work\\docs', started: `${DAY}11:13:00+08:00`, updated: `${DAY}11:14:30+08:00`,
    steps: [
      { at: `${DAY}11:13:01+08:00`, label: 'gemini-3-pro', state: 'reported', data: '模型上报' },
      { at: `${DAY}11:14:20+08:00`, label: 'write_file', state: 'ERROR', call: 'e1', data: '{"error":{"message":"denied permission: docs/配置中心故障排查.md"}}' },
    ],
  },
}

export { AGENT_LABEL }

// ---------------------------------------------------------------------------
// 场景：复刻 Go Placement.build 的拓扑结构
// ---------------------------------------------------------------------------

export interface SampleScene {
  nodes: GraphNode[]
  edges: GraphEdge[]
  /** 本场景包含的任务 ID，按开始时间排序。 */
  jobs: string[]
}

export interface SceneOptions {
  /** 选中的节点键；它及其相邻边标为 connected。 */
  selected?: string
  /** 选中的边 ID；该边标为 directSelected。 */
  selectedEdge?: string
  replay?: boolean
  /** 额外展开的工具事件键（step/<任务>/<序号>）。 */
  focusStep?: string
  /** 回放截止时刻（ISO）：晚于它的回执与事件不出现。 */
  until?: string
}

function jobCol(job: SampleJob, present: Set<string>): number {
  let col = 1
  for (const m of job.materials ?? []) {
    if (present.has(m.from)) col = Math.max(col, jobCol(SAMPLE_JOBS[m.from], present) + 1)
  }
  return col
}

/**
 * 生成一个来源的场景。规则与 Go 一致：
 * 没有上游材料的任务从 root 派发；有材料的从上游回执节点交接；终态任务在右侧长出回执或异常节点。
 */
export function buildScene(sourceId: string, options: SceneOptions = {}): SampleScene {
  const ids = JOBS_BY_SOURCE[sourceId] ?? []
  const present = new Set(ids)
  const nodes: GraphNode[] = []
  const edges: GraphEdge[] = []
  if (ids.length === 0) return { nodes, edges, jobs: [] }

  nodes.push(makeNode({ id: 'root', kind: 'root', title: '本机调度', col: 0, row: 1, sub: 'local-agent-dispatch', preview: '分发任务与上游材料', meta: `${ids.length} 张派单` }))

  const rows = new Map<number, number[]>()
  const claim = (col: number, row: number): number => {
    const used = rows.get(col) ?? []
    while (used.includes(row)) row += 1
    used.push(row)
    rows.set(col, used)
    return row
  }

  const cols = new Map<string, number>()
  const jobRows = new Map<string, number>()
  const outcomeRow = new Map<string, number>()
  for (const id of ids) {
    const job = SAMPLE_JOBS[id]
    const finished = job.status !== 'running' && (!options.until || job.updated <= options.until)
    const col = jobCol(job, present)
    const ups = (job.materials ?? []).map((m) => outcomeRow.get(m.from)).filter((r): r is number => r !== undefined)
    const row = claim(col, ups.length ? Math.round(ups.reduce((a, b) => a + b, 0) / ups.length) : 0)
    cols.set(id, col)
    jobRows.set(id, row)
    const taskKey = `job/${id}`
    const state = finished ? job.status : 'running'
    const statusTitle: Record<string, string> = { running: '执行中', returned: '已交回', needs_input: '待主 agent 决定', failed: '失败', interrupted: '已中断', cancelled: '已取消' }
    const started = clockOfISO(job.started)
    nodes.push(makeNode({
      id: taskKey, kind: 'job', title: id, job: id, col, row, state, executor: AGENT_LABEL[job.agent], model: job.model, effort: job.effort,
      meta: `${statusTitle[state]}  ·  ${started}`, preview: phaseOf(job, options.until), sub: `${AGENT_LABEL[job.agent]}  ·  ${job.model}`,
    }, options.replay))
    if (ups.length === 0) {
      edges.push(makeEdge({ from: 'root', to: taskKey, kind: 'dispatch' }))
    }
    for (const m of job.materials ?? []) {
      const src = present.has(m.from) && outcomeRow.has(m.from) ? `result/${m.from}` : `file/${id}/0`
      edges.push(makeEdge({ from: src, to: taskKey, kind: 'transfer' }))
    }
    // 预留回执位置，稍后到达的工具事件不会把它挤走。
    outcomeRow.set(id, claim(col + 1, row))
    if (finished) {
      const ocol = cols.get(id)! + 1
      const orow = outcomeRow.get(id)!
      const kind = state === 'returned' ? 'result' : state === 'needs_input' ? 'question' : 'error'
      const okey = `${kind}/${id}`
      nodes.push(makeNode({ id: okey, kind, title: kind === 'result' ? 'result.md' : kind === 'question' ? '提交问题给主 agent' : statusTitle[state], job: id, col: ocol, row: orow, sub: id, state, meta: `${statusTitle[state]}  ·  ${clockOfISO(job.updated)}` }))
      edges.push(makeEdge({ from: taskKey, to: okey, kind }))
    }
    if (options.focusStep?.startsWith(`step/${id}/`)) {
      const index = Number(options.focusStep.slice(`step/${id}/`.length))
      const step = job.steps[index]
      if (step) {
        const skey = `step/${id}/${index}`
        const srow = claim(col + 1, row + 1)
        const kind = ['init', 'reported', 'requested'].includes(step.state) ? 'model' : 'tool'
        nodes.push(makeNode({ id: skey, kind, title: step.label, job: id, col: col + 1, row: srow, sub: id, meta: `${step.state}  ·  ${clockOfISO(step.at)}` }))
        edges.push(makeEdge({ from: taskKey, to: skey, kind }))
      }
    }
  }
  return decorate({ nodes, edges, jobs: ids }, options)
}

/** 按选择结果填写边与节点上的高亮位（Go graphProjector.diff 的末段）。 */
function decorate(scene: SampleScene, options: SceneOptions): SampleScene {
  const live = new Set(scene.nodes.filter((n) => n.active).map((n) => n.id))
  for (const e of scene.edges) {
    e.directSelected = e.id === options.selectedEdge
    e.connected = e.directSelected || (!!options.selected && !options.selectedEdge && (e.from === options.selected || e.to === options.selected))
    // 与 Go graphProjector.diff 一致：回放中的运行任务入边同样标记为活跃，沿用回放靛色 spec。
    e.active = live.has(e.to)
    if (e.active) {
      e.accent = options.replay ? '#4f46e5' : '#2563eb'
      e.spec = { ...(options.replay ? REPLAY_MOTION : LIVE_MOTION) }
    }
  }
  return scene
}

function phaseOf(job: SampleJob, until?: string): string {
  if (job.status !== 'running' && (!until || job.updated <= until)) {
    const title: Record<string, string> = { returned: '已交回', failed: '失败', needs_input: '待主 agent 决定', interrupted: '已中断', cancelled: '已取消' }
    return title[job.status] ?? job.status
  }
  const steps = job.steps.filter((s) => !until || s.at <= until)
  const last = steps[steps.length - 1]
  if (!last) return '等待客户端响应'
  if (['init', 'reported'].includes(last.state)) return '模型已接入'
  return `正在执行 ${last.label}`
}

function clockOfISO(iso: string): string {
  const m = /T(\d{2}):(\d{2}):(\d{2})/.exec(iso)
  return m ? `${m[1]}:${m[2]}:${m[3]}` : ''
}

/** 每个样例来源包含哪些任务，按开始时间排序。 */
export const JOBS_BY_SOURCE: Record<string, string[]> = {
  'sample-pay': ['a', 'b'],
  'sample-probe': ['p'],
  'sample-docs': ['c'],
  'sample-empty': [],
}
