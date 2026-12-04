import { Button, Tooltip } from 'antd'
import { CloseOutlined } from '@ant-design/icons'
import type { DetailAction, HostClient, ReplayState, Selection } from '../app/contracts'
import { DetailPanel } from '../app/components'

export interface DetailDockProps {
  selection: Selection | null
  host: HostClient
  replay: ReplayState
  onClose: () => void
  onAction: (action: DetailAction, selection: Selection) => void
}

export function DetailDock(props: DetailDockProps) {
  const { selection, host, replay, onClose, onAction } = props

  return (
    <aside className="wa-detail" aria-label="交互详情">
      <div className="wa-detail-head">
        <span className="wa-detail-title">交互详情</span>
        <Tooltip title="收起详情（Esc）">
          <Button
            type="text"
            size="small"
            autoFocus
            aria-label="收起详情"
            icon={<CloseOutlined />}
            onClick={onClose}
          />
        </Tooltip>
      </div>
      {selection ? (
        <DetailPanel
          selection={selection}
          host={host}
          replay={replay}
          onClose={onClose}
          onAction={onAction}
        />
      ) : (
        <div className="wa-detail-placeholder">
          点击任务卡或交接边查看原文。
          <br />
          打开详情不会重置画布视野。
        </div>
      )}
    </aside>
  )
}
