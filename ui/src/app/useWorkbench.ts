import { useCallback, useEffect, useRef, useState } from 'react'
import type { RefObject } from 'react'
import type {
  Ack,
  CommandContext,
  GraphBoardHandle,
  GraphPatch,
  HostClient,
  HostCommand,
  HostEvent,
  HostResult,
  HostStatus,
  ReplayState,
  SearchResult,
  Selection,
  SnapshotReason,
  WorkspaceSnapshot,
} from './contracts'
import { applyGraphPatch, emptyGraphIndex } from './graphIndex'
import type { GraphIndex } from './graphIndex'
import { findNodeHits, pickHit } from './search'

export interface WorkbenchNotice {
  id: number
  level: 'info' | 'warning' | 'error'
  message: string
}

export interface WorkbenchView {
  status: HostStatus
  statusMessage?: string
  snapshot?: WorkspaceSnapshot
  graph: GraphIndex
  selection: Selection | null
  replay: ReplayState
  collapsed: Record<string, boolean>
  notice?: WorkbenchNotice
}

export interface SearchOutcome {
  total: number
  hit?: string
}

const idleReplay: ReplayState = { active: false, playing: false, frame: 0, frameCount: 0 }

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * 宿主状态、切换代次与命令分发。
 *
 * 关键顺序：App 先挂载 GraphBoard，图组件 onReady 后调用 connect()；
 * connect() 先 subscribe，再 host.connect()，最后请求一次完整快照。
 * 重连时订阅保持不变，只在 ready 事件后重新请求一次快照。
 */
export function useWorkbench(host: HostClient, graphRef: RefObject<GraphBoardHandle>) {
  const [view, setView] = useState<WorkbenchView>({
    status: 'idle',
    graph: emptyGraphIndex,
    selection: null,
    replay: idleReplay,
    collapsed: {},
  })

  const viewRef = useRef(view)
  viewRef.current = view
  const sourceIdRef = useRef('')
  const generationRef = useRef(0)
  const revisionRef = useRef(0)
  const snapshotSeqRef = useRef(0)
  const startedRef = useRef(false)
  const initialSnapshotRef = useRef(false)
  const sourceQueue = useRef<Promise<unknown>>(Promise.resolve())
  const selectionPendingRef = useRef('')
  const noticeSeqRef = useRef(0)
  const selectionRef = useRef<Selection | null>(null)
  selectionRef.current = view.selection

  const showNotice = useCallback((level: WorkbenchNotice['level'], message: string) => {
    noticeSeqRef.current += 1
    setView((prev) => ({
      ...prev,
      notice: { id: noticeSeqRef.current, level, message },
    }))
  }, [])

  const acceptSnapshot = useCallback(
    (snapshot: WorkspaceSnapshot) => {
      // 来源和代次由 Go 一起发布，导入、移除或外部目录变化都可能切源。
      if (snapshot.generation !== undefined && snapshot.generation < generationRef.current) return
      generationRef.current = snapshot.generation ?? generationRef.current
      const switched = snapshot.sourceId !== sourceIdRef.current
      if (!switched && snapshot.revision < revisionRef.current) {
        return
      }

      const patch: GraphPatch = { ...snapshot.graph, reset: true }
      sourceIdRef.current = snapshot.sourceId
      revisionRef.current = snapshot.revision
      selectionPendingRef.current = ''
      graphRef.current?.applyPatch(patch)
      setView((prev) => ({
        ...prev,
        status: 'ready',
        statusMessage: undefined,
        snapshot,
        graph: applyGraphPatch(prev.graph, patch),
        selection: snapshot.selection,
        replay: snapshot.replay,
        collapsed: snapshot.collapsed ?? {},
      }))
      initialSnapshotRef.current = true
    },
    [graphRef],
  )

  const pull = useCallback(
    async (reason: SnapshotReason) => {
      const token = ++snapshotSeqRef.current
      const generation = generationRef.current
      try {
        const snapshot = await host.requestSnapshot(reason, {
          sourceId: sourceIdRef.current,
          generation,
        })
        // 后发的快照请求优先；切源后旧响应直接丢弃。
        if (token !== snapshotSeqRef.current || generation !== generationRef.current) return
        acceptSnapshot(snapshot)
      } catch (error) {
        if (token !== snapshotSeqRef.current) return
        setView((prev) => ({
          ...prev,
          status: 'error',
          statusMessage: messageOf(error),
        }))
      }
    },
    [host, acceptSnapshot],
  )

  const handleEvent = useCallback(
    (event: HostEvent) => {
      switch (event.type) {
        case 'connection': {
          setView((prev) => ({
            ...prev,
            status: event.status,
            statusMessage: event.message,
          }))
          if (event.status === 'ready' && initialSnapshotRef.current) {
            void pull('reconnect')
          }
          break
        }
        case 'snapshot':
          acceptSnapshot(event.snapshot)
          break
        case 'state': {
          if (!initialSnapshotRef.current) return
          if (event.generation !== undefined && event.generation < generationRef.current) return
          const switched = event.sourceId !== sourceIdRef.current || (
            event.generation !== undefined && event.generation > generationRef.current
          )
          if (switched) {
            sourceIdRef.current = event.sourceId
            generationRef.current = event.generation ?? generationRef.current
            selectionPendingRef.current = ''
          }
          revisionRef.current = event.state.revision
          setView((prev) => {
            if (!prev.snapshot) return prev
            const nextSnapshot: WorkspaceSnapshot = {
              ...prev.snapshot,
              revision: event.state.revision,
              generation: event.generation ?? prev.snapshot.generation,
              sourceId: event.state.sourceId,
              sources: event.state.sources,
              collapsed: event.state.collapsed,
              summary: event.state.summary,
              canDispatch: event.state.canDispatch,
            }
            return {
              ...prev,
              status: 'ready',
              statusMessage: undefined,
              snapshot: nextSnapshot,
              ...(switched ? { selection: null, replay: idleReplay, graph: emptyGraphIndex } : {}),
              collapsed: event.state.collapsed,
            }
          })
          break
        }
        case 'graph': {
          if (event.generation !== undefined && event.generation !== generationRef.current) return
          const patch = event.patch
          if (patch.sourceId !== sourceIdRef.current) return
          graphRef.current?.applyPatch(patch)
          setView((prev) => ({
            ...prev,
            graph: applyGraphPatch(prev.graph, patch),
            replay: { ...prev.replay, active: patch.replay },
          }))
          break
        }
        case 'selection': {
          if (
            event.generation !== undefined &&
            event.generation !== generationRef.current
          ) {
            return
          }
          if (event.sourceId !== sourceIdRef.current) return
          // 宿主已确认一次选择：无论确认的是哪一项，都结束本条待确认状态。
          selectionPendingRef.current = ''
          setView((prev) => ({ ...prev, selection: event.selection }))
          break
        }
        case 'replay': {
          if (
            event.generation !== undefined &&
            event.generation !== generationRef.current
          ) {
            return
          }
          if (event.sourceId !== sourceIdRef.current) return
          setView((prev) => ({ ...prev, replay: event.replay }))
          break
        }
        case 'locate':
          if (event.sourceId === sourceIdRef.current && (event.generation === undefined || event.generation === generationRef.current)) {
            graphRef.current?.locate(event.nodeId)
          }
          break
        case 'notice':
          showNotice(event.level, event.message)
          break
        default:
          break
      }
    },
    [acceptSnapshot, graphRef, pull, showNotice],
  )

  useEffect(() => {
    const stop = host.subscribe(handleEvent)
    return stop
  }, [host, handleEvent])

  useEffect(() => {
    return () => host.dispose()
  }, [host])

  const call = useCallback(
    async <T = Ack>(command: HostCommand, context?: CommandContext): Promise<HostResult<T>> => {
      try {
        const result = await host.invoke<T>(command, {
          sourceId: sourceIdRef.current,
          generation: generationRef.current,
          ...context,
        })
        if (!result.ok) showNotice('error', result.error.message)
        return result
      } catch (error) {
        const message = messageOf(error)
        showNotice('error', message)
        return {
          ok: false,
          error: { code: 'transport', message, retryable: true },
          sourceId: sourceIdRef.current,
          generation: generationRef.current,
        }
      }
    },
    [host, showNotice],
  )

  const connect = useCallback(async () => {
    if (startedRef.current) return
    startedRef.current = true
    setView((prev) => ({ ...prev, status: 'connecting', statusMessage: undefined }))
    try {
      // subscribe 已在 effect 中完成，这里才向宿主请求第一份快照。
      await host.connect()
      await pull('initial')
    } catch (error) {
      startedRef.current = false
      setView((prev) => ({
        ...prev,
        status: 'error',
        statusMessage: messageOf(error),
      }))
    }
  }, [host, pull])

  const selectSource = useCallback(
    (sourceId: string): Promise<HostResult<Ack>> => {
      // 快速点 A→B→A 时，每条命令携带上一条已确认的来源，失败保留原画面。
      const next = sourceQueue.current.then(() => {
        if (sourceId === sourceIdRef.current && initialSnapshotRef.current) {
          return { ok: true as const, data: { accepted: true } }
        }
        return call<Ack>({ type: 'source.select', sourceId })
      })
      sourceQueue.current = next
      return next
    },
    [call],
  )

  const importSource = useCallback(
    (path: string, name?: string) => call<Ack>({ type: 'source.import', path, name }),
    [call],
  )

  const chooseDirectory = useCallback(
    () => call<{ path: string }>({ type: 'source.chooseDirectory' }),
    [call],
  )

  const renameSource = useCallback(
    (sourceId: string, name: string) => call<Ack>({ type: 'source.rename', sourceId, name }),
    [call],
  )

  const removeSource = useCallback(
    (sourceId: string) => call<Ack>({ type: 'source.remove', sourceId }),
    [call],
  )

  const setCollapsed = useCallback(
    async (projectKey: string, collapsed: boolean) => {
      setView((prev) => ({
        ...prev,
        collapsed: { ...prev.collapsed, [projectKey]: collapsed },
      }))
      const result = await call<Ack>({ type: 'project.setCollapsed', projectKey, collapsed })
      if (!result.ok) {
        setView((prev) => ({
          ...prev,
          collapsed: { ...prev.collapsed, [projectKey]: !collapsed },
        }))
      }
      return result
    },
    [call],
  )

  const locate = useCallback(
    (nodeId: string) => call<Ack>({ type: 'locate', nodeId }),
    [call],
  )

  const search = useCallback(
    async (query: string, cursor: number): Promise<SearchOutcome> => {
      const trimmed = query.trim()
      if (trimmed === '') {
        showNotice('info', '输入任务名、客户端、模型或工具后再搜索')
        return { total: 0 }
      }
      const result = await call<SearchResult>({ type: 'search', query: trimmed, cursor })
      const hits = result.ok ? result.data.hits : findNodeHits(viewRef.current.graph.nodes, trimmed)
      if (hits.length === 0) {
        showNotice('info', '没有匹配的节点')
        return { total: 0 }
      }
      const selected = selectionRef.current
      const selectedId = selected?.kind === 'node' ? selected.id : ''
      const pick = pickHit(hits, selectedId, cursor)
      if (!pick) return { total: hits.length }
      const located = await locate(pick.id)
      if (!located.ok) return { total: hits.length }
      showNotice('info', `定位到 ${pick.index + 1} / ${hits.length} 个匹配节点`)
      return { total: hits.length, hit: pick.id }
    },
    [call, locate, showNotice],
  )

  const select = useCallback(
    (selection: Selection) => {
      const key = `${selection.kind}:${selection.id}`
      // 同一次命中只发一条宿主命令；等宿主确认或返回错误后才会再次发送。
      if (selectionPendingRef.current === key) return
      selectionPendingRef.current = key
      void call<Ack>({ type: 'selection.select', selection }).then((result) => {
        if (!result.ok && selectionPendingRef.current === key) {
          selectionPendingRef.current = ''
        }
      })
    },
    [call],
  )

  const fit = useCallback(() => {
    graphRef.current?.fit()
  }, [graphRef])

  const zoom = useCallback(
    (factor: number) => {
      graphRef.current?.zoom(factor)
    },
    [graphRef],
  )

  const pan = useCallback(
    (dx: number, dy: number) => {
      graphRef.current?.pan(dx, dy)
    },
    [graphRef],
  )

  const enterReplay = useCallback(() => call<Ack>({ type: 'replay.enter' }), [call])
  const exitReplay = useCallback(() => call<Ack>({ type: 'replay.exit' }), [call])
  const playReplay = useCallback(() => call<Ack>({ type: 'replay.play' }), [call])
  const pauseReplay = useCallback(() => call<Ack>({ type: 'replay.pause' }), [call])
  const seekReplay = useCallback(
    (frame: number) => call<Ack>({ type: 'replay.seek', frame }),
    [call],
  )
  const stopJob = useCallback(
    (jobId: string) => call<Ack>({ type: 'job.stop', jobId }),
    [call],
  )
  const dispatch = useCallback(
    (input: { agent: string; workspace: string; brief: string; edit: boolean; attach: string[] }) =>
      call<Ack>({ type: 'dispatch.create', ...input }),
    [call],
  )

  const clearNotice = useCallback(() => {
    setView((prev) => ({ ...prev, notice: undefined }))
  }, [])

  return {
    ...view,
    connect,
    selectSource,
    importSource,
    chooseDirectory,
    renameSource,
    removeSource,
    setCollapsed,
    search,
    locate,
    select,
    fit,
    zoom,
    pan,
    enterReplay,
    exitReplay,
    playReplay,
    pauseReplay,
    seekReplay,
    stopJob,
    dispatch,
    clearNotice,
  }
}

export type WorkbenchApi = ReturnType<typeof useWorkbench>
