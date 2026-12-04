import type {
  GraphActiveVisual,
  GraphEffortColors,
  GraphMotionSpec,
  GraphNodeRecord,
  GraphPalette,
  GraphStatusStyle,
  GraphThemeInput,
  GraphThemeTokens,
  ShellGraphTheme,
} from './types';

export const CARD_W = 230;
export const CARD_H = 95;
export const HALF_CARD_W = CARD_W / 2;
export const HALF_CARD_H = CARD_H / 2;
export const COLUMN_GAP = 306;
export const ROW_GAP = 123;

export const MIN_SCALE = 0.03;
export const MAX_SCALE = 3.0;
export const FIT_MAX_SCALE = 1.15;
export const READABLE_FIT_THRESHOLD = 0.86;

export const MINIMAP_MIN_CANVAS_W = 540;
export const MINIMAP_MIN_CANVAS_H = 350;
export const MINIMAP_CANVAS_W = 192;
export const MINIMAP_CANVAS_H = 92;

export const COLUMN_PILL_Y = -38;
export const COLUMN_PILL_MIN_SCALE = 0.36;
export const OVERVIEW_MODE_SCALE = 0.34;
export const ACTIVE_LOCATE_GRACE_MS = 350;

export const MANYAGENT_NODE_TYPE = 'manyagent-card';
export const MANYAGENT_EDGE_TYPE = 'manyagent-routed-edge';

export const DEFAULT_FONT_FAMILY =
  '"Microsoft YaHei UI", "Microsoft YaHei", "Segoe UI", system-ui, -apple-system, sans-serif';

export const DEFAULT_GRAPH_THEME: GraphThemeTokens = {
  canvasBg: '#f4f6f9',
  dotColor: '#d7dfe9',
  edgeHaloColor: '#f4f6f9',
  surfaceBg: '#ffffff',
  textPrimary: '#0f172a',
  textSecondary: '#64748b',
  borderColor: '#dbe4ea',
  focusStroke: '#0f172a',
  errorFocusStroke: '#991b1b',
  edgeSelectedColor: '#1d4ed8',
  edgeErrorColor: '#dc2626',
  edgeIncomingColor: '#0f766e',
  edgeOutgoingColor: '#2563eb',
  fontFamily: DEFAULT_FONT_FAMILY,
  fontSize: {
    nodeTitle: 12.5,
    nodeMeta: 10,
    nodePreview: 10.6,
    badge: 10,
    edge: 10.5,
  },
};

export function clamp(value: number, lo: number, hi: number): number {
  return value < lo ? lo : value > hi ? hi : value;
}

export function hexAlpha(hex: string | undefined, alpha: number): string {
  const a = clamp(alpha, 0, 1);
  if (!hex || typeof hex !== 'string') {
    return `rgba(148,163,184,${a.toFixed(3)})`;
  }
  if (hex.startsWith('rgba(') || hex.startsWith('rgb(')) {
    return hex;
  }
  const clean = hex.startsWith('#') ? hex.slice(1) : hex;
  if (clean.length !== 6) {
    return hex;
  }
  const n = Number.parseInt(clean, 16);
  if (!Number.isFinite(n)) {
    return `rgba(148,163,184,${a.toFixed(3)})`;
  }
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return `rgba(${r},${g},${b},${a.toFixed(3)})`;
}

export function formatZoomPercent(scale: number): string {
  const safe = Number.isFinite(scale) && scale > 0 ? scale : 1;
  return `${Math.round(safe * 100)}%`;
}

function isShellGraphTheme(input: GraphThemeInput): input is ShellGraphTheme {
  return typeof input === 'object' && input !== null && 'tone' in input && Boolean(input.tone);
}

export function resolveGraphTheme(input?: GraphThemeInput): GraphThemeTokens {
  if (!input) return DEFAULT_GRAPH_THEME;
  if (isShellGraphTheme(input)) {
    return {
      canvasBg: input.tone.canvas || DEFAULT_GRAPH_THEME.canvasBg,
      dotColor: input.tone.grid || DEFAULT_GRAPH_THEME.dotColor,
      edgeHaloColor: input.tone.canvas || DEFAULT_GRAPH_THEME.edgeHaloColor,
      surfaceBg: input.tone.surface || DEFAULT_GRAPH_THEME.surfaceBg,
      textPrimary: input.tone.text || DEFAULT_GRAPH_THEME.textPrimary,
      textSecondary: input.tone.muted || DEFAULT_GRAPH_THEME.textSecondary,
      borderColor: input.tone.border || DEFAULT_GRAPH_THEME.borderColor,
      focusStroke: input.tone.text || DEFAULT_GRAPH_THEME.focusStroke,
      errorFocusStroke: DEFAULT_GRAPH_THEME.errorFocusStroke,
      edgeSelectedColor: DEFAULT_GRAPH_THEME.edgeSelectedColor,
      edgeErrorColor: input.status?.failed || DEFAULT_GRAPH_THEME.edgeErrorColor,
      edgeIncomingColor: input.tone.selection || DEFAULT_GRAPH_THEME.edgeIncomingColor,
      edgeOutgoingColor: DEFAULT_GRAPH_THEME.edgeOutgoingColor,
      fontFamily: input.fontFamily || DEFAULT_GRAPH_THEME.fontFamily,
      fontSize: {
        nodeTitle: Math.min(13, Math.max(11, input.fontSize?.nodeTitle ?? 12.5)),
        nodeMeta: Math.min(11, Math.max(9.5, input.fontSize?.nodeMeta ?? 10)),
        nodePreview: Math.min(11.5, Math.max(10, input.fontSize?.nodePreview ?? 10.6)),
        badge: Math.min(11, Math.max(9.5, input.fontSize?.badge ?? 10)),
        edge: Math.min(11.5, Math.max(10, input.fontSize?.edge ?? 10.5)),
      },
    };
  }
  return {
    ...DEFAULT_GRAPH_THEME,
    ...input,
    fontSize: {
      ...DEFAULT_GRAPH_THEME.fontSize,
      ...(input.fontSize ?? {}),
    },
  };
}

/** Fallback palettes matching Go's `paletteFor` in `graph_style_windows.go`. */
export function resolveNodePalette(node: Pick<GraphNodeRecord, 'kind' | 'pal'>): GraphPalette {
  if (node.pal) return node.pal;
  switch (node.kind) {
    case 'root':
    case 'dispatch':
      return {
        accent: '#0d9488',
        headerBg: '#f1fdfa',
        divider: '#dcf3ee',
        badgeBg: '#d4f7ef',
        badgeText: '#0f766e',
        border: '#cbe3de',
      };
    case 'job':
      return {
        accent: '#2563eb',
        headerBg: '#f4f8ff',
        divider: '#e2ecfb',
        badgeBg: '#ddeafe',
        badgeText: '#1d4ed8',
        border: '#d0ddf0',
      };
    case 'result':
    case 'transfer':
      return {
        accent: '#059669',
        headerBg: '#edfbf5',
        divider: '#d8f2e6',
        badgeBg: '#d3f8e6',
        badgeText: '#047857',
        border: '#c8e3d6',
      };
    case 'file':
    case 'question':
      return {
        accent: '#d97706',
        headerBg: '#fffcf0',
        divider: '#f5e9c8',
        badgeBg: '#fef3c7',
        badgeText: '#b45309',
        border: '#e6d7b5',
      };
    case 'error':
      return {
        accent: '#dc2626',
        headerBg: '#fef3f3',
        divider: '#f7dddd',
        badgeBg: '#fee2e2',
        badgeText: '#b91c1c',
        border: '#edc6c6',
      };
    case 'model':
      return {
        accent: '#4f46e5',
        headerBg: '#f0f3ff',
        divider: '#dfe4fb',
        badgeBg: '#e2e8ff',
        badgeText: '#4338ca',
        border: '#d3d9f0',
      };
    default:
      return {
        accent: '#7c3aed',
        headerBg: '#f6f4ff',
        divider: '#e7e2fb',
        badgeBg: '#eeeafe',
        badgeText: '#6d28d9',
        border: '#dcd6f0',
      };
  }
}

export function resolveActiveVisual(
  node: Pick<GraphNodeRecord, 'runState' | 'active' | 'av'>,
  replay = false
): GraphActiveVisual {
  if (node.av && node.av.accent) return node.av;
  if (replay) {
    return {
      accent: '#4f46e5',
      halo: '#6366f1',
      headerBg: '#e8ebff',
      divider: '#c7d2fe',
      badgeBg: '#4338ca',
      badgeText: '#ffffff',
      metaText: '#3730a3',
      previewFg: '#3730a3',
      miniFill: '#4f46e5',
      label: '回放·执行中',
      shortLabel: '回放中',
      glyph: 'ring',
    };
  }
  if (node.runState === 'stopping') {
    return {
      accent: '#d97706',
      halo: '#f59e0b',
      headerBg: '#fef4d8',
      divider: '#fde68a',
      badgeBg: '#b45309',
      badgeText: '#ffffff',
      metaText: '#92400e',
      previewFg: '#92400e',
      miniFill: '#d97706',
      label: '正在停止',
      shortLabel: '停止中',
      glyph: 'square',
    };
  }
  return {
    accent: '#2563eb',
    halo: '#3b82f6',
    headerBg: '#f0f6ff',
    divider: '#bfdbfe',
    badgeBg: '#e0edff',
    badgeText: '#1856ac',
    metaText: '#1e40af',
    previewFg: '#516578',
    miniFill: '#1d4ed8',
    label: '执行中',
    shortLabel: '执行中',
    glyph: 'arc',
  };
}

export function resolveMotionSpec(
  spec: GraphMotionSpec | undefined,
  runState = 'running',
  replay = false
): GraphMotionSpec {
  if (spec && spec.flowSpeed > 0) return spec;
  if (replay) {
    return {
      edgeRail: '#949cf8',
      flowColor: '#4f46e5',
      flowGlow: '#818cf8',
      flowHead: '#4338ca',
      flowGlint: '#eef2ff',
      flowSpeed: 54,
      spinSpeed: 0.72,
      subdued: false,
    };
  }
  if (runState === 'stopping') {
    return {
      edgeRail: '#e8aa48',
      flowColor: '#d97706',
      flowGlow: '#f59e0b',
      flowHead: '#b45309',
      flowGlint: '#fffbeb',
      flowSpeed: 34,
      spinSpeed: 0.45,
      subdued: true,
    };
  }
  return {
    edgeRail: '#7fb0f5',
    flowColor: '#2563eb',
    flowGlow: '#60a5fa',
    flowHead: '#1d4ed8',
    flowGlint: '#ffffff',
    flowSpeed: 84,
    spinSpeed: 1.05,
    subdued: false,
  };
}

export function resolveEffortColors(
  node: Pick<GraphNodeRecord, 'effort' | 'effortColors'>
): GraphEffortColors {
  if (node.effortColors && node.effortColors.fill) return node.effortColors;
  const norm = (node.effort || '').trim().toLowerCase();
  switch (norm) {
    case '':
    case '未上报':
      return { fill: '#f8fafc', border: '#e2e8f0', fg: '#64748b' };
    case 'xhigh':
    case 'max':
    case 'high':
      return { fill: '#ede9fe', border: '#c4b5fd', fg: '#5b21b6' };
    case 'medium':
    case 'mid':
    case 'normal':
    case 'default':
      return { fill: '#e0f2fe', border: '#bae6fd', fg: '#0369a1' };
    case 'low':
    case 'minimal':
    case 'min':
    case 'none':
    case 'off':
      return { fill: '#f1f5f9', border: '#cbd5e1', fg: '#475569' };
    default:
      return { fill: '#eef2ff', border: '#c7d2fe', fg: '#3730a3' };
  }
}

export function resolveStatusStyle(
  node: Pick<GraphNodeRecord, 'kind' | 'runState' | 'statusStyle'>
): GraphStatusStyle {
  if (node.statusStyle && node.statusStyle.color) return node.statusStyle;
  if (node.kind === 'error' || node.runState === 'failed') {
    return { color: '#b91c1c', bold: true, dotted: true };
  }
  if (node.runState === 'needs_input') {
    return { color: '#b45309', bold: true, dotted: true };
  }
  if (node.runState === 'returned') {
    return { color: '#047857', bold: false, dotted: true };
  }
  return { color: '#475569', bold: false, dotted: false };
}
