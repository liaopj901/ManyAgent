import type { HostClient } from './contracts'
import type { HostClient as BridgeHostClient } from '../bridge/types'
import { createHost as createBridgeHost } from '../bridge'
import { adaptBridgeClient } from './bridgeAdapter'

declare global {
  interface Window {
    /** Agent 1 的正式桥或开发样例宿主；由 main.tsx 之外的嵌入层注入。 */
    manyAgentHost?: HostClient | BridgeHostClient
  }
}

/** 唯一的宿主选择点，保留旧的注入客户端兼容并适配正式 WebView2 消息桥。 */
export function createHost(): HostClient {
  if (typeof window !== 'undefined' && window.manyAgentHost) {
    const injected = window.manyAgentHost as HostClient & {
      requestSnapshot?: unknown
    }
    if (typeof injected.requestSnapshot === 'function') {
      return injected
    }
    return adaptBridgeClient(injected as unknown as BridgeHostClient)
  }
  return adaptBridgeClient(createBridgeHost({ allowSample: import.meta.env.DEV }))
}
