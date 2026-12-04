/**
 * ManyAgent 宿主桥（ui/src/bridge）。
 *
 * 这是前端与 Go 宿主之间的唯一边界。2、3、4 只依赖这里导出的类型与工厂。
 *
 * 快速对接（应用入口只需这一行）：
 *   import { createHost } from './bridge'
 *   const host = createHost({ allowSample: import.meta.env.DEV })
 *
 * 之后：先 host.subscribe(...)，再 await host.connect()，
 * 最后 await host.invoke('host.initialize', { reason: 'initial' }) 拿到第一份完整快照。
 *
 * 宿主不向页面注入任何对象。WebView2 自带 window.chrome.webview，createHost 据此判定
 * 自己运行在真实宿主里并建立连接；不需要（也不要等）window.manyAgentHost。
 *
 * 三条不变量（详见 types.ts 顶部注释）：
 *   1. 宿主消息带严格递增的 seq；补丁按 seq 应用。
 *   2. 每条命令的响应回显 requestId。
 *   3. 工作流相关的响应与事件带 sourceId + generation；A→B→A 后旧 A 的结果 generation 不同。
 *
 * 协议改动流程：改 types.ts → 改 Go 的 ui_host_protocol_windows.go → `go test -run TestBridge`
 * 会逐字段核对两边，不一致即失败。
 */

export * from './types'
export {
  ProtocolError,
  parseHostMessage,
  encodeCommand,
  transportFailure,
  isStale,
  graphNodeCheck,
  graphEdgeCheck,
  graphPatchCheck,
  resultChecks,
} from './protocol'
export { WebViewHost, isWebViewHost } from './host'
export type { WebViewTransport, WebViewHostOptions } from './host'
export { createHost, createWebViewHost } from './factory'
export type { CreateHostOptions } from './factory'
export { createSampleHost, sampleSteps } from './sampleHost'
export type { SampleState, SampleStep, SampleHostOptions } from './sampleHost'
export {
  buildScene, cellCenter, edgeKey, makeNode, makeEdge, clock, GRID, SAMPLE_SOURCES, SAMPLE_JOBS, JOBS_BY_SOURCE, KIND_TITLE,
} from './samples'
export type { SampleJob, SampleScene, SceneOptions, NodeInput, EdgeInput, NodeKind, RunState } from './samples'
export {
  activitiesOf, replayEventsOf, searchHits, nodeExists, detailOf, eventsOf, dispatchContextOf,
} from './sampleData'
export { play } from './sampleHost'
