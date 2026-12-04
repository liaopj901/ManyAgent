import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { RefObject } from 'react'
import { Alert } from 'antd'
import type {
  DispatchPreset,
  GraphBoardHandle as AppGraphBoardHandle,
  HostClient,
  Selection,
} from './contracts'
import type { GraphBoardHandle } from '../graph'
import { createHost } from './host'
import { useWorkbench } from './useWorkbench'
import { TopBar } from '../shell/TopBar'
import { HistoryRail } from '../shell/HistoryRail'
import { GraphStage } from '../shell/GraphStage'
import { DetailDock } from '../shell/DetailDock'
import { StatusBar } from '../shell/StatusBar'
import { SourceDialog } from '../shell/SourceDialogs'
import type { SourceDialogMode } from '../shell/SourceDialogs'
import { DispatchDialog } from './components'
import { graphTheme } from '../theme/tokens'

const emptySummary = { jobs: 0, running: 0, stopping: 0, nodes: 0, edges: 0, warnings: [] as string[] }

function isTypingTarget(target: EventTarget | null): boolean {
  const element = target as HTMLElement | null
  if (!element) return false
  const tag = element.tagName
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    element.isContentEditable
  )
}

export function WorkbenchApp({ host: suppliedHost }: { host?: HostClient }) {
  const host = useMemo(() => suppliedHost ?? createHost(), [suppliedHost])
  const graphRef = useRef<GraphBoardHandle>(null)
  // 图组件把补丁参数收窄为自身完整记录；运行时字段一致，边界只做类型桥接。
  const workbench = useWorkbench(
    host,
    graphRef as unknown as RefObject<AppGraphBoardHandle>,
  )
  const snapshot = workbench.snapshot
  const snapshotSourceId = snapshot?.sourceId ?? ''
  const current = snapshot?.sources.find((source) => source.id === snapshotSourceId)
  const summary = snapshot?.summary ?? emptySummary

  const [query, setQuery] = useState('')
  const searchCursor = useRef(0)
  const [railOpen, setRailOpen] = useState(() =>
    typeof window === 'undefined' ? true : window.innerWidth > 980,
  )
  const [narrow, setNarrow] = useState(() =>
    typeof window === 'undefined' ? false : window.matchMedia('(max-width: 980px)').matches,
  )
  const [detailOpen, setDetailOpen] = useState(false)
  const [dispatchOpen, setDispatchOpen] = useState(false)
  const [dispatchPreset, setDispatchPreset] = useState<DispatchPreset>()
  const [sourceDialog, setSourceDialog] = useState<{ open: boolean; mode: SourceDialogMode }>({
    open: false,
    mode: 'import',
  })
  const [graphReady, setGraphReady] = useState(false)
  const [graphError, setGraphError] = useState<string | null>(null)
  const [reducedMotion, setReducedMotion] = useState(false)

  useEffect(() => {
    const media = window.matchMedia('(prefers-reduced-motion: reduce)')
    const apply = () => setReducedMotion(media.matches)
    apply()
    media.addEventListener('change', apply)
    return () => media.removeEventListener('change', apply)
  }, [])

  useEffect(() => {
    const media = window.matchMedia('(max-width: 980px)')
    const apply = () => {
      setNarrow(media.matches)
      setRailOpen(!media.matches)
    }
    apply()
    media.addEventListener('change', apply)
    return () => media.removeEventListener('change', apply)
  }, [])

  // 图组件先挂载并报告 ready，再建立宿主连接与首份快照。
  useEffect(() => {
    if (!graphReady) return
    void workbench.connect()
  }, [graphReady, workbench.connect])

  useEffect(() => {
    if (workbench.selection) setDetailOpen(true)
  }, [workbench.selection?.kind, workbench.selection?.id, workbench.selection?.sourceId])

  const focusCanvas = useCallback(() => {
    requestAnimationFrame(() => {
      document.querySelector<HTMLElement>('[data-graph-canvas]')?.focus()
    })
  }, [])

  const closeDetail = useCallback(() => {
    setDetailOpen(false)
    focusCanvas()
  }, [focusCanvas])

  const openDetail = useCallback(() => {
    setDetailOpen(true)
  }, [])

  const toggleReplay = useCallback(() => {
    if (workbench.replay.active) {
      void workbench.exitReplay()
    } else {
      void workbench.enterReplay()
    }
  }, [workbench.enterReplay, workbench.exitReplay, workbench.replay.active])

  // 退出回放后由回放条通知：把焦点还给画布，方向键立即可用。
  const handleReplayExited = useCallback(() => {
    focusCanvas()
  }, [focusCanvas])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return
      if (event.key === 'Escape') {
        if (dispatchOpen) {
          setDispatchOpen(false)
          return
        }
        if (sourceDialog.open) {
          setSourceDialog((prev) => ({ ...prev, open: false }))
          return
        }
        if (detailOpen) {
          closeDetail()
          return
        }
        if (narrow && railOpen) setRailOpen(false)
        return
      }
      if (isTypingTarget(event.target)) return
      if (event.key === 'Home') {
        event.preventDefault()
        workbench.fit()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [
    closeDetail,
    detailOpen,
    dispatchOpen,
    narrow,
    railOpen,
    sourceDialog.open,
    workbench.fit,
  ])

  const onSearch = useCallback(() => {
    const cursor = searchCursor.current
    searchCursor.current += 1
    void workbench.search(query, cursor)
  }, [query, workbench.search])

  const onQueryChange = useCallback((value: string) => {
    setQuery(value)
    searchCursor.current = 0
  }, [])

  const openSource = useCallback(
    (mode: SourceDialogMode) => {
      setSourceDialog({ open: true, mode })
    },
    [],
  )

  const selectSource = useCallback(
    (sourceId: string) => {
      setDetailOpen(false)
      setDispatchOpen(false)
      void workbench.selectSource(sourceId)
      if (narrow) setRailOpen(false)
    },
    [narrow, workbench.selectSource],
  )

  const onDetailAction = useCallback(
    (action: 'handoff' | 'retry' | 'stop', selection: Selection) => {
      if (action === 'stop') {
        if (selection.jobId) void workbench.stopJob(selection.jobId)
        return
      }
      setDispatchPreset({
        mode: action === 'handoff' ? 'handoff' : 'retry',
        jobId: selection.jobId,
        attach:
          action === 'handoff' && selection.jobId
            ? `${selection.jobId}/result.md`
            : undefined,
      })
      setDispatchOpen(true)
    },
    [workbench.stopJob],
  )

  const importSource = useCallback(
    async (path: string, name: string) => {
      const result = await workbench.importSource(path, name)
      return result.ok ? null : result.error.message
    },
    [workbench.importSource],
  )

  const renameSource = useCallback(
    async (name: string) => {
      if (!snapshot) return '尚未读取到当前对话'
      const result = await workbench.renameSource(snapshot.sourceId, name)
      return result.ok ? null : result.error.message
    },
    [snapshot, workbench.renameSource],
  )

  const removeSource = useCallback(async () => {
    if (!snapshot) return '尚未读取到当前对话'
    const result = await workbench.removeSource(snapshot.sourceId)
    return result.ok ? null : result.error.message
  }, [snapshot, workbench.removeSource])

  const chooseDirectory = useCallback(async () => {
    const result = await workbench.chooseDirectory()
    return result.ok ? result.data.path : null
  }, [workbench.chooseDirectory])

  const banner = graphError
    ? { level: 'error' as const, message: graphError }
    : workbench.notice
      ? { level: workbench.notice.level, message: workbench.notice.message }
      : null

  return (
    <div className="wa-app">
      <TopBar
        current={current}
        summary={summary}
        query={query}
        onQueryChange={onQueryChange}
        onSearch={onSearch}
        onToggleRail={() => setRailOpen((open) => !open)}
        onImport={() => openSource('import')}
        onDispatch={() => {
          setDispatchPreset(undefined)
          setDispatchOpen(true)
        }}
        onFit={() => workbench.fit()}
        onZoomIn={() => workbench.zoom(1.2)}
        onZoomOut={() => workbench.zoom(1 / 1.2)}
        onToggleReplay={toggleReplay}
        replayActive={workbench.replay.active}
        detailOpen={detailOpen}
        onToggleDetail={() => (detailOpen ? closeDetail() : openDetail())}
        canDispatch={snapshot?.canDispatch ?? false}
        hasSelection={Boolean(workbench.selection)}
      />
      {banner ? (
        <div className="wa-banner">
          <Alert
            type={banner.level}
            message={banner.message}
            banner
            closable
            onClose={() => {
              setGraphError(null)
              workbench.clearNotice()
            }}
          />
        </div>
      ) : null}
      <div className="wa-body">
        <HistoryRail
          sources={snapshot?.sources ?? []}
          currentId={snapshot?.sourceId ?? ''}
          collapsed={workbench.collapsed}
          open={railOpen}
          onSelect={selectSource}
          onToggleGroup={(key, collapsed) => void workbench.setCollapsed(key, collapsed)}
          onImport={() => openSource('import')}
          onRename={() => openSource('rename')}
          onRemove={() => openSource('remove')}
          onClose={() => setRailOpen(false)}
        />
        {narrow && railOpen ? (
          <button
            type="button"
            className="wa-scrim"
            aria-label="收起对话历史"
            onClick={() => setRailOpen(false)}
          />
        ) : null}
        <main className="wa-main">
          <GraphStage
            graphRef={graphRef}
            sourceId={snapshot?.sourceId ?? ''}
            source={current}
            summary={summary}
            index={workbench.graph}
            theme={graphTheme}
            reducedMotion={reducedMotion}
            replay={workbench.replay}
            host={host}
            onSelect={workbench.select}
            onGraphReady={() => setGraphReady(true)}
            onGraphError={(message) => setGraphError(message)}
            onToggleReplay={toggleReplay}
            onExitReplay={handleReplayExited}
            detailOpen={detailOpen}
            onToggleDetail={() => (detailOpen ? closeDetail() : openDetail())}
          />
        </main>
        {detailOpen ? (
          <DetailDock
            selection={workbench.selection}
            host={host}
            replay={workbench.replay}
            onClose={closeDetail}
            onAction={onDetailAction}
          />
        ) : null}
      </div>
      <StatusBar
        status={workbench.status}
        statusMessage={workbench.statusMessage}
        source={current}
        summary={summary}
        replay={workbench.replay}
        nodeCount={workbench.graph.nodes.length}
      />
      <DispatchDialog
        open={dispatchOpen}
        host={host}
        sourceId={snapshot?.sourceId ?? ''}
        canDispatch={snapshot?.canDispatch ?? false}
        preset={dispatchPreset}
        replayActive={workbench.replay.active}
        onClose={() => setDispatchOpen(false)}
        onSubmitted={() => setGraphError(null)}
      />
      <SourceDialog
        open={sourceDialog.open}
        mode={sourceDialog.mode}
        current={current}
        onClose={() => setSourceDialog((prev) => ({ ...prev, open: false }))}
        onImport={importSource}
        onRename={renameSource}
        onRemove={removeSource}
        onChoose={chooseDirectory}
      />
    </div>
  )
}

export default WorkbenchApp
