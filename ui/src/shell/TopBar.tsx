import { Button, Input, Tooltip } from 'antd'
import {
  AimOutlined,
  FolderOpenOutlined,
  HistoryOutlined,
  MenuFoldOutlined,
  PlusOutlined,
  ProfileOutlined,
  SearchOutlined,
  ZoomInOutlined,
  ZoomOutOutlined,
} from '@ant-design/icons'
import type { Source, WorkspaceSummary } from '../app/contracts'
import { sessionName } from '../app/projects'

export interface TopBarProps {
  current?: Source
  summary: WorkspaceSummary
  query: string
  onQueryChange: (value: string) => void
  onSearch: () => void
  onToggleRail: () => void
  onImport: () => void
  onDispatch: () => void
  onFit: () => void
  onZoomIn: () => void
  onZoomOut: () => void
  onToggleReplay: () => void
  replayActive: boolean
  detailOpen: boolean
  onToggleDetail: () => void
  canDispatch: boolean
  hasSelection: boolean
}

export function TopBar(props: TopBarProps) {
  const {
    current,
    summary,
    query,
    onQueryChange,
    onSearch,
    onToggleRail,
    onImport,
    onDispatch,
    onFit,
    onZoomIn,
    onZoomOut,
    onToggleReplay,
    replayActive,
    detailOpen,
    onToggleDetail,
    canDispatch,
    hasSelection,
  } = props

  return (
    <header className="wa-top">
      <div className="wa-brand">
        <span className="wa-brand-mark" aria-hidden="true">
          M
        </span>
        <span>
          <span className="wa-brand-name">ManyAgent</span>
          <span className="wa-brand-sub"> 协作工作台</span>
        </span>
      </div>
      <div className="wa-top-context">
        <span className="wa-top-title" title={current?.name}>
          {current ? sessionName(current) : '未选择对话'}
        </span>
        <span className="wa-top-path" title={current?.path}>
          {summary.jobs} 派单 · {summary.running} 执行中
        </span>
      </div>
      <Input
        className="wa-top-search"
        aria-label="搜索任务、客户端、模型或工具"
        placeholder="搜索任务、客户端、模型或工具"
        prefix={<SearchOutlined />}
        value={query}
        allowClear
        onChange={(event) => onQueryChange(event.target.value)}
        onPressEnter={onSearch}
      />
      <div className="wa-top-actions">
        <Tooltip title="显示或隐藏对话历史">
          <Button
            type="text"
            aria-label="显示或隐藏对话历史"
            icon={<MenuFoldOutlined />}
            onClick={onToggleRail}
          />
        </Tooltip>
        <Tooltip title="导入派单父目录">
          <Button type="text" aria-label="导入派单父目录" icon={<FolderOpenOutlined />} onClick={onImport} />
        </Tooltip>
        <Button
          type="primary"
          icon={<PlusOutlined />}
          disabled={!canDispatch}
          onClick={onDispatch}
        >
          新建派单
        </Button>
        <span className="wa-divider" />
        <Tooltip title="缩小（Ctrl+滚轮）">
          <Button type="text" aria-label="缩小" icon={<ZoomOutOutlined />} onClick={onZoomOut} />
        </Tooltip>
        <Tooltip title="放大（Ctrl+滚轮）">
          <Button type="text" aria-label="放大" icon={<ZoomInOutlined />} onClick={onZoomIn} />
        </Tooltip>
        <Tooltip title="适应全图（Home）">
          <Button type="text" aria-label="适应全图" icon={<AimOutlined />} onClick={onFit} />
        </Tooltip>
        <Tooltip title={replayActive ? '退出回放' : '按记录回放'}>
          <Button
            type={replayActive ? 'primary' : 'text'}
            aria-label={replayActive ? '退出回放' : '按记录回放'}
            icon={<HistoryOutlined />}
            onClick={onToggleReplay}
          />
        </Tooltip>
        <Tooltip title={detailOpen ? '收起详情' : '展开详情'}>
          <Button
            type={detailOpen ? 'primary' : 'text'}
            aria-label={detailOpen ? '收起详情' : '展开详情'}
            icon={<ProfileOutlined />}
            disabled={!hasSelection && !detailOpen}
            onClick={onToggleDetail}
          />
        </Tooltip>
      </div>
    </header>
  )
}
