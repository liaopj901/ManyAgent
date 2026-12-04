import { Button, Tooltip } from 'antd'
import {
  DeleteOutlined,
  DownOutlined,
  EditOutlined,
  FolderAddOutlined,
  RightOutlined,
} from '@ant-design/icons'
import type { Source } from '../app/contracts'
import { groupSources, sessionName } from '../app/projects'

export interface HistoryRailProps {
  sources: Source[]
  currentId: string
  collapsed: Record<string, boolean>
  open: boolean
  onSelect: (sourceId: string) => void
  onToggleGroup: (projectKey: string, collapsed: boolean) => void
  onImport: () => void
  onRename: () => void
  onRemove: () => void
  onClose: () => void
}

export function HistoryRail(props: HistoryRailProps) {
  const {
    sources,
    currentId,
    collapsed,
    open,
    onSelect,
    onToggleGroup,
    onImport,
    onRename,
    onRemove,
    onClose,
  } = props
  const groups = groupSources(sources)
  const current = sources.find((source) => source.id === currentId)
  const visible = sources.filter((source) => !source.removed)

  return (
    <aside
      className={`wa-rail ${open ? 'is-open' : 'is-collapsed'}`}
      aria-label="对话历史"
    >
      <div className="wa-rail-head">
        <span className="wa-rail-title">对话历史</span>
        <span className="wa-rail-group-count">{visible.length}</span>
        <Button
          className="wa-rail-close"
          type="text"
          size="small"
          aria-label="收起对话历史"
          onClick={onClose}
        >
          ×
        </Button>
      </div>
      <div className="wa-rail-scroll">
        {groups.length === 0 ? (
          <div className="wa-rail-empty">
            还没有对话。
            <br />
            点击下方「导入目录」，选择包含派单子目录的父目录。
          </div>
        ) : (
          groups.map((group) => {
            const isCollapsed = collapsed[group.key] === true
            return (
              <section className="wa-rail-group" key={group.key}>
                <button
                  type="button"
                  className="wa-rail-group-head"
                  aria-expanded={!isCollapsed}
                  title={group.path || group.title}
                  onClick={() => onToggleGroup(group.key, !isCollapsed)}
                >
                  {isCollapsed ? <RightOutlined /> : <DownOutlined />}
                  <span className="wa-rail-group-name">{group.title}</span>
                  <span className="wa-rail-group-count">{group.sources.length}</span>
                </button>
                {isCollapsed
                  ? null
                  : group.sources.map((source) => (
                      <button
                        type="button"
                        key={source.id}
                        className={`wa-rail-item ${source.id === currentId ? 'is-active' : ''}`}
                        aria-current={source.id === currentId ? 'page' : undefined}
                        title={source.path}
                        onClick={() => onSelect(source.id)}
                      >
                        <span className="wa-rail-item-dot" aria-hidden="true" />
                        <span className="wa-rail-item-name">{sessionName(source)}</span>
                      </button>
                    ))}
              </section>
            )
          })
        )}
      </div>
      <div className="wa-rail-foot">
        <Tooltip title="导入派单父目录">
          <Button
            type="text"
            size="small"
            icon={<FolderAddOutlined />}
            aria-label="导入派单父目录"
            onClick={onImport}
          />
        </Tooltip>
        <span style={{ flex: 1 }} />
        <Tooltip title={current ? '重命名当前对话' : '先选择一个对话'}>
          <Button
            type="text"
            size="small"
            icon={<EditOutlined />}
            aria-label="重命名当前对话"
            disabled={!current}
            onClick={onRename}
          />
        </Tooltip>
        <Tooltip title={current ? '从列表移除（保留磁盘记录）' : '先选择一个对话'}>
          <Button
            type="text"
            size="small"
            danger
            icon={<DeleteOutlined />}
            aria-label="移除当前对话"
            disabled={!current}
            onClick={onRemove}
          />
        </Tooltip>
      </div>
    </aside>
  )
}
