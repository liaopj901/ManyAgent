import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Button, Slider, Space, Tooltip } from 'antd'
import {
  CaretRightOutlined,
  PauseOutlined,
  RollbackOutlined,
  StepBackwardOutlined,
  StepForwardOutlined,
} from '@ant-design/icons'
import { formatClock, visibleText } from './format'
import type { ReplayBarProps } from './types'
import './features.css'

export const ReplayBar: React.FC<ReplayBarProps> = ({
  replay,
  host,
  sourceId,
  disabled = false,
  onExit,
  onError,
  generation,
}) => {
  const [draggingFrame, setDraggingFrame] = useState<number | null>(null)
  const [busyAction, setBusyAction] = useState<'toggle' | 'exit' | null>(null)
  const busyRef = useRef(false)
  const seekSeqRef = useRef(0)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  // 宿主帧推进或退出回放时同步清理拖动中的临时值。
  useEffect(() => {
    setDraggingFrame(null)
  }, [replay.active, replay.frame, sourceId])

  const maxFrame = Math.max(0, replay.frameCount - 1)
  const currentFrame = draggingFrame ?? Math.min(Math.max(0, replay.frame), maxFrame)

  const sendSeek = useCallback(
    async (frame: number) => {
      const clamped = Math.min(Math.max(0, Math.round(frame)), maxFrame)
      const seq = ++seekSeqRef.current
      try {
        const res = await host.invoke(
          { type: 'replay.seek', frame: clamped },
          { sourceId, generation },
        )
        if (!mountedRef.current || seq !== seekSeqRef.current) return
        if (!res.ok) {
          setDraggingFrame(null)
          onError?.(res.error.message || '切换回放帧失败')
        }
      } catch (err) {
        if (!mountedRef.current || seq !== seekSeqRef.current) return
        setDraggingFrame(null)
        onError?.(err instanceof Error ? err.message : String(err))
      }
    },
    [generation, host, maxFrame, onError, sourceId],
  )

  const handleTogglePlay = useCallback(async () => {
    if (disabled || busyRef.current || replay.frameCount === 0) return
    busyRef.current = true
    setBusyAction('toggle')
    try {
      if (replay.playing) {
        const res = await host.invoke({ type: 'replay.pause' }, { sourceId, generation })
        if (!res.ok) onError?.(res.error.message || '暂停回放失败')
        return
      }
      // 停在尾帧时再次点播放，从第 0 帧重新播放。
      if (replay.frame >= maxFrame && maxFrame > 0) {
        const seekRes = await host.invoke(
          { type: 'replay.seek', frame: 0 },
          { sourceId, generation },
        )
        if (!seekRes.ok) {
          onError?.(seekRes.error.message || '重置回放帧失败')
          return
        }
      }
      const playRes = await host.invoke({ type: 'replay.play' }, { sourceId, generation })
      if (!playRes.ok) onError?.(playRes.error.message || '开始播放失败')
    } catch (err) {
      onError?.(err instanceof Error ? err.message : String(err))
    } finally {
      busyRef.current = false
      if (mountedRef.current) setBusyAction(null)
    }
  }, [disabled, generation, host, maxFrame, onError, replay.frame, replay.frameCount, replay.playing, sourceId])

  const handleExit = useCallback(async () => {
    if (disabled || busyRef.current) return
    busyRef.current = true
    setBusyAction('exit')
    try {
      const res = await host.invoke({ type: 'replay.exit' }, { sourceId, generation })
      if (!res.ok) {
        onError?.(res.error.message || '退出回放失败')
        return
      }
      onExit()
    } catch (err) {
      onError?.(err instanceof Error ? err.message : String(err))
    } finally {
      busyRef.current = false
      if (mountedRef.current) setBusyAction(null)
    }
  }, [disabled, generation, host, onError, onExit, sourceId])

  if (!replay.active) {
    return null
  }

  const timeDisplay = replay.at ? `${formatClock(replay.at)} · ` : ''
  const frameText =
    replay.frameCount > 0 ? `${timeDisplay}${currentFrame + 1} / ${replay.frameCount}` : '0 / 0'

  return (
    <div className="wa-replaybar" role="region" aria-label="历史回放控制条" data-testid="replay-bar">
      <Space size={4}>
        <Button
          size="small"
          type={replay.playing ? 'default' : 'primary'}
          icon={replay.playing ? <PauseOutlined /> : <CaretRightOutlined />}
          disabled={disabled || replay.frameCount === 0}
          loading={busyAction === 'toggle'}
          onClick={() => void handleTogglePlay()}
        >
          {replay.playing ? '暂停' : '播放'}
        </Button>

        <Tooltip title="上一帧">
          <Button
            size="small"
            icon={<StepBackwardOutlined />}
            aria-label="上一帧"
            disabled={disabled || currentFrame <= 0}
            onClick={() => {
              const prev = Math.max(0, currentFrame - 1)
              setDraggingFrame(prev)
              void sendSeek(prev)
            }}
          />
        </Tooltip>

        <Tooltip title="下一帧">
          <Button
            size="small"
            icon={<StepForwardOutlined />}
            aria-label="下一帧"
            disabled={disabled || currentFrame >= maxFrame}
            onClick={() => {
              const next = Math.min(maxFrame, currentFrame + 1)
              setDraggingFrame(next)
              void sendSeek(next)
            }}
          />
        </Tooltip>
      </Space>

      <span className="wa-replaybar-time" data-testid="replay-frame-info">
        {frameText}
      </span>

      <div className="wa-replaybar-track">
        <Slider
          min={0}
          max={maxFrame}
          value={currentFrame}
          disabled={disabled || replay.frameCount <= 1}
          tooltip={{
            formatter: (val) =>
              val !== undefined ? `第 ${val + 1} / ${replay.frameCount} 帧` : '',
          }}
          aria-label="回放进度"
          onChange={(val) => {
            setDraggingFrame(val)
            void sendSeek(val)
          }}
        />
      </div>

      {replay.label ? (
        <span className="wa-replaybar-label" title={replay.label}>
          {visibleText(replay.label)}
        </span>
      ) : null}

      <Button
        size="small"
        icon={<RollbackOutlined />}
        disabled={disabled}
        loading={busyAction === 'exit'}
        onClick={() => void handleExit()}
      >
        返回实时
      </Button>
    </div>
  )
}
