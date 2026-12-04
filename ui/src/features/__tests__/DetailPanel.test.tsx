import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DetailPanel } from '../DetailPanel'
import type { ExtendedDetailPayload, HostClient, HostCommand, HostResult, Selection } from '../types'

afterEach(() => cleanup())

function createDeferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function makeMockHost(
  handler: (cmd: HostCommand) => Promise<HostResult<unknown>> | HostResult<unknown>,
): HostClient {
  return {
    connect: vi.fn().mockResolvedValue(undefined),
    subscribe: vi.fn().mockReturnValue(() => undefined),
    requestSnapshot: vi.fn(),
    invoke: vi.fn(async (cmd: HostCommand) => handler(cmd)) as HostClient['invoke'],
    dispose: vi.fn(),
  }
}

const idleReplay = { active: false, playing: false, frame: 0, frameCount: 0 }

describe('DetailPanel', () => {
  it('renders long tool body with Markdown preview, raw toggle, and copies full unprocessed raw text', async () => {
    const longParagraph = '长正文段落内容-'.repeat(800)
    const rawEnvelope = JSON.stringify({
      tool_result: {
        content: [{ type: 'text', text: `## 工具输出\n\n${longParagraph}` }],
      },
    })

    const host = makeMockHost((cmd) => {
      if (cmd.type === 'detail.get') {
        const payload: ExtendedDetailPayload = {
          selection: cmd.selection,
          title: 'read_file',
          kind: 'tool',
          markdown: true,
          body: rawEnvelope,
          meta: {
            jobId: 'job-1',
            executor: 'Claude Code',
            model: 'claude-sonnet-4.5',
            modelSource: 'init',
            effort: 'high',
            effortSource: 'init',
            runState: 'returned',
            started: '2026-12-03 10:00:00',
            duration: '12s',
            progress: {
              phase: '已交回',
              done: 0,
              total: 0,
              finished: 4,
              summary: '已交回  ·  4 次工具调用已结束',
            },
          },
          actions: ['handoff'],
        }
        return { ok: true, data: payload, sourceId: 'src-1' }
      }
      return { ok: true, data: { accepted: true }, sourceId: 'src-1' }
    })

    const copySpy = vi.fn().mockResolvedValue(undefined)
    render(
      <DetailPanel
        selection={{ kind: 'node', id: 'step/job-1/0', sourceId: 'src-1', jobId: 'job-1' }}
        host={host}
        replay={idleReplay}
        onClose={vi.fn()}
        copyText={copySpy}
      />,
    )

    // 预览态应解包工具信封并渲染 Markdown 标题，且 total=0 时不渲染进度条。
    expect(await screen.findByRole('heading', { level: 2, name: '工具输出' })).toBeInTheDocument()
    expect(screen.getByText('已交回 · 4 次工具调用已结束')).toBeInTheDocument()
    expect(screen.queryByTestId('detail-plan-progress')).toBeNull()

    // 切到原文应看到完整 JSON 原始载荷。
    fireEvent.click(screen.getByRole('button', { name: /查看原文/ }))
    const rawPre = await screen.findByTestId('detail-raw-pre')
    expect(rawPre.textContent).toContain('"tool_result"')
    expect(rawPre.textContent?.length).toBe(rawEnvelope.length)

    // 复制原文始终复制未加工的完整原始字符串。
    fireEvent.click(screen.getByRole('button', { name: /复制原文/ }))
    await waitFor(() => expect(copySpy).toHaveBeenCalledWith(rawEnvelope))
  })

  it('explicitly renders unknown model and unknown effort without guessing defaults, and renders progress bar only when total > 0', async () => {
    const host = makeMockHost((cmd) => {
      if (cmd.type === 'detail.get') {
        const payload: ExtendedDetailPayload = {
          selection: cmd.selection,
          title: 'legacy-job',
          kind: 'job',
          markdown: true,
          body: '旧派单任务说明',
          meta: {
            jobId: 'legacy-job',
            executor: 'Codex CLI',
            model: '',
            modelUnknown: true,
            effort: '',
            runState: 'running',
            progress: {
              phase: '执行中',
              done: 2,
              total: 5,
              summary: '执行中  ·  计划 2/5',
            },
          },
          actions: ['stop'],
        }
        return { ok: true, data: payload, sourceId: 'src-1' }
      }
      return { ok: true, data: { accepted: true }, sourceId: 'src-1' }
    })

    render(
      <DetailPanel
        selection={{ kind: 'node', id: 'job/legacy-job', sourceId: 'src-1', jobId: 'legacy-job' }}
        host={host}
        replay={idleReplay}
        onClose={vi.fn()}
      />,
    )

    expect(await screen.findByText('模型未上报')).toBeInTheDocument()
    expect(screen.getByText('未上报（本单没有可核对的强度记录）')).toBeInTheDocument()
    expect(screen.getByTestId('detail-plan-progress')).toBeInTheDocument()
  })

  it('displays distinct bodies and sender/receiver model attribution for two different transfer edges', async () => {
    const edgeA = 'e:"result/up-a":"job/down":"transfer"#0'
    const edgeB = 'e:"result/up-b":"job/down":"transfer"#0'

    const host = makeMockHost((cmd) => {
      if (cmd.type === 'detail.get') {
        const isA = cmd.selection.id === edgeA
        const payload: ExtendedDetailPayload = {
          selection: cmd.selection,
          title: isA ? 'up-a/result.md' : 'up-b/result.md',
          subtitle: isA ? 'up-a → down' : 'up-b → down',
          kind: 'transfer',
          markdown: true,
          body: isA ? '# 上游 A 交接正文\n\n内容甲' : '# 上游 B 交接正文\n\n内容乙',
          meta: {
            jobId: 'down',
            senderModel: isA ? 'gpt-5-codex' : 'claude-opus-4',
            senderModelSource: 'init',
            senderEffort: isA ? 'high' : '',
            senderEffortSource: isA ? 'init' : '',
            model: 'gemini-3-pro',
            modelSource: 'reported',
            effort: 'medium',
            effortSource: 'reported',
          },
          actions: [],
        }
        return { ok: true, data: payload, sourceId: 'src-1' }
      }
      return { ok: true, data: { accepted: true } }
    })

    const { rerender } = render(
      <DetailPanel
        selection={{ kind: 'edge', id: edgeA, sourceId: 'src-1', jobId: 'down' }}
        host={host}
        replay={idleReplay}
        onClose={vi.fn()}
      />,
    )

    expect(await screen.findByText('内容甲')).toBeInTheDocument()
    expect(screen.getByText(/gpt-5-codex/)).toBeInTheDocument()
    expect(screen.getByText(/gemini-3-pro/)).toBeInTheDocument()
    expect(screen.getByText('high（来源：客户端自报）')).toBeInTheDocument()

    rerender(
      <DetailPanel
        selection={{ kind: 'edge', id: edgeB, sourceId: 'src-1', jobId: 'down' }}
        host={host}
        replay={idleReplay}
        onClose={vi.fn()}
      />,
    )

    expect(await screen.findByText('内容乙')).toBeInTheDocument()
    expect(screen.queryByText('内容甲')).toBeNull()
    expect(screen.getByText(/claude-opus-4/)).toBeInTheDocument()
    expect(screen.getByText('未上报（本单没有可核对的强度记录）')).toBeInTheDocument()
  })

  it('ignores stale late detail responses when selection changes rapidly', async () => {
    const first = createDeferred<HostResult<ExtendedDetailPayload>>()
    const second = createDeferred<HostResult<ExtendedDetailPayload>>()

    const host = makeMockHost((cmd) => {
      if (cmd.type === 'detail.get') {
        if (cmd.selection.id === 'job/first') return first.promise
        return second.promise
      }
      return { ok: true, data: { accepted: true } }
    })

    const selA: Selection = { kind: 'node', id: 'job/first', sourceId: 'src-1', jobId: 'first' }
    const selB: Selection = { kind: 'node', id: 'job/second', sourceId: 'src-1', jobId: 'second' }

    const { rerender } = render(
      <DetailPanel selection={selA} host={host} replay={idleReplay} onClose={vi.fn()} />,
    )

    rerender(<DetailPanel selection={selB} host={host} replay={idleReplay} onClose={vi.fn()} />)

    await act(async () => {
      second.resolve({
        ok: true,
        sourceId: 'src-1',
        data: {
          selection: selB,
          title: 'second',
          kind: 'job',
          markdown: false,
          body: '最新选中的正文 B',
        },
      })
    })
    expect(await screen.findByText('最新选中的正文 B')).toBeInTheDocument()

    // 旧选择 A 的响应更晚到达，绝不能覆盖当前 B。
    await act(async () => {
      first.resolve({
        ok: true,
        sourceId: 'src-1',
        data: {
          selection: selA,
          title: 'first',
          kind: 'job',
          markdown: false,
          body: '过期的旧正文 A',
        },
      })
    })

    expect(screen.getByText('最新选中的正文 B')).toBeInTheDocument()
    expect(screen.queryByText('过期的旧正文 A')).toBeNull()
  })

  it('shows replay-frame detail prior to completion without leaking future result or live actions', async () => {
    const host = makeMockHost((cmd) => {
      if (cmd.type === 'detail.get') {
        const frame = cmd.selection.frame
        const isBeforeReturn = frame === 1
        const payload: ExtendedDetailPayload = {
          selection: cmd.selection,
          title: 'job-replay',
          kind: 'job',
          markdown: true,
          body: isBeforeReturn ? '派单简报（完成前帧）' : '最终回执（完成后帧）',
          meta: {
            jobId: 'job-replay',
            executor: 'Antigravity',
            model: isBeforeReturn ? '' : 'gemini-3-pro',
            effort: isBeforeReturn ? '' : 'high',
            runState: isBeforeReturn ? 'running' : 'returned',
          },
          actions: isBeforeReturn ? ['stop'] : ['handoff'],
        }
        return { ok: true, data: payload, sourceId: 'src-1' }
      }
      return { ok: true, data: { accepted: true } }
    })

    render(
      <DetailPanel
        selection={{ kind: 'node', id: 'job/job-replay', sourceId: 'src-1', jobId: 'job-replay' }}
        host={host}
        replay={{ active: true, playing: false, frame: 1, frameCount: 4 }}
        onClose={vi.fn()}
      />,
    )

    expect(await screen.findByText('派单简报（完成前帧）')).toBeInTheDocument()
    expect(screen.getByText('执行中（回放）')).toBeInTheDocument()
    expect(screen.getByText('模型未上报')).toBeInTheDocument()
    expect(screen.queryByText('最终回执（完成后帧）')).toBeNull()
    expect(screen.queryByRole('button', { name: /停止任务/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /交给下游/ })).toBeNull()
  })

  it('shows stopping state on stop click, prevents duplicate stop commands, and recovers on host failure', async () => {
    let stopCalls = 0
    let failFirst = true
    const stopDeferred = createDeferred<HostResult<{ accepted: boolean }>>()

    const host = makeMockHost((cmd) => {
      if (cmd.type === 'detail.get') {
        return {
          ok: true,
          sourceId: 'src-1',
          data: {
            selection: cmd.selection,
            title: 'run-job',
            kind: 'job',
            markdown: false,
            body: '运行中的任务',
            meta: {
              jobId: 'run-job',
              executor: 'Claude Code',
              model: 'claude-sonnet-4.5',
              effort: 'high',
              runState: 'running',
            },
            actions: ['stop'],
          } satisfies ExtendedDetailPayload,
        }
      }
      if (cmd.type === 'job.stop') {
        stopCalls += 1
        if (failFirst) {
          failFirst = false
          return {
            ok: false,
            sourceId: 'src-1',
            error: { code: 'busy', message: '写入 cancel 文件失败，请重试', retryable: true },
          }
        }
        return stopDeferred.promise
      }
      return { ok: true, data: { accepted: true } }
    })

    render(
      <DetailPanel
        selection={{ kind: 'node', id: 'job/run-job', sourceId: 'src-1', jobId: 'run-job' }}
        host={host}
        replay={idleReplay}
        onClose={vi.fn()}
      />,
    )

    const stopBtn = await screen.findByRole('button', { name: /停止任务/ })
    // 第一次点击失败，展示错误并恢复可重试状态。
    fireEvent.click(stopBtn)
    expect(await screen.findByText('写入 cancel 文件失败，请重试')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /停止任务/ })).not.toBeDisabled()

    // 第二次连续双击，只能发送一次 job.stop 且立即显示“停止中”。
    const retryBtn = screen.getByRole('button', { name: /停止任务/ })
    fireEvent.click(retryBtn)
    fireEvent.click(retryBtn)
    expect(stopCalls).toBe(2)
    expect(screen.getByRole('button', { name: /停止中/ })).toBeDisabled()

    await act(async () => {
      stopDeferred.resolve({ ok: true, sourceId: 'src-1', data: { accepted: true } })
    })
    // 等待宿主快照确认实际退出前，保持“停止中”。
    expect(screen.getByRole('button', { name: /停止中/ })).toBeDisabled()
  })

  it('returns focus to caller element when closed in standalone mode', async () => {
    const trigger = document.createElement('button')
    document.body.appendChild(trigger)
    const focusSpy = vi.spyOn(trigger, 'focus')
    const onClose = vi.fn()

    const host = makeMockHost((cmd) => ({
      ok: true,
      sourceId: 'src-1',
      data: {
        selection: cmd.type === 'detail.get' ? cmd.selection : { kind: 'node', id: 'root', sourceId: 'src-1' },
        title: '本机调度',
        kind: 'root',
        markdown: false,
        body: 'D:\\jobs',
      },
    }))

    render(
      <DetailPanel
        standalone
        selection={{ kind: 'node', id: 'root', sourceId: 'src-1' }}
        host={host}
        replay={idleReplay}
        onClose={onClose}
        returnFocusTo={trigger}
      />,
    )

    fireEvent.click(await screen.findByRole('button', { name: '收起详情' }))
    expect(onClose).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(focusSpy).toHaveBeenCalledTimes(1))
    trigger.remove()
  })
})
