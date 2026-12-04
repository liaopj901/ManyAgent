/**
 * 宿主工厂：决定前端连到真实 WebView2 桥还是样例。
 *
 * 判定顺序与 2 的约定一致：优先使用宿主在页面里注入的对象（window.manyAgentHost），
 * 其次在 WebView2 内新建真实桥；两者都没有时，开发构建回退到样例，生产构建明确报错——
 * 绝不能让用户把演示数据误当成真实的派单记录。
 */
import type { HostClient } from './types'
import { WebViewHost, isWebViewHost } from './host'
import { createSampleHost } from './sampleHost'
import type { SampleHostOptions } from './sampleHost'

/** 宿主向页面注入的客户端；由嵌入方在加载应用脚本之前设置。 */
interface HostInjection {
  manyAgentHost?: HostClient
}

function injectedHost(): HostClient | undefined {
  if (typeof window === 'undefined') return undefined
  return (window as unknown as HostInjection).manyAgentHost
}

/** 连接真实的 WebView2 消息桥。不在 WebView2 内时返回 null。 */
export function createWebViewHost(): HostClient | null {
  const injected = injectedHost()
  if (injected) return injected
  if (!isWebViewHost()) return null
  return new WebViewHost()
}

export interface CreateHostOptions {
  /**
   * 找不到真实宿主时是否回退到样例。默认 false：生产构建宁可明确报错，
   * 也不让用户把演示数据误当成真实记录。是否处于开发模式由调用方（应用入口）判断并传入。
   */
  allowSample?: boolean
  /** 样例宿主选项。 */
  sample?: SampleHostOptions
}

/**
 * 应用唯一的宿主入口。返回的 HostClient 永远可用：
 * 无法连接时返回一个把每条命令都答成 transport 失败的客户端，界面据此显示连接错误。
 */
export function createHost(options: CreateHostOptions = {}): HostClient {
  const real = createWebViewHost()
  if (real) return real
  if (options.allowSample) return createSampleHost(options.sample)
  return unavailableHost()
}

const UNAVAILABLE = '未连接到本机服务：请从 ManyAgent-desktop.exe 打开工作台。'

function unavailableHost(): HostClient {
  const listeners = new Set<Parameters<HostClient['subscribe']>[0]>()
  let status: 'idle' | 'error' | 'closed' = 'idle'
  return {
    connect: async () => {
      status = 'error'
      for (const l of [...listeners]) l({ type: 'connection', status: 'error', message: UNAVAILABLE })
    },
    subscribe(listener) {
      listeners.add(listener)
      listener({ type: 'connection', status: status === 'closed' ? 'closed' : status, message: status === 'error' ? UNAVAILABLE : undefined })
      return () => {
        listeners.delete(listener)
      }
    },
    invoke: async (_command, context) => ({
      ok: false,
      requestId: '',
      sourceId: context?.sourceId ?? '',
      generation: context?.generation ?? 0,
      error: { code: 'transport', message: UNAVAILABLE, retryable: false },
    }),
    dispose() {
      status = 'closed'
      listeners.clear()
    },
  }
}
