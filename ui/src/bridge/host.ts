/**
 * WebView2 消息桥的生产适配器。
 *
 * 宿主用 PostWebMessageAsJSON 发来字符串（内容是 JSON），前端用 postMessage 回字符串。
 * 这里只负责：请求配对、超时、序号校验、把宿主消息翻译成 HostEvent。
 * 过期丢弃、重连后拉快照等政策由 useWorkbench 决定，桥不做业务判断。
 */
import type {
  ClientCommandType,
  CommandContext,
  CommandResults,
  HostClient,
  HostCommand,
  HostEvent,
  HostResult,
  HostStatus,
} from './types'
import { encodeCommand, parseHostMessage, transportFailure } from './protocol'

/** 宿主在这么久内没有响应就按 transport 失败处理。派工器启动可能较慢，给足余量。 */
const INVOKE_TIMEOUT_MS = 120_000

type Listener = (event: HostEvent) => void
type RawMessageEvent = { data: unknown }

/** 页面与宿主之间的最小传输接口。生产由 window.chrome.webview 提供；测试可替换。 */
export interface WebViewTransport {
  postMessage(raw: string): void
  addEventListener(type: 'message', listener: (event: RawMessageEvent) => void): void
  removeEventListener(type: 'message', listener: (event: RawMessageEvent) => void): void
}

interface Pending {
  type: ClientCommandType
  resolve: (result: HostResult<unknown>) => void
  timer: ReturnType<typeof setTimeout>
}

export interface WebViewHostOptions {
  transport?: WebViewTransport
  timeoutMs?: number
  log?: (message: string) => void
}

/** 页面里 WebView2 注入的宿主对象；不在 WebView2 内时为空。 */
function pageTransport(): WebViewTransport | null {
  const w = window as unknown as { chrome?: { webview?: WebViewTransport } }
  return w.chrome?.webview ?? null
}

export class WebViewHost implements HostClient {
  private readonly transport: WebViewTransport | null
  private readonly timeoutMs: number
  private readonly log: (message: string) => void
  private readonly listeners = new Set<Listener>()
  private readonly pending = new Map<string, Pending>()
  private readonly onMessage = (event: RawMessageEvent): void => this.handleData(event.data)
  private seq = 0
  private nextRequest = 0
  private status: HostStatus = 'idle'
  private disposed = false

  constructor(options: WebViewHostOptions = {}) {
    this.transport = options.transport ?? pageTransport()
    this.timeoutMs = options.timeoutMs ?? INVOKE_TIMEOUT_MS
    this.log = options.log ?? (() => {})
  }

  /**
   * 接上传输层。必须在 subscribe 之后、invoke('host.initialize') 之前调用。
   * 这里不等待握手：宿主收到第一条 host.initialize 就知道前端已就绪，
   * 之前订阅好的监听器会原样收到之后的快照与补丁。
   */
  connect(): Promise<void> {
    if (this.disposed) return Promise.reject(new Error('宿主连接已关闭'))
    if (this.status === 'ready' || this.status === 'connecting') return Promise.resolve()
    if (!this.transport) {
      this.setStatus('error', '当前页面不在 ManyAgent 桌面宿主中运行')
      return Promise.resolve()
    }
    this.transport.addEventListener('message', this.onMessage)
    this.setStatus('connecting')
    return Promise.resolve()
  }

  invoke<K extends keyof CommandResults>(
    command: Extract<HostCommand, { type: K }>,
    context?: CommandContext,
  ): Promise<HostResult<CommandResults[K]>> {
    const requestId = this.nextRequestId()
    const { type, ...payload } = command
    if (this.disposed || !this.transport) {
      return Promise.resolve(transportFailure(requestId, '未连接到桌面宿主'))
    }
    // 来源与代次随命令发出：宿主发现它们已过期就回 stale-source，不会误改当前对话。
    this.transport.postMessage(encodeCommand(type, payload, requestId, context))
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId)
        resolve(transportFailure(requestId, `宿主未在 ${Math.round(this.timeoutMs / 1000)} 秒内响应 ${type}`))
      }, this.timeoutMs)
      this.pending.set(requestId, { type, resolve: resolve as (result: HostResult<unknown>) => void, timer })
    })
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener)
    listener({ type: 'connection', status: this.status })
    return () => {
      this.listeners.delete(listener)
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.transport?.removeEventListener('message', this.onMessage)
    for (const p of this.pending.values()) {
      clearTimeout(p.timer)
      p.resolve(transportFailure('', '宿主连接已关闭'))
    }
    this.pending.clear()
    this.setStatus('closed')
    this.listeners.clear()
  }

  private nextRequestId(): string {
    this.nextRequest += 1
    return `${Date.now().toString(36)}-${this.nextRequest.toString(36)}`
  }

  /** 收到一条页面消息：回声直接忽略；宿主消息经校验、序号核对后配对响应或转发事件。 */
  private handleData(data: unknown): void {
    // 字符串是绑定层对页面自身命令的回显（见 parseHostMessage 的说明）。静默丢弃，不记日志：
    // 每条命令都会产生一条，记下来只会淹没真正有用的诊断信息。
    if (typeof data === 'string') return
    const parsed = parseHostMessage(data)
    if (parsed.kind === 'invalid' || parsed.kind === 'ignored') {
      this.log(`忽略宿主消息：${parsed.reason}`)
      return
    }
    const { envelope } = parsed
    // 序号严格递增。宿主重连后从 1 重新编号，收到 1 就接受重新计数。
    if (envelope.seq <= this.seq && envelope.seq !== 1) {
      this.log(`丢弃乱序消息 seq=${envelope.seq}（已收到 ${this.seq}）`)
      return
    }
    this.seq = envelope.seq
    if (this.status !== 'ready') this.setStatus('ready')

    if (parsed.kind === 'result') {
      const pending = envelope.requestId ? this.pending.get(envelope.requestId) : undefined
      if (!pending) {
        if (envelope.requestId) this.log(`收到没有对应请求的响应：${envelope.requestId}`)
        return
      }
      this.pending.delete(envelope.requestId as string)
      clearTimeout(pending.timer)
      pending.resolve(parsed.result as HostResult<unknown>)
      return
    }
    this.emit(parsed.event as HostEvent)
  }

  private setStatus(status: HostStatus, message?: string): void {
    this.status = status
    this.emit({ type: 'connection', status, message })
  }

  private emit(event: HostEvent): void {
    for (const listener of [...this.listeners]) listener(event)
  }
}

/** 是否运行在真实的 WebView2 宿主里。 */
export function isWebViewHost(): boolean {
  return pageTransport() !== null
}
