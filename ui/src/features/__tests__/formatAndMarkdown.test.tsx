import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import {
  SafeMarkdown,
  briefText,
  detailPreview,
  effortEvidence,
  eventActionSummary,
  eventDetailBody,
  formatProgressSummary,
  isAbsoluteWorkspacePath,
  modelLabel,
  submittedBrief,
  toolTarget,
} from '../index'

afterEach(() => cleanup())

describe('format helpers', () => {
  it('unpacks tool JSON envelopes while preserving markdown detection rules', () => {
    const raw = JSON.stringify({
      tool_result: {
        content: [{ type: 'text', text: '## 成果\n\n**已完成**' }],
      },
    })
    const preview = detailPreview('tool', 'read_file', raw)
    expect(preview.markdown).toBe(true)
    expect(preview.text).toBe('## 成果\n\n**已完成**')

    expect(detailPreview('transfer', 'job-1/result.md', '# hi').markdown).toBe(true)
    expect(detailPreview('file', 'main.go', 'package main').markdown).toBe(false)
    expect(detailPreview('root', '本机调度', 'D:\\jobs').markdown).toBe(false)
    expect(detailPreview('model', 'claude', 'model').markdown).toBe(false)
  })

  it('extracts toolTarget with 16KB guard and 90-rune middle truncation', () => {
    expect(toolTarget(JSON.stringify({ parameters: { Path: 'D:\\repo\\main.go' } }))).toBe(
      'D:\\repo\\main.go',
    )
    expect(toolTarget(JSON.stringify({ path: 'b.go', tool_result: 'ok' }))).toBe('b.go')
    const longCmd = `python ${'a'.repeat(50)}/middle/${'b'.repeat(50)}.py`
    const shortened = toolTarget(JSON.stringify({ CommandLine: longCmd }))
    expect(shortened.includes('…')).toBe(true)
    expect(Array.from(shortened).length).toBe(90)
    expect(toolTarget('x'.repeat(20_000))).toBe('')
  })

  it('strips dispatcher preamble and preserves original NUL on untouched retry brief', () => {
    const full = '你是当前对话点名的执行者。请完成任务。\n\n实际任务说明\n第二行'
    expect(briefText(full)).toBe('实际任务说明\n第二行')

    const rawWithNul = 'a\u0000b\n␀'
    const shown = 'a␀b\n␀'
    expect(submittedBrief(rawWithNul, shown, shown)).toBe(rawWithNul)
    expect(submittedBrief(rawWithNul, shown, '用户修改␀')).toBe('用户修改␀')
  })

  it('formats unknown model/effort and gates plan progress on known total', () => {
    expect(modelLabel('')).toBe('模型未上报')
    expect(effortEvidence('', '')).toContain('未上报')
    expect(effortEvidence('', '')).toContain('没有可核对')
    expect(effortEvidence('high', 'init')).toBe('high（来源：客户端自报）')
    expect(effortEvidence('medium', 'reported')).toBe('medium（来源：本次运行记录）')

    expect(
      formatProgressSummary({ phase: '执行中', done: 0, total: 0, finished: 3, summary: '' }),
    ).toBe('执行中  ·  3 次工具调用已结束')
    expect(
      formatProgressSummary({ phase: '验收', done: 2, total: 5, finished: 4, summary: '' }),
    ).toBe('验收  ·  计划 2/5  ·  4 次工具调用已结束')
  })

  it('validates absolute workspace paths and builds event summaries', () => {
    expect(isAbsoluteWorkspacePath('D:\\ManyAgent')).toBe(true)
    expect(isAbsoluteWorkspacePath('C:/work/demo')).toBe(true)
    expect(isAbsoluteWorkspacePath('\\\\server\\share\\repo')).toBe(true)
    expect(isAbsoluteWorkspacePath('/tmp/work')).toBe(true)
    expect(isAbsoluteWorkspacePath('relative\\dir')).toBe(false)
    expect(isAbsoluteWorkspacePath('')).toBe(false)

    const summary = eventActionSummary({
      at: '2026-12-03T10:00:00Z',
      key: 'step/j1/0',
      label: 'read_file · DONE',
      job: 'j1',
      agent: 'Claude Code',
      kind: 'tool',
      stage: '工具完成',
      call: '#2',
      action: 'read_file',
      detail: JSON.stringify({ parameters: { Path: 'a.go' } }),
    })
    expect(summary).toBe('read_file · #2 · a.go')

    const body = eventDetailBody({
      at: '2026-12-03T10:00:00Z',
      key: 'step/j1/0',
      label: 'model',
      job: 'j1',
      agent: 'Claude Code',
      kind: 'model',
      stage: '模型',
      action: '客户端自报 · model-a',
      meta: '思考强度：high（来源：客户端自报）',
      detail: 'raw-meta',
    })
    expect(body).toContain('任务：j1（Claude Code）')
    expect(body).toContain('思考强度：high（来源：客户端自报）')
    expect(body).toContain('raw-meta')
  })
})

describe('SafeMarkdown', () => {
  it('renders safe GFM elements while neutralizing raw HTML, scripts, external images, and javascript links', () => {
    const md = [
      '# 交付总结',
      '',
      '正文包含 **加粗**、`行内代码`、[安全文本](javascript:alert(1))、![外链图](https://evil.example/a.png)。',
      '',
      '<script>window.__xss = 1</script><img src=x onerror=alert(1)>',
      '',
      '- [x] 已完成',
      '- [ ] 待验证',
      '',
      '| 列1 | 列2 |',
      '| --- | --- |',
      '| A | B |',
    ].join('\n')

    const { container } = render(<SafeMarkdown content={md} />)

    expect(screen.getByRole('heading', { level: 1, name: '交付总结' })).toBeInTheDocument()
    expect(container.querySelector('script')).toBeNull()
    expect(container.querySelector('img')).toBeNull()
    expect(container.querySelector('a')).toBeNull()
    expect(container.textContent).toContain('<script>window.__xss = 1</script>')
    expect(container.textContent).toContain('☑')
    expect(container.textContent).toContain('☐')
    expect(container.querySelector('table')).not.toBeNull()
    expect(screen.getByText('安全文本')).toHaveAttribute('title', '已拦截不安全链接协议')
  })
})
