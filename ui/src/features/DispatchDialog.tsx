import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Alert, Button, Checkbox, Form, Input, Modal, Select, Space } from 'antd'
import { FolderOpenOutlined, SendOutlined } from '@ant-design/icons'
import {
  AGENT_OPTIONS,
  DEFAULT_AGENT,
  agentName,
  briefText,
  isAbsoluteWorkspacePath,
  isAgentId,
  modelLabel,
  submittedBrief,
  visibleText,
} from './format'
import type {
  AgentId,
  DispatchContextResult,
  DispatchDialogProps,
  ReturnedJobOption,
} from './types'
import './features.css'

interface DispatchFormValues {
  agent: AgentId
  workspace: string
  brief: string
  attach: string[]
  edit: boolean
}

function normalizeAttachJobId(value?: string): string {
  if (!value) return ''
  return value.trim().replace(/[\\/]result\.md$/i, '')
}

export const DispatchDialog: React.FC<DispatchDialogProps> = ({
  open,
  host,
  sourceId,
  canDispatch,
  preset,
  onClose,
  onSubmitted,
  sourceName,
  defaultWorkspace,
  returnedJobs: injectedReturnedJobs,
  retryJob: injectedRetryJob,
  handoffJob: injectedHandoffJob,
  replayActive = false,
  generation,
  returnFocusTo,
  onError,
  onNotice,
}) => {
  const [form] = Form.useForm<DispatchFormValues>()
  const [submitting, setSubmitting] = useState(false)
  const [choosingDir, setChoosingDir] = useState(false)
  const [submitError, setSubmitError] = useState<{ message: string; retryable?: boolean } | null>(
    null,
  )
  const [contextData, setContextData] = useState<DispatchContextResult | null>(null)

  const submittingRef = useRef(false)
  const mountedRef = useRef(true)
  const initializedOpenKeyRef = useRef<string | null>(null)
  const originalBriefRef = useRef('')
  const initialBriefRef = useRef('')

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const normalizedPresetAttach = useMemo(
    () => normalizeAttachJobId(preset?.attach),
    [preset?.attach],
  )
  const mode =
    preset?.mode ?? (normalizedPresetAttach ? 'handoff' : preset?.jobId ? 'retry' : 'new')

  const openSessionKey = useMemo(() => {
    if (!open) return null
    return `${sourceId}|${mode}|${normalizedPresetAttach}|${preset?.jobId ?? ''}`
  }, [mode, normalizedPresetAttach, open, preset?.jobId, sourceId])

  const effectiveReturnedJobs = useMemo<ReturnedJobOption[]>(() => {
    const base = injectedReturnedJobs ?? contextData?.returnedJobs ?? []
    if (!normalizedPresetAttach) return base
    if (base.some((item) => item.id === normalizedPresetAttach)) return base
    return [
      ...base,
      {
        id: normalizedPresetAttach,
        agent: injectedHandoffJob?.agent ?? contextData?.handoffJob?.agent ?? '',
        workspace: injectedHandoffJob?.workspace ?? contextData?.handoffJob?.workspace,
      },
    ]
  }, [
    contextData?.handoffJob?.agent,
    contextData?.handoffJob?.workspace,
    contextData?.returnedJobs,
    injectedHandoffJob?.agent,
    injectedHandoffJob?.workspace,
    injectedReturnedJobs,
    normalizedPresetAttach,
  ])

  const effectiveRetryJob = injectedRetryJob ?? contextData?.retryJob
  const effectiveHandoffJob = injectedHandoffJob ?? contextData?.handoffJob
  const effectiveSourceName = sourceName ?? contextData?.sourceName

  // 打开派单时若处于回放模式，自动退出回放。
  useEffect(() => {
    if (!open || !replayActive || !sourceId) return
    void host.invoke({ type: 'replay.exit' }, { sourceId, generation })
  }, [generation, host, open, replayActive, sourceId])

  // 当宿主提供 dispatch.context 时，按需补全默认工作区、成功回执列表与重试原文。
  useEffect(() => {
    if (!open || !sourceId) return
    const needContext =
      injectedReturnedJobs === undefined ||
      defaultWorkspace === undefined ||
      (mode === 'retry' && injectedRetryJob === undefined) ||
      (mode === 'handoff' && injectedHandoffJob === undefined)
    if (!needContext) return

    let cancelled = false
    void host
      .invoke<DispatchContextResult>(
        {
          type: 'dispatch.context',
          mode,
          attach: normalizedPresetAttach || undefined,
          jobId: preset?.jobId || normalizedPresetAttach || undefined,
        },
        { sourceId, generation },
      )
      .then((res) => {
        if (cancelled || !mountedRef.current || !res.ok || !res.data) return
        setContextData(res.data)
        // 只在表单对应字段尚未被用户编辑时补填默认值。
        const current = form.getFieldsValue()
        const updates: Partial<DispatchFormValues> = {}
        if (!current.workspace) {
          const ws =
            res.data.retryJob?.workspace ||
            res.data.handoffJob?.workspace ||
            res.data.defaultWorkspace
          if (ws) updates.workspace = ws
        }
        if (mode === 'retry' && res.data.retryJob) {
          if (!form.isFieldTouched('agent') && isAgentId(res.data.retryJob.agent)) {
            updates.agent = res.data.retryJob.agent
          }
          if (!form.isFieldTouched('brief') && res.data.retryJob.brief) {
            const cleaned = briefText(res.data.retryJob.brief)
            const shown = visibleText(cleaned)
            originalBriefRef.current = cleaned
            initialBriefRef.current = shown
            updates.brief = shown
          }
          if (!form.isFieldTouched('edit') && res.data.retryJob.edit !== undefined) {
            updates.edit = Boolean(res.data.retryJob.edit)
          }
        }
        if (Object.keys(updates).length > 0) {
          form.setFieldsValue(updates)
        }
      })
      .catch(() => {
        // 开发样例宿主尚未实现 dispatch.context 时静默忽略，不打扰用户。
      })

    return () => {
      cancelled = true
    }
  }, [
    defaultWorkspace,
    form,
    generation,
    host,
    injectedHandoffJob,
    injectedReturnedJobs,
    injectedRetryJob,
    mode,
    open,
    preset?.attach,
    preset?.jobId,
    sourceId,
  ])

  // 仅在打开新会话时初始化默认值；提交失败或父级重渲染绝不覆盖用户草稿。
  useEffect(() => {
    if (!open || !openSessionKey) {
      initializedOpenKeyRef.current = null
      return
    }
    if (initializedOpenKeyRef.current === openSessionKey) {
      return
    }
    initializedOpenKeyRef.current = openSessionKey
    setSubmitError(null)

    const initialAgent: AgentId =
      mode === 'retry' && effectiveRetryJob && isAgentId(effectiveRetryJob.agent)
        ? effectiveRetryJob.agent
        : DEFAULT_AGENT

    const initialWorkspace =
      (mode === 'retry' ? effectiveRetryJob?.workspace : undefined) ??
      (mode === 'handoff' ? effectiveHandoffJob?.workspace : undefined) ??
      defaultWorkspace ??
      contextData?.defaultWorkspace ??
      ''

    const rawRetryBrief = mode === 'retry' ? briefText(effectiveRetryJob?.brief) : ''
    const displayRetryBrief = visibleText(rawRetryBrief)
    originalBriefRef.current = rawRetryBrief
    initialBriefRef.current = displayRetryBrief

    const initialAttach = normalizedPresetAttach ? [normalizedPresetAttach] : []
    const initialEdit = mode === 'retry' ? Boolean(effectiveRetryJob?.edit) : false

    form.setFieldsValue({
      agent: initialAgent,
      workspace: initialWorkspace,
      brief: displayRetryBrief,
      attach: initialAttach,
      edit: initialEdit,
    })
  }, [
    contextData?.defaultWorkspace,
    defaultWorkspace,
    effectiveHandoffJob?.workspace,
    effectiveRetryJob,
    form,
    mode,
    normalizedPresetAttach,
    open,
    openSessionKey,
  ])

  // 提交进行中时拦截 Escape，避免外层全局快捷键提前关闭弹窗导致重复提交或草稿丢失。
  useEffect(() => {
    if (!open || !submitting) return
    const blockEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
      }
    }
    window.addEventListener('keydown', blockEscape, true)
    return () => window.removeEventListener('keydown', blockEscape, true)
  }, [open, submitting])

  const handleClose = useCallback(() => {
    if (submittingRef.current) return
    setSubmitError(null)
    onClose()
    if (returnFocusTo && typeof returnFocusTo.focus === 'function') {
      queueMicrotask(() => {
        returnFocusTo.focus()
      })
    }
  }, [onClose, returnFocusTo])

  const handleChooseDirectory = useCallback(async () => {
    if (choosingDir || submittingRef.current) return
    setChoosingDir(true)
    try {
      const res = await host.invoke<{ path: string }>(
        { type: 'source.chooseDirectory' },
        { sourceId, generation },
      )
      if (!mountedRef.current) return
      if (!res.ok) {
        const msg = res.error.message || '选择目录失败'
        setSubmitError({ message: msg, retryable: res.error.retryable })
        onError?.(msg)
        return
      }
      const picked = res.data?.path?.trim()
      if (picked) {
        form.setFieldsValue({ workspace: picked })
        void form.validateFields(['workspace']).catch(() => undefined)
      }
    } catch (err) {
      if (!mountedRef.current) return
      const msg = err instanceof Error ? err.message : String(err)
      setSubmitError({ message: msg, retryable: true })
      onError?.(msg)
    } finally {
      if (mountedRef.current) setChoosingDir(false)
    }
  }, [choosingDir, form, generation, host, onError, sourceId])

  const handleSubmit = useCallback(async () => {
    if (submittingRef.current || !canDispatch) return
    let values: DispatchFormValues
    try {
      values = await form.validateFields()
    } catch {
      return
    }

    if (submittingRef.current) return
    submittingRef.current = true
    setSubmitting(true)
    setSubmitError(null)

    const finalBrief = submittedBrief(
      originalBriefRef.current,
      initialBriefRef.current,
      values.brief,
    )

    try {
      const res = await host.invoke<{ id?: string; jobId?: string; accepted?: boolean }>(
        {
          type: 'dispatch.create',
          agent: values.agent,
          workspace: values.workspace.trim(),
          brief: finalBrief,
          edit: Boolean(values.edit),
          attach: values.attach ?? [],
        },
        { sourceId, generation },
      )
      if (!mountedRef.current) return
      if (!res.ok) {
        const msg = res.error.message || '派发任务失败'
        setSubmitError({ message: msg, retryable: res.error.retryable })
        onError?.(msg)
        return
      }

      const createdId = res.data?.id ?? res.data?.jobId ?? ''
      setSubmitError(null)
      initializedOpenKeyRef.current = null
      form.resetFields()
      onNotice?.(createdId ? `已派发 · ${createdId}` : '已派发任务')
      onSubmitted?.(createdId)
      onClose()
      if (returnFocusTo && typeof returnFocusTo.focus === 'function') {
        queueMicrotask(() => {
          returnFocusTo.focus()
        })
      }
    } catch (err) {
      if (!mountedRef.current) return
      const msg = err instanceof Error ? err.message : String(err)
      setSubmitError({ message: msg, retryable: true })
      onError?.(msg)
    } finally {
      submittingRef.current = false
      if (mountedRef.current) setSubmitting(false)
    }
  }, [canDispatch, form, generation, host, onClose, onError, onNotice, onSubmitted, returnFocusTo, sourceId])

  const titlePrefix =
    mode === 'handoff' ? '交给下游' : mode === 'retry' ? '重新派单' : '新建派单'
  const modalTitle = effectiveSourceName ? `${titlePrefix} · ${effectiveSourceName}` : titlePrefix

  return (
    <Modal
      open={open}
      title={modalTitle}
      width={620}
      onCancel={handleClose}
      closable={!submitting}
      maskClosable={false}
      keyboard={!submitting}
      destroyOnClose={false}
      footer={
        <Space>
          <Button onClick={handleClose} disabled={submitting}>
            取消
          </Button>
          <Button
            type="primary"
            icon={<SendOutlined />}
            loading={submitting}
            disabled={!canDispatch || !sourceId || submitting}
            onClick={() => void handleSubmit()}
          >
            {submitting ? '正在启动派工器…' : '派发任务'}
          </Button>
        </Space>
      }
    >
      {!canDispatch ? (
        <Alert
          type="warning"
          showIcon
          className="wa-dispatch-hint"
          message="当前环境暂不可派单"
          description="需要可用的 Python 以及已安装的 local-agent-dispatch 技能。"
        />
      ) : null}

      {mode === 'handoff' && normalizedPresetAttach ? (
        <Alert
          type="info"
          showIcon
          className="wa-dispatch-hint"
          message={`已预选上游成功回执：${normalizedPresetAttach}`}
        />
      ) : null}

      {mode === 'retry' && preset?.jobId ? (
        <Alert
          type="info"
          showIcon
          className="wa-dispatch-hint"
          message={`基于失败任务 ${preset.jobId} 预填了执行者、工作区与简报，可修改后重新派发`}
        />
      ) : null}

      <Form
        form={form}
        layout="vertical"
        initialValues={{
          agent: DEFAULT_AGENT,
          workspace: '',
          brief: '',
          attach: [],
          edit: false,
        }}
        disabled={submitting}
      >
        <Form.Item
          label="执行者"
          name="agent"
          rules={[{ required: true, message: '请选择执行者' }]}
        >
          <Select
            aria-label="执行者"
            options={AGENT_OPTIONS.map((item) => ({
              value: item.id,
              label: item.label,
            }))}
          />
        </Form.Item>

        <Form.Item label="工作区（绝对路径）" required style={{ marginBottom: 16 }}>
          <div className="wa-dispatch-workspace-row" style={{ alignItems: 'flex-start' }}>
            <Form.Item
              name="workspace"
              style={{ flex: 1, marginBottom: 0 }}
              rules={[
                { required: true, message: '请输入工作区绝对路径' },
                {
                  validator: async (_, value: string) => {
                    if (!value || !value.trim()) return
                    if (!isAbsoluteWorkspacePath(value)) {
                      throw new Error('工作区需要绝对路径')
                    }
                  },
                },
              ]}
            >
              <Input
                placeholder="例如 D:\project\repo"
                aria-label="工作区路径"
                disabled={submitting}
              />
            </Form.Item>
            <Button
              icon={<FolderOpenOutlined />}
              loading={choosingDir}
              disabled={submitting}
              onClick={() => void handleChooseDirectory()}
            >
              选择目录
            </Button>
          </div>
        </Form.Item>

        <Form.Item
          label="任务说明"
          name="brief"
          rules={[
            {
              validator: async (_, value: string) => {
                if (!value || value.trim() === '') {
                  throw new Error('请输入任务说明')
                }
              },
            },
          ]}
        >
          <Input.TextArea
            rows={6}
            placeholder="描述交付目标、范围边界和验收条件"
            aria-label="任务说明"
          />
        </Form.Item>

        <Form.Item
          label="随单发送的上游成功回执（可多选）"
          name="attach"
          extra={
            effectiveReturnedJobs.length === 0
              ? '当前工作流尚无已交回的成功回执'
              : '仅列出状态为“已交回”的上游任务'
          }
        >
          <Checkbox.Group style={{ width: '100%' }}>
            {effectiveReturnedJobs.length > 0 ? (
              <div className="wa-dispatch-attachments">
                {effectiveReturnedJobs.map((job) => {
                  const parts = [
                    job.agent ? agentName(job.agent) : '',
                    job.model ? modelLabel(job.model) : '',
                    job.id,
                  ].filter(Boolean)
                  return (
                    <Checkbox key={job.id} value={job.id}>
                      {visibleText(parts.join(' / '))}
                    </Checkbox>
                  )
                })}
              </div>
            ) : null}
          </Checkbox.Group>
        </Form.Item>

        <Form.Item name="edit" valuePropName="checked" style={{ marginBottom: 8 }}>
          <Checkbox>允许修改工作区文件</Checkbox>
        </Form.Item>
      </Form>

      {submitError ? (
        <Alert
          type="error"
          showIcon
          className="wa-dispatch-error"
          message={submitError.message}
          description={
            submitError.retryable !== false
              ? '已保留你尚未成功提交的内容，可直接重试或修改后再次派发。'
              : undefined
          }
          data-testid="dispatch-error-alert"
        />
      ) : null}
    </Modal>
  )
}
