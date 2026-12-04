import { ExtensionCategory, Rect, register } from '@antv/g6';
import {
  CARD_H,
  CARD_W,
  DEFAULT_GRAPH_THEME,
  HALF_CARD_H,
  HALF_CARD_W,
  MANYAGENT_NODE_TYPE,
  OVERVIEW_MODE_SCALE,
  clamp,
  hexAlpha,
  resolveActiveVisual,
  resolveEffortColors,
  resolveMotionSpec,
  resolveNodePalette,
  resolveStatusStyle,
} from './constants';
import { computeChipRowLayout, fitTextToWidth, measureTextWidth } from './typography';
import { NODE_FEEDBACK_DURATION_MS, type G6NodePayload } from './state';
import type { GraphNodeKind, GraphNodeRecord, NodeFeedbackEvent, NodeFeedbackKind } from './types';

type GAnimationHandle = {
  cancel?: () => void;
  pause?: () => void;
  onfinish?: (() => void) | null;
};

type UpsertShape = {
  animate?: (
    keyframes: Array<Record<string, unknown>>,
    options: Record<string, unknown>
  ) => GAnimationHandle | null;
};

export interface CardNodeAttributes {
  maData?: G6NodePayload['data'];
  size?: [number, number];
  [key: string]: unknown;
}

export interface StatusRingSpec {
  glyph: 'arc' | 'square' | 'ring';
  r: number;
  circ: number;
  arcLen: number;
  gapLen: number;
  /** 12 点钟方向对应的 lineDashOffset；仅在初始化或重启旋转时写入。 */
  startOffset: number;
  stroke: string;
  lineWidth: number;
  trackStroke: string;
  trackLineWidth: number;
  spinDuration: number;
  showArc: boolean;
  isFullRing: boolean;
  showCenterSquare: boolean;
  showPausedDot: boolean;
}

/**
 * 计算活动节点状态环的圆周虚线参数。
 * 用固定圆心 (cx, cy) 的 circle + lineDashOffset 替代 Path transformOrigin 旋转，
 * 避免负局部坐标下 G/G6 旋转支点偏移，保证状态环始终严格围绕自身圆心转动。
 */
export function computeStatusRingSpec(params: {
  glyph: string;
  r: number;
  fg: string;
  spinSpeed: number;
  animating: boolean;
}): StatusRingSpec {
  const normalizedGlyph: 'arc' | 'square' | 'ring' =
    params.glyph === 'square' ? 'square' : params.glyph === 'ring' ? 'ring' : 'arc';
  const strokeW = clamp(params.r * 0.38, 1.15, 2.0);
  const circ = 2 * Math.PI * params.r;
  // Canvas 2D 圆弧 0 弧度位于 3 点钟方向；+circ/4 将虚线起点对齐到 12 点钟方向。
  const startOffset = circ * 0.25;

  if (normalizedGlyph === 'square') {
    const arcLen = circ * 0.36;
    const speed = Math.max(0.15, params.spinSpeed || 0.45);
    return {
      glyph: 'square',
      r: params.r,
      circ,
      arcLen,
      gapLen: Math.max(0.5, circ - arcLen),
      startOffset,
      stroke: hexAlpha(params.fg, 0.88),
      lineWidth: Math.max(1.0, strokeW * 0.82),
      trackStroke: hexAlpha(params.fg, params.animating ? 0.28 : 0.56),
      trackLineWidth: Math.max(0.9, strokeW * 0.72),
      spinDuration: Math.round(1000 / speed),
      showArc: params.animating,
      isFullRing: false,
      showCenterSquare: true,
      showPausedDot: false,
    };
  }

  if (normalizedGlyph === 'ring') {
    const arcLen = circ * 0.52;
    const speed = Math.max(0.15, params.spinSpeed || 0.72);
    return {
      glyph: 'ring',
      r: params.r,
      circ,
      arcLen,
      gapLen: Math.max(0.5, circ - arcLen),
      startOffset,
      // 回放态使用较低强度的靛色环，弱于实时运行。
      stroke: hexAlpha(params.fg, params.animating ? 0.84 : 0.86),
      lineWidth: params.animating ? strokeW * 0.9 : strokeW * 0.86,
      trackStroke: hexAlpha(params.fg, 0.26),
      trackLineWidth: strokeW * 0.82,
      spinDuration: Math.round(1000 / speed),
      showArc: true,
      isFullRing: !params.animating,
      showCenterSquare: false,
      showPausedDot: false,
    };
  }

  const arcLen = circ * (params.animating ? 0.64 : 0.66);
  const speed = Math.max(0.15, params.spinSpeed || 1.05);
  return {
    glyph: 'arc',
    r: params.r,
    circ,
    arcLen,
    gapLen: Math.max(0.5, circ - arcLen),
    startOffset,
    stroke: hexAlpha(params.fg, params.animating ? 1.0 : 0.94),
    lineWidth: strokeW,
    trackStroke: hexAlpha(params.fg, 0.28),
    trackLineWidth: strokeW * 0.85,
    spinDuration: Math.round(1000 / speed),
    showArc: true,
    isFullRing: false,
    showCenterSquare: false,
    showPausedDot: !params.animating,
  };
}

export interface NodeFeedbackStyle {
  stroke: string;
  washFill: string;
  duration: number;
  ringKeyframes: Array<Record<string, unknown>>;
  washKeyframes: Array<Record<string, unknown>>;
}

export function resolveNodeFeedbackStyle(kind: NodeFeedbackKind): NodeFeedbackStyle {
  const duration = NODE_FEEDBACK_DURATION_MS[kind];
  switch (kind) {
    case 'job-added':
      return {
        stroke: '#2563eb',
        washFill: '#3b82f6',
        duration,
        ringKeyframes: [
          { opacity: 0.96, lineWidth: 2.8 },
          { opacity: 0.78, lineWidth: 2.2, offset: 0.35 },
          { opacity: 0, lineWidth: 1.0 },
        ],
        washKeyframes: [
          { opacity: 0.2 },
          { opacity: 0.08, offset: 0.42 },
          { opacity: 0 },
        ],
      };
    case 'job-returned':
      return {
        stroke: '#059669',
        washFill: '#10b981',
        duration,
        ringKeyframes: [
          { opacity: 0.95, lineWidth: 3.0 },
          { opacity: 0.72, lineWidth: 1.8, offset: 0.42 },
          { opacity: 0, lineWidth: 0.8 },
        ],
        washKeyframes: [
          { opacity: 0.16 },
          { opacity: 0.06, offset: 0.45 },
          { opacity: 0 },
        ],
      };
    case 'job-needs-input':
      return {
        stroke: '#d97706',
        washFill: '#f59e0b',
        duration,
        ringKeyframes: [
          { opacity: 0.25, lineWidth: 1.6 },
          { opacity: 0.98, lineWidth: 3.0, offset: 0.25 },
          { opacity: 0.8, lineWidth: 2.4, offset: 0.6 },
          { opacity: 0, lineWidth: 1.0 },
        ],
        washKeyframes: [
          { opacity: 0.14 },
          { opacity: 0.07, offset: 0.5 },
          { opacity: 0 },
        ],
      };
    case 'job-failed':
      return {
        stroke: '#dc2626',
        washFill: '#ef4444',
        duration,
        ringKeyframes: [
          { opacity: 0.25, lineWidth: 1.6 },
          { opacity: 0.98, lineWidth: 3.0, offset: 0.25 },
          { opacity: 0.8, lineWidth: 2.4, offset: 0.6 },
          { opacity: 0, lineWidth: 1.0 },
        ],
        washKeyframes: [
          { opacity: 0.14 },
          { opacity: 0.07, offset: 0.5 },
          { opacity: 0 },
        ],
      };
  }
}

function buildKindGlyphPath(kind: GraphNodeKind, cx: number, cy: number, r: number): string {
  switch (kind) {
    case 'file':
      return `M ${cx - r * 0.75} ${cy - r} L ${cx + r * 0.25} ${cy - r} L ${cx + r * 0.75} ${cy - r * 0.45} L ${cx + r * 0.75} ${cy + r} L ${cx - r * 0.75} ${cy + r} Z`;
    case 'result':
      return `M ${cx - r * 0.75} ${cy + r * 0.05} L ${cx - r * 0.2} ${cy + r * 0.65} L ${cx + r * 0.8} ${cy - r * 0.6}`;
    case 'error':
      return `M ${cx - r * 0.65} ${cy - r * 0.65} L ${cx + r * 0.65} ${cy + r * 0.65} M ${cx + r * 0.65} ${cy - r * 0.65} L ${cx - r * 0.65} ${cy + r * 0.65}`;
    case 'tool':
      return `M ${cx - r * 0.75} ${cy - r * 0.55} L ${cx - r * 0.15} ${cy} L ${cx - r * 0.75} ${cy + r * 0.55} M ${cx + r * 0.05} ${cy + r * 0.55} L ${cx + r * 0.8} ${cy + r * 0.55}`;
    case 'question':
      return `M ${cx - r * 0.45} ${cy - r * 0.45} Q ${cx} ${cy - r * 1.0} ${cx + r * 0.45} ${cy - r * 0.4} Q ${cx + r * 0.5} ${cy} ${cx} ${cy + r * 0.2}`;
    default:
      return '';
  }
}

function resolveCardChrome(record: GraphNodeRecord, replay: boolean) {
  const pal = resolveNodePalette(record);
  const av = resolveActiveVisual(record, replay);
  const spec = resolveMotionSpec(record.spec, record.runState, replay);
  const effortColors = resolveEffortColors(record);
  const statusStyle = resolveStatusStyle(record);

  let headerBg = pal.headerBg;
  let divider = pal.divider;
  let border = pal.border;

  if (record.active) {
    headerBg = av.headerBg;
    divider = av.divider;
    border = av.accent;
  } else if (record.kind === 'job' && record.runState === 'returned') {
    headerBg = '#f6f9fc';
    divider = '#e5edf5';
    border = '#d7e1ec';
  } else if (record.kind === 'job' && record.runState === 'failed') {
    headerBg = '#fef2f2';
    divider = '#f7dcdc';
    border = '#ebb8b8';
  } else if (record.kind === 'job' && record.runState === 'needs_input') {
    headerBg = '#fffbeb';
    divider = '#fde68a';
    border = '#f59e0b';
  }

  return { pal, av, spec, effortColors, statusStyle, headerBg, divider, border };
}

/**
 * Custom AntV G6 v5 Rect node implementing ManyAgent's workflow cards:
 * - Distinct designs for `job`, `root`, `file`, `result`, `question`, `tool`, `model`, `error`.
 * - Dedicated Model + Thinking Effort chip row where Effort reserves width first.
 * - Clear active / stopping / replay / paused / completed status markers using G6 public APIs.
 * - Crisp overview mode below 34% zoom and binary-search Chinese truncation at all zoom levels.
 */
export class ManyAgentCardNode extends Rect {
  // 不使用类字段初始化器：tsconfig 启用了 useDefineForClassFields，G6 在 super() 内会提前调用 render()，
  // 若带初始化器会在 super() 返回后清空已保存的动画句柄与反馈令牌。
  private spinAnim?: GAnimationHandle | null;
  private spinAnimKey?: string;
  private breatheAnim?: GAnimationHandle | null;
  private breatheAnimKey?: string;
  private feedbackRingAnim?: GAnimationHandle | null;
  private feedbackWashAnim?: GAnimationHandle | null;
  private feedbackCleanupTimer?: ReturnType<typeof setTimeout> | null;
  private lastFeedbackToken?: number;
  private isDestroyed?: boolean;

  // G6 构造节点时先于 appendChild 调用 render()，此时尚未挂入 Canvas 时间轴；
  // onCreate 在挂载后触发，补一次 render() 启动初始旋转、呼吸与新卡反馈动画。
  public onCreate(): void {
    if (!this.isDestroyed) {
      this.render(this.parsedAttributes, this);
    }
  }

  private stopSpinAnimation(): void {
    if (this.spinAnim && typeof this.spinAnim.cancel === 'function') {
      try {
        this.spinAnim.cancel();
      } catch {
        // Ignore already-cancelled animations during teardown.
      }
    }
    this.spinAnim = null;
    this.spinAnimKey = '';
  }

  private stopBreathingAnimation(): void {
    if (this.breatheAnim && typeof this.breatheAnim.cancel === 'function') {
      try {
        this.breatheAnim.cancel();
      } catch {
        // Ignore already-cancelled animations during teardown.
      }
    }
    this.breatheAnim = null;
    this.breatheAnimKey = '';
  }

  private stopFeedbackAnimations(container?: any): void {
    if (this.feedbackCleanupTimer != null) {
      clearTimeout(this.feedbackCleanupTimer);
      this.feedbackCleanupTimer = null;
    }
    if (this.feedbackRingAnim && typeof this.feedbackRingAnim.cancel === 'function') {
      try {
        this.feedbackRingAnim.cancel();
      } catch {
        // Ignore already-cancelled animations during teardown.
      }
    }
    if (this.feedbackWashAnim && typeof this.feedbackWashAnim.cancel === 'function') {
      try {
        this.feedbackWashAnim.cancel();
      } catch {
        // Ignore already-cancelled animations during teardown.
      }
    }
    this.feedbackRingAnim = null;
    this.feedbackWashAnim = null;
    if (container) {
      this.upsert('feedback-ring', 'rect', false, container);
      this.upsert('feedback-wash', 'rect', false, container);
    }
  }

  protected getKeyStyle(attributes: any): any {
    const base = super.getKeyStyle(attributes);
    const maData = (attributes as CardNodeAttributes).maData;
    const record = maData?.record;
    const theme = maData?.theme ?? DEFAULT_GRAPH_THEME;
    const focused = Boolean(maData?.focused);
    const hovered = Boolean(maData?.hovered);
    const scale = maData?.scale ?? 1;

    if (!record) {
      return {
        ...base,
        x: -HALF_CARD_W,
        y: -HALF_CARD_H,
        width: CARD_W,
        height: CARD_H,
        radius: 11,
        fill: theme.surfaceBg,
        stroke: theme.borderColor,
        lineWidth: 1,
        cursor: 'pointer',
      };
    }

    const replay = record.av?.glyph === 'ring';
    const chrome = resolveCardChrome(record, replay);
    const focusCol = record.kind === 'error' ? theme.errorFocusStroke : theme.focusStroke;

    let stroke = chrome.border;
    let lineWidth = 1;
    if (record.active) {
      stroke = focused ? focusCol : hexAlpha(chrome.border, 0.78);
      lineWidth = focused ? Math.max(1.8, 1.4 / Math.max(scale, 0.25)) : 1.2;
    } else if (focused) {
      stroke = focusCol;
      lineWidth = scale < OVERVIEW_MODE_SCALE ? Math.min(6, 2.0 / Math.max(scale, 0.12)) : 1.85;
    } else if (hovered) {
      stroke = chrome.pal.accent;
      lineWidth = 1.35;
    } else if (scale < OVERVIEW_MODE_SCALE) {
      lineWidth = Math.min(3, 1.1 / Math.max(scale, 0.15));
    }

    const fill =
      scale < OVERVIEW_MODE_SCALE && record.active ? chrome.av.headerBg : theme.surfaceBg;

    return {
      ...base,
      x: -HALF_CARD_W,
      y: -HALF_CARD_H,
      width: CARD_W,
      height: CARD_H,
      radius: 11,
      fill,
      stroke,
      lineWidth,
      shadowColor:
        !record.active && !focused && !hovered && scale >= 0.36
          ? 'rgba(15, 23, 42, 0.08)'
          : 'transparent',
      shadowBlur: !record.active && !focused && !hovered && scale >= 0.36 ? 6 : 0,
      shadowOffsetY: !record.active && !focused && !hovered && scale >= 0.36 ? 2 : 0,
      cursor: 'pointer',
    };
  }

  public render(attributes: any = this.parsedAttributes, container: any = this): void {
    super.render(attributes, container);

    const maData = (attributes as CardNodeAttributes)?.maData;
    const record = maData?.record;
    if (!record) {
      this.stopSpinAnimation();
      this.stopBreathingAnimation();
      this.stopFeedbackAnimations(container);
      return;
    }

    const theme = maData.theme ?? DEFAULT_GRAPH_THEME;
    const fontFamily = theme.fontFamily;
    const focused = Boolean(maData.focused);
    const hovered = Boolean(maData.hovered);
    const endpointRole = maData.edgeEndpointRole || '';
    const scale = Number.isFinite(maData.scale) && maData.scale > 0 ? maData.scale : 1;
    const animating = Boolean(maData.animating && record.active);
    const replay = Boolean(maData.replay || record.av?.glyph === 'ring');
    const reducedMotion = Boolean(maData.reducedMotion);
    const pageHidden = Boolean(maData.pageHidden);
    const chrome = resolveCardChrome(record, replay);
    const focusCol = record.kind === 'error' ? theme.errorFocusStroke : theme.focusStroke;

    const rx = -HALF_CARD_W;
    const ry = -HALF_CARD_H;
    const rw = CARD_W;
    const rh = CARD_H;
    const rad = 11;

    // 0. One-shot event feedback (newly added live task or returned/needs_input/failed transition).
    this.syncFeedbackEffect(
      container,
      maData.feedback ?? null,
      reducedMotion || pageHidden,
      rx,
      ry,
      rw,
      rh,
      rad
    );

    // 1. Ambient / focus / endpoint outer ring (drawn behind keyShape).
    if (record.active) {
      this.upsert(
        'ambient-halo',
        'rect',
        {
          x: rx - 3.5,
          y: ry - 3.5,
          width: rw + 7,
          height: rh + 7,
          radius: rad + 3,
          fill: hexAlpha(chrome.av.halo, focused ? 0.14 : 0.08),
          stroke: focused ? hexAlpha(focusCol, 0.92) : 'transparent',
          lineWidth: focused ? 1.8 : 0,
          pointerEvents: 'none',
          zIndex: -1,
        },
        container
      );
    } else if (focused) {
      this.upsert(
        'ambient-halo',
        'rect',
        {
          x: rx - 3.5,
          y: ry - 3.5,
          width: rw + 7,
          height: rh + 7,
          radius: rad + 3,
          fill: hexAlpha(focusCol, 0.13),
          stroke: 'transparent',
          lineWidth: 0,
          pointerEvents: 'none',
          zIndex: -1,
        },
        container
      );
    } else if (endpointRole) {
      const roleCol =
        endpointRole === 'source'
          ? theme.edgeIncomingColor
          : endpointRole === 'target'
            ? theme.edgeSelectedColor
            : theme.edgeOutgoingColor;
      this.upsert(
        'ambient-halo',
        'rect',
        {
          x: rx - 3,
          y: ry - 3,
          width: rw + 6,
          height: rh + 6,
          radius: rad + 2.5,
          fill: 'transparent',
          stroke: hexAlpha(roleCol, 0.78),
          lineWidth: 1.75,
          pointerEvents: 'none',
          zIndex: -1,
        },
        container
      );
    } else if (hovered) {
      this.upsert(
        'ambient-halo',
        'rect',
        {
          x: rx - 2.5,
          y: ry - 2.5,
          width: rw + 5,
          height: rh + 5,
          radius: rad + 2,
          fill: hexAlpha(chrome.pal.accent, 0.08),
          stroke: 'transparent',
          lineWidth: 0,
          pointerEvents: 'none',
          zIndex: -1,
        },
        container
      );
    } else {
      this.upsert('ambient-halo', 'rect', false, container);
    }

    // 2. Small zoom overview mode (< 34%): keeps running/stopping/replay nodes unmistakably identifiable.
    if (scale < OVERVIEW_MODE_SCALE) {
      this.hideDetailShapes(container);
      const topH = record.active ? rh * 0.32 : rh * 0.26;
      const topCol = record.active
        ? chrome.av.accent
        : record.kind === 'job' && record.runState === 'returned'
          ? '#94b8eb'
          : chrome.pal.accent;

      this.upsert(
        'header-band',
        'rect',
        {
          x: rx + 0.5,
          y: ry + 0.5,
          width: rw - 1,
          height: topH,
          radius: [rad - 0.5, rad - 0.5, 0, 0],
          fill: topCol,
          pointerEvents: 'none',
        },
        container
      );

      if (record.active) {
        const bodyTop = ry + topH;
        const bodyH = rh - topH;
        const medR = clamp(bodyH * 0.34, 14, 20);
        const medCX = rx + medR + 14;
        const medCY = bodyTop + bodyH * 0.5;

        this.drawActiveAccentBar(
          container,
          {
            x: rx + 2.5,
            y: bodyTop + 5,
            width: 5.5,
            height: Math.max(10, bodyH - 10),
            radius: 2.75,
            color: chrome.av.accent,
            stopping: record.runState === 'stopping',
            replay,
            animating,
            tier: 'ov',
          }
        );

        this.upsert(
          'overview-medallion',
          'circle',
          {
            cx: medCX,
            cy: medCY,
            r: medR,
            fill: chrome.av.badgeBg,
            pointerEvents: 'none',
          },
          container
        );

        this.drawStatusMarker(
          container,
          chrome.av.glyph || 'arc',
          medCX,
          medCY,
          medR * 0.52,
          chrome.av.badgeText,
          chrome.spec.spinSpeed,
          animating
        );

        const labelText = fitTextToWidth(
          `700 20px ${fontFamily}`,
          chrome.av.shortLabel,
          rw - (medR * 2 + 34)
        );
        this.upsert(
          'overview-label',
          'text',
          {
            x: medCX + medR + 12,
            y: medCY,
            text: labelText,
            fontFamily,
            fontSize: 20,
            fontWeight: 700,
            fill: chrome.av.metaText,
            textAlign: 'left',
            textBaseline: 'middle',
            pointerEvents: 'none',
          },
          container
        );
      } else {
        this.stopSpinAnimation();
        this.stopBreathingAnimation();
        this.hideStatusMarkerShapes(container);
        this.upsert('active-accent-bar', 'rect', false, container);
        this.upsert('overview-medallion', 'circle', false, container);
        this.upsert('overview-label', 'text', false, container);
      }
      return;
    }

    // Standard detail mode: hide overview-only shapes.
    this.upsert('overview-medallion', 'circle', false, container);
    this.upsert('overview-label', 'text', false, container);

    const headerH = 24;
    const padX = 10;
    const contentW = rw - padX * 2;

    // 3. Header band + divider + left accent bar for active / error nodes.
    this.upsert(
      'header-band',
      'rect',
      {
        x: rx + 0.5,
        y: ry + 0.5,
        width: rw - 1,
        height: headerH - 0.5,
        radius: [rad - 0.5, rad - 0.5, 0, 0],
        fill: chrome.headerBg,
        pointerEvents: 'none',
      },
      container
    );

    this.upsert(
      'header-divider',
      'path',
      {
        d: `M ${rx + 1} ${ry + headerH} L ${rx + rw - 1} ${ry + headerH}`,
        stroke: chrome.divider,
        lineWidth: 1,
        pointerEvents: 'none',
      },
      container
    );

    // 活动卡片左侧局部强调条：执行中缓慢呼吸，文字与卡片位置始终保持稳定。
    if (record.active) {
      this.drawActiveAccentBar(container, {
        x: rx + 2.5,
        y: ry + headerH + 5,
        width: 3.2,
        height: rh - headerH - 10,
        radius: 1.6,
        color: chrome.av.accent,
        stopping: record.runState === 'stopping',
        replay,
        animating,
        tier: 'detail',
      });
    } else {
      this.stopBreathingAnimation();
      this.upsert('active-accent-bar', 'rect', false, container);
    }

    // 4. Header status/executor pill + marker + right meta.
    const pillPadY = 3;
    const pillH = headerH - pillPadY * 2;
    const pillX = rx + 8;
    const pillY = ry + pillPadY;
    const headerFontSize = theme.fontSize.badge;
    const headerBoldFont = `700 ${headerFontSize}px ${fontFamily}`;

    if (record.active) {
      const pillLabelRaw = scale < 0.46 ? chrome.av.shortLabel : chrome.av.label;
      const textW = measureTextWidth(headerBoldFont, pillLabelRaw);
      const maxPillW = scale < 0.46 ? rw - 16 : rw * 0.56;
      const markerR = 3.6;
      const pillW = Math.min(maxPillW, Math.max(48, Math.ceil(textW) + 24));

      this.upsert(
        'header-pill',
        'rect',
        {
          x: pillX,
          y: pillY,
          width: pillW,
          height: pillH,
          radius: pillH / 2,
          fill: chrome.av.badgeBg,
          pointerEvents: 'none',
        },
        container
      );

      const mCX = pillX + 6 + markerR;
      const mCY = pillY + pillH / 2;
      this.drawStatusMarker(
        container,
        chrome.av.glyph || 'arc',
        mCX,
        mCY,
        markerR,
        chrome.av.badgeText,
        chrome.spec.spinSpeed,
        animating
      );

      const labelX = mCX + markerR + 4.5;
      const fittedPill = fitTextToWidth(
        headerBoldFont,
        pillLabelRaw,
        Math.max(0, pillX + pillW - labelX - 5)
      );
      this.upsert(
        'header-pill-text',
        'text',
        {
          x: labelX,
          y: mCY + 0.3,
          text: fittedPill,
          fontFamily,
          fontSize: headerFontSize,
          fontWeight: 700,
          fill: chrome.av.badgeText,
          textAlign: 'left',
          textBaseline: 'middle',
          pointerEvents: 'none',
        },
        container
      );

      if (scale >= 0.46 && record.metaClock) {
        const metaRaw = record.executor
          ? `${record.executor} · ${record.metaClock}`
          : record.metaClock;
        const metaX = pillX + pillW + 6;
        const metaW = rx + rw - 9 - metaX;
        const fittedMeta =
          metaW > 18 ? fitTextToWidth(headerBoldFont, metaRaw, metaW) : '';
        this.upsert(
          'header-meta',
          'text',
          fittedMeta
            ? {
                x: rx + rw - 9,
                y: ry + headerH / 2 + 0.3,
                text: fittedMeta,
                fontFamily,
                fontSize: theme.fontSize.nodeMeta,
                fontWeight: 700,
                fill: chrome.av.metaText,
                textAlign: 'right',
                textBaseline: 'middle',
                pointerEvents: 'none',
              }
            : false,
          container
        );
      } else {
        this.upsert('header-meta', 'text', false, container);
      }
    } else if (scale >= 0.42) {
      this.stopSpinAnimation();
      const tag = record.executor || record.kindTitle || record.kind;
      const textW = measureTextWidth(headerBoldFont, tag);
      const markerR = 2.7;
      const pillW = Math.min(rw * 0.52, Math.max(36, Math.ceil(textW) + 21));

      this.upsert(
        'header-pill',
        'rect',
        {
          x: pillX,
          y: pillY,
          width: pillW,
          height: pillH,
          radius: pillH / 2,
          fill: chrome.pal.badgeBg,
          pointerEvents: 'none',
        },
        container
      );

      const mCX = pillX + 5.5 + markerR;
      const mCY = pillY + pillH / 2;
      const glyphPath = buildKindGlyphPath(record.kind, mCX, mCY, markerR + 0.4);
      this.hideStatusMarkerShapes(container);
      if (glyphPath) {
        this.upsert('status-dot', 'circle', false, container);
        this.upsert(
          'status-glyph',
          'path',
          {
            d: glyphPath,
            fill: record.kind === 'file' ? hexAlpha(chrome.pal.accent, 0.25) : 'none',
            stroke: chrome.pal.accent,
            lineWidth: 1.25,
            lineCap: 'round',
            lineJoin: 'round',
            pointerEvents: 'none',
          },
          container
        );
      } else {
        this.upsert('status-glyph', 'path', false, container);
        this.upsert(
          'status-dot',
          'circle',
          {
            cx: mCX,
            cy: mCY,
            r: markerR,
            fill: chrome.pal.accent,
            pointerEvents: 'none',
          },
          container
        );
      }

      const labelX = mCX + markerR + 4.2;
      const fittedTag = fitTextToWidth(
        headerBoldFont,
        tag,
        Math.max(0, pillX + pillW - labelX - 4)
      );
      this.upsert(
        'header-pill-text',
        'text',
        {
          x: labelX,
          y: mCY + 0.3,
          text: fittedTag,
          fontFamily,
          fontSize: headerFontSize,
          fontWeight: 700,
          fill: chrome.pal.badgeText,
          textAlign: 'left',
          textBaseline: 'middle',
          pointerEvents: 'none',
        },
        container
      );

      if (record.meta) {
        const metaX = pillX + pillW + 6;
        const metaW = rx + rw - 9 - metaX;
        const metaRaw = chrome.statusStyle.dotted ? `• ${record.meta}` : record.meta;
        const metaWeight = chrome.statusStyle.bold ? 700 : 400;
        const metaFont = `${metaWeight} ${theme.fontSize.nodeMeta}px ${fontFamily}`;
        const fittedMeta = metaW > 14 ? fitTextToWidth(metaFont, metaRaw, metaW) : '';
        this.upsert(
          'header-meta',
          'text',
          fittedMeta
            ? {
                x: rx + rw - 9,
                y: ry + headerH / 2 + 0.3,
                text: fittedMeta,
                fontFamily,
                fontSize: theme.fontSize.nodeMeta,
                fontWeight: metaWeight,
                fill: chrome.statusStyle.color,
                textAlign: 'right',
                textBaseline: 'middle',
                pointerEvents: 'none',
              }
            : false,
          container
        );
      } else {
        this.upsert('header-meta', 'text', false, container);
      }
    } else {
      this.stopSpinAnimation();
      this.hideStatusMarkerShapes(container);
      this.upsert('header-pill', 'rect', false, container);
      this.upsert('header-pill-text', 'text', false, container);
      this.upsert('header-meta', 'text', false, container);
    }

    // 5. Title line.
    const titleFontSize = theme.fontSize.nodeTitle;
    const fittedTitle = fitTextToWidth(
      `700 ${titleFontSize}px ${fontFamily}`,
      record.title,
      contentW
    );
    this.upsert(
      'card-title',
      'text',
      fittedTitle
        ? {
            x: rx + padX,
            y: ry + 36,
            text: fittedTitle,
            fontFamily,
            fontSize: titleFontSize,
            fontWeight: 700,
            fill: theme.textPrimary,
            textAlign: 'left',
            textBaseline: 'middle',
            pointerEvents: 'none',
          }
        : false,
      container
    );

    // 6. Model + Thinking Effort chips row (effort chip reserves width first!).
    const chipY = ry + 48;
    const chipH = 19.5;
    const chipRad = 5.5;
    const chips =
      scale >= 0.4 ? computeChipRowLayout(record, contentW, padX, fontFamily) : null;

    if (chips && chips.modelW > 0 && chips.modelText) {
      const mFill = record.modelUnknown ? '#f8fafc' : '#f3f6fa';
      const mBorder = record.modelUnknown ? '#e2e8f0' : '#dce4ef';
      const mFg = record.modelUnknown ? '#64748b' : '#1e293b';

      this.upsert(
        'model-chip-bg',
        'rect',
        {
          x: rx + chips.modelX,
          y: chipY,
          width: chips.modelW,
          height: chipH,
          radius: chipRad,
          fill: mFill,
          stroke: mBorder,
          lineWidth: 0.95,
          pointerEvents: 'none',
        },
        container
      );
      this.upsert(
        'model-chip-text',
        'text',
        {
          x: rx + chips.modelX + 6,
          y: chipY + chipH / 2 + 0.3,
          text: chips.modelText,
          fontFamily,
          fontSize: 10.6,
          fontWeight: 400,
          fill: mFg,
          textAlign: 'left',
          textBaseline: 'middle',
          pointerEvents: 'none',
        },
        container
      );
    } else {
      this.upsert('model-chip-bg', 'rect', false, container);
      this.upsert('model-chip-text', 'text', false, container);
    }

    if (chips && chips.effortW > 0 && chips.effortText) {
      this.upsert(
        'effort-chip-bg',
        'rect',
        {
          x: rx + chips.effortX,
          y: chipY,
          width: chips.effortW,
          height: chipH,
          radius: chipRad,
          fill: chrome.effortColors.fill,
          stroke: chrome.effortColors.border,
          lineWidth: 0.95,
          pointerEvents: 'none',
        },
        container
      );
      this.upsert(
        'effort-chip-text',
        'text',
        {
          x: rx + chips.effortX + chips.effortW / 2,
          y: chipY + chipH / 2 + 0.3,
          text: chips.effortText,
          fontFamily,
          fontSize: 10,
          fontWeight: 700,
          fill: chrome.effortColors.fg,
          textAlign: 'center',
          textBaseline: 'middle',
          pointerEvents: 'none',
        },
        container
      );
    } else {
      this.upsert('effort-chip-bg', 'rect', false, container);
      this.upsert('effort-chip-text', 'text', false, container);
    }

    // 7. Bottom preview line.
    if (scale >= 0.48 && record.preview) {
      const prevWeight = record.active ? 700 : 400;
      const prevFontSize = theme.fontSize.nodePreview;
      const fittedPreview = fitTextToWidth(
        `${prevWeight} ${prevFontSize}px ${fontFamily}`,
        record.preview,
        contentW
      );
      this.upsert(
        'card-preview',
        'text',
        fittedPreview
          ? {
              x: rx + padX,
              y: ry + 80.5,
              text: fittedPreview,
              fontFamily,
              fontSize: prevFontSize,
              fontWeight: prevWeight,
              fill: record.active ? chrome.av.previewFg : theme.textSecondary,
              textAlign: 'left',
              textBaseline: 'middle',
              pointerEvents: 'none',
            }
          : false,
        container
      );
    } else {
      this.upsert('card-preview', 'text', false, container);
    }
  }

  private drawActiveAccentBar(
    container: any,
    opts: {
      x: number;
      y: number;
      width: number;
      height: number;
      radius: number;
      color: string;
      stopping: boolean;
      replay: boolean;
      animating: boolean;
      tier: 'ov' | 'detail';
    }
  ): void {
    const mode = opts.stopping ? 'stop' : opts.replay ? 'replay' : 'live';
    const staticOpacity = opts.stopping ? 0.78 : opts.replay ? 0.62 : 0.88;
    const minOpacity = opts.stopping ? 0.46 : opts.replay ? 0.4 : 0.42;
    const maxOpacity = opts.stopping ? 0.78 : opts.replay ? 0.66 : 0.96;
    const duration = opts.stopping ? 3400 : opts.replay ? 3200 : 2400;
    const key = `${mode}|${opts.tier}|${opts.color}`;
    const keepRunning = Boolean(opts.animating && this.breatheAnim && this.breatheAnimKey === key);

    const attrs: Record<string, unknown> = {
      x: opts.x,
      y: opts.y,
      width: opts.width,
      height: opts.height,
      radius: opts.radius,
      fill: opts.color,
      pointerEvents: 'none',
      zIndex: 2,
    };
    if (!keepRunning) {
      attrs.opacity = opts.animating ? minOpacity : staticOpacity;
    }

    const barShape = this.upsert('active-accent-bar', 'rect', attrs, container) as
      | UpsertShape
      | undefined;

    if (!opts.animating || !barShape || typeof barShape.animate !== 'function') {
      this.stopBreathingAnimation();
      return;
    }
    if (keepRunning) {
      return;
    }
    this.stopBreathingAnimation();
    try {
      this.breatheAnim = barShape.animate(
        [{ opacity: minOpacity }, { opacity: maxOpacity, offset: 0.5 }, { opacity: minOpacity }],
        { duration, iterations: Infinity, easing: 'ease-in-out' }
      );
      this.breatheAnimKey = this.breatheAnim ? key : '';
    } catch {
      this.stopBreathingAnimation();
    }
  }

  private syncFeedbackEffect(
    container: any,
    feedback: NodeFeedbackEvent | null,
    suppressed: boolean,
    rx: number,
    ry: number,
    rw: number,
    rh: number,
    rad: number
  ): void {
    const prevToken = this.lastFeedbackToken ?? 0;
    if (suppressed) {
      if (feedback && feedback.token > prevToken) {
        // 减少动态效果或隐藏期间消费掉令牌，恢复动效时不再补播过往事件。
        this.lastFeedbackToken = feedback.token;
      }
      this.stopFeedbackAnimations(container);
      return;
    }

    if (!feedback) {
      if (!this.feedbackRingAnim && !this.feedbackWashAnim) {
        this.upsert('feedback-ring', 'rect', false, container);
        this.upsert('feedback-wash', 'rect', false, container);
      }
      return;
    }

    // 同一令牌只触发一次，缩放、悬停、选中或重复补丁刷新时绝不重播。
    if (feedback.token <= prevToken) {
      return;
    }

    this.stopFeedbackAnimations();

    const style = resolveNodeFeedbackStyle(feedback.kind);
    const washShape = this.upsert(
      'feedback-wash',
      'rect',
      {
        x: rx + 0.5,
        y: ry + 0.5,
        width: rw - 1,
        height: rh - 1,
        radius: rad - 0.5,
        fill: style.washFill,
        stroke: 'none',
        opacity: 0.16,
        pointerEvents: 'none',
        zIndex: 7,
      },
      container
    ) as UpsertShape | undefined;

    const ringShape = this.upsert(
      'feedback-ring',
      'rect',
      {
        x: rx - 1.5,
        y: ry - 1.5,
        width: rw + 3,
        height: rh + 3,
        radius: rad + 1.5,
        fill: 'none',
        stroke: style.stroke,
        lineWidth: 2.8,
        opacity: 0.95,
        pointerEvents: 'none',
        zIndex: 8,
      },
      container
    ) as UpsertShape | undefined;

    const cleanup = () => {
      if (this.isDestroyed) return;
      this.stopFeedbackAnimations(container);
    };

    try {
      if (ringShape && typeof ringShape.animate === 'function') {
        this.feedbackRingAnim = ringShape.animate(style.ringKeyframes, {
          duration: style.duration,
          iterations: 1,
          easing: 'ease-out',
          fill: 'forwards',
        });
        if (this.feedbackRingAnim) {
          this.feedbackRingAnim.onfinish = cleanup;
        }
      }
      if (washShape && typeof washShape.animate === 'function') {
        this.feedbackWashAnim = washShape.animate(style.washKeyframes, {
          duration: Math.round(style.duration * 0.78),
          iterations: 1,
          easing: 'ease-out',
          fill: 'forwards',
        });
      }
      if (this.feedbackRingAnim || this.feedbackWashAnim) {
        // 仅在元素已挂载时间轴并成功启动动画后消费令牌，确保 onCreate 时能播到新卡入场。
        this.lastFeedbackToken = feedback.token;
        // 某些无头环境不会触发 onfinish，兜底定时器确保一次性反馈结束后立即清理图形。
        this.feedbackCleanupTimer = setTimeout(cleanup, style.duration + 60);
      } else {
        // 尚未挂载到时间轴（构造期 super() 阶段），先隐藏以免残留静态高亮，等 onCreate 正式播放。
        this.upsert('feedback-ring', 'rect', false, container);
        this.upsert('feedback-wash', 'rect', false, container);
      }
    } catch {
      cleanup();
    }
  }

  private drawStatusMarker(
    container: any,
    glyph: string,
    cx: number,
    cy: number,
    r: number,
    fg: string,
    spinSpeed: number,
    animating: boolean
  ): void {
    this.upsert('status-dot', 'circle', false, container);
    this.upsert('status-glyph', 'path', false, container);

    const spec = computeStatusRingSpec({ glyph, r, fg, spinSpeed, animating });

    this.upsert(
      'status-track',
      'circle',
      {
        cx,
        cy,
        r,
        fill: 'none',
        stroke: spec.trackStroke,
        lineWidth: spec.trackLineWidth,
        pointerEvents: 'none',
      },
      container
    );

    if (spec.showCenterSquare) {
      const side = Math.max(2.6, r * 0.92);
      this.upsert(
        'status-center',
        'rect',
        {
          x: cx - side / 2,
          y: cy - side / 2,
          width: side,
          height: side,
          radius: side * 0.24,
          fill: fg,
          pointerEvents: 'none',
        },
        container
      );
    } else {
      this.upsert('status-center', 'rect', false, container);
    }

    this.upsert(
      'status-paused-dot',
      'circle',
      spec.showPausedDot
        ? {
            cx,
            cy,
            r: Math.max(1.0, r * 0.34),
            fill: hexAlpha(fg, 0.94),
            pointerEvents: 'none',
          }
        : false,
      container
    );

    const spinKey = `${spec.glyph}|${cx.toFixed(2)}|${cy.toFixed(2)}|${r.toFixed(2)}|${spec.spinDuration}`;
    const keepSpinning = Boolean(
      animating && spec.showArc && !spec.isFullRing && this.spinAnim && this.spinAnimKey === spinKey
    );

    if (spec.showArc) {
      const arcAttrs: Record<string, unknown> = {
        cx,
        cy,
        r,
        fill: 'none',
        stroke: spec.stroke,
        lineWidth: spec.lineWidth,
        lineCap: 'round',
        lineDash: spec.isFullRing ? [] : [spec.arcLen, spec.gapLen],
        pointerEvents: 'none',
      };
      if (!keepSpinning) {
        arcAttrs.lineDashOffset = spec.startOffset;
      }
      const arcShape = this.upsert('status-arc', 'circle', arcAttrs, container) as
        | UpsertShape
        | undefined;
      this.syncSpinAnimation(
        arcShape,
        animating && !spec.isFullRing,
        spec.startOffset,
        spec.circ,
        spec.spinDuration,
        spinKey
      );
    } else {
      this.stopSpinAnimation();
      this.upsert('status-arc', 'circle', false, container);
    }
  }

  private syncSpinAnimation(
    shape: UpsertShape | undefined,
    animating: boolean,
    startOffset: number,
    circ: number,
    duration: number,
    key: string
  ): void {
    if (!animating || !shape || typeof shape.animate !== 'function') {
      this.stopSpinAnimation();
      return;
    }
    if (this.spinAnim && this.spinAnimKey === key) {
      return;
    }
    this.stopSpinAnimation();
    try {
      this.spinAnim = shape.animate(
        [{ lineDashOffset: startOffset }, { lineDashOffset: startOffset - circ }],
        { duration, iterations: Infinity, easing: 'linear' }
      );
      this.spinAnimKey = this.spinAnim ? key : '';
    } catch {
      this.spinAnim = null;
      this.spinAnimKey = '';
    }
  }

  private hideStatusMarkerShapes(container: any): void {
    this.upsert('status-track', 'circle', false, container);
    this.upsert('status-arc', 'circle', false, container);
    this.upsert('status-center', 'rect', false, container);
    this.upsert('status-paused-dot', 'circle', false, container);
    this.upsert('status-dot', 'circle', false, container);
    this.upsert('status-glyph', 'path', false, container);
  }

  private hideDetailShapes(container: any): void {
    this.upsert('header-divider', 'path', false, container);
    this.upsert('header-pill', 'rect', false, container);
    this.upsert('header-pill-text', 'text', false, container);
    this.upsert('header-meta', 'text', false, container);
    this.upsert('card-title', 'text', false, container);
    this.upsert('model-chip-bg', 'rect', false, container);
    this.upsert('model-chip-text', 'text', false, container);
    this.upsert('effort-chip-bg', 'rect', false, container);
    this.upsert('effort-chip-text', 'text', false, container);
    this.upsert('card-preview', 'text', false, container);
  }

  public destroy(): void {
    this.isDestroyed = true;
    this.stopSpinAnimation();
    this.stopBreathingAnimation();
    this.stopFeedbackAnimations();
    super.destroy();
  }
}

let nodeRegistered = false;

export function ensureManyAgentNodeRegistered(): void {
  if (nodeRegistered) return;
  register(ExtensionCategory.NODE, MANYAGENT_NODE_TYPE, ManyAgentCardNode);
  nodeRegistered = true;
}
