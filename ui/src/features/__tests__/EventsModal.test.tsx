import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EventsModal } from '../EventsModal'
import type { ActivityItem, HostClient, HostCommand } from '../types'

afterEach(() => cleanup())

const sampleEvents: ActivityItem[] = [
  {
    at: '2026-12-03T10:00:00Z',
    key: 'job/job-a',
    label: '派发 · Claude Code · job-a',
    job: 'job-a',
    agent: 'Claude Code',
    kind: 'dispatch',
    stage: '派发',
    action: '派发给 Claude Code',
    meta: '权限：只读',
    detail: '第一张派单的任务说明',
  },
  {
    at: '2026-12-03T10:00:05Z',
    key: 'step/job-a/0',
    label: 'read_file · DONE',
    job: 'job-a',
    agent: 'Claude Code',
    kind: 'tool',
    stage: '工具完成',
    call: '#1',
    action: 'read_file',
    detail: JSON.stringify({ parameters: { Path: 'D:\\ManyAgent\\main.go' } }),
  },
  {
    at: '2026-12-03T10:00:10Z',
    key: 'result/job-b',
    label: '已交回 · job-b',
    job: 'job-b',
    agent: 'Codex CLI',
    kind: 'result',
    stage: '已交回',
    action: '提交回执 result.md',
    detail: '完整回执内容',
  },
]

function makeHost(onLocate?: (nodeId: string) => void): HostClient {
  return {
    connect: vi.fn().mockResolvedValue(undefined),
    subscribe: vi.fn().mockReturnValue(() => undefined),
    requestSnapshot: vi.fn(),
    invoke: vi.fn(async (cmd: HostCommand) => {
      if (cmd.type === 'locate') {
        onLocate?.(cmd.nodeId)
        return { ok: true, data: { accepted: true }, sourceId: 'src-1' }
      }
      return { ok: true, data: { items: sampleEvents }, sourceId: 'src-1' }
    }) as HostClient['invoke'],
    dispose: vi.fn(),
  }
}

describe('EventsModal', () => {
  it('renders workflow timeline latest-first, updates detail on selection, and locates on double-click', async () => {
    const located: string[] = []
    const onClose = vi.fn()
    const onLocated = vi.fn()
    const copySpy = vi.fn().mockResolvedValue(undefined)
    const host = makeHost((id) => located.push(id))

    render(
      <EventsModal
        open
        scope="workflow"
        sourceId="src-1"
        sourceName="支付重构"
        host={host}
        replay={{ active: false, playing: false, frame: 0, frameCount: 0 }}
        items={sampleEvents}
        onClose={onClose}
        onLocated={onLocated}
        copyText={copySpy}
      />,
    )

    // 最新优先：job-b 的回执应排在第一行，详情区默认显示第一行正文。
    const rows = screen.getAllByRole('row')
    // rows[0] 为表头，rows[1] 为最新事件
    expect(rows[1].textContent).toContain('job-b')
    expect(rows[2].textContent).toContain('read_file · #1 · D:\\ManyAgent\\main.go')
    expect(screen.getByTestId('events-detail-box').textContent).toContain('完整回执内容')

    // 点击第二行切换详情并复制（详情区显示原始 JSON 载荷，表格摘要显示解包后的路径）。
    fireEvent.click(rows[2])
    const expectedRawDetail = JSON.stringify({ parameters: { Path: 'D:\\ManyAgent\\main.go' } })
    expect(screen.getByTestId('events-detail-box').textContent).toContain(expectedRawDetail)

    fireEvent.click(screen.getByRole('button', { name: /复制内容/ }))
    await waitFor(() => expect(copySpy).toHaveBeenCalledTimes(1))
    expect(copySpy.mock.calls[0][0]).toContain(expectedRawDetail)

    // 双击事件行通过宿主 locate 接口定位，并关闭弹窗。
    fireEvent.doubleClick(rows[2])
    await waitFor(() => expect(located).toEqual(['step/job-a/0']))
    expect(onLocated).toHaveBeenCalledWith('step/job-a/0', expect.objectContaining({ key: 'step/job-a/0' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('hides job column and scopes rows to the target job in single-job execution records mode', async () => {
    const host = makeHost()

    render(
      <EventsModal
        open
        scope="job"
        sourceId="src-1"
        jobId="job-a"
        host={host}
        replay={{ active: false, playing: false, frame: 0, frameCount: 0 }}
        items={sampleEvents}
        onClose={vi.fn()}
      />,
    )

    expect(screen.queryByRole('columnheader', { name: '任务' })).toBeNull()
    const rows = screen.getAllByRole('row')
    expect(rows).toHaveLength(3) // 1 表头 + job-a 的 2 条事件
    expect(rows[1].textContent).toContain('read_file')
    expect(rows[2].textContent).toContain('派发给 Claude Code')
  })

  it('loads event list from host in latest-first order and lazily fetches detail body when omitted', async () => {
    const host: HostClient = {
      connect: vi.fn().mockResolvedValue(undefined),
      subscribe: vi.fn().mockReturnValue(() => undefined),
      requestSnapshot: vi.fn(),
      invoke: vi.fn(async (cmd: HostCommand) => {
        if (cmd.type === 'events.list') {
          return {
            ok: true,
            sourceId: 'src-1',
            data: {
              items: [
                {
                  at: '2026-12-03T10:00:10Z',
                  key: 'result/job-b',
                  label: '已交回 · job-b',
                  job: 'job-b',
                  agent: 'Codex CLI',
                  kind: 'result',
                  stage: '已交回',
                  action: '提交回执 result.md',
                },
              ],
              scopeSummary: '全工作流 · 1 张派单 · 1 条事件 · 最新优先',
              title: '事件时间线',
              replay: false,
            },
          }
        }
        if (cmd.type === 'detail.get') {
          return {
            ok: true,
            sourceId: 'src-1',
            data: {
              selection: cmd.selection,
              title: '回执详情',
              kind: 'result',
              markdown: true,
              body: '按需拉取的完整事件正文',
            },
          }
        }
        return { ok: true, sourceId: 'src-1', data: { accepted: true } }
      }) as HostClient['invoke'],
      dispose: vi.fn(),
    }

    render(
      <EventsModal
        open
        scope="workflow"
        sourceId="src-1"
        host={host}
        replay={{ active: false, playing: false, frame: 0, frameCount: 0 }}
        onClose={vi.fn()}
      />,
    )

    await waitFor(() =>
      expect(screen.getByTestId('events-detail-box').textContent).toContain('按需拉取的完整事件正文'),
    )
  })
})
