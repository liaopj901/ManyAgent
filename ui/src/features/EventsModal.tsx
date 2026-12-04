import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Alert, Button, Empty, Input, Modal, Select, Space, Spin } from 'antd'
import { AimOutlined, CopyOutlined, ReloadOutlined } from '@ant-design/icons'
import {
  eventActionSummary,
  eventDetailBody,
  formatClock,
  reverseActivities,
  visibleText,
  writeClipboardText,
} from './format'
import type {
  ActivityItem,
  DetailPayload,
  EventsListResult,
  EventsModalProps,
} from './types'
import './features.css'

function stageColor(ev: ActivityItem): string {
  switch (ev.kind) {
    case 'dispatch':
      return '#0f766e'
    case 'material':
      return '#b45309'
    case 'model':
      return '#4338ca'
    case 'plan':
      return '#1d4ed8'
    case 'result':
      return '#047857'
    case 'error':
      return '#b91c1c'
    default:
      return ev.stage === '执行工具' ? '#1d4ed8' : '#6d28d9'
  }
}

const KIND_FILTER_OPTIONS = [
  { value: '', label: '全部类型' },
  { value: 'dispatch', label: '派发' },
  { value: 'material', label: '材料' },
  { value: 'model', label: '模型' },
  { value: 'plan', label: '计划' },
  { value: 'tool', label: '工具' },
  { value: 'result', label: '回执' },
  { value: 'error', label: '异常' },
]

export const EventsModal: React.FC<EventsModalProps> = ({
  open,
  scope,
  sourceId,
  sourceName,
  jobId,
  host,
  replay,
  items: injectedItems,
  scopeSummary: injectedScopeSummary,
  generation,
  returnFocusTo,
  onClose,
  onLocated,
  onError,
  onNotice,
  copyText,
}) => {
  const [fetchedItems, setFetchedItems] = useState<ActivityItem[]>([])
  const [fetchedSummary, setFetchedSummary] = useState<string>('')
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [locateError, setLocateError] = useState<string | null>(null)
  const [locating, setLocating] = useState(false)
  const [kindFilter, setKindFilter] = useState('')
  const [keyword, setKeyword] = useState('')
  const [selectedIndex, setSelectedIndex] = useState(0)
  const [copied, setCopied] = useState(false)
  const [lazyDetails, setLazyDetails] = useState<Record<string, string>>({})

  const requestSeqRef = useRef(0)
  const detailSeqRef = useRef(0)
  const mountedRef = useRef(true)
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const tableWrapRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
    }
  }, [])

  const loadEvents = useCallback(async () => {
    if (!open || injectedItems !== undefined || !sourceId) {
      return
    }
    const seq = ++requestSeqRef.current
    setLoading(true)
    setLoadError(null)
    try {
      const res = await host.invoke<EventsListResult>(
        {
          type: 'events.list',
          scope,
          jobId: scope === 'job' ? jobId : undefined,
          frame: replay.active ? replay.frame : undefined,
        },
        { sourceId, generation },
      )
      if (!mountedRef.current || seq !== requestSeqRef.current) return
      if (res.sourceId && res.sourceId !== sourceId) return
      if (!res.ok) {
        const msg = res.error.message || '读取事件记录失败'
        setLoadError(msg)
        setLoading(false)
        onError?.(msg)
        return
      }
      setFetchedItems(Array.isArray(res.data?.items) ? res.data.items : [])
      setFetchedSummary(res.data?.scopeSummary ?? '')
      setLoading(false)
    } catch (err) {
      if (!mountedRef.current || seq !== requestSeqRef.current) return
      const msg = err instanceof Error ? err.message : String(err)
      setLoadError(msg)
      setLoading(false)
      onError?.(msg)
    }
  }, [generation, host, injectedItems, jobId, onError, open, replay.active, replay.frame, scope, sourceId])

  useEffect(() => {
    if (!open) return
    setKindFilter('')
    setKeyword('')
    setSelectedIndex(0)
    setLocateError(null)
    void loadEvents()
  }, [open, loadEvents])

  const sourceRows = useMemo(() => {
    const raw = injectedItems !== undefined ? injectedItems : fetchedItems
    const scoped =
      scope === 'job' && jobId ? raw.filter((item) => item.job === jobId) : raw
    // 宿主 events.list 已按最新优先（时间倒序）返回（对齐 bridge/types.ts）；
    // 直接注入的 chronological 数组（首条时间早于末条）自动转为最新优先。
    if (injectedItems !== undefined && scoped.length >= 2) {
      const firstMs = new Date(scoped[0].at).getTime()
      const lastMs = new Date(scoped[scoped.length - 1].at).getTime()
      if (!Number.isNaN(firstMs) && !Number.isNaN(lastMs) && firstMs <= lastMs) {
        return reverseActivities(scoped)
      }
    }
    return scoped
  }, [fetchedItems, injectedItems, jobId, scope])

  const filteredRows = useMemo(() => {
    const needle = keyword.trim().toLowerCase()
    return sourceRows.filter((ev) => {
      if (kindFilter && ev.kind !== kindFilter) return false
      if (!needle) return true
      const haystack = `${ev.job} ${ev.agent} ${ev.stage} ${ev.action} ${ev.label} ${ev.call ?? ''} ${ev.effort ?? ''}`.toLowerCase()
      return haystack.includes(needle)
    })
  }, [keyword, kindFilter, sourceRows])

  useEffect(() => {
    if (filteredRows.length === 0) {
      setSelectedIndex(-1)
    } else if (selectedIndex < 0 || selectedIndex >= filteredRows.length) {
      setSelectedIndex(0)
    }
  }, [filteredRows.length, selectedIndex])

  const selectedEvent =
    selectedIndex >= 0 && selectedIndex < filteredRows.length
      ? filteredRows[selectedIndex]
      : null

  const selectedEventCacheKey = selectedEvent
    ? `${sourceId}|${replay.active ? replay.frame : 'live'}|${selectedEvent.key}|${selectedEvent.at}`
    : ''

  // 对齐 bridge/types.ts：events.list 列表不带长正文时，选中事件后按需向宿主拉取正文。
  useEffect(() => {
    if (!open || !selectedEvent || !sourceId) return
    if (selectedEvent.detail !== undefined || lazyDetails[selectedEventCacheKey] !== undefined) {
      return
    }
    const seq = ++detailSeqRef.current
    const cacheKey = selectedEventCacheKey
    void host
      .invoke<DetailPayload>(
        {
          type: 'detail.get',
          selection: {
            kind: 'node',
            id: selectedEvent.key,
            sourceId,
            jobId: selectedEvent.job || undefined,
            frame: replay.active ? replay.frame : undefined,
          },
        },
        { sourceId, generation },
      )
      .then((res) => {
        if (!mountedRef.current || seq !== detailSeqRef.current) return
        if (res.ok && res.data) {
          setLazyDetails((prev) => ({ ...prev, [cacheKey]: res.data.body ?? '' }))
        }
      })
      .catch(() => undefined)
  }, [generation, host, lazyDetails, open, replay.active, replay.frame, selectedEvent, selectedEventCacheKey, sourceId])

  const effectiveSelectedEvent = useMemo(() => {
    if (!selectedEvent) return null
    if (selectedEvent.detail !== undefined) return selectedEvent
    const loaded = lazyDetails[selectedEventCacheKey]
    return loaded !== undefined ? { ...selectedEvent, detail: loaded } : selectedEvent
  }, [lazyDetails, selectedEvent, selectedEventCacheKey])

  const handleClose = useCallback(() => {
    onClose()
    if (returnFocusTo && typeof returnFocusTo.focus === 'function') {
      queueMicrotask(() => {
        returnFocusTo.focus()
      })
    }
  }, [onClose, returnFocusTo])

  const handleLocate = useCallback(
    async (item?: ActivityItem | null) => {
      const target = item ?? selectedEvent
      if (!target || locating) return
      setLocating(true)
      setLocateError(null)
      try {
        const res = await host.invoke(
          { type: 'locate', nodeId: target.key },
          { sourceId, generation },
        )
        if (!mountedRef.current) return
        setLocating(false)
        if (!res.ok) {
          const msg = res.error.message || '定位失败'
          setLocateError(msg)
          onError?.(msg)
          return
        }
        onLocated?.(target.key, target)
        handleClose()
      } catch (err) {
        if (!mountedRef.current) return
        const msg = err instanceof Error ? err.message : String(err)
        setLocating(false)
        setLocateError(msg)
        onError?.(msg)
      }
    },
    [generation, handleClose, host, locating, onError, onLocated, selectedEvent, sourceId],
  )

  const handleCopy = useCallback(async () => {
    if (!effectiveSelectedEvent) return
    try {
      await writeClipboardText(eventDetailBody(effectiveSelectedEvent), copyText)
      if (!mountedRef.current) return
      setCopied(true)
      onNotice?.('已复制事件内容到剪贴板')
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
      copyTimerRef.current = setTimeout(() => {
        if (mountedRef.current) setCopied(false)
      }, 1500)
    } catch (err) {
      const msg = err instanceof Error ? err.message : '复制失败'
      onError?.(msg)
    }
  }, [copyText, effectiveSelectedEvent, onError, onNotice])

  const handleTableKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (filteredRows.length === 0) return
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        setSelectedIndex((prev) => Math.min(filteredRows.length - 1, prev + 1))
      } else if (event.key === 'ArrowUp') {
        event.preventDefault()
        setSelectedIndex((prev) => Math.max(0, prev - 1))
      } else if (event.key === 'Enter') {
        event.preventDefault()
        void handleLocate()
      }
    },
    [filteredRows.length, handleLocate],
  )

  const titleBase = scope === 'job' && jobId ? `执行记录 · ${jobId}` : '事件时间线'
  const modalTitle = sourceName ? `${titleBase} · ${sourceName}` : titleBase

  const computedSummary = useMemo(() => {
    if (injectedScopeSummary) return injectedScopeSummary
    if (fetchedSummary) return fetchedSummary
    const replayPrefix =
      replay.active && replay.frameCount > 0
        ? `回放帧 ${replay.frame + 1}/${replay.frameCount}${replay.at ? `（截至 ${formatClock(replay.at)}）` : ''} · `
        : ''
    if (scope === 'job') {
      return `${replayPrefix}单任务 · ${sourceRows.length} 条记录 · 最新优先`
    }
    return `${replayPrefix}全工作流 · ${sourceRows.length} 条事件 · 最新优先`
  }, [fetchedSummary, injectedScopeSummary, replay.active, replay.at, replay.frame, replay.frameCount, scope, sourceRows.length])

  const emptyHint = useMemo(() => {
    if (!sourceId) return '请先在左侧选择或导入派单记录目录'
    if (replay.active) return '当前回放帧尚无已发生的事件，可拖动回放进度条查看后续帧'
    if (scope === 'job') return '该派单尚未产生可展示的执行事件'
    return '当前工作流暂无派单事件，新建派单或等待任务开始后可在此查看'
  }, [replay.active, scope, sourceId])

  const showJobColumn = scope === 'workflow'
  const detailHeader = selectedEvent
    ? [formatClock(selectedEvent.at), selectedEvent.job, selectedEvent.stage]
        .filter(Boolean)
        .join('  ·  ')
    : '请选择一条事件查看详情'

  return (
    <Modal
      open={open}
      title={modalTitle}
      width={860}
      onCancel={handleClose}
      footer={null}
      destroyOnClose={false}
      maskClosable
      keyboard
    >
      <div className="wa-events-wrap" data-testid="events-modal-body">
        <div className="wa-events-scope">{computedSummary}</div>

        {loadError ? (
          <Alert
            type="error"
            showIcon
            message="读取事件失败"
            description={loadError}
            action={
              <Button size="small" icon={<ReloadOutlined />} onClick={() => void loadEvents()}>
                重试
              </Button>
            }
          />
        ) : null}

        {locateError ? (
          <Alert
            type="error"
            showIcon
            closable
            onClose={() => setLocateError(null)}
            message={locateError}
          />
        ) : null}

        {sourceRows.length > 0 ? (
          <div className="wa-events-filter-row">
            <Select
              size="small"
              value={kindFilter}
              onChange={setKindFilter}
              options={KIND_FILTER_OPTIONS}
              style={{ width: 120 }}
              aria-label="按类型筛选事件"
            />
            <Input
              size="small"
              allowClear
              placeholder="筛选任务、工具或关键词"
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              style={{ flex: 1, minWidth: 180 }}
              aria-label="筛选事件关键词"
            />
          </div>
        ) : null}

        {loading && sourceRows.length === 0 ? (
          <div style={{ padding: '40px 0', textAlign: 'center' }}>
            <Space direction="vertical" align="center" size={8}>
              <Spin />
              <span>正在读取事件记录…</span>
            </Space>
          </div>
        ) : filteredRows.length === 0 ? (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={sourceRows.length === 0 ? emptyHint : '没有符合筛选条件的事件'}
          />
        ) : (
          <>
            <div
              ref={tableWrapRef}
              className="wa-events-table-wrap"
              tabIndex={0}
              onKeyDown={handleTableKeyDown}
              role="region"
              aria-label="事件列表"
            >
              <table className="wa-events-table">
                <thead>
                  <tr>
                    <th style={{ width: 82 }}>时间</th>
                    {showJobColumn ? <th style={{ width: 164 }}>任务</th> : null}
                    <th style={{ width: 92 }}>类型</th>
                    <th>做了什么</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredRows.map((ev, index) => {
                    const selected = index === selectedIndex
                    const summary = eventActionSummary(ev)
                    return (
                      <tr
                        key={ev.id ?? `${ev.key}-${ev.at}-${index}`}
                        className={selected ? 'wa-events-row is-selected' : 'wa-events-row'}
                        aria-selected={selected}
                        onClick={() => setSelectedIndex(index)}
                        onDoubleClick={() => {
                          setSelectedIndex(index)
                          void handleLocate(ev)
                        }}
                      >
                        <td className="wa-events-time">{formatClock(ev.at)}</td>
                        {showJobColumn ? (
                          <td title={ev.job}>{visibleText(ev.job)}</td>
                        ) : null}
                        <td className="wa-events-stage" style={{ color: stageColor(ev) }}>
                          {visibleText(ev.stage || '事件')}
                        </td>
                        <td
                          title={summary}
                          style={ev.kind === 'error' ? { color: '#b91c1c' } : undefined}
                        >
                          {summary}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>

            <div className="wa-events-detail-head">
              <span className="wa-events-detail-meta" title={detailHeader}>
                {visibleText(detailHeader)}
              </span>
              <Button
                size="small"
                icon={<CopyOutlined />}
                disabled={!selectedEvent}
                onClick={() => void handleCopy()}
              >
                {copied ? '已复制' : '复制内容'}
              </Button>
            </div>

            <pre className="wa-events-detail-box" data-testid="events-detail-box">
              {effectiveSelectedEvent ? eventDetailBody(effectiveSelectedEvent) : ''}
            </pre>
          </>
        )}

        <div className="wa-events-footer">
          <span className="wa-events-hint">
            {filteredRows.length > 0 ? '↑↓ 浏览 · 双击或 Enter 定位 · Esc 关闭' : ''}
          </span>
          <Space>
            <Button
              type="primary"
              icon={<AimOutlined />}
              disabled={!selectedEvent}
              loading={locating}
              onClick={() => void handleLocate()}
            >
              在拓扑中定位
            </Button>
            <Button onClick={handleClose}>关闭</Button>
          </Space>
        </div>
      </div>
    </Modal>
  )
}
