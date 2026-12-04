import { describe, expect, it } from 'vitest'
import type { GraphNode } from './contracts'
import { findNodeHits, pickHit } from './search'

function node(id: string, title: string, extra: Partial<GraphNode> = {}): GraphNode {
  return {
    id,
    x: 0,
    y: 0,
    col: 0,
    kind: 'job',
    kindTitle: '派单',
    runState: 'running',
    title,
    sub: '',
    executor: '',
    model: '',
    modelUnknown: true,
    effort: '',
    effortChip: '',
    meta: '',
    metaClock: '',
    preview: '',
    active: false,
    ...extra,
  }
}

const nodes = [
  node('job/a', '支付迁移', { model: 'gpt-5-codex', effort: '高' }),
  node('job/b', '文档站排查', { model: 'gemini-3-pro' }),
  node('result/a', 'result.md', { sub: '支付迁移' }),
]

describe('搜索回退', () => {
  it('按标题、模型和强度匹配，忽略大小写与空白', () => {
    expect(findNodeHits(nodes, '  GPT-5 ')).toEqual(['job/a'])
    expect(findNodeHits(nodes, '高')).toEqual(['job/a'])
    expect(findNodeHits(nodes, '支付')).toEqual(['job/a', 'result/a'])
    expect(findNodeHits(nodes, '   ')).toEqual([])
  })

  it('Enter 从当前选中项之后循环，末尾回到第一项', () => {
    expect(pickHit(['a', 'b', 'c'], 'a', 0)).toEqual({ id: 'b', index: 1 })
    expect(pickHit(['a', 'b', 'c'], 'c', 2)).toEqual({ id: 'a', index: 0 })
    expect(pickHit(['a', 'b'], '', 0)).toEqual({ id: 'a', index: 0 })
    expect(pickHit([], '', 0)).toBeNull()
  })
})
