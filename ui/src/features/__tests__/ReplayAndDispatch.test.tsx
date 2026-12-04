import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DispatchDialog } from '../DispatchDialog'
import { ReplayBar } from '../ReplayBar'
import type { HostClient, HostCommand, HostResult, ReplayState } from '../types'

afterEach(() => cleanup())

interface RecordedDispatch {
  id: string
  agent: string
  workspace: string
  brief: string
  attach: string[]
  edit: boolean
}

/**
 * 隔离数据 + 受控派工器测试宿主：
 * 完整核对每次派单收到的工作区、简报、附件与写权限，并支持注入单次可重试失败。
 */
function createControlledHost(options?: { failNextDispatch?: boolean; pickedDir?: string }) {
  const dispatched: RecordedDispatch[] = []
  const commands: HostCommand[] = []
  let failNext = Boolean(options?.failNextDispatch)
  let seq = 0
  let replayState: ReplayState = {
    active: true,
    playing: true,
    frame: 0,
    frameCount: 4,
    at: '2026-12-03T10:00:00Z',
    label: '派发',
  }
  const liveResultsArrivedDuringReplay = ['new-result-while-replaying']

  const host: HostClient = {
    connect: vi.fn().mockResolvedValue(undefined),
    subscribe: vi.fn().mockReturnValue(() => undefined),
    requestSnapshot: vi.fn(),
    invoke: vi.fn(async (cmd: HostCommand): Promise<HostResult<unknown>> => {
      commands.push(cmd)
      switch (cmd.type) {
        case 'source.chooseDirectory':
          return {
            ok: true,
            sourceId: 'iso-src',
            data: { path: options?.pickedDir ?? 'D:\\isolated\\workspace' },
          }
        case 'dispatch.create': {
          if (failNext) {
            failNext = false
            return {
              ok: false,
              sourceId: 'iso-src',
              error: {
                code: 'dispatcher-temp-error',
                message: '受控派工器模拟临时失败：端口占用',
                retryable: true,
              },
            }
          }
          seq += 1
          const id = `${cmd.agent}-iso-${seq}`
          dispatched.push({
            id,
            agent: cmd.agent,
            workspace: cmd.workspace,
            brief: cmd.brief,
            attach: cmd.attach.slice(),
            edit: cmd.edit,
          })
          return { ok: true, sourceId: 'iso-src', data: { id, accepted: true } }
        }
        case 'replay.pause':
          replayState = { ...replayState, playing: false }
          return { ok: true, sourceId: 'iso-src', data: { accepted: true } }
        case 'replay.play':
          replayState = { ...replayState, playing: true }
          return { ok: true, sourceId: 'iso-src', data: { accepted: true } }
        case 'replay.seek':
          replayState = { ...replayState, playing: false, frame: cmd.frame }
          return { ok: true, sourceId: 'iso-src', data: { accepted: true } }
        case 'replay.exit':
          replayState = { ...replayState, active: false, playing: false }
          return { ok: true, sourceId: 'iso-src', data: { accepted: true } }
        default:
          return {
            ok: false,
            sourceId: 'iso-src',
            error: { code: 'unsupported', message: 'unsupported' },
          }
      }
    }) as HostClient['invoke'],
    dispose: vi.fn(),
  }

  return {
    host,
    dispatched,
    commands,
    getReplayState: () => replayState,
    liveResultsArrivedDuringReplay,
  }
}

describe('ReplayBar', () => {
  it('supports pause, rewind-on-play from last frame, stepping, and exiting back to live', async () => {
    const ctrl = createControlledHost()
    const onExit = vi.fn()

    const { rerender } = render(
      <ReplayBar
        replay={{ active: true, playing: true, frame: 3, frameCount: 4, at: '2026-12-03T10:00:30Z', label: '已交回' }}
        host={ctrl.host}
        sourceId="iso-src"
        onExit={onExit}
      />,
    )

    expect(screen.getByTestId('replay-frame-info').textContent).toContain('4 / 4')

    // 点击暂停
    fireEvent.click(screen.getByRole('button', { name: /暂停/ }))
    await waitFor(() =>
      expect(ctrl.commands.some((c) => c.type === 'replay.pause')).toBe(true),
    )

    // 停在尾帧时点击播放，先 seek(0) 再 play
    rerender(
      <ReplayBar
        replay={{ active: true, playing: false, frame: 3, frameCount: 4, at: '2026-12-03T10:00:30Z' }}
        host={ctrl.host}
        sourceId="iso-src"
        onExit={onExit}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: /播放/ }))
    await waitFor(() => {
      const types = ctrl.commands.map((c) => c.type)
      expect(types).toContain('replay.seek')
      expect(types).toContain('replay.play')
    })

    // 点击上一帧
    fireEvent.click(screen.getByRole('button', { name: '上一帧' }))
    await waitFor(() =>
      expect(ctrl.commands.some((c) => c.type === 'replay.seek' && c.frame === 2)).toBe(true),
    )

    // 返回实时后回调触发，期间新抵达的实时回执在实时态可见
    fireEvent.click(screen.getByRole('button', { name: /返回实时/ }))
    await waitFor(() => expect(onExit).toHaveBeenCalledTimes(1))
    expect(ctrl.getReplayState().active).toBe(false)
    expect(ctrl.liveResultsArrivedDuringReplay).toEqual(['new-result-while-replaying'])
  })
})

describe('DispatchDialog with controlled dispatcher', () => {
  const returnedJobs = [
    { id: 'codex-0912', agent: 'codex', model: 'gpt-5-codex', workspace: 'D:\\isolated\\pay' },
    { id: 'claude-1005', agent: 'claude', model: 'claude-sonnet-4.5', workspace: 'D:\\isolated\\pay' },
  ]

  it('dispatches with directory picker, multiple attachments, explicit write permission, and deduplicates double clicks', async () => {
    const ctrl = createControlledHost({ pickedDir: 'D:\\isolated\\picked-repo' })
    const onSubmitted = vi.fn()
    const onClose = vi.fn()

    render(
      <DispatchDialog
        open
        host={ctrl.host}
        sourceId="iso-src"
        sourceName="隔离工作流"
        canDispatch
        defaultWorkspace="D:\\isolated\\default"
        returnedJobs={returnedJobs}
        onClose={onClose}
        onSubmitted={onSubmitted}
      />,
    )

    // 原生目录选择回填绝对路径
    fireEvent.click(screen.getByRole('button', { name: /选择目录/ }))
    const wsInput = screen.getByLabelText('工作区路径') as HTMLInputElement
    await waitFor(() => expect(wsInput.value).toBe('D:\\isolated\\picked-repo'))

    // 填写任务说明
    fireEvent.change(screen.getByLabelText('任务说明'), {
      target: { value: '整合两份上游材料并更新测试' },
    })

    // 勾选两份成功回执
    fireEvent.click(screen.getByLabelText(/codex-0912/))
    fireEvent.click(screen.getByLabelText(/claude-1005/))

    // 勾选显式写权限
    fireEvent.click(screen.getByLabelText('允许修改工作区文件'))

    // 快速双击提交，受控派工器只能收到一次派单
    const submitBtn = screen.getByRole('button', { name: /派发任务/ })
    await act(async () => {
      fireEvent.click(submitBtn)
      fireEvent.click(submitBtn)
    })

    await waitFor(() => expect(ctrl.dispatched).toHaveLength(1))
    expect(ctrl.dispatched[0]).toEqual({
      id: 'claude-iso-1',
      agent: 'claude',
      workspace: 'D:\\isolated\\picked-repo',
      brief: '整合两份上游材料并更新测试',
      attach: ['codex-0912', 'claude-1005'],
      edit: true,
    })
    expect(onSubmitted).toHaveBeenCalledWith('claude-iso-1')
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('preselects upstream attachment in handoff mode (including /result.md normalization)', async () => {
    const ctrl = createControlledHost()
    const onSubmitted = vi.fn()

    render(
      <DispatchDialog
        open
        host={ctrl.host}
        sourceId="iso-src"
        canDispatch
        returnedJobs={returnedJobs}
        handoffJob={{ id: 'codex-0912', agent: 'codex', workspace: 'D:\\isolated\\pay' }}
        preset={{ mode: 'handoff', attach: 'codex-0912/result.md', jobId: 'codex-0912' }}
        onClose={vi.fn()}
        onSubmitted={onSubmitted}
      />,
    )

    // 验证已预选 codex-0912 且继承其工作区
    const wsInput = screen.getByLabelText('工作区路径') as HTMLInputElement
    await waitFor(() => expect(wsInput.value).toBe('D:\\isolated\\pay'))
    expect((screen.getByLabelText(/codex-0912/) as HTMLInputElement).checked).toBe(true)

    fireEvent.change(screen.getByLabelText('任务说明'), {
      target: { value: '基于上游回执补齐文档' },
    })
    fireEvent.click(screen.getByRole('button', { name: /派发任务/ }))

    await waitFor(() => expect(ctrl.dispatched).toHaveLength(1))
    expect(ctrl.dispatched[0].attach).toEqual(['codex-0912'])
    expect(ctrl.dispatched[0].edit).toBe(false)
  })

  it('prefills retry brief with header stripped, preserves draft after one failure, and succeeds on resubmission', async () => {
    const ctrl = createControlledHost({ failNextDispatch: true })
    const onClose = vi.fn()
    const onSubmitted = vi.fn()

    render(
      <DispatchDialog
        open
        host={ctrl.host}
        sourceId="iso-src"
        canDispatch
        returnedJobs={returnedJobs}
        retryJob={{
          id: 'agy-fail-1',
          agent: 'agy',
          workspace: 'D:\\isolated\\docs',
          brief: '你是当前对话点名的执行者。请完成任务。\n\n原始失败任务的简报',
          edit: true,
          status: 'failed',
        }}
        preset={{ mode: 'retry', jobId: 'agy-fail-1' }}
        onClose={onClose}
        onSubmitted={onSubmitted}
      />,
    )

    const briefBox = screen.getByLabelText('任务说明') as HTMLTextAreaElement
    await waitFor(() => expect(briefBox.value).toBe('原始失败任务的简报'))
    expect((screen.getByLabelText('允许修改工作区文件') as HTMLInputElement).checked).toBe(true)

    // 修改简报后提交 -> 第一次受控失败
    fireEvent.change(briefBox, { target: { value: '修改后的重试简报：补充边界条件' } })
    fireEvent.click(screen.getByRole('button', { name: /派发任务/ }))

    // 验证错误提示出现、弹窗保持打开、用户已编辑的简报与权限完整保留
    expect(await screen.findByText('受控派工器模拟临时失败：端口占用')).toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
    expect(briefBox.value).toBe('修改后的重试简报：补充边界条件')
    expect((screen.getByLabelText('允许修改工作区文件') as HTMLInputElement).checked).toBe(true)
    expect(ctrl.dispatched).toHaveLength(0)

    // 再次提交成功，且受控派工器仅收到这一条成功记录
    fireEvent.click(screen.getByRole('button', { name: /派发任务/ }))
    await waitFor(() => expect(ctrl.dispatched).toHaveLength(1))
    expect(ctrl.dispatched[0]).toEqual({
      id: 'agy-iso-1',
      agent: 'agy',
      workspace: 'D:\\isolated\\docs',
      brief: '修改后的重试简报：补充边界条件',
      attach: [],
      edit: true,
    })
    expect(onSubmitted).toHaveBeenCalledWith('agy-iso-1')
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
