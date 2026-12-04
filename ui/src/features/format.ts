import type { ActivityItem, AgentId, ExtendedDetailProgress, Selection } from './types'

export const AGENT_OPTIONS: ReadonlyArray<{ id: AgentId; label: string }> = [
  { id: 'claude', label: 'Claude Code' },
  { id: 'agy', label: 'Antigravity' },
  { id: 'codex', label: 'Codex CLI' },
  { id: 'deepseek', label: 'DeepSeek' },
]

export const DEFAULT_AGENT: AgentId = 'claude'

export const MODEL_UNKNOWN = '模型未上报'
export const EFFORT_UNKNOWN = '未上报'

const AGENT_TITLE: Record<string, string> = {
  claude: 'Claude Code',
  agy: 'Antigravity',
  codex: 'Codex CLI',
  deepseek: 'DeepSeek',
}

const STATUS_TITLE: Record<string, string> = {
  running: '执行中',
  returned: '已交回',
  needs_input: '待主 agent 决定',
  failed: '失败',
  interrupted: '已中断',
  cancelled: '已取消',
}

const KIND_TITLE: Record<string, string> = {
  root: '调度',
  job: '派单',
  file: '输入文件',
  result: '回执',
  question: '提问',
  error: '异常',
  tool: '工具事件',
  model: '模型',
  transfer: '材料交接',
  dispatch: '任务派发',
}

export function isAgentId(value: string): value is AgentId {
  return value === 'claude' || value === 'agy' || value === 'codex' || value === 'deepseek'
}

export function agentName(agent?: string): string {
  if (!agent) return '未知执行者'
  if (AGENT_TITLE[agent]) return AGENT_TITLE[agent]
  const trimmed = agent.trim()
  return trimmed || '未知执行者'
}

export function statusName(status?: string, stopping = false): string {
  if (stopping) return '正在停止'
  if (status && STATUS_TITLE[status]) return STATUS_TITLE[status]
  const trimmed = (status ?? '').trim()
  return trimmed || '未知状态'
}

export function jobStatusLabel(status?: string, stopping = false, replay = false): string {
  if (replay && status === 'running') {
    return '执行中（回放）'
  }
  return statusName(status, stopping)
}

export function kindTitle(kind?: string): string {
  if (!kind) return ''
  return KIND_TITLE[kind] ?? ''
}

export function modelLabel(model?: string): string {
  const trimmed = (model ?? '').trim()
  return trimmed || MODEL_UNKNOWN
}

export function modelOrigin(source?: string): string {
  switch (source) {
    case 'init':
      return '客户端自报'
    case 'reported':
      return '本次运行记录'
    case 'requested':
      return '派工命令指定'
    default:
      return ''
  }
}

export function cleanEffort(value?: string): string {
  if (!value) return ''
  const trimmed = value.replace(/^ +| +$/g, '')
  if (!trimmed || Array.from(trimmed).length > 32) {
    return ''
  }
  for (const ch of trimmed) {
    const code = ch.codePointAt(0) ?? 0
    if (code < 0x20 || code === 0x7f) {
      return ''
    }
  }
  return trimmed
}

export function effortLabel(effort?: string): string {
  return cleanEffort(effort) || EFFORT_UNKNOWN
}

export function effortEvidence(effort?: string, source?: string): string {
  const cleaned = cleanEffort(effort)
  if (!cleaned) {
    return `${EFFORT_UNKNOWN}（本单没有可核对的强度记录）`
  }
  if (cleaned === EFFORT_UNKNOWN || cleaned.includes('（来源：') || cleaned.includes('没有可核对')) {
    return cleaned
  }
  const origin = modelOrigin(source)
  if (origin) {
    return `${cleaned}（来源：${origin}）`
  }
  return cleaned
}

/** 界面展示时把 NUL 映射为可见符号，保留原始位置；复制/提交逻辑可独立保留原文。 */
export function visibleText(text: string): string {
  return text.replace(/\u0000/g, '␀')
}

/**
 * 新旧派工器都用首个空行分隔指令头与用户简报；重试回填和摘要共用这条边界。
 * 对齐 topology.go:briefText。
 */
export function briefText(body?: string): string {
  if (!body) return ''
  if (
    body.startsWith('你是当前对话点名的执行者。') ||
    body.startsWith('你是当前 Codex 负责人点名的执行者。')
  ) {
    const normalized = body.replace(/\r\n/g, '\n')
    const split = normalized.indexOf('\n\n')
    if (split >= 0) {
      return normalized.slice(split + 2)
    }
  }
  return body
}

/**
 * 重派时正文可能含原始 NUL。若用户未编辑则返回原文，用户新输入的 ␀ 视为字面字符。
 */
export function submittedBrief(original: string, initial: string, edited: string): string {
  if (edited === initial) {
    return original
  }
  return edited
}

/**
 * 对齐 detail.go:detailPreview + toolText。
 * 识别工具的结构化信封；原文视图与复制始终使用未加工的原始消息。
 */
export function detailPreview(
  kind: string,
  name: string,
  raw: string,
): { text: string; markdown: boolean } {
  if (kind === 'file' || kind === 'transfer') {
    const dot = name.lastIndexOf('.')
    const slash = Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\'))
    const ext = dot > slash ? name.slice(dot).toLowerCase() : ''
    return {
      text: raw,
      markdown: ext === '.md' || ext === '.markdown' || ext === '.mdown' || ext === '',
    }
  }
  if (kind !== 'tool') {
    return {
      text: raw,
      markdown: kind !== 'root' && kind !== 'model',
    }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { text: raw, markdown: true }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { text: raw, markdown: true }
  }
  const envelope = parsed as Record<string, unknown>
  for (const key of ['tool_result', 'result', 'output', 'content']) {
    const extracted = extractToolText(envelope[key])
    if (extracted !== '') {
      return { text: extracted, markdown: true }
    }
  }
  return { text: raw, markdown: false }
}

function extractToolText(value: unknown): string {
  if (typeof value === 'string') {
    return value
  }
  if (Array.isArray(value)) {
    const parts: string[] = []
    for (const item of value) {
      const text = extractToolText(item)
      if (text !== '') parts.push(text)
    }
    return parts.join('\n\n')
  }
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>
    for (const key of ['text', 'output', 'content']) {
      const text = extractToolText(record[key])
      if (text !== '') return text
    }
  }
  return ''
}

const SUMMARY_INPUT_LIMIT = 16 * 1024

/**
 * 从工具参数/结果中提取路径或命令摘要，超长时保留开头和结尾。
 */
export function toolTarget(raw?: string): string {
  if (!raw || raw.length > SUMMARY_INPUT_LIMIT) {
    return ''
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return ''
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return ''
  }
  let args = parsed as Record<string, unknown>
  if (args.parameters && typeof args.parameters === 'object' && !Array.isArray(args.parameters)) {
    const inner = args.parameters as Record<string, unknown>
    if (Object.keys(inner).length > 0) {
      args = inner
    }
  }
  for (const key of ['Path', 'path', 'file_path', 'TargetFile', 'CommandLine', 'command', 'cmd']) {
    const value = args[key]
    if (typeof value !== 'string' || value === '') continue
    const line = value.trim().split(/\s+/).join(' ')
    if (!line) continue
    const runes = Array.from(line)
    if (runes.length > 90) {
      return `${runes.slice(0, 44).join('')}…${runes.slice(runes.length - 45).join('')}`
    }
    return line
  }
  return ''
}

/** 对齐 progress.go:summary —— 只有 total > 0 时才包含计划比例。 */
export function formatProgressSummary(progress?: ExtendedDetailProgress): string {
  if (!progress) return ''
  if (progress.summary && progress.summary.trim() !== '') {
    if (progress.total <= 0 && /计划\s*\d+\s*\/\s*0/.test(progress.summary)) {
      return progress.phase ?? ''
    }
    return progress.summary
  }
  const parts: string[] = []
  if (progress.phase) parts.push(progress.phase)
  if (progress.total > 0) {
    parts.push(`计划 ${progress.done}/${progress.total}`)
  }
  if ((progress.finished ?? 0) > 0) {
    parts.push(`${progress.finished} 次工具调用已结束`)
  }
  if ((progress.failed ?? 0) > 0) {
    parts.push(`${progress.failed} 次失败`)
  }
  return parts.join('  ·  ')
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B'
  if (bytes < 1024) return `${Math.round(bytes)} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

export function formatClock(value?: string): string {
  if (!value) return '--:--:--'
  if (/^\d{2}:\d{2}:\d{2}$/.test(value.trim())) return value.trim()
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

export function formatDateTime(value?: string): string {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

export function formatDurationSeconds(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  if (h > 0) return `${h}h${m}m${s}s`
  if (m > 0) return `${m}m${s}s`
  return `${s}s`
}

export function formatElapsedSince(startedIso?: string, nowMs = Date.now()): string {
  if (!startedIso) return ''
  const start = new Date(startedIso).getTime()
  if (Number.isNaN(start)) return ''
  return formatDurationSeconds((nowMs - start) / 1000)
}

/** 拼接事件元数据与原始正文，保留控制字符的位置。 */
export function eventDetailBody(ev: ActivityItem): string {
  const lines: string[] = []
  if (ev.at) {
    lines.push(`时间：${formatDateTime(ev.at)}`)
  }
  if (ev.job) {
    lines.push(`任务：${ev.job}${ev.agent ? `（${ev.agent}）` : ''}`)
  }
  const stage = ev.stage || '事件'
  let action = ev.action || ev.label || ''
  if (ev.call) {
    action = action ? `${action} · ${ev.call}` : ev.call
  }
  lines.push(`事件：${stage}${action ? `  ·  ${action}` : ''}`)
  if (ev.meta) {
    lines.push(ev.meta)
  }
  let body = lines.join('\n')
  if (ev.detail) {
    body += `\n\n${ev.detail}`
  }
  return visibleText(body)
}

/** 生成事件列表的单行摘要。 */
export function eventActionSummary(ev: ActivityItem): string {
  if (ev.call) {
    let summary = `${ev.action || ev.label} · ${ev.call}`
    const target = toolTarget(ev.detail)
    if (target) {
      summary += ` · ${target}`
    }
    return visibleText(summary)
  }
  return visibleText(ev.action || ev.label || '')
}

/** 按时间倒序（最新优先），保持同时间元素的逆序稳定性以与 Go 的 reverseActivities 一致。 */
export function reverseActivities(events: readonly ActivityItem[]): ActivityItem[] {
  const rows = events.slice().reverse()
  return rows
}

/** 校验工作区绝对路径（支持 Windows 盘符、UNC 路径以及 POSIX 绝对路径）。 */
export function isAbsoluteWorkspacePath(raw: string): boolean {
  const trimmed = raw.trim()
  if (!trimmed) return false
  if (/^[a-zA-Z]:[\\/]/.test(trimmed)) return true
  if (/^\\\\[^\\/\s]+[\\/][^\\/\s]+/.test(trimmed)) return true
  if (trimmed.startsWith('/')) return true
  return false
}

/** 生成用于详情请求去重与过期响应丢弃的稳定键。 */
export function selectionKey(selection: Selection, replayActive: boolean, replayFrame?: number): string {
  const framePart = replayActive ? String(selection.frame ?? replayFrame ?? '') : 'live'
  return `${selection.sourceId}\u0000${selection.kind}\u0000${selection.id}\u0000${framePart}`
}

/** 剪贴板写入：优先使用注入器或浏览器 Clipboard API，不可用时安全降级。 */
export async function writeClipboardText(
  text: string,
  customWriter?: (text: string) => Promise<void>,
): Promise<void> {
  if (customWriter) {
    await customWriter(text)
    return
  }
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text)
    return
  }
  if (typeof document !== 'undefined') {
    const area = document.createElement('textarea')
    area.value = text
    area.setAttribute('readonly', '')
    area.style.position = 'fixed'
    area.style.opacity = '0'
    area.style.pointerEvents = 'none'
    document.body.appendChild(area)
    area.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(area)
    if (ok) return
  }
  throw new Error('当前环境不支持写入剪贴板')
}
