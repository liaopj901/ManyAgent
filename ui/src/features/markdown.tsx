import React from 'react'

/**
 * 面向本地历史文件的安全 Markdown 渲染器。
 *
 * 安全约束（对齐 markdown.go 与 04-workflows.md）：
 * - 绝不使用 dangerouslySetInnerHTML；所有原始 HTML 标签与脚本文本均按纯文本转义呈现；
 * - 绝不渲染可导航的外部/脚本链接（如 javascript: / data: / http:），避免 WebView2 跳离本地工作台；
 * - 绝不加载外部或本地图片（![alt](url) 仅显示安全占位文本），保证离线零外链。
 */

interface MarkdownProps {
  content: string
  className?: string
}

type BlockNode =
  | { type: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; text: string }
  | { type: 'code'; lang: string; code: string }
  | { type: 'blockquote'; lines: string[] }
  | { type: 'hr' }
  | { type: 'list'; ordered: boolean; start: number; items: Array<{ text: string; checked?: boolean }> }
  | { type: 'table'; headers: string[]; rows: string[][] }
  | { type: 'paragraph'; text: string }

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim()
  if (!trimmed.includes('|') && !trimmed.includes('-')) return false
  const cells = splitTableRow(trimmed)
  if (cells.length === 0) return false
  return cells.every((cell) => /^:?-{3,}:?$/.test(cell.trim()))
}

function splitTableRow(line: string): string[] {
  let inner = line.trim()
  if (inner.startsWith('|')) inner = inner.slice(1)
  if (inner.endsWith('|') && !inner.endsWith('\\|')) inner = inner.slice(0, -1)
  const cells: string[] = []
  let current = ''
  for (let i = 0; i < inner.length; i += 1) {
    if (inner[i] === '\\' && inner[i + 1] === '|') {
      current += '|'
      i += 1
      continue
    }
    if (inner[i] === '|') {
      cells.push(current.trim())
      current = ''
      continue
    }
    current += inner[i]
  }
  cells.push(current.trim())
  return cells
}

function parseBlocks(source: string): BlockNode[] {
  const lines = source.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n')
  const blocks: BlockNode[] = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i]
    if (line.trim() === '') {
      i += 1
      continue
    }

    // 围栏代码块
    const fenceMatch = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/)
    if (fenceMatch) {
      const marker = fenceMatch[1]
      const fenceChar = marker[0]
      const fenceLen = marker.length
      const lang = fenceMatch[2].trim()
      const codeLines: string[] = []
      i += 1
      while (i < lines.length) {
        const closeRe = new RegExp(`^ {0,3}${fenceChar}{${fenceLen},}\\s*$`)
        if (closeRe.test(lines[i])) {
          i += 1
          break
        }
        codeLines.push(lines[i])
        i += 1
      }
      blocks.push({ type: 'code', lang, code: codeLines.join('\n') })
      continue
    }

    // 分割线
    if (/^ {0,3}([-*_])(?:\s*\1){2,}\s*$/.test(line)) {
      blocks.push({ type: 'hr' })
      i += 1
      continue
    }

    // ATX 标题
    const headingMatch = line.match(/^ {0,3}(#{1,6})\s+(.*)$/)
    if (headingMatch) {
      const level = headingMatch[1].length as 1 | 2 | 3 | 4 | 5 | 6
      const text = headingMatch[2].replace(/\s+#+\s*$/, '').trim()
      blocks.push({ type: 'heading', level, text })
      i += 1
      continue
    }

    // 引用块
    if (/^ {0,3}>\s?/.test(line)) {
      const quoteLines: string[] = []
      while (i < lines.length && /^ {0,3}>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^ {0,3}>\s?/, ''))
        i += 1
      }
      blocks.push({ type: 'blockquote', lines: quoteLines })
      continue
    }

    // GFM 表格
    if (line.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headers = splitTableRow(line)
      i += 2
      const rows: string[][] = []
      while (i < lines.length && lines[i].trim() !== '' && lines[i].includes('|')) {
        rows.push(splitTableRow(lines[i]))
        i += 1
      }
      blocks.push({ type: 'table', headers, rows })
      continue
    }

    // 无序列表 / 任务列表
    const ulMatch = line.match(/^ {0,3}[-*+]\s+(.*)$/)
    if (ulMatch) {
      const items: Array<{ text: string; checked?: boolean }> = []
      while (i < lines.length) {
        const m = lines[i].match(/^ {0,3}[-*+]\s+(.*)$/)
        if (!m) break
        const taskMatch = m[1].match(/^\[([ xX])\]\s+(.*)$/)
        if (taskMatch) {
          items.push({ checked: taskMatch[1].toLowerCase() === 'x', text: taskMatch[2] })
        } else {
          items.push({ text: m[1] })
        }
        i += 1
      }
      blocks.push({ type: 'list', ordered: false, start: 1, items })
      continue
    }

    // 有序列表
    const olMatch = line.match(/^ {0,3}(\d+)\.\s+(.*)$/)
    if (olMatch) {
      const start = Number.parseInt(olMatch[1], 10) || 1
      const items: Array<{ text: string; checked?: boolean }> = []
      while (i < lines.length) {
        const m = lines[i].match(/^ {0,3}\d+\.\s+(.*)$/)
        if (!m) break
        items.push({ text: m[1] })
        i += 1
      }
      blocks.push({ type: 'list', ordered: true, start, items })
      continue
    }

    // 普通段落（合并连续的非特殊行）
    const paraLines: string[] = [line]
    i += 1
    while (i < lines.length) {
      const next = lines[i]
      if (
        next.trim() === '' ||
        /^ {0,3}(`{3,}|~{3,})/.test(next) ||
        /^ {0,3}#{1,6}\s+/.test(next) ||
        /^ {0,3}>\s?/.test(next) ||
        /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/.test(next) ||
        /^ {0,3}[-*+]\s+/.test(next) ||
        /^ {0,3}\d+\.\s+/.test(next) ||
        (next.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1]))
      ) {
        break
      }
      paraLines.push(next)
      i += 1
    }
    blocks.push({ type: 'paragraph', text: paraLines.join('\n') })
  }

  return blocks
}

function renderInline(text: string, keyPrefix: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = []
  let rest = text
  let idx = 0

  const tokenRe =
    /(`[^`\n]+`|!\[([^\]]*)\]\(([^)\n]+)\)|\[([^\]]+)\]\(([^)\n]+)\)|\*\*([^*\n]+)\*\*|__([^_\n]+)__|~~([^~\n]+)~~|\*([^*\n]+)\*|_([^_\n]+)_)/

  while (rest.length > 0) {
    const match = tokenRe.exec(rest)
    if (!match) {
      nodes.push(rest)
      break
    }
    if (match.index > 0) {
      nodes.push(rest.slice(0, match.index))
    }
    const token = match[0]
    const key = `${keyPrefix}-${idx++}`

    if (token.startsWith('`')) {
      nodes.push(
        <code key={key} className="wa-md-code">
          {token.slice(1, -1)}
        </code>,
      )
    } else if (token.startsWith('![')) {
      const alt = match[2] || '图片'
      const src = match[3]
      // 离线本地内容不加载外部或任意图片 URL，仅展示安全文本占位。
      nodes.push(
        <span key={key} className="wa-md-image-placeholder" title={src}>
          [{alt}]
        </span>,
      )
    } else if (token.startsWith('[')) {
      const label = match[4]
      const href = match[5].trim()
      const unsafeScheme = /^\s*(javascript|vbscript|data):/i.test(href)
      nodes.push(
        <span
          key={key}
          className="wa-md-link"
          title={unsafeScheme ? '已拦截不安全链接协议' : href}
          data-href={unsafeScheme ? undefined : href}
        >
          {label}
        </span>,
      )
    } else if (token.startsWith('**') || token.startsWith('__')) {
      const inner = match[6] ?? match[7] ?? ''
      nodes.push(<strong key={key}>{renderInline(inner, key)}</strong>)
    } else if (token.startsWith('~~')) {
      nodes.push(<del key={key}>{renderInline(match[8] ?? '', key)}</del>)
    } else if (token.startsWith('*') || token.startsWith('_')) {
      const inner = match[9] ?? match[10] ?? ''
      nodes.push(<em key={key}>{renderInline(inner, key)}</em>)
    } else {
      nodes.push(token)
    }

    rest = rest.slice(match.index + token.length)
  }

  return nodes
}

function renderMultilineInline(text: string, keyPrefix: string): React.ReactNode[] {
  const lines = text.split('\n')
  const out: React.ReactNode[] = []
  lines.forEach((line, lineIdx) => {
    if (lineIdx > 0) out.push(<br key={`${keyPrefix}-br-${lineIdx}`} />)
    out.push(...renderInline(line, `${keyPrefix}-l${lineIdx}`))
  })
  return out
}

export const SafeMarkdown: React.FC<MarkdownProps> = React.memo(({ content, className }) => {
  const blocks = React.useMemo(() => parseBlocks(content), [content])

  return (
    <div className={className ? `wa-md ${className}` : 'wa-md'}>
      {blocks.map((block, index) => {
        const key = `b-${index}`
        switch (block.type) {
          case 'heading': {
            const Tag = `h${block.level}` as 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6'
            return (
              <Tag key={key} className={`wa-md-h wa-md-h${block.level}`}>
                {renderInline(block.text, key)}
              </Tag>
            )
          }
          case 'code':
            return (
              <pre key={key} className="wa-md-pre" data-lang={block.lang || undefined}>
                <code>{block.code}</code>
              </pre>
            )
          case 'blockquote':
            return (
              <blockquote key={key} className="wa-md-quote">
                <SafeMarkdown content={block.lines.join('\n')} />
              </blockquote>
            )
          case 'hr':
            return <hr key={key} className="wa-md-hr" />
          case 'list': {
            const ListTag = block.ordered ? 'ol' : 'ul'
            return (
              <ListTag
                key={key}
                className="wa-md-list"
                start={block.ordered && block.start !== 1 ? block.start : undefined}
              >
                {block.items.map((item, itemIdx) => (
                  <li key={`${key}-i${itemIdx}`} className="wa-md-li">
                    {item.checked !== undefined ? (
                      <span
                        className="wa-md-checkbox"
                        aria-label={item.checked ? '已完成' : '未完成'}
                      >
                        {item.checked ? '☑ ' : '☐ '}
                      </span>
                    ) : null}
                    {renderInline(item.text, `${key}-i${itemIdx}`)}
                  </li>
                ))}
              </ListTag>
            )
          }
          case 'table':
            return (
              <div key={key} className="wa-md-table-wrap">
                <table className="wa-md-table">
                  <thead>
                    <tr>
                      {block.headers.map((cell, ci) => (
                        <th key={`${key}-h${ci}`}>{renderInline(cell, `${key}-h${ci}`)}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {block.rows.map((row, ri) => (
                      <tr key={`${key}-r${ri}`}>
                        {block.headers.map((_, ci) => (
                          <td key={`${key}-r${ri}-c${ci}`}>
                            {renderInline(row[ci] ?? '', `${key}-r${ri}-c${ci}`)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          case 'paragraph':
            return (
              <p key={key} className="wa-md-p">
                {renderMultilineInline(block.text, key)}
              </p>
            )
        }
      })}
    </div>
  )
})

SafeMarkdown.displayName = 'SafeMarkdown'
