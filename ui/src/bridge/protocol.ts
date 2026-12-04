/**
 * 协议的运行时校验。边界上不信任 JSON 形状：类型检查管不到消息桥。
 * 所有校验只做结构检查，不抛异常——畸形消息按失败处理并带上可读原因。
 */
import type {
  ClientCommandType,
  ClientEnvelope,
  CommandResults,
  GraphPatch,
  HostEnvelope,
  HostErrorCode,
  HostResult,
  HostStatus,
  LocatePayload,
  Selection,
} from './types'
import { PROTOCOL_VERSION } from './types'

export class ProtocolError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ProtocolError'
  }
}

type Checker = (value: unknown) => boolean

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isString = (v: unknown): v is string => typeof v === 'string'
const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const isBool = (v: unknown): v is boolean => typeof v === 'boolean'
const optional = (check: Checker): Checker => (v) => v === undefined || check(v)
const arrayOf = (check: Checker): Checker => (v) => Array.isArray(v) && v.every(check)

/** 字段表：缺失必填字段或类型不符即拒绝。 */
function shape(fields: Record<string, Checker>): Checker {
  return (v) => {
    if (!isObject(v)) return false
    for (const [key, check] of Object.entries(fields)) {
      if (!check(v[key])) return false
    }
    return true
  }
}

const colorString = (v: unknown): boolean => isString(v) && /^#[0-9a-f]{6}$/i.test(v)

/** 结构与 Go graphPalette / graphActiveVisual / graphMotionSpec 等一一对应。 */
const paletteCheck = shape({
  accent: colorString,
  headerBg: colorString,
  divider: colorString,
  badgeBg: colorString,
  badgeText: colorString,
  border: colorString,
})
const activeVisualCheck = shape({
  accent: colorString,
  halo: colorString,
  headerBg: colorString,
  divider: colorString,
  badgeBg: colorString,
  badgeText: colorString,
  metaText: colorString,
  previewFg: colorString,
  miniFill: colorString,
  label: isString,
  shortLabel: isString,
  glyph: isString,
})
const motionSpecCheck = shape({
  edgeRail: colorString,
  flowColor: colorString,
  flowGlow: colorString,
  flowHead: colorString,
  flowGlint: colorString,
  flowSpeed: isNumber,
  spinSpeed: isNumber,
  subdued: isBool,
})
const effortColorsCheck = shape({ fill: colorString, border: colorString, fg: colorString })
const statusStyleCheck = shape({ color: colorString, bold: isBool, dotted: isBool })

export const graphNodeCheck: Checker = shape({
  id: isString,
  x: isNumber,
  y: isNumber,
  col: isNumber,
  kind: isString,
  kindTitle: isString,
  runState: isString,
  title: isString,
  sub: isString,
  executor: isString,
  model: isString,
  modelUnknown: isBool,
  jobId: isString,
  effort: isString,
  effortChip: isString,
  meta: isString,
  metaClock: isString,
  preview: isString,
  active: isBool,
  pal: paletteCheck,
  av: activeVisualCheck,
  spec: motionSpecCheck,
  effortColors: effortColorsCheck,
  statusStyle: statusStyleCheck,
})
export const graphEdgeCheck: Checker = shape({
  id: isString,
  from: isString,
  to: isString,
  kind: isString,
  active: isBool,
  directSelected: isBool,
  connected: isBool,
  edgeColor: colorString,
  accent: colorString,
  spec: motionSpecCheck,
})

const sourceCheck: Checker = shape({
  id: isString,
  name: isString,
  path: isString,
  removed: optional(isBool),
  projectPath: optional(isString),
  projectMixed: optional(isBool),
})
const selectionCheck: Checker = shape({
  kind: (v) => v === 'node' || v === 'edge',
  id: isString,
  sourceId: isString,
  jobId: optional(isString),
  frame: optional(isNumber),
})
const replayCheck: Checker = shape({
  active: isBool,
  playing: isBool,
  frame: isNumber,
  frameCount: isNumber,
  at: optional(isString),
  label: optional(isString),
})
const summaryCheck: Checker = shape({
  jobs: isNumber,
  running: isNumber,
  stopping: isNumber,
  nodes: isNumber,
  edges: isNumber,
  warnings: arrayOf(isString),
})
const collapsedCheck: Checker = (v) => isObject(v) && Object.values(v).every(isBool)

export const graphPatchCheck: Checker = shape({
  reset: optional(isBool),
  baselineReady: optional(isBool),
  sourceId: isString,
  replay: isBool,
  emptyTitle: isString,
  emptyHint: isString,
  upsertNodes: optional(arrayOf(graphNodeCheck)),
  removeNodes: optional(arrayOf(isString)),
  upsertEdges: optional(arrayOf(graphEdgeCheck)),
  removeEdges: optional(arrayOf(isString)),
  selectedNode: isString,
  selectedEdge: isString,
  animating: isBool,
  openScene: optional(isBool),
})

const stateCheck: Checker = shape({
  revision: isNumber,
  sourceId: isString,
  sources: arrayOf(sourceCheck),
  collapsed: collapsedCheck,
  summary: summaryCheck,
  canDispatch: isBool,
  status: isString,
})
const snapshotCheck: Checker = shape({
  protocolVersion: (v) => v === PROTOCOL_VERSION,
  revision: isNumber,
  generation: isNumber,
  sourceId: isString,
  sources: arrayOf(sourceCheck),
  collapsed: collapsedCheck,
  graph: graphPatchCheck,
  summary: summaryCheck,
  canDispatch: isBool,
  workspace: isString,
  status: isString,
  selection: (v) => v === null || selectionCheck(v),
  replay: replayCheck,
})

const detailMetaCheck: Checker = shape({
  jobId: optional(isString),
  kind: optional(isString),
  runState: optional(isString),
  status: optional(isString),
  stopping: optional(isBool),
  executor: optional(isString),
  model: optional(isString),
  modelUnknown: optional(isBool),
  modelSource: optional(isString),
  effort: optional(isString),
  effortSource: optional(isString),
  senderModel: optional(isString),
  senderModelSource: optional(isString),
  senderEffort: optional(isString),
  senderEffortSource: optional(isString),
  fromTitle: optional(isString),
  toTitle: optional(isString),
  permission: optional(isString),
  coordinator: optional(isString),
  startedAt: optional(isString),
  updatedAt: optional(isString),
  started: optional(isString),
  duration: optional(isString),
  workspace: optional(isString),
  sourcePath: optional(isString),
  materials: optional(arrayOf(shape({ name: isString, size: isNumber, from: optional(isString) }))),
  progress: optional(
    shape({
      phase: isString,
      done: isNumber,
      total: isNumber,
      finished: isNumber,
      failed: isNumber,
      summary: isString,
    }),
  ),
})
const detailCheck: Checker = shape({
  selection: selectionCheck,
  title: isString,
  name: isString,
  subtitle: optional(isString),
  kind: isString,
  markdown: isBool,
  body: isString,
  preview: optional(isString),
  meta: optional(detailMetaCheck),
  actions: optional(arrayOf((v) => v === 'handoff' || v === 'retry' || v === 'stop')),
})
const activityCheck: Checker = shape({
  at: isString,
  key: isString,
  label: isString,
  job: isString,
  agent: isString,
  kind: isString,
  stage: isString,
  call: optional(isString),
  action: isString,
  effort: optional(isString),
  meta: optional(isString),
  detail: optional(isString),
})
const eventsResultCheck: Checker = shape({
  items: arrayOf(activityCheck),
  scopeSummary: isString,
  title: isString,
  replay: isBool,
  frame: optional(isNumber),
  frameCount: optional(isNumber),
  frameAt: optional(isString),
})
const replayEventCheck: Checker = shape({ at: isString, key: isString, label: isString, job: isString, kind: isString })
const replayTimelineCheck: Checker = shape({ replay: replayCheck, events: arrayOf(replayEventCheck) })
const dispatchSeedCheck: Checker = shape({
  id: isString,
  agent: isString,
  workspace: isString,
  brief: isString,
  edit: isBool,
  status: isString,
})
const dispatchContextCheck: Checker = shape({
  mode: (v) => v === 'new' || v === 'handoff' || v === 'retry',
  sourceName: isString,
  defaultWorkspace: isString,
  returnedJobs: arrayOf(shape({ id: isString, agent: isString, model: isString, workspace: isString })),
  handoffJob: optional(dispatchSeedCheck),
  retryJob: optional(dispatchSeedCheck),
})

const ackCheck: Checker = shape({ accepted: isBool })
const searchResultCheck: Checker = shape({ hits: arrayOf(isString), total: isNumber })
const chooseDirCheck: Checker = shape({ path: isString })
const dispatchResultCheck: Checker = shape({ id: isString })

/** 每种命令成功载荷的校验器。键集合必须与 CommandResults 一致（下方 never 断言）。 */
export const resultChecks: { [K in keyof CommandResults]: Checker } = {
  'host.initialize': snapshotCheck,
  'source.select': ackCheck,
  'source.chooseDirectory': chooseDirCheck,
  'source.import': ackCheck,
  'source.rename': ackCheck,
  'source.remove': ackCheck,
  'project.setCollapsed': ackCheck,
  search: searchResultCheck,
  locate: ackCheck,
  'selection.select': ackCheck,
  'detail.get': detailCheck,
  'events.list': eventsResultCheck,
  'replay.enter': replayTimelineCheck,
  'replay.play': ackCheck,
  'replay.pause': ackCheck,
  'replay.seek': replayTimelineCheck,
  'replay.exit': ackCheck,
  'dispatch.context': dispatchContextCheck,
  'dispatch.create': dispatchResultCheck,
  'job.stop': ackCheck,
}

/** 与 HostEvent 的可推送种类对应；connection / snapshot / notice 由桥自己合成。 */
type PushKind = 'graph' | 'state' | 'selection' | 'replay' | 'locate'
const pushChecks: Record<PushKind, { payload: Checker; event: (p: unknown, e: HostEnvelope) => unknown }> = {
  graph: { payload: graphPatchCheck, event: (p, e) => ({ type: 'graph', patch: p as GraphPatch, generation: e.generation }) },
  state: { payload: stateCheck, event: (p, e) => ({ type: 'state', state: p, generation: e.generation }) },
  selection: {
    payload: (v) => v === null || selectionCheck(v),
    event: (p, e) => ({ type: 'selection', selection: p as Selection | null, sourceId: e.sourceId ?? '', generation: e.generation ?? 0 }),
  },
  replay: {
    payload: replayCheck,
    event: (p, e) => ({ type: 'replay', replay: p as never, sourceId: e.sourceId ?? '', generation: e.generation ?? 0 }),
  },
  locate: {
    payload: shape({ nodeId: isString, x: isNumber, y: isNumber }),
    event: (p, e) => ({ type: 'locate', ...(p as LocatePayload), sourceId: e.sourceId ?? '', generation: e.generation }),
  },
}

const hostErrorCodes: readonly HostErrorCode[] = [
  'bad-request',
  'unknown-command',
  'stale-source',
  'not-found',
  'invalid-input',
  'io',
  'dispatch',
  'not-running',
  'denied',
  'transport',
  'internal',
]
const hostErrorCheck: Checker = shape({
  code: (v) => isString(v) && (hostErrorCodes as readonly string[]).includes(v),
  message: isString,
  retryable: isBool,
})

/**
 * 解析一条宿主消息的原始 JSON 字符串。
 * 返回分类后的结果；任何畸形输入都归为 invalid 并给出原因，不抛异常。
 */
/**
 * 解析一条宿主消息。
 *
 * WebView2 把宿主 PostWebMessageAsJSON 发出的内容作为已解析的对象交给页面；
 * 而绑定层会把页面自己发出的每条命令原样回显一次，那到达时是字符串。
 * 所以：对象 = 宿主消息；字符串 = 回声，直接忽略。不这样区分的话每条命令会被执行两次——
 * 对 dispatch.create 就是重复派单。
 *
 * 返回分类后的结果；任何畸形输入都归为 invalid 并给出原因，不抛异常。
 */
export function parseHostMessage(data: unknown):
  | { kind: 'invalid'; reason: string }
  | { kind: 'result'; envelope: HostEnvelope; result: HostResult<unknown> }
  | { kind: 'push'; envelope: HostEnvelope; event: unknown }
  | { kind: 'ignored'; reason: string } {
  const envelope = data
  if (!isObject(envelope)) return { kind: 'invalid', reason: '消息不是对象' }
  if (envelope.v !== PROTOCOL_VERSION) {
    return { kind: 'ignored', reason: `协议版本 ${String(envelope.v)} 不是 ${PROTOCOL_VERSION}` }
  }
  if (!isNumber(envelope.seq) || !isString(envelope.kind)) {
    return { kind: 'invalid', reason: '缺少 seq 或 kind' }
  }
  if (!isString(envelope.sourceId) && envelope.sourceId !== undefined) {
    return { kind: 'invalid', reason: 'sourceId 不是字符串' }
  }
  // generation 总是存在：缺了它前端无法区分“代次 0”与“没有代次”，会把首批响应误判为过期。
  if (!isNumber(envelope.generation)) {
    return { kind: 'invalid', reason: '缺少 generation' }
  }
  const typed = envelope as unknown as HostEnvelope

  if (typed.kind === 'result') {
    const payload = typed.payload
    if (!isObject(payload)) return { kind: 'invalid', reason: 'result 缺少 payload' }
    if (payload.ok !== true && payload.ok !== false) return { kind: 'invalid', reason: 'result.ok 不是布尔值' }
    if (payload.requestId !== undefined && !isString(payload.requestId)) {
      return { kind: 'invalid', reason: 'result.requestId 不是字符串' }
    }
    if (payload.ok === false && !hostErrorCheck(payload.error)) {
      return { kind: 'invalid', reason: '失败结果缺少有效的 error' }
    }
    return { kind: 'result', envelope: typed, result: payload as unknown as HostResult<unknown> }
  }
  if (typed.kind === 'notice') {
    const p = typed.payload
    if (!isObject(p) || !isString(p.message)) return { kind: 'invalid', reason: 'notice 缺少 message' }
    const level = p.level === 'warning' || p.level === 'error' ? p.level : 'info'
    return { kind: 'push', envelope: typed, event: { type: 'notice', level, message: p.message } }
  }
  const push = pushChecks[typed.kind as PushKind]
  if (!push) return { kind: 'invalid', reason: `未知消息种类 ${typed.kind}` }
  if (!push.payload(typed.payload)) return { kind: 'invalid', reason: `${typed.kind} 载荷不符合协议` }
  return { kind: 'push', envelope: typed, event: push.event(typed.payload, typed) }
}

export const HOST_STATUSES: readonly HostStatus[] = ['idle', 'connecting', 'ready', 'error', 'closed']

/** 把命令序列化为宿主可解析的 JSON 字符串。 */
export function encodeCommand(
  type: ClientCommandType,
  payload: unknown,
  requestId: string,
  context?: { sourceId?: string; generation?: number },
): string {
  const envelope: ClientEnvelope = { type, requestId, payload }
  if (context?.sourceId !== undefined) envelope.sourceId = context.sourceId
  if (context?.generation !== undefined) envelope.generation = context.generation
  return JSON.stringify(envelope)
}

export function transportFailure(requestId: string, message: string): HostResult<never> {
  return {
    ok: false,
    requestId,
    sourceId: '',
    generation: 0,
    error: { code: 'transport', message, retryable: true },
  }
}

export function isStale(result: HostResult<unknown>, sourceId?: string, generation?: number): boolean {
  if (result.sourceId === '' && result.generation === 0) return false
  if (sourceId !== undefined && result.sourceId !== sourceId) return true
  return generation !== undefined && result.generation !== generation
}
