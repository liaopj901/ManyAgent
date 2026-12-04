import { useEffect, useState } from 'react'
import { Alert, Button, Input, Modal } from 'antd'
import { FolderOpenOutlined } from '@ant-design/icons'
import type { Source } from '../app/contracts'

export type SourceDialogMode = 'import' | 'rename' | 'remove'

export interface SourceDialogProps {
  open: boolean
  mode: SourceDialogMode
  current?: Source
  onClose: () => void
  onImport: (path: string, name: string) => Promise<string | null>
  onRename: (name: string) => Promise<string | null>
  onRemove: () => Promise<string | null>
  onChoose: () => Promise<string | null>
}

const titles: Record<SourceDialogMode, string> = {
  import: '导入派单目录',
  rename: '重命名对话',
  remove: '移除对话',
}

export function SourceDialog(props: SourceDialogProps) {
  const { open, mode, current, onClose, onImport, onRename, onRemove, onChoose } = props
  const [path, setPath] = useState('')
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [choosing, setChoosing] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    setPath('')
    setName(mode === 'rename' ? current?.name ?? '' : '')
    setError(null)
    setBusy(false)
  }, [open, mode, current?.id, current?.name])

  const submit = async () => {
    setError(null)
    if (mode === 'import' && path.trim() === '') {
      setError('请输入派单父目录的绝对路径')
      return
    }
    if (mode === 'rename' && name.trim() === '') {
      setError('名称不能为空')
      return
    }
    setBusy(true)
    try {
      const message =
        mode === 'import'
          ? await onImport(path.trim(), name.trim())
          : mode === 'rename'
            ? await onRename(name.trim())
            : await onRemove()
      if (message) {
        setError(message)
        return
      }
      onClose()
    } finally {
      setBusy(false)
    }
  }

  const choose = async () => {
    setChoosing(true)
    setError(null)
    try {
      const chosen = await onChoose()
      if (chosen) setPath(chosen)
    } finally {
      setChoosing(false)
    }
  }

  return (
    <Modal
      open={open}
      title={titles[mode]}
      okText={mode === 'import' ? '开始监听' : mode === 'rename' ? '保存' : '移除'}
      cancelText="取消"
      confirmLoading={busy}
      okButtonProps={{ danger: mode === 'remove' }}
      onOk={() => void submit()}
      onCancel={onClose}
      width={480}
    >
      {mode === 'import' ? (
        <>
          <p style={{ color: '#64748b', marginTop: 0 }}>
            选择包含多个派单子目录的父目录。每个子目录里应有 <code>status.json</code>。
          </p>
          <label style={{ display: 'block', marginBottom: 12 }}>
            <div style={{ marginBottom: 4 }}>派单父目录</div>
            <Input
              value={path}
              placeholder="D:\\project\\jobs"
              onChange={(event) => setPath(event.target.value)}
              onPressEnter={() => void submit()}
            />
          </label>
          <Button
            size="small"
            icon={<FolderOpenOutlined />}
            loading={choosing}
            onClick={() => void choose()}
          >
            选择目录…
          </Button>
          <label style={{ display: 'block', marginTop: 12 }}>
            <div style={{ marginBottom: 4 }}>显示名称（可选）</div>
            <Input
              value={name}
              placeholder="默认使用目录名"
              onChange={(event) => setName(event.target.value)}
              onPressEnter={() => void submit()}
            />
          </label>
        </>
      ) : null}
      {mode === 'rename' ? (
        <label style={{ display: 'block' }}>
          <div style={{ marginBottom: 4 }}>对话名称</div>
          <Input
            autoFocus
            value={name}
            onChange={(event) => setName(event.target.value)}
            onPressEnter={() => void submit()}
          />
          <div style={{ marginTop: 8, color: '#64748b', fontSize: 12 }}>{current?.path}</div>
        </label>
      ) : null}
      {mode === 'remove' ? (
        <div style={{ lineHeight: 1.8 }}>
          <p>
            从对话列表移除 <strong>{current?.name}</strong>？
          </p>
          <p style={{ color: '#64748b' }}>
            只影响列表，磁盘上的派单记录和正在运行的任务都会保留。之后重新导入原目录即可恢复。
          </p>
          <div style={{ color: '#64748b', fontSize: 12, wordBreak: 'break-all' }}>{current?.path}</div>
        </div>
      ) : null}
      {error ? (
        <Alert style={{ marginTop: 12 }} type="error" showIcon message={error} />
      ) : null}
    </Modal>
  )
}
