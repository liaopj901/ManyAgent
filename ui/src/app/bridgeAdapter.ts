import type {
  HostClient as BridgeHostClient,
  HostCommand as BridgeCommand,
  HostEvent as BridgeEvent,
  HostResult as BridgeResult,
  WorkspaceSnapshot as BridgeSnapshot,
} from '../bridge/types'
import type {
  Ack,
  CommandContext,
  HostClient,
  HostCommand,
  HostEvent,
  HostResult,
  SnapshotReason,
  StatePayload,
  WorkspaceSnapshot,
} from './contracts'

/**
 * 把 bridge HostClient 适配成工作台组件使用的应用级接口。
 *
 * 关于 initialize 之前的 graph 推送：协议保证 host.initialize 的返回是一份
 * `reset: true` 的完整快照，其中已经包含此前所有增量。因此这里不缓存早期补丁，
 * 而是等快照一次性应用；缓存再回放反而可能把快照里已删除的旧节点又加回来。
 */

function flatResult<T>(result: BridgeResult<unknown>, context?: CommandContext): HostResult<T> {
  const requestId = result.requestId
  const sourceId = result.sourceId || context?.sourceId
  const generation = result.generation ?? context?.generation
  if (result.ok) {
    return { ok: true, data: result.data as T, requestId, sourceId, generation }
  }
  return {
    ok: false,
    error: result.error ?? {
      code: 'internal',
      message: '宿主返回了未知错误',
      retryable: false,
    },
    requestId,
    sourceId,
    generation,
  }
}

function toBridgeCommand(command: HostCommand): BridgeCommand | null {
  switch (command.type) {
    case 'host.initialize':
      return { type: 'host.initialize', reason: 'refresh' }
    case 'graph.fit':
    case 'graph.zoom':
    case 'graph.pan':
      return null
    case 'search':
      return { type: 'search', query: command.query }
    case 'dispatch.context':
      return {
        type: 'dispatch.context',
        mode: command.mode,
        jobId: command.jobId,
      }
    case 'dispatch.create':
      return {
        type: 'dispatch.create',
        agent: command.agent as 'claude' | 'agy' | 'codex' | 'deepseek',
        workspace: command.workspace,
        brief: command.brief,
        edit: command.edit,
        attach: command.attach,
      }
    default:
      return command as unknown as BridgeCommand
  }
}

export function adaptBridgeClient(bridge: BridgeHostClient): HostClient {
  const listeners = new Set<(event: HostEvent) => void>()
  let unsubscribe: (() => void) | null = null

  const emit = (event: HostEvent) => {
    for (const listener of listeners) listener(event)
  }

  const forward = (command: BridgeCommand, context?: CommandContext) =>
    (bridge.invoke as unknown as (
      command: BridgeCommand,
      context?: CommandContext,
    ) => Promise<BridgeResult<unknown>>)(command, context)

  return {
    connect: () => bridge.connect(),

    subscribe(listener) {
      listeners.add(listener)
      if (!unsubscribe) {
        unsubscribe = bridge.subscribe((event: BridgeEvent) => {
          if (event.type === 'state') {
            emit({
              type: 'state',
              state: event.state as StatePayload,
              sourceId: event.state.sourceId,
              generation: event.generation,
            })
            return
          }
          emit(event as unknown as HostEvent)
        })
      }
      return () => {
        listeners.delete(listener)
        if (listeners.size === 0 && unsubscribe) {
          unsubscribe()
          unsubscribe = null
        }
      }
    },

    async requestSnapshot(reason: SnapshotReason, context?: CommandContext): Promise<WorkspaceSnapshot> {
      const result = await forward({ type: 'host.initialize', reason }, context)
      if (!result.ok || !result.data) {
        throw new Error(result.error?.message || '初始化工作台失败')
      }
      return result.data as BridgeSnapshot as unknown as WorkspaceSnapshot
    },

    async invoke<T = Ack>(command: HostCommand, context?: CommandContext): Promise<HostResult<T>> {
      const mapped = toBridgeCommand(command)
      if (!mapped) {
        return {
          ok: true,
          data: { accepted: true } as T,
          sourceId: context?.sourceId,
          generation: context?.generation,
        }
      }
      try {
        const result = await forward(mapped, context)
        return flatResult<T>(result, context)
      } catch (error) {
        return {
          ok: false,
          error: {
            code: 'transport',
            message: error instanceof Error ? error.message : String(error),
            retryable: true,
          },
          sourceId: context?.sourceId,
          generation: context?.generation,
        }
      }
    },

    dispose() {
      listeners.clear()
      if (unsubscribe) {
        unsubscribe()
        unsubscribe = null
      }
      bridge.dispose()
    },
  }
}
