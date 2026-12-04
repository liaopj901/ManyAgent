export interface GraphPalette {
  accent: string;
  headerBg: string;
  divider: string;
  badgeBg: string;
  badgeText: string;
  border: string;
}

export interface GraphActiveVisual {
  accent: string;
  halo: string;
  headerBg: string;
  divider: string;
  badgeBg: string;
  badgeText: string;
  metaText: string;
  previewFg: string;
  miniFill: string;
  label: string;
  shortLabel: string;
  glyph: string;
}

export interface GraphMotionSpec {
  edgeRail: string;
  flowColor: string;
  flowGlow: string;
  flowHead: string;
  flowGlint: string;
  flowSpeed: number;
  spinSpeed: number;
  subdued: boolean;
}

export interface GraphEffortColors {
  fill: string;
  border: string;
  fg: string;
}

export interface GraphStatusStyle {
  color: string;
  bold: boolean;
  dotted: boolean;
}

export type GraphNodeKind =
  | 'root'
  | 'job'
  | 'file'
  | 'result'
  | 'question'
  | 'error'
  | 'tool'
  | 'model'
  | string;

export type GraphRunState =
  | 'running'
  | 'stopping'
  | 'returned'
  | 'needs_input'
  | 'failed'
  | 'interrupted'
  | 'cancelled'
  | ''
  | string;

export interface GraphNodeRecord {
  id: string;
  x: number;
  y: number;
  col: number;
  kind: GraphNodeKind;
  kindTitle: string;
  runState: GraphRunState;
  title: string;
  sub: string;
  executor: string;
  model: string;
  modelUnknown: boolean;
  effort: string;
  effortChip: string;
  meta: string;
  metaClock: string;
  preview: string;
  active: boolean;
  pal?: GraphPalette;
  av?: GraphActiveVisual;
  spec?: GraphMotionSpec;
  effortColors?: GraphEffortColors;
  statusStyle?: GraphStatusStyle;
}

export interface GraphEdgeRecord {
  id: string;
  from: string;
  to: string;
  /** Optional G6-aligned aliases tolerated when upstream bridges emit source/target. */
  source?: string;
  target?: string;
  kind: string;
  active: boolean;
  directSelected: boolean;
  connected: boolean;
  edgeColor: string;
  accent: string;
  spec?: GraphMotionSpec;
}

export interface GraphPatch {
  /** Optional monotonic sequence number from host/bridge for strict ordering. */
  seq?: number;
  /** The host completed its first successful source scan, including an empty result. */
  baselineReady?: boolean;
  /** Optional workflow switch generation from host/bridge. */
  generation?: number;
  reset?: boolean;
  sourceId: string;
  replay: boolean;
  emptyTitle?: string;
  emptyHint?: string;
  upsertNodes?: GraphNodeRecord[];
  removeNodes?: string[];
  upsertEdges?: GraphEdgeRecord[];
  removeEdges?: string[];
  selectedNode?: string;
  selectedEdge?: string;
  animating?: boolean;
  openScene?: boolean;
}

export interface GraphSelection {
  kind: 'node' | 'edge';
  id: string;
  sourceId: string;
  jobId?: string;
  frame?: number;
}

export interface Point2D {
  x: number;
  y: number;
}

export interface SceneBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
}

export interface SavedViewport {
  scale: number;
  centerX: number;
  centerY: number;
}

export interface GraphViewportEvent {
  sourceId: string;
  scale: number;
  zoomPercent: number;
  center: Point2D;
}

/** Matches workbench shell's `GraphTheme` in `ui/src/app/contracts.ts`. */
export interface ShellGraphTheme {
  fontFamily: string;
  fontSize: {
    nodeTitle: number;
    nodeMeta: number;
    nodePreview: number;
    badge: number;
    edge: number;
  };
  tone: {
    text: string;
    muted: string;
    border: string;
    surface: string;
    canvas: string;
    grid: string;
    selection: string;
    edge: string;
    edgeActive: string;
  };
  status: Record<string, string>;
}

export interface GraphThemeTokens {
  canvasBg: string;
  dotColor: string;
  edgeHaloColor: string;
  surfaceBg: string;
  textPrimary: string;
  textSecondary: string;
  borderColor: string;
  focusStroke: string;
  errorFocusStroke: string;
  edgeSelectedColor: string;
  edgeErrorColor: string;
  edgeIncomingColor: string;
  edgeOutgoingColor: string;
  fontFamily: string;
  fontSize: {
    nodeTitle: number;
    nodeMeta: number;
    nodePreview: number;
    badge: number;
    edge: number;
  };
}

export type GraphThemeInput = ShellGraphTheme | Partial<GraphThemeTokens>;

export interface ColumnStageStat {
  col: number;
  total: number;
  running: number;
  stopping: number;
  longTitle: string;
  shortTitle: string;
  minTitle: string;
  dotCol: string;
  pillBg: string;
  pillBorder: string;
  pillText: string;
}

export type GraphCommand =
  | { type: 'fit'; seq: number; animated?: boolean }
  | { type: 'zoomBy'; seq: number; factor: number; anchor?: Point2D; animated?: boolean }
  | { type: 'zoomTo'; seq: number; scale: number; animated?: boolean }
  | { type: 'locate'; seq: number; id: string; animated?: boolean }
  | { type: 'panBy'; seq: number; dx: number; dy: number }
  | { type: 'motion'; seq: number; animating: boolean };

export interface GraphHitResult {
  node: string;
  edge: string;
}

export interface RoutingEdgeSummary {
  id: string;
  from: string;
  to: string;
  isCrossColumn: boolean;
  startPt: Point2D;
  arrowTip: Point2D;
  arrowAngle: number;
  totalLen: number;
  arrowCoreLen: number;
  laneX: number;
  corridorY: number | null;
  hitsCard: boolean;
  waypointCount: number;
  waypoints: Point2D[];
}

export interface RoutingStats {
  edgeCount: number;
  crossColumnCount: number;
  cardCollisionCount: number;
  maxFanOut: number;
  maxFanIn: number;
}

export interface RoutingDiagnostics {
  stats: RoutingStats;
  edges: RoutingEdgeSummary[];
}

export type NodeFeedbackKind =
  | 'job-added'
  | 'job-returned'
  | 'job-needs-input'
  | 'job-failed';

export interface NodeFeedbackEvent {
  kind: NodeFeedbackKind;
  token: number;
  expiresAt: number;
}

export interface GraphDiagnostics {
  engine: 'antv-g6';
  ready: boolean;
  sourceId: string;
  generation: number;
  nodeCount: number;
  edgeCount: number;
  hasActiveNodes: boolean;
  animating: boolean;
  hostAnimating: boolean;
  reducedMotion: boolean;
  pageHidden: boolean;
  replay: boolean;
  scale: number;
  zoomPercent: number;
  minimapZoom: string;
  minimapVisible: boolean;
  viewX: number;
  viewY: number;
  canvasWidth: number;
  canvasHeight: number;
  dpr: number;
  selectedNode: string;
  selectedEdge: string;
  hoveredNode: string;
  hoveredEdge: string;
  columnCount: number;
  routing: RoutingStats;
}

export interface GraphBoardHandle {
  applyPatch: (patch: GraphPatch) => void;
  fit: (animated?: boolean) => void;
  zoom: (factor: number, anchor?: Point2D) => void;
  zoomBy: (factor: number, animated?: boolean, anchor?: Point2D) => void;
  zoomTo: (scale: number, animated?: boolean) => void;
  locate: (id: string, animated?: boolean) => void;
  pan: (dx: number, dy: number) => void;
  panBy: (dxScreen: number, dyScreen: number) => void;
  scale: () => number;
  setAnimating: (animating: boolean) => void;
  setSelection: (selectedNode: string, selectedEdge: string) => void;
  getViewport: () => GraphViewportEvent;
  getDiagnostics: () => GraphDiagnostics;
  getRoutingDiagnostics: () => RoutingDiagnostics;
  hitTestWorld: (worldX: number, worldY: number) => GraphHitResult;
}

export interface GraphBoardProps {
  /** Current workflow source ID from workbench shell. */
  sourceId?: string;
  /** Theme tokens from workbench shell (`GraphTheme`) or custom overrides. */
  theme?: GraphThemeInput;
  /** Host/OS reduced-motion preference override. */
  reducedMotion?: boolean;
  /** Fired once per real user click on a node or edge; shell sends a single host command. */
  onSelect?: (selection: GraphSelection) => void;
  /** Scale callback matching workbench shell contract (`onViewport`). */
  onViewport?: (scale: number) => void;
  /** Rich viewport change callback including sourceId, zoomPercent, and world center. */
  onViewportChange?: (viewport: GraphViewportEvent) => void;
  /** Fired when the G6 board is mounted and ready to receive an initial snapshot. */
  onReady?: () => void;
  /** Fired when G6 initialization or rendering encounters a recoverable error. */
  onError?: (message: string) => void;
  /** Optional declarative patch prop (alternative or complement to `ref.applyPatch`). */
  patch?: GraphPatch | null;
  /** Optional ordered queue of patches. */
  patches?: readonly GraphPatch[];
  /** Optional host-controlled animation flag override. */
  animating?: boolean;
  /** Optional host-confirmed selected node ID. */
  selectedNode?: string;
  /** Optional host-confirmed selected edge ID. */
  selectedEdge?: string;
  /** Optional declarative command from shell toolbar / search / timeline. */
  command?: GraphCommand | null;
  /** Extra CSS class name on the root container. */
  className?: string;
  /** Render internal empty-state overlay when standalone (default: false; workbench shell renders its own empty card). */
  showEmptyState?: boolean;
  /** Expose `window.__manyagentGraphDebug` for desktop/integration assertions (default: true). */
  enableDebugHook?: boolean;
  /** Fired when user presses Escape while graph canvas is focused. */
  onKeyCommand?: (key: 'Escape') => void;
}
