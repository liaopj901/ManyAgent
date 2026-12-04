import { describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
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
  SnapshotReason,
  WorkspaceSnapshot,
} from './contracts'
import { useWorkbench } from './useWorkbench'

function snapshot(generation?: number): WorkspaceSnapshot {
  const graph: GraphPatch = {
    reset: true,
    sourceId: 's1',
    replay: false,
    emptyTitle: '空',
    emptyHint: '空',
    upsertNodes: [],
    upsertEdges: [],
    selectedNode: '',
    selectedEdge: '',
    animating: false,
  }
  return {
    protocolVersion: 1,
    revision: 1,
    generation,
    sourceId: 's1',
    sources: [{ id: 's1', name: '支付', path: 'D:\\pay' }],
    collapsed: {},
    graph,
    summary: { jobs: 1, running: 0, stopping: 0, nodes: 0, edges: 0, warnings: [] },
    selection: null,
    replay: { active: false, playing: false, frame: 0, frameCount: 0 },
    canDispatch: true,
  }
}

class FakeHost implements HostClient {
  events: string[] = []
  invocations: Array<{ command: HostCommand; context?: CommandContext }> = []
  snapshotGeneration?: number
  private listener?: (event: HostEvent) => void

  async connect() {
    this.events.push('connect')
    this.listener?.({ type: 'connection', status: 'ready' })
  }

  subscribe(listener: (event: HostEvent) => void) {
    this.events.push('subscribe')
    this.listener = listener
    return () => {
      this.listener = undefined
    }
  }

  requestSnapshot(_reason: SnapshotReason, context?: CommandContext) {
    this.events.push('snapshot')
    return Promise.resolve(snapshot(this.snapshotGeneration ?? context?.generation))
  }

  invoke<T = Ack>(command: HostCommand, context?: CommandContext): Promise<HostResult<T>> {
    this.invocations.push({ command, context })
    if (command.type === 'source.select') {
      const generation = (context?.generation ?? 0) + 1
      this.listener?.({
        type: 'state',
        state: {
          revision: 2,
          sourceId: command.sourceId,
          sources: [
            { id: 's1', name: '支付', path: 'D:\\pay' },
            { id: command.sourceId, name: '文档', path: 'D:\\docs' },
          ],
          collapsed: {},
          summary: { jobs: 0, running: 0, stopping: 0, nodes: 0, edges: 0, warnings: [] },
          canDispatch: true,
        },
        sourceId: command.sourceId,
        generation,
      })
      return Promise.resolve({
        ok: true,
        data: { accepted: true } as T,
        sourceId: command.sourceId,
        generation,
      })
    }
    return Promise.resolve({ ok: true, data: { accepted: true } as T })
  }

  dispose() {
    this.listener = undefined
  }
}

function handle(): GraphBoardHandle {
  return {
    applyPatch: vi.fn(),
    fit: vi.fn(),
    zoom: vi.fn(),
    locate: vi.fn(),
    pan: vi.fn(),
    scale: () => 1,
  }
}

describe('useWorkbench', () => {
  it('先订阅图事件，再连接宿主，最后请求一次快照', async () => {
    const host = new FakeHost()
    const graph = handle()
    const ref = { current: graph } as RefObject<GraphBoardHandle>
    const { result } = renderHook(() => useWorkbench(host, ref))

    await act(async () => {
      await result.current.connect()
    })

    expect(host.events).toEqual(['subscribe', 'connect', 'snapshot'])
    expect(result.current.status).toBe('ready')
    expect(result.current.snapshot?.sourceId).toBe('s1')
    expect(graph.applyPatch).toHaveBeenCalledWith(
      expect.objectContaining({ reset: true, sourceId: 's1' }),
    )
  })

  it('接受宿主启动时已推进代次的首个快照', async () => {
    const host = new FakeHost()
    host.snapshotGeneration = 1
    const ref = { current: handle() } as RefObject<GraphBoardHandle>
    const { result } = renderHook(() => useWorkbench(host, ref))

    await act(async () => {
      await result.current.connect()
    })

    expect(result.current.status).toBe('ready')
    expect(result.current.snapshot?.generation).toBe(1)

    await act(async () => {
      await result.current.selectSource('s2')
    })

    expect(host.invocations[0].context).toEqual({ sourceId: 's1', generation: 1 })
    expect(result.current.snapshot?.sourceId).toBe('s2')
    expect(result.current.snapshot?.generation).toBe(2)
  })

  it('切换来源时用宿主当前代次发命令，再接收新来源状态', async () => {
    const host = new FakeHost()
    const ref = { current: handle() } as RefObject<GraphBoardHandle>
    const { result } = renderHook(() => useWorkbench(host, ref))

    await act(async () => {
      await result.current.connect()
      await result.current.selectSource('s2')
    })

    expect(host.invocations).toEqual([
      {
        command: { type: 'source.select', sourceId: 's2' },
        context: { sourceId: 's1', generation: 0 },
      },
    ])
    expect(result.current.status).toBe('ready')
    expect(result.current.snapshot?.sourceId).toBe('s2')
    expect(result.current.snapshot?.generation).toBe(1)
  })
})
