import { describe, expect, it } from 'vitest'
import type { GraphEdge, GraphNode, GraphPatch } from './contracts'
import { applyGraphPatch, emptyGraphIndex } from './graphIndex'

function node(id: string, overrides: Partial<GraphNode> = {}): GraphNode {
  return {
    id,
    x: 0,
    y: 0,
    col: 0,
    kind: 'job',
    kindTitle: '派单',
    runState: 'running',
    title: id,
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
    ...overrides,
  }
}

function edge(id: string, from: string, to: string): GraphEdge {
  return {
    id,
    from,
    to,
    kind: 'transfer',
    active: false,
    directSelected: false,
    connected: false,
    edgeColor: '#999999',
    accent: '#999999',
  }
}

function patch(overrides: Partial<GraphPatch> = {}): GraphPatch {
  return {
    sourceId: 'a',
    replay: false,
    emptyTitle: '空',
    emptyHint: '空',
    selectedNode: '',
    selectedEdge: '',
    animating: false,
    ...overrides,
  }
}

describe('applyGraphPatch', () => {
  it('reset 清空上一来源的节点与边', () => {
    const first = applyGraphPatch(
      emptyGraphIndex,
      patch({ reset: true, upsertNodes: [node('old')], upsertEdges: [] }),
    )
    const next = applyGraphPatch(
      first,
      patch({
        reset: true,
        sourceId: 'b',
        upsertNodes: [node('new')],
        upsertEdges: [edge('e1', 'new', 'new')],
      }),
    )
    expect(next.sourceId).toBe('b')
    expect(next.nodes.map((item) => item.id)).toEqual(['new'])
    expect(next.edges.map((item) => item.id)).toEqual(['e1'])
  })

  it('先删边再删点，删点摘除悬空边，先加点再加边，并保留原顺序', () => {
    const start = applyGraphPatch(
      emptyGraphIndex,
      patch({
        reset: true,
        upsertNodes: [node('a'), node('b'), node('c')],
        upsertEdges: [edge('ab', 'a', 'b'), edge('bc', 'b', 'c')],
      }),
    )
    const next = applyGraphPatch(
      start,
      patch({
        removeNodes: ['b'],
        removeEdges: ['bc'],
        upsertNodes: [node('d')],
        upsertEdges: [edge('ad', 'a', 'd')],
      }),
    )
    expect(next.nodes.map((item) => item.id)).toEqual(['a', 'c', 'd'])
    // 与 ui/src/graph/state.ts 一致：删除节点时同时摘掉引用它的悬空边。
    expect(next.edges.map((item) => item.id)).toEqual(['ad'])
  })

  it('同一 ID 更新原位替换，不改变排序', () => {
    const start = applyGraphPatch(
      emptyGraphIndex,
      patch({ reset: true, upsertNodes: [node('a'), node('b')] }),
    )
    const next = applyGraphPatch(
      start,
      patch({ upsertNodes: [node('a', { title: '更新后' })] }),
    )
    expect(next.nodes.map((item) => item.title)).toEqual(['更新后', 'b'])
  })
})
