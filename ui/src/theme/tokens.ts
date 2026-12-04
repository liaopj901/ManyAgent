import type { GraphTheme } from '../app/contracts'

/** 中文界面统一字体：全部为 Windows 自带字体，不下载远程字形。 */
export const fontFamily =
  '"Microsoft YaHei UI", "Microsoft YaHei", "Segoe UI", system-ui, -apple-system, sans-serif'

export const colors = {
  ink: '#0f172a',
  body: '#334155',
  muted: '#64748b',
  faint: '#94a3b8',
  line: '#dbe4ea',
  lineStrong: '#c7d4de',
  surface: '#ffffff',
  canvas: '#f8fafc',
  layout: '#f1f5f9',
  accent: '#12675a',
  accentSoft: '#e6f4f0',
  accentStrong: '#0b4f45',
  warning: '#b45309',
  warningSoft: '#fff7e8',
  danger: '#b91c1c',
  dangerSoft: '#fef2f2',
  success: '#15803d',
  successSoft: '#eefbf2',
} as const

export const statusLabels: Record<string, string> = {
  running: '执行中',
  returned: '已交回',
  needs_input: '待主 agent 决定',
  failed: '失败',
  interrupted: '已中断',
  cancelled: '已取消',
  stopping: '正在停止',
  unknown: '未知状态',
}

export function statusLabel(status: string, stopping = false): string {
  if (stopping) return statusLabels.stopping
  return statusLabels[status] ?? (status.trim() || statusLabels.unknown)
}

export function statusColor(status: string, stopping = false): string {
  if (stopping) return '#a16207'
  switch (status) {
    case 'running':
      return '#0f766e'
    case 'returned':
      return colors.success
    case 'needs_input':
      return colors.warning
    case 'failed':
      return colors.danger
    case 'interrupted':
      return '#64748b'
    case 'cancelled':
      return '#6b7280'
    default:
      return colors.muted
  }
}

/** 交给 Agent 3 的画布可读字号与状态色；节点正文不小于 11px。 */
export const graphTheme: GraphTheme = {
  fontFamily,
  fontSize: {
    nodeTitle: 13,
    nodeMeta: 11,
    nodePreview: 12,
    badge: 11,
    edge: 11,
  },
  tone: {
    text: colors.ink,
    muted: colors.muted,
    border: colors.line,
    surface: colors.surface,
    canvas: colors.canvas,
    grid: '#e8eef3',
    selection: colors.accent,
    edge: '#9aabb8',
    edgeActive: colors.accent,
  },
  status: {
    running: statusColor('running'),
    returned: statusColor('returned'),
    needs_input: statusColor('needs_input'),
    failed: statusColor('failed'),
    interrupted: statusColor('interrupted'),
    cancelled: statusColor('cancelled'),
    stopping: statusColor('running', true),
    unknown: statusColor('unknown'),
  },
}
