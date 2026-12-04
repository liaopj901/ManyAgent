import { describe, expect, it } from 'vitest'
import type { Source } from './contracts'
import { groupSources, projectKeyOf } from './projects'

const sources: Source[] = [
  { id: '1', name: '支付重构', path: 'D:\\pay\\jobs', projectPath: 'D:\\pay' },
  { id: '2', name: '支付回归', path: 'D:\\pay\\jobs-2', projectPath: 'D:\\pay' },
  { id: '3', name: '文档站', path: 'D:\\docs\\jobs', projectPath: 'D:\\docs' },
  { id: '4', name: '旧实验', path: 'D:\\old\\jobs' },
  { id: '5', name: '混合', path: 'D:\\mix\\jobs', projectMixed: true },
  { id: '6', name: '已移除', path: 'D:\\gone', removed: true },
]

describe('对话分组', () => {
  it('按项目路径合并，保留宿主顺序并跳过已移除项', () => {
    const groups = groupSources(sources)
    expect(groups.map((group) => group.title)).toEqual([
      'pay',
      'docs',
      '未识别项目',
      '多个项目',
    ])
    expect(groups[0].sources.map((source) => source.id)).toEqual(['1', '2'])
    expect(groups.flatMap((group) => group.sources)).toHaveLength(5)
  })

  it('缺失项目与混合项目使用固定分组键', () => {
    expect(projectKeyOf(sources[3]).key).toBe('\u0000unknown')
    expect(projectKeyOf(sources[4]).key).toBe('\u0000mixed')
    expect(projectKeyOf(sources[0]).key).toBe('D:\\pay')
  })
})
