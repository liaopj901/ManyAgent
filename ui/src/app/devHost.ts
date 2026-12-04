import type {
  Ack,
  CommandContext,
  DetailPayload,
  GraphEdge,
  GraphNode,
  GraphPatch,
  ReplayState,
  HostClient,
  HostCommand,
  HostEvent,
  HostResult,
  SearchResult,
  Selection,
  Source,
  WorkspaceSnapshot,
} from './contracts'
import { baseName } from './projects'

/**
 * 开发用宿主：模拟 1 的样例、消息延迟和切换代次。
 * 仅用于 npm run dev / 单元测试；正式 exe 由 bridge 适配器替换。
 */

const agentLabel: Record<string, string> = {
  claude: 'Claude Code',
  agy: 'Antigravity',
  codex: 'Codex CLI',
  deepseek: 'DeepSeek Harness',
}

const paletteByKind: Record<string, string> = {
  root: '#475569',
  job: '#12675a',
  result: '#15803d',
  question: '#b45309',
  error: '#b91c1c',
  file: '#b45309',
  tool: '#64748b',
  model: '#6d28d9',
}

function edgeColor(kind: string): string {
  switch (kind) {
    case 'dispatch':
      return '#16796a'
    case 'transfer':
      return '#b45309'
    case 'result':
      return '#15803d'
    case 'error':
      return '#b91c1c'
    default:
      return '#9aabb8'
  }
}

const jobBodies: Record<string, string> = {
  'job/codex-0912':
    '把支付渠道配置从旧的环境变量迁移到新的配置中心。\n\n要求：\n1. 保留旧变量作为回退；\n2. 补充缺失的单元测试；\n3. 在交付说明里列出回滚步骤。',
  'result/codex-0912':
    '# 支付渠道迁移完成\n\n- 新增 `config/provider.go`，按优先级读取配置中心。\n- 旧环境变量仍可回退，默认 TTL 为 5 分钟。\n- 新增 12 个用例，`go test ./...` 通过。\n\n## 回滚\n\n删除 `config/provider.go` 并恢复 `PAY_PROVIDER` 环境变量即可。',
  'job/claude-1040':
    '接收上游迁移结果，补一份面向运维的切换手册。\n\n重点说明灰度顺序、失败判定和回滚窗口。',
  'result/claude-1040':
    '# 运维切换手册\n\n1. 先在预发启用配置中心读取。\n2. 观察 30 分钟错误率与延迟。\n3. 按 5% → 25% → 100% 放量。\n\n失败时保留旧变量，5 分钟内可回退。',
  'job/claude-1120':
    '核对切换手册里的回滚步骤是否与代码一致。上一轮在灰度顺序上写反了。',
  'result/claude-1120': '# 核对结果\n\n回滚步骤一致；灰度顺序已改为由小到大。',
  'job/agy-1330':
    '为文档站补一页“配置中心故障排查”，引用现有的错误码表。\n\n只改 docs/ 下的 Markdown。',
  'result/agy-1330': '# 故障排查\n\n| 错误码 | 含义 | 处理 |\n| --- | --- | --- |\n| CFG-01 | 配置缺失 | 检查命名空间 |\n| CFG-02 | 权限不足 | 检查服务账号 |',
}

const transferBodies: Record<string, string> = {
  'e:"result/codex-0912":"job/claude-1040":"transfer"#0':
    '上游材料 result.md（供核查）\n\n# 支付渠道迁移完成\n\n- 新增 `config/provider.go`，按优先级读取配置中心。\n- 旧环境变量仍可回退，默认 TTL 为 5 分钟。\n- 新增 12 个用例，`go test ./...` 通过。\n\n## 回滚\n\n删除 `config/provider.go` 并恢复 `PAY_PROVIDER` 环境变量即可。',
}

interface DemoJob {
  id: string
  agent: string
  status: string
  model: string
  effort: string
  preview: string
  meta: string
}

interface Scene {
  nodes: GraphNode[]
  edges: GraphEdge[]
  jobs: number
  running: number
}

interface DemoState {
  sources: Source[]
  current: string
  collapsed: Record<string, boolean>
  selected: Selection | null
  replay: ReplayState
  revision: number
}

const demoJobs: Record<string, DemoJob[]> = {
  'src-pay': [
    {
      id: 'codex-0912',
      agent: 'codex',
      status: 'returned',
      model: 'gpt-5-codex',
      effort: '高',
      preview: '把支付渠道配置迁移到配置中心，保留旧变量回退',
      meta: '已交回 · 09:42:10',
    },
    {
      id: 'claude-1040',
      agent: 'claude',
      status: 'running',
      model: 'claude-sonnet-4.5',
      effort: '中',
      preview: '接收迁移结果，补一份面向运维的切换手册',
      meta: '执行中 · 10:40:02',
    },
  ],
  'src-pay-2': [
    {
      id: 'claude-1120',
      agent: 'claude',
      status: 'returned',
      model: 'claude-sonnet-4.5',
      effort: '低',
      preview: '核对切换手册里的回滚步骤是否与代码一致',
      meta: '已交回 · 11:26:41',
    },
  ],
  'src-docs': [
    {
      id: 'agy-1330',
      agent: 'agy',
      status: 'failed',
      model: 'gemini-3-pro',
      effort: '中',
      preview: '为文档站补一页配置中心故障排查',
      meta: '失败 · 13:31:08',
    },
  ],
  'src-old': [],
}

const LIVE_MOTION = {
  edgeRail: '#7fb0f5',
  flowColor: '#2563eb',
  flowGlow: '#60a5fa',
  flowHead: '#1d4ed8',
  flowGlint: '#ffffff',
  flowSpeed: 84,
  spinSpeed: 1.05,
  subdued: false,
}

const REPLAY_MOTION = {
  edgeRail: '#949cf8',
  flowColor: '#4f46e5',
  flowGlow: '#818cf8',
  flowHead: '#4338ca',
  flowGlint: '#eef2ff',
  flowSpeed: 54,
  spinSpeed: 0.72,
  subdued: false,
}

const LIVE_ACTIVE_VISUAL = {
  accent: '#2563eb',
  halo: '#3b82f6',
  headerBg: '#f0f6ff',
  divider: '#bfdbfe',
  badgeBg: '#e0edff',
  badgeText: '#1856ac',
  metaText: '#1e40af',
  previewFg: '#516578',
  miniFill: '#1d4ed8',
  label: '执行中',
  shortLabel: '执行中',
  glyph: 'dot',
}

const REPLAY_ACTIVE_VISUAL = {
  accent: '#4f46e5',
  halo: '#6366f1',
  headerBg: '#e8ebff',
  divider: '#c7d2fe',
  badgeBg: '#4338ca',
  badgeText: '#ffffff',
  metaText: '#3730a3',
  previewFg: '#3730a3',
  miniFill: '#4f46e5',
  label: '回放·执行中',
  shortLabel: '回放中',
  glyph: 'ring',
}

function makeNode(input: {
  id: string
  x: number
  y: number
  kind: string
  title: string
  sub: string
  status: string
  replay?: boolean
  executor?: string
  model?: string
  effort?: string
  meta?: string
  preview?: string
}): GraphNode {
  const accent = paletteByKind[input.kind] ?? '#475569'
  const active = input.kind === 'job' && (input.status === 'running' || input.status === 'stopping')
  return {
    id: input.id,
    x: input.x,
    y: input.y,
    col: Math.round((input.x - 115) / 306),
    kind: input.kind,
    kindTitle: input.kind === 'job' ? '派单' : input.kind === 'result' ? '回执' : '调度',
    runState: input.status,
    title: input.title,
    sub: input.sub,
    executor: input.executor ?? '',
    model: input.model ?? '',
    modelUnknown: (input.model ?? '') === '',
    effort: input.effort ?? '',
    effortChip: input.effort ?? '',
    meta: input.meta ?? '',
    metaClock: (input.meta ?? '').split('·')[1]?.trim() ?? '',
    preview: input.preview ?? '',
    active,
    pal: {
      accent,
      headerBg: '#ffffff',
      divider: '#e2e8f0',
      badgeBg: active ? '#e6f4f0' : '#f1f5f9',
      badgeText: accent,
      border: '#dbe4ea',
    },
    ...(active
      ? {
          av: input.replay ? REPLAY_ACTIVE_VISUAL : LIVE_ACTIVE_VISUAL,
          spec: input.replay ? REPLAY_MOTION : LIVE_MOTION,
        }
      : {}),
    statusStyle: {
      color: input.status === 'failed' ? '#b91c1c' : input.status === 'running' ? '#0f766e' : '#15803d',
      bold: active,
      dotted: false,
    },
  }
}

function makeEdge(
  from: string,
  to: string,
  kind: string,
  options: { index?: number; active?: boolean; replay?: boolean } = {},
): GraphEdge {
  const index = options.index ?? 0
  const active = Boolean(options.active)
  const replay = Boolean(options.replay)
  return {
    id: `e:"${from}":"${to}":"${kind}"#${index}`,
    from,
    to,
    kind,
    active,
    directSelected: false,
    connected: false,
    edgeColor: edgeColor(kind),
    accent: active ? (replay ? '#4f46e5' : '#2563eb') : edgeColor(kind),
    ...(active ? { spec: replay ? REPLAY_MOTION : LIVE_MOTION } : {}),
  }
}

function sceneFor(sourceId: string, replay = false): Scene {
  const jobs = demoJobs[sourceId] ?? []
  if (jobs.length === 0) {
    return { nodes: [], edges: [], jobs: 0, running: 0 }
  }
  const root = makeNode({
    id: 'root',
    x: 115,
    y: 246,
    kind: 'root',
    title: '本机调度',
    sub: 'local-agent-dispatch',
    status: '',
    preview: '分发任务与上游材料',
    meta: `${jobs.length} 张派单`,
  })
  const nodes: GraphNode[] = [root]
  const edges: GraphEdge[] = []
  let running = 0
  jobs.forEach((job, index) => {
    const isRunning = job.status === 'running'
    if (isRunning) running += 1
    const y = 160 + index * 200
    const taskId = `job/${job.id}`
    nodes.push(
      makeNode({
        id: taskId,
        x: 421,
        y,
        kind: 'job',
        title: job.id,
        sub: `${agentLabel[job.agent] ?? job.agent} · ${job.model}`,
        status: job.status,
        replay,
        executor: agentLabel[job.agent] ?? job.agent,
        model: job.model,
        effort: job.effort,
        meta: job.meta,
        preview: job.preview,
      }),
    )
    if (index > 0 && jobs[0].status === 'returned') {
      const transfer = makeEdge(`result/${jobs[0].id}`, taskId, 'transfer', {
        active: isRunning,
        replay,
      })
      edges.push(transfer)
    } else {
      edges.push(makeEdge('root', taskId, 'dispatch', { active: isRunning, replay }))
    }
    if (job.status !== 'running') {
      const resultId = job.status === 'failed' ? `error/${job.id}` : `result/${job.id}`
      const kind = job.status === 'failed' ? 'error' : 'result'
      nodes.push(
        makeNode({
          id: resultId,
          x: 727,
          y,
          kind,
          title: job.status === 'failed' ? '执行失败' : 'result.md',
          sub: job.id,
          status: job.status,
          meta: job.meta,
          preview: job.status === 'failed' ? '客户端返回空答案' : '已提交回执，可交给下游',
        }),
      )
      edges.push(makeEdge(taskId, resultId, kind))
    }
  })
  return { nodes, edges, jobs: jobs.length, running }
}

function patchFor(scene: Scene, state: DemoState, reset: boolean): GraphPatch {
  const selected = state.selected && state.selected.sourceId === state.current ? state.selected : null
  // 与 Go 宿主一致：存在活跃节点且处于实时模式或正在播放的回放时开启动效；暂停回放关闭动效。
  const animating =
    scene.nodes.some((node) => node.active) && (!state.replay.active || state.replay.playing)
  return {
    reset,
    baselineReady: true,
    sourceId: state.current,
    replay: state.replay.active,
    emptyTitle: state.current === '' ? '还没有对话' : '等待派单记录',
    emptyHint:
      state.current === ''
        ? '点击左侧「＋ 目录」导入派单记录'
        : '点击「新建派单」开始协作',
    upsertNodes: reset ? scene.nodes : undefined,
    upsertEdges: reset ? scene.edges : undefined,
    selectedNode: selected?.kind === 'node' ? selected.id : '',
    selectedEdge: selected?.kind === 'edge' ? selected.id : '',
    animating,
    openScene: reset && scene.nodes.length > 0,
  }
}

function detailFor(selection: Selection): DetailPayload {
  const scene = sceneFor(selection.sourceId)
  if (selection.kind === 'edge') {
    const edge = scene.edges.find((item) => item.id === selection.id)
    const body = transferBodies[selection.id] ?? '这条交互没有可展示的原文。'
    const from = scene.nodes.find((item) => item.id === edge?.from)
    const to = scene.nodes.find((item) => item.id === edge?.to)
    return {
      selection,
      title: edge?.kind === 'transfer' ? '材料交接 · 交互详情' : '任务派发 · 交互详情',
      subtitle: `${from?.title ?? edge?.from ?? '未知'} → ${to?.title ?? edge?.to ?? '未知'}`,
      kind: edge?.kind ?? 'transfer',
      markdown: false,
      body,
      meta: {
        executor: to?.executor,
        model: to?.model,
        effort: to?.effort,
        status: to?.meta,
      },
      actions: [],
    }
  }
  const node = scene.nodes.find((item) => item.id === selection.id)
  const body = jobBodies[selection.id] ?? node?.preview ?? '没有可展示的原文。'
  const isResult = node?.kind === 'result'
  return {
    selection,
    title: node?.title ?? '节点详情',
    subtitle: node?.preview,
    kind: node?.kind ?? 'job',
    markdown: isResult,
    body,
    meta: {
      executor: node?.executor,
      model: node?.model,
      effort: node?.effort,
      status: node?.meta,
      permission: node?.kind === 'job' ? '只读' : undefined,
      started: node?.kind === 'job' ? '2026-05-18 09:12:04' : undefined,
      duration: node?.kind === 'job' ? '30 分 6 秒' : undefined,
      workspace: node?.kind === 'job' ? 'D:\\work\\pay' : undefined,
      materials:
        node?.id === 'job/claude-1040'
          ? [{ name: 'result/codex-0912/result.md', size: 186, from: 'codex-0912' }]
          : undefined,
      progress:
        node?.kind === 'job' && node.runState === 'running'
          ? { done: 3, total: 5, summary: '已执行 3 / 5 个计划步骤' }
          : undefined,
    },
    actions:
      node?.runState === 'running'
        ? ['stop']
        : node?.runState === 'returned'
          ? ['handoff']
          : node?.runState === 'failed'
            ? ['retry']
            : [],
  }
}

export function createDevHost(): HostClient {
  const listeners = new Set<(event: HostEvent) => void>()
  const timers = new Set<ReturnType<typeof setTimeout>>()
  const state: DemoState = {
    sources: [
      { id: 'src-pay', name: '支付重构', path: 'D:\\work\\pay\\jobs', projectPath: 'D:\\work\\pay' },
      {
        id: 'src-pay-2',
        name: '支付回归',
        path: 'D:\\work\\pay\\jobs-regression',
        projectPath: 'D:\\work\\pay',
      },
      { id: 'src-docs', name: '文档站', path: 'D:\\work\\docs\\jobs', projectPath: 'D:\\work\\docs' },
      { id: 'src-old', name: '旧实验', path: 'D:\\archive\\exp\\jobs' },
    ],
    current: 'src-pay',
    collapsed: {},
    selected: null,
    replay: { active: false, playing: false, frame: 0, frameCount: 6 },
    revision: 1,
  }

  const later = (fn: () => void, ms: number) => {
    const timer = setTimeout(() => {
      timers.delete(timer)
      fn()
    }, ms)
    timers.add(timer)
  }

  const emit = (event: HostEvent) => {
    for (const listener of listeners) listener(event)
  }

  const snapshot = (context?: CommandContext): WorkspaceSnapshot => {
    const scene = sceneFor(state.current, state.replay.active)
    state.revision += 1
    return {
      protocolVersion: 1,
      revision: state.revision,
      generation: context?.generation,
      sourceId: state.current,
      sources: state.sources.filter((source) => !source.removed),
      collapsed: { ...state.collapsed },
      graph: patchFor(scene, state, true),
      summary: {
        jobs: scene.jobs,
        running: scene.running,
        stopping: 0,
        nodes: scene.nodes.length,
        edges: scene.edges.length,
        warnings: [],
      },
      selection: state.selected,
      replay: { ...state.replay, active: state.replay.active },
      canDispatch: true,
    }
  }

  const pushSnapshot = (context?: CommandContext) => {
    emit({ type: 'snapshot', snapshot: snapshot(context) })
  }

  const pushGraph = (reset = true) => {
    const scene = sceneFor(state.current, state.replay.active)
    emit({ type: 'graph', patch: patchFor(scene, state, reset) })
  }

  const pushState = () => {
    const scene = sceneFor(state.current)
    state.revision += 1
    emit({
      type: 'state',
      state: {
        revision: state.revision,
        sourceId: state.current,
        sources: state.sources.filter((source) => !source.removed),
        collapsed: { ...state.collapsed },
        summary: {
          jobs: scene.jobs,
          running: scene.running,
          stopping: 0,
          nodes: scene.nodes.length,
          edges: scene.edges.length,
          warnings: [],
        },
        canDispatch: true,
      },
      sourceId: state.current,
    })
  }

  const selectNode = (selection: Selection | null) => {
    state.selected = selection
    const scene = sceneFor(state.current)
    emit({ type: 'selection', selection, sourceId: state.current })
    emit({ type: 'graph', patch: patchFor(scene, state, false) })
  }

  const host: HostClient = {
    async connect() {
      emit({ type: 'connection', status: 'connecting' })
      await new Promise<void>((resolve) => later(() => resolve(), 120))
      emit({ type: 'connection', status: 'ready' })
    },

    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },

    async requestSnapshot(_reason, context) {
      await new Promise<void>((resolve) => later(() => resolve(), 90))
      return snapshot(context)
    },

    async invoke<T = Ack>(command: HostCommand, context?: CommandContext): Promise<HostResult<T>> {
      await new Promise<void>((resolve) => later(() => resolve(), 60))
      const done = (data: unknown): HostResult<T> => ({
        ok: true,
        data: data as T,
        sourceId: state.current,
        generation: context?.generation,
      })
      const fail = (message: string, code = 'dev-host'): HostResult<T> => ({
        ok: false,
        error: { code, message, retryable: true },
        sourceId: state.current,
        generation: context?.generation,
      })

      switch (command.type) {
        case 'host.initialize':
          return done({ accepted: true })
        case 'source.select': {
          if (!state.sources.some((source) => source.id === command.sourceId && !source.removed)) {
            return fail('目录不存在或已移除', 'source-not-found')
          }
          state.current = command.sourceId
          state.selected = null
          state.replay = { ...state.replay, active: false, playing: false, frame: 0 }
          pushSnapshot(context)
          return done({ accepted: true })
        }
        case 'source.chooseDirectory':
          return done({ path: 'D:\\work\\next-project\\jobs' })
        case 'source.import': {
          const path = command.path.trim()
          if (path === '') return fail('请输入派单父目录的绝对路径')
          const existing = state.sources.find((source) => source.path === path)
          if (existing) {
            state.current = existing.id
          } else {
            const id = `dev-${state.sources.length + 1}`
            state.sources.push({
              id,
              name: command.name?.trim() || baseName(path),
              path,
              projectPath: path.replace(/[\\/]jobs$/i, ''),
            })
            state.current = id
          }
          state.selected = null
          pushSnapshot(context)
          return done({ accepted: true })
        }
        case 'source.rename': {
          const source = state.sources.find((item) => item.id === command.sourceId)
          if (!source) return fail('未找到目录', 'source-not-found')
          const name = command.name.trim()
          if (name === '') return fail('名称不能为空')
          source.name = name
          pushState()
          return done({ accepted: true })
        }
        case 'source.remove': {
          const source = state.sources.find((item) => item.id === command.sourceId)
          if (!source) return fail('未找到目录', 'source-not-found')
          source.removed = true
          if (state.current === source.id) {
            state.current = state.sources.find((item) => !item.removed)?.id ?? ''
            state.selected = null
          }
          pushSnapshot(context)
          return done({ accepted: true })
        }
        case 'project.setCollapsed':
          state.collapsed = { ...state.collapsed, [command.projectKey]: command.collapsed }
          pushState()
          return done({ accepted: true })
        case 'search': {
          const scene = sceneFor(state.current)
          const needle = command.query.trim().toLowerCase()
          const hits =
            needle === ''
              ? []
              : scene.nodes
                  .filter((node) =>
                    [node.title, node.sub, node.effort, node.meta, node.executor, node.model, node.id]
                      .join(' ')
                      .toLowerCase()
                      .includes(needle),
                  )
                  .map((node) => node.id)
          const result: SearchResult = { hits, total: hits.length }
          return done(result)
        }
        case 'locate': {
          const scene = sceneFor(state.current)
          const node = scene.nodes.find((item) => item.id === command.nodeId)
          if (!node) return fail('没有找到该节点', 'node-not-found')
          selectNode({ kind: 'node', id: node.id, sourceId: state.current })
          emit({ type: 'locate', nodeId: node.id, sourceId: state.current })
          return done({ accepted: true })
        }
        case 'selection.select':
          if (command.selection.sourceId !== state.current) {
            return fail('选择已过期，请重试', 'stale-selection')
          }
          selectNode(command.selection)
          return done({ accepted: true })
        case 'detail.get':
          return done(detailFor(command.selection))
        case 'events.list':
          return done({
            items: [],
            scopeSummary: `${sceneFor(state.current).jobs} 张派单 · 样例事件`,
            title: command.scope === 'job' ? command.jobId ?? '执行记录' : '工作流事件',
          })
        case 'dispatch.context':
          return done({
            defaultWorkspace: 'D:\\work\\pay',
            returnedJobs: [
              {
                id: 'codex-0912',
                agent: 'codex',
                model: 'gpt-5-codex',
                workspace: 'D:\\work\\pay',
              },
            ],
            retryJob: {
              id: 'claude-1120',
              agent: 'claude',
              workspace: 'D:\\work\\pay',
              brief: jobBodies['job/claude-1120'],
              edit: true,
              status: 'returned',
            },
            handoffJob: {
              id: 'codex-0912',
              agent: 'codex',
              workspace: 'D:\\work\\pay',
              brief: jobBodies['job/codex-0912'],
              edit: false,
              status: 'returned',
            },
            sourceName: state.sources.find((source) => source.id === state.current)?.name,
          })
        case 'replay.enter':
          state.replay = { active: true, playing: true, frame: 0, frameCount: 6, label: '派发' }
          emit({ type: 'replay', replay: state.replay, sourceId: state.current })
          pushGraph(true)
          return done({ accepted: true })
        case 'replay.play':
          state.replay = { ...state.replay, playing: true }
          emit({ type: 'replay', replay: state.replay, sourceId: state.current })
          pushGraph(false)
          return done({ accepted: true })
        case 'replay.pause':
          state.replay = { ...state.replay, playing: false }
          emit({ type: 'replay', replay: state.replay, sourceId: state.current })
          pushGraph(false)
          return done({ accepted: true })
        case 'replay.seek':
          state.replay = { ...state.replay, playing: false, frame: Math.max(0, command.frame) }
          emit({ type: 'replay', replay: state.replay, sourceId: state.current })
          pushGraph(true)
          return done({ accepted: true })
        case 'replay.exit':
          state.replay = { active: false, playing: false, frame: 0, frameCount: 6 }
          emit({ type: 'replay', replay: state.replay, sourceId: state.current })
          pushGraph(true)
          return done({ accepted: true })
        case 'dispatch.create':
          if (command.brief.trim() === '') return fail('请输入派单说明')
          if (!/^[a-zA-Z]:[\\/]/.test(command.workspace.trim())) {
            return fail('工作区需要绝对路径')
          }
          emit({ type: 'notice', level: 'info', message: `样例已接收派单：${command.agent}` })
          return done({ accepted: true, id: `demo-${Date.now()}` })
        case 'job.stop':
          emit({ type: 'notice', level: 'info', message: '样例已记录停止请求' })
          return done({ accepted: true })
        case 'graph.fit':
        case 'graph.zoom':
        case 'graph.pan':
          return done({ accepted: true })
        default:
          return fail('未知命令', 'unknown-command')
      }
    },

    dispose() {
      listeners.clear()
      for (const timer of timers) clearTimeout(timer)
      timers.clear()
    },
  }

  return host
}
