/**
 * 样例宿主的纯数据部分：把 SAMPLE_JOBS 变成各命令的响应载荷。
 * 每个函数对应一条宿主命令，规则对照 Go 的同名实现，不另立语义。
 */
import type {
  ActivityItem,
  DetailPayload,
  DispatchContextResult,
  EventsListResult,
  ReplayEvent,
  Selection,
} from './types'
import { buildScene, clock, JOBS_BY_SOURCE, SAMPLE_JOBS, type SampleJob } from './samples'

/** 与 Go activities() 相同的顺序：按时间排列；派发、材料、事件、回执各算一条。 */
export function activitiesOf(jobIds: string[]): ActivityItem[] {
  const out: ActivityItem[] = []
  const push = (at: string, item: Omit<ActivityItem, 'at'>): void => {
    out.push({ at, ...item })
  }
  for (const id of jobIds) {
    const job = SAMPLE_JOBS[id]
    const agent = job.agent === 'codex' ? 'Codex CLI' : job.agent === 'claude' ? 'Claude Code' : job.agent === 'agy' ? 'Antigravity' : 'DeepSeek'
    push(job.started, { key: `job/${id}`, label: `派发  ·  ${agent}  ·  ${id}`, job: id, agent, kind: 'dispatch', stage: '派发', action: `派发给 ${agent}`, meta: `权限：${job.edit ? '允许修改工作区文件' : '只读'}\n工作区：${job.workspace}` })
    for (const m of job.materials ?? []) {
      push(job.started, { key: `job/${id}`, label: `材料  ·  ${m.name} → ${id}`, job: id, agent, kind: 'material', stage: '材料', action: `接收上游 ${m.from} · ${m.name} (${m.body.length} B)` })
    }
    job.steps.forEach((step, index) => {
      const isModel = ['init', 'reported', 'requested'].includes(step.state)
      if (isModel) {
        const effort = id === 'a' && index === 0 ? 'high' : id === 'b' ? 'medium' : ''
        push(step.at, { key: `step/${id}/${index}`, label: `${step.label}  ·  ${step.state}`, job: id, agent, kind: 'model', stage: '模型', action: `本次运行记录 · ${step.label}${effort ? ` · 思考 ${effort}` : ''}`, effort: effort || undefined, meta: effort ? `思考强度：${effort}（来源：本次运行记录）` : undefined })
        return
      }
      const upper = step.state.toUpperCase()
      const kind = upper === 'PLAN' ? 'plan' : upper === 'ERROR' || upper === 'FAILED' ? 'error' : 'tool'
      const stage: Record<string, string> = { PLAN: '计划', ACTIVE: '执行工具', RUNNING: '执行工具', DONE: '工具完成', ERROR: '工具失败', FAILED: '工具失败' }
      push(step.at, { key: `step/${id}/${index}`, label: `${step.label}  ·  ${step.state}`, job: id, agent, kind, stage: stage[upper] ?? step.state, action: step.label, call: step.call ? `#${step.call}` : `步骤 ${index + 1}`, detail: step.data })
    })
    if (job.status !== 'running') {
      const stage: Record<string, string> = { returned: '已交回', failed: '失败', needs_input: '待主 agent 决定', interrupted: '已中断', cancelled: '已取消' }
      const kind = job.status === 'returned' ? 'result' : job.status === 'needs_input' ? 'question' : 'error'
      push(job.updated, { key: `${kind}/${id}`, label: `${stage[job.status]}  ·  ${id}`, job: id, agent, kind, stage: stage[job.status] ?? job.status, action: kind === 'result' ? '提交回执 result.md' : stage[job.status] ?? job.status })
    }
  }
  return out.sort((a, b) => a.at.localeCompare(b.at))
}

/** 回放条的时间线刻度（只含主图上的事件，与 Go 一致）。 */
export function replayEventsOf(jobIds: string[]): ReplayEvent[] {
  return activitiesOf(jobIds).map((a) => ({ at: a.at, key: a.key, label: a.label, job: a.job, kind: a.kind }))
}

/** 搜索：节点字段 + 已折叠的工具事件（Go searchWorkflow）。 */
export function searchHits(sourceId: string, needle: string): string[] {
  const hits: string[] = []
  for (const n of buildScene(sourceId).nodes) {
    if ([n.title, n.sub, n.effort, n.meta, n.jobId].join(' ').toLowerCase().includes(needle)) hits.push(n.id)
  }
  for (const id of JOBS_BY_SOURCE[sourceId] ?? []) {
    SAMPLE_JOBS[id].steps.forEach((step, index) => {
      if (`${step.label} ${step.state} ${id}`.toLowerCase().includes(needle)) hits.push(`step/${id}/${index}`)
    })
  }
  return hits
}

/** 一个键是否存在于当前场景，或者是一条可展开的工具事件。 */
export function nodeExists(sourceId: string, key: string): boolean {
  if (buildScene(sourceId).nodes.some((n) => n.id === key)) return true
  const m = /^step\/([^/]+)\/(\d+)$/.exec(key)
  if (!m) return false
  const job = SAMPLE_JOBS[m[1]]
  return !!job && Number(m[2]) < job.steps.length
}

function jobOfKey(key: string): { job?: SampleJob; kind: string; id: string } {
  const [kind, id] = key.split('/')
  return { job: SAMPLE_JOBS[id], kind, id }
}

/** 详情：与 Go detailContent 相同的标题、正文与元数据。正文只在响应里出现，不在图补丁里。 */
export function detailOf(sel: Selection, replay: { active: boolean }): DetailPayload {
  const scene = buildScene(sel.sourceId, { replay: replay.active })
  const node = scene.nodes.find((n) => n.id === sel.id)
  const edge = sel.kind === 'edge' ? scene.edges.find((e) => e.id === sel.id) : undefined
  const base = { selection: sel, markdown: false, body: '', title: '', name: '', kind: '', subtitle: undefined as string | undefined }

  if (sel.kind === 'edge' && edge) {
    const from = scene.nodes.find((n) => n.id === edge.from)
    const to = scene.nodes.find((n) => n.id === edge.to)
    const { job: receiver } = jobOfKey(edge.to)
    // 边的正文是接收方实际收到的内容：派发边是简报，交接边是材料快照，回执边是答复。
    let body = ''
    if (edge.kind === 'dispatch') body = jobOfKey(edge.to).job?.brief ?? ''
    else if (edge.kind === 'transfer') body = receiver?.materials?.[0]?.body ?? ''
    else body = jobOfKey(edge.from).job?.result ?? jobOfKey(edge.from).job?.detail ?? ''
    const sender = edge.kind === 'transfer' ? jobOfKey(edge.from).job : undefined
    const kindTitle: Record<string, string> = { dispatch: '任务派发', transfer: '材料交接', result: '回执', error: '异常', tool: '工具事件', model: '模型' }
    return {
      ...base, title: `${kindTitle[edge.kind] ?? edge.kind} · 交互详情`, name: edge.from === 'root' ? `派发给 ${receiver?.agent ?? ''}` : edge.from.split('/')[1],
      kind: edge.kind, body, markdown: edge.kind === 'transfer' || edge.kind === 'result', subtitle: `${from?.title ?? edge.from} → ${to?.title ?? edge.to}`,
      meta: receiver ? jobMeta(receiver, replay, to?.executor) : undefined,
      ...(sender ? { meta: { ...jobMeta(receiver!, replay, to?.executor), fromTitle: from?.title, toTitle: to?.title, senderModel: sender.model, senderModelSource: 'reported', senderEffort: sender.effort || '未上报', senderEffortSource: sender.effort ? 'reported' : '' } } : {}),
    }
  }
  if (!node) return { ...base, title: '详情', kind: 'unknown', body: '没有可展示的原文。' }
  const { job } = jobOfKey(node.id)
  let body = ''
  if (node.kind === 'root') body = 'D:\\work\\pay\\jobs'
  else if (node.kind === 'job') body = job?.brief ?? ''
  else if (node.kind === 'result') body = job?.result ?? ''
  else if (node.kind === 'error') body = job?.detail ?? ''
  else if (node.kind === 'tool') body = job?.steps[Number(node.id.split('/')[2])]?.data ?? ''
  const kindTitle: Record<string, string> = { root: '调度', job: '派单', result: '回执', error: '异常', tool: '工具事件', model: '模型', file: '输入文件', question: '提问' }
  const actions = replay.active ? [] : node.runState === 'running' ? ['stop' as const] : node.runState === 'returned' ? ['handoff' as const] : node.runState === 'failed' ? ['retry' as const] : []
  return {
    ...base, title: `${kindTitle[node.kind]}详情`, name: node.title, kind: node.kind, body, markdown: node.kind === 'result',
    subtitle: node.preview, meta: job ? jobMeta(job, replay, node.executor) : { jobId: node.jobId || undefined, kind: node.kind, sourcePath: 'D:\\work\\pay\\jobs' },
    actions: actions.length ? actions : undefined,
  }
}

function jobMeta(job: SampleJob, replay: { active: boolean }, executor?: string): NonNullable<DetailPayload['meta']> {
  const statusTitle: Record<string, string> = { running: '执行中', returned: '已交回', failed: '失败', needs_input: '待主 agent 决定', interrupted: '已中断', cancelled: '已取消' }
  const duration = Math.max(0, (Date.parse(job.updated) - Date.parse(job.started)) / 1000)
  const finished = job.steps.filter((s) => ['DONE', 'ERROR', 'FAILED'].includes(s.state.toUpperCase())).length
  const plan = [...job.steps].reverse().find((s) => s.state.toUpperCase() === 'PLAN')
  const planInfo = plan ? (/(?<done>\d+)\/(?<total>\d+)/.exec(plan.data ?? '') ?? /"done":(\d+),"total":(\d+)/.exec(plan.data ?? '')) : null
  return {
    jobId: job.id, runState: job.status, status: replay.active && job.status === 'running' ? '执行中（回放）' : statusTitle[job.status],
    executor, model: job.model, modelUnknown: !job.model, modelSource: job.model ? 'reported' : undefined,
    effort: job.effort || '未上报', effortSource: job.effort ? 'reported' : undefined,
    permission: job.edit ? '可修改' : '只读', started: `派发于 ${job.started.replace('T', ' ').slice(0, 19)}`, startedAt: job.started, updatedAt: job.updated,
    duration: job.status === 'running' ? undefined : `${Math.floor(duration / 60)} 分 ${Math.round(duration % 60)} 秒`, workspace: job.workspace,
    materials: job.materials?.map((m) => ({ name: `${m.from}/result.md`, size: m.body.length, from: m.from })),
    progress: { phase: job.status === 'running' ? `正在执行 ${job.steps[job.steps.length - 1].label}` : statusTitle[job.status], done: planInfo ? Number(planInfo[1] ?? (planInfo.groups as { done: string }).done) : 0, total: planInfo ? Number(planInfo[2] ?? (planInfo.groups as { total: string }).total) : 0, finished, failed: job.steps.filter((s) => ['ERROR', 'FAILED'].includes(s.state.toUpperCase())).length, summary: '' },
  }
}

/** 执行记录：最新在前（与原生表格一致），列表不带事件正文。 */
export function eventsOf(sourceId: string, scope: 'workflow' | 'job', jobId: string | undefined, replay: { active: boolean; frame: number; frameCount: number; at?: string }): EventsListResult {
  const ids = scope === 'job' ? (JOBS_BY_SOURCE[sourceId] ?? []).filter((id) => id === jobId) : JOBS_BY_SOURCE[sourceId] ?? []
  const all = activitiesOf(ids)
  const items = [...all].reverse().map(({ detail: _detail, ...rest }) => rest)
  const first = ids.length === 1 ? SAMPLE_JOBS[ids[0]] : undefined
  const scopeSummary = first
    ? `${first.agent === 'codex' ? 'Codex CLI' : first.agent} · ${first.model} · 思考 ${first.effort || '未上报'} · ${first.status} · ${items.length} 条记录 · 最新优先`
    : `全工作流 · ${ids.length} 张派单 · ${items.length} 条事件 · 最新优先`
  return { items, scopeSummary, title: scope === 'job' ? `执行记录 · ${jobId ?? ''}` : '事件时间线', replay: replay.active, frame: replay.active ? replay.frame : undefined, frameCount: replay.active ? replay.frameCount : undefined, frameAt: replay.active ? replay.at : undefined }
}

/** 派单表单的默认值（Go dispatchContext）。 */
export function dispatchContextOf(mode: 'new' | 'handoff' | 'retry', jobId?: string): DispatchContextResult {
  const returned = (JOBS_BY_SOURCE['sample-pay'] ?? []).filter((id) => SAMPLE_JOBS[id].status === 'returned')
  const seed = (id: string) => {
    const j = SAMPLE_JOBS[id]
    return { id, agent: j.agent, workspace: j.workspace, brief: j.brief, edit: j.edit, status: j.status }
  }
  return {
    mode, sourceName: '支付重构', defaultWorkspace: 'D:\\work\\pay',
    returnedJobs: returned.map((id) => ({ id, agent: SAMPLE_JOBS[id].agent, model: SAMPLE_JOBS[id].model, workspace: SAMPLE_JOBS[id].workspace })),
    handoffJob: mode === 'handoff' && jobId ? seed(jobId) : undefined,
    retryJob: mode === 'retry' && jobId ? seed(jobId) : undefined,
  }
}

export { clock }
