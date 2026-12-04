import { useEffect, useState } from 'react'
import type { RefObject } from 'react'
import { Button, Tooltip } from 'antd'
import {
  AimOutlined,
  HistoryOutlined,
  OrderedListOutlined,
  MinusOutlined,
  PlusOutlined,
  ProfileOutlined,
} from '@ant-design/icons'
import type {
  GraphTheme,
  HostClient,
  ReplayState,
  Selection,
  Source,
  WorkspaceSummary,
} from '../app/contracts'
import type { GraphIndex } from '../app/graphIndex'
import { GraphBoard, ReplayBar, EventsModal } from '../app/components'
import type { GraphBoardHandle } from '../graph'

export interface GraphStageProps {
  graphRef: RefObject<GraphBoardHandle>
  sourceId: string
  source?: Source
  summary: WorkspaceSummary
  index: GraphIndex
  theme: GraphTheme
  reducedMotion: boolean
  replay: ReplayState
  host: HostClient
  onSelect: (selection: Selection) => void
  onGraphReady: () => void
  onGraphError: (message: string) => void
  onToggleReplay: () => void
  onExitReplay: () => void
  detailOpen: boolean
  onToggleDetail: () => void
}

export function GraphStage(props: GraphStageProps) {
  const {
    graphRef,
    sourceId,
    summary,
    index,
    theme,
    reducedMotion,
    replay,
    host,
    onSelect,
    onGraphReady,
    onGraphError,
    onToggleReplay,
    onExitReplay,
    detailOpen,
    onToggleDetail,
  } = props
  const [timelineSource, setTimelineSource] = useState<string | null>(null)
  const [scale, setScale] = useState(1)

  useEffect(() => setTimelineSource(null), [sourceId])

  const fit = () => {
    graphRef.current?.fit()
    setScale(graphRef.current?.scale() ?? scale)
  }
  const zoom = (factor: number) => {
    graphRef.current?.zoom(factor)
    setScale(graphRef.current?.scale() ?? scale)
  }
  const pan = (dx: number, dy: number) => {
    graphRef.current?.pan(dx, dy)
  }

  const summaryText = replay.active
    ? `回放 ${replay.frame + 1} / ${replay.frameCount}${replay.label ? ` · ${replay.label}` : ''}`
    : `${summary.jobs} 派单 · ${summary.nodes} 节点 · ${summary.edges} 连线`

  return (
    <section className="wa-stage" aria-label="协作拓扑">
      <div className="wa-stage-head">
        <div className="wa-stage-title">
          <h1>协作拓扑</h1>
          <span className="wa-stage-summary">{summaryText}</span>
        </div>
        <div className="wa-stage-tools">
          <Tooltip title="缩小（Ctrl+滚轮）">
            <Button
              type="text"
              size="small"
              aria-label="缩小"
              icon={<MinusOutlined />}
              onClick={() => zoom(1 / 1.2)}
            />
          </Tooltip>
          <span className="wa-zoom-readout" aria-live="polite">
            {Math.round(scale * 100)}%
          </span>
          <Tooltip title="放大（Ctrl+滚轮）">
            <Button
              type="text"
              size="small"
              aria-label="放大"
              icon={<PlusOutlined />}
              onClick={() => zoom(1.2)}
            />
          </Tooltip>
          <Tooltip title="适应全图（Home）">
            <Button
              type="text"
              size="small"
              aria-label="适应全图"
              icon={<AimOutlined />}
              onClick={fit}
            />
          </Tooltip>
          <Tooltip title="工作流时间线">
            <Button type="text" size="small" aria-label="工作流时间线" icon={<OrderedListOutlined />}
              disabled={!sourceId} onClick={() => setTimelineSource(sourceId)}>时间线</Button>
          </Tooltip>
          <Tooltip title={replay.active ? '返回实时' : '按记录回放'}>
            <Button
              type={replay.active ? 'primary' : 'text'}
              size="small"
              aria-label={replay.active ? '返回实时' : '按记录回放'}
              icon={<HistoryOutlined />}
              disabled={!replay.active && index.nodes.length === 0}
              onClick={onToggleReplay}
            >
              {replay.active ? '返回实时' : '回放'}
            </Button>
          </Tooltip>
          <Tooltip title={detailOpen ? '收起详情（Esc）' : '展开详情'}>
            <Button
              type={detailOpen ? 'primary' : 'text'}
              size="small"
              aria-label={detailOpen ? '收起详情' : '展开详情'}
              icon={<ProfileOutlined />}
              onClick={onToggleDetail}
            />
          </Tooltip>
        </div>
      </div>
      <div
        className="wa-graph-wrap"
        data-graph-canvas
        tabIndex={0}
        aria-label="拓扑画布。滚轮滚动，Ctrl+滚轮缩放，方向键平移，Home 适应全图，Esc 收起详情。"
        onKeyDown={(event) => {
          if (event.defaultPrevented) return
          if (event.key === 'Home') {
            event.preventDefault()
            fit()
            return
          }
          const step = 72
          if (event.key === 'ArrowLeft') {
            event.preventDefault()
            pan(step, 0)
          } else if (event.key === 'ArrowRight') {
            event.preventDefault()
            pan(-step, 0)
          } else if (event.key === 'ArrowUp') {
            event.preventDefault()
            pan(0, step)
          } else if (event.key === 'ArrowDown') {
            event.preventDefault()
            pan(0, -step)
          }
        }}
      >
        <GraphBoard
          ref={graphRef}
          sourceId={sourceId}
          theme={theme}
          reducedMotion={reducedMotion}
          onSelect={onSelect}
          onViewport={setScale}
          onReady={onGraphReady}
          onError={onGraphError}
        />
        {index.nodes.length === 0 ? (
          <div className="wa-graph-empty">
            <div className="wa-graph-empty-card">
              <div style={{ fontSize: 22, color: theme.tone.selection }} aria-hidden="true">
                ◇
              </div>
              <h2>{index.emptyTitle}</h2>
              <p>{index.emptyHint}</p>
            </div>
          </div>
        ) : null}
        <div className="wa-legend" aria-hidden="true">
          <span>
            <i className="is-dispatch" />
            任务派发
          </span>
          <span>
            <i className="is-transfer" />
            材料交接
          </span>
          <span>
            <i />
            文件输入
          </span>
        </div>
      </div>
      {timelineSource === sourceId && sourceId && (
        <EventsModal open scope="workflow" sourceId={sourceId} sourceName={props.source?.name}
          replay={replay} host={host} onClose={() => setTimelineSource(null)} />
      )}
      {replay.active ? (
        <ReplayBar
          replay={replay}
          host={host}
          sourceId={sourceId}
          onExit={onExitReplay}
          onError={onGraphError}
        />
      ) : null}
    </section>
  )
}
