import type { GraphEdge, GraphNode, GraphPatch } from './contracts'

/** 工作台自己保留一份只读索引，用于空状态、搜索回退和状态栏计数；绘制仍归 Agent 3。 */
export interface GraphIndex {
  sourceId: string
  nodes: GraphNode[]
  edges: GraphEdge[]
  selectedNode: string
  selectedEdge: string
  replay: boolean
  emptyTitle: string
  emptyHint: string
  animating: boolean
  openScene: boolean
}

export const emptyGraphIndex: GraphIndex = {
  sourceId: '',
  nodes: [],
  edges: [],
  selectedNode: '',
  selectedEdge: '',
  replay: false,
  emptyTitle: '等待派单记录',
  emptyHint: '点击「新建派单」开始协作',
  animating: false,
  openScene: false,
}

/**
 * 按宿主顺序应用一批补丁：先删边、再删点、先加点、再加边。
 * reset 与切源都会清空旧索引，避免 A→B→A 时残留 A 的旧节点。
 */
export function applyGraphPatch(prev: GraphIndex, patch: GraphPatch): GraphIndex {
  const reset = patch.reset === true || prev.sourceId !== patch.sourceId
  const base = reset ? emptyGraphIndex : prev
  let nodes = reset ? [] : base.nodes.slice()
  let edges = reset ? [] : base.edges.slice()

  if (patch.removeEdges && patch.removeEdges.length > 0) {
    const remove = new Set(patch.removeEdges)
    edges = edges.filter((edge) => !remove.has(edge.id))
  }
  if (patch.removeNodes && patch.removeNodes.length > 0) {
    const remove = new Set(patch.removeNodes)
    nodes = nodes.filter((node) => !remove.has(node.id))
    edges = edges.filter((edge) => !remove.has(edge.from) && !remove.has(edge.to))
  }
  if (patch.upsertNodes && patch.upsertNodes.length > 0) {
    const at = new Map(nodes.map((node, index) => [node.id, index]))
    for (const node of patch.upsertNodes) {
      const index = at.get(node.id)
      if (index === undefined) {
        at.set(node.id, nodes.length)
        nodes.push(node)
      } else {
        nodes[index] = node
      }
    }
  }
  if (patch.upsertEdges && patch.upsertEdges.length > 0) {
    const at = new Map(edges.map((edge, index) => [edge.id, index]))
    for (const edge of patch.upsertEdges) {
      const index = at.get(edge.id)
      if (index === undefined) {
        at.set(edge.id, edges.length)
        edges.push(edge)
      } else {
        edges[index] = edge
      }
    }
  }

  return {
    sourceId: patch.sourceId,
    nodes,
    edges,
    selectedNode: patch.selectedNode,
    selectedEdge: patch.selectedEdge,
    replay: patch.replay,
    emptyTitle: patch.emptyTitle,
    emptyHint: patch.emptyHint,
    animating: patch.animating,
    openScene: patch.openScene === true,
  }
}

export function graphSelection(index: GraphIndex, id: string, kind: 'node' | 'edge') {
  if (kind === 'node') {
    const node = index.nodes.find((item) => item.id === id)
    return node ? { kind, id, jobId: node.id.startsWith('job/') ? node.id.slice(4) : undefined } : null
  }
  const edge = index.edges.find((item) => item.id === id)
  if (!edge) return null
  return {
    kind,
    id,
    jobId: edge.to.startsWith('job/') ? edge.to.slice(4) : undefined,
  }
}
