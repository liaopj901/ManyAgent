import type { HostStatus, ReplayState, Source, WorkspaceSummary } from '../app/contracts'

export interface StatusBarProps {
  status: HostStatus
  statusMessage?: string
  source?: Source
  summary: WorkspaceSummary
  replay: ReplayState
  nodeCount: number
}

const connectionText: Record<HostStatus, string> = {
  idle: '待连接',
  connecting: '正在连接本机服务',
  ready: '本机服务已连接',
  error: '本机服务连接失败',
  closed: '本机服务已关闭',
}

const connectionColor: Record<HostStatus, string> = {
  idle: '#94a3b8',
  connecting: '#b45309',
  ready: '#15803d',
  error: '#b91c1c',
  closed: '#64748b',
}

export function StatusBar(props: StatusBarProps) {
  const { status, statusMessage, source, summary, replay, nodeCount } = props
  const warnings = summary.warnings
  const main = replay.active
    ? `回放 · 第 ${replay.frame + 1} / ${replay.frameCount} 帧${replay.at ? ` · ${replay.at}` : ''}`
    : [
        `${summary.jobs} 派单`,
        `${summary.running} 执行中`,
        summary.stopping > 0 ? `${summary.stopping} 停止中` : '',
        `${nodeCount} 节点`,
      ]
        .filter(Boolean)
        .join(' · ')

  return (
    <footer className="wa-status" aria-live="polite">
      <span
        aria-hidden="true"
        style={{
          width: 7,
          height: 7,
          borderRadius: '50%',
          background: connectionColor[status],
          flex: 'none',
        }}
      />
      <span style={{ flex: 'none' }}>{connectionText[status]}</span>
      <span className="wa-status-main" title={statusMessage ?? source?.path}>
        {status === 'error' && statusMessage ? statusMessage : main}
      </span>
      {warnings.length > 0 ? (
        <span className="wa-status-warn" title={warnings.join('\n')}>
          {warnings.length} 条记录警告
        </span>
      ) : null}
      <span className="wa-status-hints" aria-hidden="true">
        <span>
          <kbd>Enter</kbd> 循环搜索
        </span>
        <span>
          <kbd>Home</kbd> 适应
        </span>
        <span>
          <kbd>Esc</kbd> 收起
        </span>
        <span>
          <kbd>滚轮</kbd> 滚动
        </span>
        <span>
          <kbd>Ctrl+滚轮</kbd> 缩放
        </span>
        <span>
          <kbd>← ↑ ↓ →</kbd> 平移
        </span>
      </span>
    </footer>
  )
}
