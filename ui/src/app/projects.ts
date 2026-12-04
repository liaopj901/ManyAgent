import type { Source } from './contracts'

export const MIXED_PROJECT = '多个项目'
export const UNKNOWN_PROJECT = '未识别项目'

export interface ProjectGroup {
  key: string
  title: string
  path: string
  mixed: boolean
  unknown: boolean
  sources: Source[]
}

export function baseName(path: string): string {
  const parts = path.split(/[\\/]+/).filter(Boolean)
  return parts.length > 0 ? parts[parts.length - 1] : path
}

export function projectKeyOf(source: Source): {
  key: string
  title: string
  path: string
  mixed: boolean
  unknown: boolean
} {
  if (source.projectMixed) {
    return { key: '\u0000mixed', title: MIXED_PROJECT, path: '', mixed: true, unknown: false }
  }
  const path = (source.projectPath ?? '').trim()
  if (path === '') {
    return { key: '\u0000unknown', title: UNKNOWN_PROJECT, path: '', mixed: false, unknown: true }
  }
  return { key: path, title: baseName(path), path, mixed: false, unknown: false }
}

/** 保留宿主给出的最近活动顺序；组内同样保持来源顺序。 */
export function groupSources(sources: readonly Source[]): ProjectGroup[] {
  const groups: ProjectGroup[] = []
  const index = new Map<string, number>()
  for (const source of sources) {
    if (source.removed) continue
    const info = projectKeyOf(source)
    let at = index.get(info.key)
    if (at === undefined) {
      at = groups.length
      index.set(info.key, at)
      groups.push({ ...info, sources: [] })
    }
    groups[at].sources.push(source)
  }
  return groups
}

export function sessionName(source: Source): string {
  const name = source.name.trim()
  return name === '' ? '未命名目录' : name
}
