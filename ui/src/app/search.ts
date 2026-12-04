import type { GraphNode } from './contracts'

/** 宿主搜索不可用时的本地回退；正式路径仍以 Go 的查询结果为准。 */
export function findNodeHits(nodes: readonly GraphNode[], query: string): string[] {
  const needle = query.trim().toLowerCase()
  if (needle === '') return []
  const hits: string[] = []
  for (const node of nodes) {
    const haystack = [node.title, node.sub, node.effort, node.meta, node.executor, node.model, node.id]
      .join(' ')
      .toLowerCase()
    if (haystack.includes(needle)) hits.push(node.id)
  }
  return hits
}

/** Enter 循环：从当前选中项之后继续，末尾回到第一项。 */
export function pickHit(
  hits: readonly string[],
  selectedId: string,
  cursor: number,
): { id: string; index: number } | null {
  if (hits.length === 0) return null
  const selected = selectedId === '' ? -1 : hits.indexOf(selectedId)
  const index = selected >= 0 ? (selected + 1) % hits.length : Math.abs(cursor) % hits.length
  return { id: hits[index], index }
}
