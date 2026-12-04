/**
 * 样例宿主：在没有 WebView2 的环境里（npm run dev、单元测试）走与真实宿主相同的调用路径。
 *
 * 命令语义对照 Go 的同名实现（ui_host_*_windows.go），不是另立一套。
 * 场景可重放（sampleSteps）、失败可注入（options.fail），供 2、3、4 在浏览器里开发。
 */
import type {
  CommandContext,
  CommandResults,
  HostClient,
  HostCommand,
  HostError,
  HostEvent,
  HostResult,
  HostStatus,
  Selection,
  StatePayload,
  WorkspaceSnapshot,
} from './types'
import { buildScene, JOBS_BY_SOURCE, SAMPLE_SOURCES } from './samples'
import { detailOf, dispatchContextOf, eventsOf, nodeExists, replayEventsOf, searchHits } from './sampleData'

export interface SampleState {
  sourceId: string
  selected: Selection | null
  replay: { active: boolean; playing: boolean; frame: number; frameCount: number; at?: string; label?: string }
  collapsed: Record<string, boolean>
  revision: number
  generation: number
  seq: number
}

export interface SampleStep {
  label: string
  command: HostCommand
}

/** “打开工作流 → 点交接边 → 回放到回执之前 → 返回实时 → 定位到工具事件”的可重放步骤。 */
export const sampleSteps: SampleStep[] = [
  { label: '打开支付重构', command: { type: 'source.select', sourceId: 'sample-pay' } },
  {
    label: '点击交接边 result/a → job/b',
    command: { type: 'selection.select', selection: { kind: 'edge', id: 'e:"result/a":"job/b":"transfer"#0', sourceId: 'sample-pay' } },
  },
  { label: '进入回放', command: { type: 'replay.enter' } },
  { label: '跳到 a 回执之前', command: { type: 'replay.seek', frame: 1 } },
  { label: '返回实时', command: { type: 'replay.exit' } },
  { label: '定位到工具事件', command: { type: 'locate', nodeId: 'step/a/2' } },
  { label: '切到文档站（失败任务）', command: { type: 'source.select', sourceId: 'sample-docs' } },
  { label: '切到空目录', command: { type: 'source.select', sourceId: 'sample-empty' } },
]

export interface SampleHostOptions {
  /** 每条命令的人工延迟（毫秒），默认 40，用来观察加载态。 */
  latencyMs?: number
  /** 返回错误文字时该命令以失败响应结束；用来测试前端的错误处理。 */
  fail?: (command: HostCommand) => string | false
  /** 诊断日志。 */
  log?: (message: string) => void
}

/** 与 Go commandSpec.sourceless 一致：这些命令不绑定当前来源，不做过期检查。 */
const SOURCELESS = new Set<string>(['host.initialize', 'source.chooseDirectory', 'project.setCollapsed', 'source.import'])

interface SampleHostInternal extends HostClient {
  /** 当前样例状态的只读副本。 */
  state(): SampleState
}

export function createSampleHost(options: SampleHostOptions = {}): SampleHostInternal {
  const listeners = new Set<(event: HostEvent) => void>()
  const timers = new Set<ReturnType<typeof setTimeout>>()
  const log = options.log ?? (() => {})
  const state: SampleState = {
    sourceId: 'sample-pay', selected: null,
    replay: { active: false, playing: false, frame: 0, frameCount: 0 },
    collapsed: {}, revision: 0, generation: 0, seq: 0,
  }
  let status: HostStatus = 'idle'

  const emit = (event: HostEvent): void => {
    state.seq += 1
    for (const listener of [...listeners]) listener(event)
  }
  const later = <T>(fn: () => T): Promise<T> =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        timers.delete(timer)
        try {
          resolve(fn())
        } catch (error) {
          reject(error)
        }
      }, options.latencyMs ?? 40)
      timers.add(timer)
    })

  /** 回放截止时刻：晚于它的事件不出现，与 Go jobsAt 一致。 */
  const frameTime = (): string | undefined => {
    if (!state.replay.active) return undefined
    return mainEvents()[state.replay.frame]?.at
  }
  const mainEvents = () => replayEventsOf(JOBS_BY_SOURCE[state.sourceId] ?? [])

  const scene = () =>
    buildScene(state.sourceId, {
      selected: state.selected?.kind === 'node' ? state.selected.id : '',
      selectedEdge: state.selected?.kind === 'edge' ? state.selected.id : '',
      replay: state.replay.active,
      focusStep: state.replay.active ? undefined : state.selected?.kind === 'node' ? state.selected.id : undefined,
      until: frameTime(),
    })

  const patch = (reset: boolean) => {
    const s = scene()
    return {
      reset, sourceId: state.sourceId, replay: state.replay.active,
      baselineReady: true,
      emptyTitle: s.jobs.length === 0 ? (state.sourceId === 'sample-empty' ? '等待派单记录' : '还没有对话') : '等待派单记录',
      emptyHint: s.jobs.length === 0 ? (state.sourceId === 'sample-empty' ? '点击「新建派单」开始协作' : '点击左侧「＋ 目录」导入派单记录') : '点击「新建派单」开始协作',
      upsertNodes: s.nodes, upsertEdges: s.edges,
      selectedNode: state.selected?.kind === 'node' ? state.selected.id : '',
      selectedEdge: state.selected?.kind === 'edge' ? state.selected.id : '',
      // 与 Go 宿主一致：暂停回放关闭动效，正在播放的回放与实时执行开启动效。
      animating: s.nodes.some((n) => n.active) && (!state.replay.active || state.replay.playing),
      openScene: reset && s.nodes.length > 0,
    }
  }

  const summary = (): WorkspaceSnapshot['summary'] => {
    const s = scene()
    return {
      jobs: s.jobs.length,
      running: s.nodes.filter((n) => n.kind === 'job' && n.runState === 'running').length,
      stopping: s.nodes.filter((n) => n.runState === 'stopping').length,
      nodes: s.nodes.length, edges: s.edges.length, warnings: [],
    }
  }

  const snapshot = (): WorkspaceSnapshot => {
    state.revision += 1
    return {
      protocolVersion: 1, revision: state.revision, generation: state.generation, sourceId: state.sourceId,
      sources: SAMPLE_SOURCES, collapsed: { ...state.collapsed }, graph: patch(true), summary: summary(),
      selection: state.selected, replay: { ...state.replay }, canDispatch: true,
      workspace: 'D:\\work\\pay', status: state.replay.active ? '回放' : '实时',
    }
  }

  const statePayload = (): StatePayload => ({
    revision: state.revision,
    sourceId: state.sourceId,
    sources: SAMPLE_SOURCES,
    collapsed: { ...state.collapsed },
    summary: summary(),
    canDispatch: true,
    status: state.replay.active ? '回放' : '实时',
  })

  const pushState = (): void =>
    emit({
      type: 'state',
      state: statePayload(),
      generation: state.generation,
    })
  const pushGraph = (): void => emit({ type: 'graph', patch: patch(false) })
  const pushSelection = (): void => emit({ type: 'selection', selection: state.selected, sourceId: state.sourceId, generation: state.generation })
  const pushReplay = (): void => emit({ type: 'replay', replay: { ...state.replay }, sourceId: state.sourceId, generation: state.generation })
  const pushFrame = (): void => { pushReplay(); pushSelection(); pushGraph() }

  const fail = (requestId: string, code: HostError['code'], message: string, retryable = false): HostResult<never> => {
    state.seq += 1
    return { ok: false, requestId, sourceId: state.sourceId, generation: state.generation, error: { code, message, retryable } }
  }
  const ok = <T>(requestId: string, data: T): HostResult<T> => {
    state.seq += 1
    return { ok: true, requestId, sourceId: state.sourceId, generation: state.generation, data }
  }

  return {
    state: () => ({ ...state, replay: { ...state.replay }, collapsed: { ...state.collapsed }, selected: state.selected ? { ...state.selected } : null }),

    async connect(): Promise<void> {
      emit({ type: 'connection', status: 'connecting' })
      await later(() => undefined)
      status = 'ready'
      emit({ type: 'connection', status: 'ready' })
    },

    subscribe(listener): () => void {
      listeners.add(listener)
      listener({ type: 'connection', status })
      return () => { listeners.delete(listener) }
    },

    async invoke<K extends keyof CommandResults>(command: Extract<HostCommand, { type: K }>, context?: CommandContext): Promise<HostResult<CommandResults[K]>> {
      await later(() => undefined)
      const requestId = `sample-${state.seq + 1}`
      const injected = options.fail?.(command)
      if (injected) return fail(requestId, 'internal', injected, true)
      if (!SOURCELESS.has(command.type) && context?.sourceId !== undefined) {
        const staleSource = context.sourceId !== state.sourceId
        const staleGeneration = context.generation !== undefined && context.generation !== state.generation
        if (staleSource || staleGeneration) return fail(requestId, 'stale-source', '对话已切换，请在当前对话重试', true)
      }
      log(`sample host ← ${command.type}`)
      const data = execute(command)
      if (data instanceof Failure) return fail(requestId, data.code, data.message, data.retryable)
      return ok(requestId, data as CommandResults[K])
    },

    dispose(): void {
      for (const timer of timers) clearTimeout(timer)
      timers.clear()
      listeners.clear()
      status = 'closed'
    },
  }

  function execute(command: HostCommand): CommandResults[keyof CommandResults] | Failure {
    switch (command.type) {
      case 'host.initialize': return snapshot()
      case 'source.select': {
        if (!SAMPLE_SOURCES.some((s) => s.id === command.sourceId)) return new Failure('not-found', '未找到对话')
        state.sourceId = command.sourceId
        state.generation += 1
        state.revision += 1
        state.selected = null
        state.replay = { active: false, playing: false, frame: 0, frameCount: 0 }
        pushState()
        pushGraph()
        return { accepted: true }
      }
      case 'source.chooseDirectory': return { path: 'D:\\work\\next-project\\jobs' }
      case 'source.import': case 'source.rename': case 'source.remove': return { accepted: true }
      case 'project.setCollapsed':
        state.collapsed = { ...state.collapsed, [command.projectKey]: command.collapsed }
        return { accepted: true }
      case 'search': {
        const hits = command.query.trim() === '' ? [] : searchHits(state.sourceId, command.query.trim().toLowerCase())
        return { hits, total: hits.length }
      }
      case 'locate': {
        if (!nodeExists(state.sourceId, command.nodeId)) return new Failure('not-found', '节点已不在当前视图中')
        state.selected = { kind: 'node', id: command.nodeId, sourceId: state.sourceId }
        pushSelection(); pushGraph()
        const n = scene().nodes.find((x) => x.id === command.nodeId)
        if (n) emit({ type: 'locate', nodeId: n.id, x: n.x, y: n.y, sourceId: state.sourceId, generation: state.generation })
        return { accepted: true }
      }
      case 'selection.select': {
        const found = command.selection.kind === 'node'
          ? nodeExists(state.sourceId, command.selection.id)
          : scene().edges.some((e) => e.id === command.selection.id)
        if (!found) return new Failure('not-found', command.selection.kind === 'edge' ? '连线已不在当前视图中' : '节点已不在当前视图中')
        state.selected = { ...command.selection, sourceId: state.sourceId }
        pushSelection(); pushGraph()
        return { accepted: true }
      }
      case 'detail.get': return detailOf(command.selection, state.replay)
      case 'events.list': return eventsOf(state.sourceId, command.scope, command.jobId, state.replay)
      case 'replay.enter': case 'replay.seek': case 'replay.play': case 'replay.pause': case 'replay.exit':
        return replay(command)
      case 'dispatch.context': return dispatchContextOf(command.mode, command.jobId)
      case 'dispatch.create': {
        if (command.brief.trim() === '') return new Failure('dispatch', '请输入派单说明', true)
        return { id: `${command.agent}-${String(100500 + state.revision)}-abc123` }
      }
      case 'job.stop': return { accepted: true }
      default:
        return new Failure('unknown-command', `宿主不支持命令：${(command as { type: string }).type}`)
    }
  }

  function replay(command: Extract<HostCommand, { type: 'replay.enter' | 'replay.seek' | 'replay.play' | 'replay.pause' | 'replay.exit' }>): CommandResults[keyof CommandResults] | Failure {
    const events = mainEvents()
    // 进入与退出在任何时候都合法；播放、暂停、跳帧只属于回放中。
    if ((command.type === 'replay.play' || command.type === 'replay.pause' || command.type === 'replay.seek') && !state.replay.active) {
      return new Failure('denied', '当前不在回放中')
    }
    switch (command.type) {
      case 'replay.enter':
        if (events.length === 0) return new Failure('invalid-input', '当前工作流还没有可回放的事件', true)
        state.replay = { active: true, playing: true, frame: 0, frameCount: events.length, at: events[0].at, label: events[0].label }
        state.selected = { kind: 'node', id: events[0].key, sourceId: state.sourceId }
        pushFrame()
        return { replay: { ...state.replay }, events }
      case 'replay.seek': {
        if (command.frame < 0 || command.frame >= events.length) return new Failure('invalid-input', `回放帧 ${command.frame} 超出范围（共 ${events.length} 帧）`, true)
        state.replay = { ...state.replay, playing: false, frame: command.frame, at: events[command.frame].at, label: events[command.frame].label }
        state.selected = { kind: 'node', id: events[command.frame].key, sourceId: state.sourceId }
        pushFrame()
        return { replay: { ...state.replay }, events }
      }
      case 'replay.play':
        if (state.replay.frame === events.length - 1) {
          state.replay = { ...state.replay, frame: 0, at: events[0].at, label: events[0].label }
          state.selected = { kind: 'node', id: events[0].key, sourceId: state.sourceId }
          pushFrame()
          return { replay: { ...state.replay, playing: true }, events }
        }
        state.replay = { ...state.replay, playing: true }
        pushReplay()
        pushGraph()
        return { accepted: true }
      case 'replay.pause':
        state.replay = { ...state.replay, playing: false }
        pushReplay()
        pushGraph()
        return { accepted: true }
      case 'replay.exit':
        state.replay = { active: false, playing: false, frame: 0, frameCount: 0 }
        state.selected = null
        pushFrame()
        return { accepted: true }
    }
  }
}

/** 命令失败的内部分表示，execute 返回它时由 invoke 转成失败响应。 */
class Failure {
  constructor(readonly code: HostError['code'], readonly message: string, readonly retryable = false) {}
}

/** 用 sampleSteps 逐步推进一个样例宿主；每一步都是一条真实的宿主命令。 */
export async function play(host: HostClient, steps: SampleStep[] = sampleSteps, context?: CommandContext): Promise<Array<HostResult<CommandResults[keyof CommandResults]>>> {
  const out: Array<HostResult<CommandResults[keyof CommandResults]>> = []
  for (const step of steps) {
    out.push((await host.invoke(step.command as never, context)) as HostResult<CommandResults[keyof CommandResults]>)
  }
  return out
}
