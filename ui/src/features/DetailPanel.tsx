import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Alert, Button, Progress, Space, Spin, Tag, Tooltip } from 'antd'
import {
  CloseOutlined,
  CopyOutlined,
  EyeOutlined,
  FileTextOutlined,
  HistoryOutlined,
  ReloadOutlined,
  SendOutlined,
  StopOutlined,
} from '@ant-design/icons'
import { statusColor } from '../theme/tokens'
import {
  detailPreview,
  effortEvidence,
  formatBytes,
  formatClock,
  formatElapsedSince,
  formatProgressSummary,
  jobStatusLabel,
  kindTitle,
  modelLabel,
  modelOrigin,
  selectionKey,
  visibleText,
  writeClipboardText,
} from './format'
import { SafeMarkdown } from './markdown'
import { EventsModal } from './EventsModal'
import type { DetailAction, DetailPanelProps, ExtendedDetailPayload } from './types'
import './features.css'

function inferJobId(
  selection: DetailPanelProps['selection'],
  detail: ExtendedDetailPayload | null,
): string | undefined {
  if (selection.jobId) return selection.jobId
  if (detail?.meta?.jobId) return detail.meta.jobId
  const prefixes = ['job/', 'result/', 'error/', 'question/']
  for (const prefix of prefixes) {
    if (selection.id.startsWith(prefix)) {
      return selection.id.slice(prefix.length)
    }
  }
  if (selection.id.startsWith('step/')) {
    const rest = selection.id.slice('step/'.length)
    const slash = rest.indexOf('/')
    if (slash > 0) return rest.slice(0, slash)
  }
  return undefined
}

function inferRunState(detail: ExtendedDetailPayload | null): string {
  if (!detail) return ''
  if (detail.meta?.runState) return detail.meta.runState
  const actions = detail.actions ?? []
  if (actions.includes('stop')) return 'running'
  if (actions.includes('handoff')) return 'returned'
  if (actions.includes('retry')) return 'failed'
  const statusText = detail.meta?.status ?? ''
  if (statusText.includes('停止')) return 'running'
  if (statusText.includes('执行中')) return 'running'
  if (statusText.includes('已交回')) return 'returned'
  if (statusText.includes('待主 agent')) return 'needs_input'
  if (statusText.includes('失败')) return 'failed'
  if (statusText.includes('已中断')) return 'interrupted'
  if (statusText.includes('已取消')) return 'cancelled'
  return ''
}

function inferPrimaryAction(
  detail: ExtendedDetailPayload | null,
  runState: string,
  replayActive: boolean,
): DetailAction | null {
  if (!detail || replayActive) return null
  if (detail.actions && detail.actions.length > 0) {
    if (detail.actions.includes('stop')) return 'stop'
    if (detail.actions.includes('handoff')) return 'handoff'
    if (detail.actions.includes('retry')) return 'retry'
  }
  if (runState === 'running') return 'stop'
  if (runState === 'returned') return 'handoff'
  if (runState === 'failed') return 'retry'
  return null
}

function panelHeading(detail: ExtendedDetailPayload | null, selectionKind: 'node' | 'edge'): string {
  if (detail?.panelTitle) return detail.panelTitle
  // 对齐 bridge/types.ts：当宿主同时给出 title 与 name 时，title 为面板标题，name 为节点/边名。
  if (detail?.name && detail.title && detail.title !== detail.name) {
    return detail.title
  }
  const label = kindTitle(detail?.kind)
  if (selectionKind === 'edge') {
    if (detail?.title && detail.title.includes('详情')) return detail.title
    return label ? `${label} · 交互详情` : '交互详情'
  }
  if (label) return `${label}详情`
  return '交互详情'
}

export const DetailPanel: React.FC<DetailPanelProps> = ({
  selection,
  host,
  replay,
  onClose,
  onAction,
  standalone = false,
  onOpenRecords,
  delegateStop = false,
  onError,
  onNotice,
  returnFocusTo,
  width,
  generation,
  copyText,
}) => {
  const [detail, setDetail] = useState<ExtendedDetailPayload | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [rawMode, setRawMode] = useState(false)
  const [copied, setCopied] = useState(false)
  const [nowMs, setNowMs] = useState(() => Date.now())
  const [stoppingJobs, setStoppingJobs] = useState<Record<string, boolean>>({})
  const [stopError, setStopError] = useState<string | null>(null)
  const [recordsOpen, setRecordsOpen] = useState(false)
  const recordsBtnRef = useRef<HTMLButtonElement>(null)

  const requestSeqRef = useRef(0)
  const stopInFlightRef = useRef<Set<string>>(new Set())
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
    }
  }, [])

  const effectiveSelection = useMemo(
    () =>
      replay.active
        ? { ...selection, frame: selection.frame ?? replay.frame }
        : { kind: selection.kind, id: selection.id, sourceId: selection.sourceId, jobId: selection.jobId },
    [selection, replay.active, replay.frame],
  )

  const currentSelectionKey = useMemo(
    () => selectionKey(effectiveSelection, replay.active, replay.frame),
    [effectiveSelection, replay.active, replay.frame],
  )

  const loadDetail = useCallback(async () => {
    const seq = ++requestSeqRef.current
    const expectedKey = currentSelectionKey
    setLoading(true)
    setError(null)
    setStopError(null)

    try {
      const result = await host.invoke<ExtendedDetailPayload>(
        { type: 'detail.get', selection: effectiveSelection },
        { sourceId: effectiveSelection.sourceId, generation },
      )
      if (!mountedRef.current || seq !== requestSeqRef.current) {
        return
      }
      if (result.sourceId && result.sourceId !== effectiveSelection.sourceId) {
        return
      }
      if (!result.ok) {
        setError(result.error.message || '读取详情失败')
        setLoading(false)
        onError?.(result.error.message || '读取详情失败')
        return
      }
      const payload = result.data
      if (
        payload.selection &&
        selectionKey(payload.selection, replay.active, replay.frame) !== expectedKey &&
        (payload.selection.sourceId !== effectiveSelection.sourceId ||
          payload.selection.id !== effectiveSelection.id ||
          payload.selection.kind !== effectiveSelection.kind)
      ) {
        return
      }
      setDetail(payload)
      setLoading(false)
    } catch (err) {
      if (!mountedRef.current || seq !== requestSeqRef.current) {
        return
      }
      const message = err instanceof Error ? err.message : String(err)
      setError(message)
      setLoading(false)
      onError?.(message)
    }
  }, [currentSelectionKey, effectiveSelection, generation, host, onError, replay.active, replay.frame])

  useEffect(() => {
    void loadDetail()
  }, [loadDetail])

  const jobId = useMemo(() => inferJobId(selection, detail), [selection, detail])
  const runState = useMemo(() => inferRunState(detail), [detail])
  const hostStopping = Boolean(detail?.meta?.stopping)
  const localStopping = Boolean(jobId && stoppingJobs[jobId])
  const effectiveStopping = !replay.active && runState === 'running' && (hostStopping || localStopping)

  // 一旦任务离开 running 状态，清除本地“停止中”占位状态。
  useEffect(() => {
    if (!jobId) return
    if (runState && runState !== 'running') {
      setStoppingJobs((prev) => {
        if (!prev[jobId]) return prev
        const next = { ...prev }
        delete next[jobId]
        return next
      })
    }
  }, [jobId, runState])

  // 实时执行中按秒更新运行时长；回放模式与终态不跳动。
  useEffect(() => {
    if (replay.active || runState !== 'running' || !detail?.meta?.startedAt) {
      return
    }
    setNowMs(Date.now())
    const timer = setInterval(() => {
      setNowMs(Date.now())
    }, 1000)
    return () => clearInterval(timer)
  }, [detail?.meta?.startedAt, replay.active, runState])

  const rawBody = useMemo(() => {
    if (!detail) return ''
    return detail.rawBody ?? detail.body ?? ''
  }, [detail])

  const displayName = useMemo(() => {
    if (!detail) return selection.id
    return detail.name ?? detail.title ?? selection.id
  }, [detail, selection.id])

  const previewInfo = useMemo(() => {
    if (!detail) return { text: '', markdown: false }
    if (detail.preview !== undefined) {
      return { text: detail.preview, markdown: Boolean(detail.markdown) }
    }
    if (detail.rawBody !== undefined) {
      return { text: detail.body ?? detail.rawBody, markdown: Boolean(detail.markdown) }
    }
    if (!detail.markdown) {
      return { text: rawBody, markdown: false }
    }
    const computed = detailPreview(detail.kind, displayName, rawBody)
    return {
      text: computed.text,
      markdown: detail.markdown && computed.markdown,
    }
  }, [detail, displayName, rawBody])

  const canToggleRaw = previewInfo.markdown
  const primaryAction = useMemo(
    () => inferPrimaryAction(detail, runState, replay.active),
    [detail, replay.active, runState],
  )

  const handleClose = useCallback(() => {
    onClose()
    if (returnFocusTo && typeof returnFocusTo.focus === 'function') {
      queueMicrotask(() => {
        returnFocusTo.focus()
      })
    }
  }, [onClose, returnFocusTo])

  const handleCopy = useCallback(async () => {
    try {
      await writeClipboardText(rawBody, copyText)
      if (!mountedRef.current) return
      setCopied(true)
      onNotice?.('已复制原文到剪贴板')
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
      copyTimerRef.current = setTimeout(() => {
        if (mountedRef.current) setCopied(false)
      }, 1500)
    } catch (err) {
      const message = err instanceof Error ? err.message : '复制失败'
      onError?.(message)
    }
  }, [copyText, onError, onNotice, rawBody])

  const handleStop = useCallback(async () => {
    if (!jobId || replay.active || effectiveStopping || stopInFlightRef.current.has(jobId)) {
      return
    }
    if (delegateStop && onAction) {
      setStoppingJobs((prev) => ({ ...prev, [jobId]: true }))
      onAction('stop', selection)
      return
    }
    stopInFlightRef.current.add(jobId)
    setStopError(null)
    setStoppingJobs((prev) => ({ ...prev, [jobId]: true }))

    try {
      const res = await host.invoke(
        { type: 'job.stop', jobId },
        { sourceId: selection.sourceId, generation },
      )
      if (!mountedRef.current) return
      if (!res.ok) {
        const msg = res.error.message || '停止任务失败'
        setStoppingJobs((prev) => {
          const next = { ...prev }
          delete next[jobId]
          return next
        })
        setStopError(msg)
        onError?.(msg)
        return
      }
      onNotice?.('已请求停止任务，等待执行端退出')
    } catch (err) {
      if (!mountedRef.current) return
      const msg = err instanceof Error ? err.message : String(err)
      setStoppingJobs((prev) => {
        const next = { ...prev }
        delete next[jobId]
        return next
      })
      setStopError(msg)
      onError?.(msg)
    } finally {
      stopInFlightRef.current.delete(jobId)
    }
  }, [delegateStop, effectiveStopping, generation, host, jobId, onAction, onError, onNotice, replay.active, selection])

  const handleOpenRecords = useCallback(() => {
    if (!jobId) return
    if (onOpenRecords) {
      onOpenRecords(jobId)
      return
    }
    setRecordsOpen(true)
  }, [jobId, onOpenRecords])

  const handlePrimaryAction = useCallback(() => {
    if (!primaryAction) return
    if (primaryAction === 'stop') {
      void handleStop()
      return
    }
    const enrichedSelection =
      jobId && !selection.jobId ? { ...selection, jobId } : selection
    onAction?.(primaryAction, enrichedSelection)
  }, [handleStop, jobId, onAction, primaryAction, selection])

  const meta = detail?.meta
  const hasJobContext = Boolean(jobId || meta?.executor || meta?.model !== undefined || meta?.effort !== undefined)
  const isTransferEdge = selection.kind === 'edge' && detail?.kind === 'transfer'
  const showSenderAttribution =
    isTransferEdge &&
    (meta?.senderModel !== undefined || meta?.senderEffort !== undefined)

  const durationText = useMemo(() => {
    if (!meta) return ''
    if (!replay.active && runState === 'running' && meta.startedAt) {
      const elapsed = formatElapsedSince(meta.startedAt, nowMs)
      if (elapsed) {
        return effectiveStopping
          ? `正在停止 · 已运行 ${elapsed} · 派发于 ${formatClock(meta.startedAt)}`
          : `运行 ${elapsed} · 派发于 ${formatClock(meta.startedAt)}`
      }
    }
    if (runState === 'interrupted') {
      return meta.started ? `派发于 ${meta.started} · 结束时间未知` : '结束时间未知'
    }
    const parts: string[] = []
    if (meta.started) parts.push(`派发于 ${meta.started}`)
    if (meta.duration) parts.push(`耗时 ${meta.duration}`)
    return parts.join(' · ')
  }, [effectiveStopping, meta, nowMs, replay.active, runState])

  const progress = meta?.progress
  const progressSummary = formatProgressSummary(progress)
  const hasKnownPlanTotal = Boolean(progress && progress.total > 0)
  const planPercent = hasKnownPlanTotal
    ? Math.min(100, Math.max(0, Math.round(((progress?.done ?? 0) / (progress?.total ?? 1)) * 100)))
    : 0

  const statusText = useMemo(() => {
    if (runState) return jobStatusLabel(runState, effectiveStopping, replay.active)
    if (meta?.status) return meta.status
    return ''
  }, [effectiveStopping, meta?.status, replay.active, runState])

  const heading = panelHeading(detail, selection.kind)
  const panelStyle = standalone && width !== undefined ? { width } : undefined
  const WrapperTag = standalone ? 'aside' : 'div'

  return (
    <WrapperTag
      className="wa-detail-panel"
      style={panelStyle}
      aria-label={standalone ? '交互详情' : undefined}
      data-testid="detail-panel"
    >
      {standalone ? (
        <div className="wa-detail-head">
          <span className="wa-detail-title" title={heading}>
            {heading}
          </span>
          {replay.active ? <Tag color="processing">回放帧 {replay.frame + 1}</Tag> : null}
          <Button
            type="text"
            size="small"
            icon={<CloseOutlined />}
            onClick={handleClose}
            aria-label="收起详情"
          >
            收起
          </Button>
        </div>
      ) : null}

      {loading && !detail ? (
        <div className="wa-detail-placeholder">
          <Space direction="vertical" align="center" size={8}>
            <Spin />
            <span>正在读取详情…</span>
          </Space>
        </div>
      ) : error && !detail ? (
        <div className="wa-detail-content">
          <Alert
            type="error"
            showIcon
            message="读取详情失败"
            description={error}
            action={
              <Button size="small" icon={<ReloadOutlined />} onClick={() => void loadDetail()}>
                重试
              </Button>
            }
          />
        </div>
      ) : detail ? (
        <>
          <div className="wa-detail-summary">
            {error ? (
              <Alert
                type="warning"
                showIcon
                banner
                message={error}
                action={
                  <Button size="small" type="link" onClick={() => void loadDetail()}>
                    重试
                  </Button>
                }
              />
            ) : null}

            <div className="wa-detail-header-row">
              <div className="wa-detail-heading">
                {!standalone ? (
                  <div className="wa-detail-name-row" style={{ marginBottom: 2 }}>
                    <span className="wa-detail-kicker" style={{ margin: 0 }}>
                      {heading}
                    </span>
                    {replay.active ? (
                      <Tag color="processing" style={{ marginInlineEnd: 0 }}>
                        回放帧 {replay.frame + 1}
                      </Tag>
                    ) : null}
                  </div>
                ) : null}
                <div className="wa-detail-name-row">
                  <strong className="wa-detail-name" style={{ margin: 0, fontSize: 14 }}>
                    {visibleText(displayName)}
                  </strong>
                  {statusText ? (
                    <Tag
                      color={statusColor(runState || 'unknown', effectiveStopping)}
                      style={{ marginInlineEnd: 0 }}
                    >
                      {statusText}
                    </Tag>
                  ) : null}
                  {meta?.permission ? <Tag style={{ marginInlineEnd: 0 }}>{meta.permission}</Tag> : null}
                </div>
                {detail.subtitle ? (
                  <div className="wa-detail-subline">{visibleText(detail.subtitle)}</div>
                ) : null}
                {durationText ? <div className="wa-detail-subline">{durationText}</div> : null}
              </div>
              {loading ? <Spin size="small" aria-label="刷新中" /> : null}
            </div>

            {hasJobContext ? (
              <dl className="wa-detail-kv">
                {meta?.executor ? (
                  <>
                    <dt>执行者</dt>
                    <dd>{meta.executor}</dd>
                  </>
                ) : null}

                {showSenderAttribution ? (
                  <>
                    <dt>来源模型</dt>
                    <dd>
                      {modelLabel(meta?.senderModel)}
                      {meta?.senderModelSource && modelOrigin(meta.senderModelSource)
                        ? `（${modelOrigin(meta.senderModelSource)}）`
                        : ''}
                    </dd>
                    <dt>来源思考强度</dt>
                    <dd>{effortEvidence(meta?.senderEffort, meta?.senderEffortSource)}</dd>
                    <dt>接收模型</dt>
                    <dd>
                      {meta?.modelUnknown ? modelLabel('') : modelLabel(meta?.model)}
                      {meta?.modelSource && modelOrigin(meta.modelSource)
                        ? `（${modelOrigin(meta.modelSource)}）`
                        : ''}
                    </dd>
                    <dt>接收思考强度</dt>
                    <dd>{effortEvidence(meta?.effort, meta?.effortSource)}</dd>
                  </>
                ) : (
                  <>
                    <dt>{isTransferEdge ? '接收模型' : '执行模型'}</dt>
                    <dd>
                      {meta?.modelUnknown ? modelLabel('') : modelLabel(meta?.model)}
                      {meta?.modelSource && modelOrigin(meta.modelSource)
                        ? `（${modelOrigin(meta.modelSource)}）`
                        : ''}
                    </dd>
                    <dt>{isTransferEdge ? '接收思考强度' : '思考强度'}</dt>
                    <dd>{effortEvidence(meta?.effort, meta?.effortSource)}</dd>
                  </>
                )}

                {meta?.workspace ? (
                  <>
                    <dt>工作区</dt>
                    <dd>{meta.workspace}</dd>
                  </>
                ) : null}
                {meta?.sourcePath ? (
                  <>
                    <dt>记录目录</dt>
                    <dd>{meta.sourcePath}</dd>
                  </>
                ) : null}
              </dl>
            ) : meta?.sourcePath ? (
              <dl className="wa-detail-kv">
                <dt>记录目录</dt>
                <dd>{meta.sourcePath}</dd>
              </dl>
            ) : null}

            {progressSummary ? (
              <div className="wa-detail-progress">
                <div className="wa-detail-progress-text">{visibleText(progressSummary)}</div>
                {hasKnownPlanTotal ? (
                  <Progress
                    percent={planPercent}
                    size="small"
                    showInfo
                    format={() => `${progress?.done ?? 0}/${progress?.total ?? 0}`}
                    strokeColor="#12675a"
                    data-testid="detail-plan-progress"
                  />
                ) : null}
              </div>
            ) : null}

            {meta?.materials && meta.materials.length > 0 ? (
              <div className="wa-detail-materials">
                <div className="wa-detail-materials-title">
                  接收材料（{meta.materials.length}）
                </div>
                <ul className="wa-detail-materials-list">
                  {meta.materials.map((mat, index) => (
                    <li key={`${mat.name}-${index}`} className="wa-detail-materials-item">
                      <span className="wa-detail-materials-name" title={mat.name}>
                        {visibleText(mat.name)}
                      </span>
                      <span className="wa-detail-materials-size">{formatBytes(mat.size)}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            <div className="wa-detail-toolbar">
              <Space size={6}>
                {jobId ? (
                  <Button
                    ref={recordsBtnRef}
                    size="small"
                    icon={<HistoryOutlined />}
                    onClick={handleOpenRecords}
                  >
                    执行记录
                  </Button>
                ) : null}
              </Space>
              {canToggleRaw ? (
                <Button
                  size="small"
                  icon={rawMode ? <EyeOutlined /> : <FileTextOutlined />}
                  onClick={() => setRawMode((v) => !v)}
                >
                  {rawMode ? '查看预览' : '查看原文'}
                </Button>
              ) : null}
            </div>
          </div>

          <div className="wa-detail-content" data-testid="detail-body">
            {stopError ? (
              <Alert
                type="error"
                showIcon
                closable
                onClose={() => setStopError(null)}
                message={stopError}
                style={{ marginBottom: 10 }}
              />
            ) : null}

            {rawBody === '' ? (
              <div className="wa-detail-empty">没有可展示的正文内容。</div>
            ) : canToggleRaw && !rawMode ? (
              <SafeMarkdown content={visibleText(previewInfo.text)} />
            ) : (
              <pre className="wa-detail-raw" data-testid="detail-raw-pre">
                {visibleText(rawBody)}
              </pre>
            )}
          </div>

          <div className="wa-detail-actions">
            <Tooltip title="复制完整未加工原文">
              <Button
                size="small"
                icon={<CopyOutlined />}
                onClick={() => void handleCopy()}
                disabled={!detail}
              >
                {copied ? '已复制' : '复制原文'}
              </Button>
            </Tooltip>

            <div style={{ flex: 1 }} />

            {primaryAction === 'stop' ? (
              <Button
                size="small"
                danger
                icon={<StopOutlined />}
                loading={effectiveStopping}
                disabled={effectiveStopping}
                onClick={handlePrimaryAction}
              >
                {effectiveStopping ? '停止中' : '停止任务'}
              </Button>
            ) : primaryAction === 'handoff' ? (
              <Button
                size="small"
                type="primary"
                icon={<SendOutlined />}
                onClick={handlePrimaryAction}
              >
                交给下游
              </Button>
            ) : primaryAction === 'retry' ? (
              <Button
                size="small"
                type="primary"
                icon={<ReloadOutlined />}
                onClick={handlePrimaryAction}
              >
                重新派单
              </Button>
            ) : null}
          </div>
        </>
      ) : (
        <div className="wa-detail-placeholder">选择节点或交接边查看原文。</div>
      )}

      {!onOpenRecords && jobId ? (
        <EventsModal
          open={recordsOpen}
          scope="job"
          sourceId={selection.sourceId}
          jobId={jobId}
          host={host}
          replay={replay}
          generation={generation}
          returnFocusTo={recordsBtnRef.current}
          onClose={() => setRecordsOpen(false)}
          onError={onError}
          onNotice={onNotice}
          copyText={copyText}
        />
      ) : null}
    </WrapperTag>
  )
}
