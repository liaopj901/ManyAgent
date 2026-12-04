/**
 * 唯一的组件装配点。
 *
 * Agent 3 的 GraphBoard 与 Agent 4 的详情、回放、派单组件在这里接入；
 * 其余外壳只从本文件导入，替换实现时不需要改 App/Shell。
 */
export { GraphBoard } from '../graph'
export type { GraphBoardHandle, GraphBoardProps, GraphSelection } from '../graph'
export { DetailPanel, ReplayBar, DispatchDialog, EventsModal } from '../features'
export type {
  DetailPanelProps,
  ReplayBarProps,
  DispatchDialogProps,
} from '../features'
