import { BaseEdge, ExtensionCategory, register } from '@antv/g6';
import {
  DEFAULT_GRAPH_THEME,
  MANYAGENT_EDGE_TYPE,
  OVERVIEW_MODE_SCALE,
  hexAlpha,
  resolveMotionSpec,
} from './constants';
import {
  arrowLengthFor,
  buildChevronPath,
  buildDartArrowPath,
  buildPausedChevronPaths,
  buildTruncatedStrokePath,
  findClearChevronS,
  pointAtLen,
  type PathArray,
} from './routing';
import type { G6EdgePayload } from './state';

type GAnimationHandle = {
  cancel?: () => void;
};

type UpsertShape = {
  animate?: (
    keyframes: Array<Record<string, unknown>>,
    options: Record<string, unknown>
  ) => GAnimationHandle | null;
};

export interface RoutedEdgeAttributes {
  maData?: G6EdgePayload['data'];
  [key: string]: unknown;
}

export interface EdgeFlowLayerSpec {
  name: 'flow-glow' | 'flow-tail-far' | 'flow-tail-mid' | 'flow-tail-core' | 'flow-head' | 'flow-glint';
  stroke: string;
  lineWidth: number;
  dashLen: number;
  /** 初始 lineDashOffset，使各分层的前沿精确对齐在运动亮头位置。 */
  startOffset: number;
  zIndex: number;
}

export interface EdgeFlowPlan {
  active: boolean;
  dashCycle: number;
  duration: number;
  layers: EdgeFlowLayerSpec[];
}

const FLOW_LAYER_NAMES: ReadonlyArray<EdgeFlowLayerSpec['name']> = [
  'flow-glow',
  'flow-tail-far',
  'flow-tail-mid',
  'flow-tail-core',
  'flow-head',
  'flow-glint',
];

/**
 * 计算活跃入边的分层传输流光方案：
 * 各层共用同一路由、同一周期与流速，通过 startOffset 使亮头、近头亮尾、中尾、远淡尾与柔光
 * 在前缘精确对齐，匀速过弯并在箭头基部前收束。
 */
export function computeEdgeFlowPlan(params: {
  active: boolean;
  animating: boolean;
  span: number;
  scale: number;
  baseWidth: number;
  dimmed: boolean;
  replay: boolean;
  spec: ReturnType<typeof resolveMotionSpec>;
}): EdgeFlowPlan {
  if (!params.active || !params.animating || params.span < 10) {
    return { active: false, dashCycle: 0, duration: 0, layers: [] };
  }

  const stride = 112;
  const tailLen = Math.min(stride * 0.44, params.span * 0.72, 42);
  if (tailLen < 4) {
    return { active: false, dashCycle: 0, duration: 0, layers: [] };
  }

  // 短竖向同列边（约 26px）使用更紧凑的循环步距，保证短连线上也能及时看到光点流动。
  const dashCycle =
    params.span < 48 ? Math.max(tailLen + 14, params.span + tailLen) : Math.max(tailLen + 24, stride);
  const speed = Math.max(16, params.spec.flowSpeed || 84);
  const duration = Math.max(250, Math.round((dashCycle / speed) * 1000));
  const flowDim = params.dimmed ? 0.45 : 1.0;
  const subdued = Boolean(params.spec.subdued);
  const isReplay = Boolean(params.replay);
  // 实时钴蓝最清晰，停止中琥珀克制减速，回放靛色保持较弱强度。
  const peak = (subdued ? 0.74 : isReplay ? 0.66 : 0.96) * flowDim;

  // 小倍率概览下省略外晕与微弱尾层，仅保留清晰可读的定向亮头与短核尾。
  if (params.scale < OVERVIEW_MODE_SCALE) {
    const coreLen = Math.max(6, tailLen * 0.52);
    const headLen = Math.max(1.2, params.baseWidth * 0.55);
    return {
      active: true,
      dashCycle,
      duration,
      layers: [
        {
          name: 'flow-tail-core',
          stroke: hexAlpha(params.spec.flowColor, peak * 0.86),
          lineWidth: Math.max(2.0, params.baseWidth + 0.5),
          dashLen: coreLen,
          startOffset: coreLen,
          zIndex: 6,
        },
        {
          name: 'flow-head',
          stroke: hexAlpha(params.spec.flowHead, Math.min(1, peak * 0.98)),
          lineWidth: Math.max(2.6, params.baseWidth + 1.2),
          dashLen: headLen,
          startOffset: headLen,
          zIndex: 7,
        },
      ],
    };
  }

  const layers: EdgeFlowLayerSpec[] = [];
  const glowLen = Math.max(5, tailLen * 0.56);
  const midLen = Math.max(4, tailLen * 0.62);
  const coreLen = Math.max(3, tailLen * 0.28);
  const headLen = 1.1;

  if (!subdued) {
    layers.push({
      name: 'flow-glow',
      stroke: hexAlpha(params.spec.flowGlow, (isReplay ? 0.16 : 0.28) * flowDim),
      lineWidth: params.baseWidth + (isReplay ? 2.2 : 3.2),
      dashLen: glowLen,
      startOffset: glowLen,
      zIndex: 4,
    });
  }

  layers.push(
    {
      name: 'flow-tail-far',
      stroke: hexAlpha(params.spec.flowColor, peak * 0.24),
      lineWidth: Math.max(1.15, params.baseWidth * 0.85),
      dashLen: tailLen,
      startOffset: tailLen,
      zIndex: 5,
    },
    {
      name: 'flow-tail-mid',
      stroke: hexAlpha(params.spec.flowColor, peak * 0.46),
      lineWidth: Math.max(1.55, params.baseWidth + 0.25),
      dashLen: midLen,
      startOffset: midLen,
      zIndex: 5,
    },
    {
      name: 'flow-tail-core',
      stroke: hexAlpha(params.spec.flowColor, peak * 0.84),
      lineWidth: Math.max(1.95, params.baseWidth + 0.6),
      dashLen: coreLen,
      startOffset: coreLen,
      zIndex: 6,
    },
    {
      name: 'flow-head',
      stroke: hexAlpha(params.spec.flowHead, Math.min(1, peak * 1.02)),
      lineWidth: isReplay
        ? Math.max(2.9, params.baseWidth + 1.45)
        : subdued
          ? Math.max(2.8, params.baseWidth + 1.35)
          : Math.max(3.6, params.baseWidth + 2.1),
      dashLen: headLen,
      startOffset: headLen,
      zIndex: 7,
    }
  );

  // 实时执行中在常规倍率以上叠加亮头高光芯，增强数据包移动感。
  if (!subdued && !isReplay && params.scale >= 0.4) {
    const glintLen = 0.35;
    layers.push({
      name: 'flow-glint',
      stroke: hexAlpha(params.spec.flowGlint, 0.92 * flowDim),
      lineWidth: 1.65,
      dashLen: glintLen,
      // 与 flow-head（覆盖 [d - 1.1, d]，中心 d - 0.55）保持同心。
      startOffset: 0.725,
      zIndex: 7,
    });
  }

  return {
    active: true,
    dashCycle,
    duration,
    layers,
  };
}

/**
 * Custom AntV G6 v5 BaseEdge consuming precomputed zero-collision orthogonal rounded routes.
 * Guarantees that:
 * 1. Main stroke, background halo, dart arrowhead, directional chevrons, hit-area, and
 *    active layered comet flow all travel along the EXACT same routed path.
 * 2. Active edges smoothly animate when running, switch to crisp static chevrons when paused
 *    or under prefers-reduced-motion, and cancel all animations immediately on pause/end/destroy.
 */
export class ManyAgentRoutedEdge extends BaseEdge {
  // 不使用类字段初始化器：tsconfig 启用了 useDefineForClassFields，G6 在 super() 内会提前调用 render()，
  // 若带初始化器不仅会在构造期为 undefined，还会在 super() 返回后覆盖 render() 写入的句柄。
  private flowAnims?: GAnimationHandle[];
  private flowAnimKey?: string;

  private stopFlowAnimations(): void {
    const anims = this.flowAnims;
    if (anims) {
      for (let i = 0; i < anims.length; i++) {
        const anim = anims[i];
        if (anim && typeof anim.cancel === 'function') {
          try {
            anim.cancel();
          } catch {
            // Ignore already-cancelled animations during teardown.
          }
        }
      }
    }
    this.flowAnims = [];
    this.flowAnimKey = '';
  }

  // G6 构造元素时先于 appendChild 调用 render()，此时尚未挂入 Canvas 时间轴；
  // onCreate 在挂载后触发，补一次 render() 启动初始流光动画。
  public onCreate(): void {
    this.render(this.parsedAttributes, this);
  }

  private hideFlowShapes(container: any): void {
    for (let i = 0; i < FLOW_LAYER_NAMES.length; i++) {
      this.upsert(FLOW_LAYER_NAMES[i], 'path', false, container);
    }
  }

  protected getKeyPath(attributes: any): any {
    const maData = (attributes as RoutedEdgeAttributes)?.maData;
    const route = maData?.route;
    if (route && route.strokePath.length >= 2) {
      const visual = maData.visual;
      const arrowLen = arrowLengthFor(visual.width, visual.arrowScale);
      const arrowCore = 0.9 * arrowLen;
      return buildTruncatedStrokePath(route.fullPath, route, Math.max(0, arrowCore - 0.6));
    }

    const [sourcePoint, targetPoint] = this.getEndpoints(attributes);
    return [
      ['M', sourcePoint[0], sourcePoint[1]],
      ['L', targetPoint[0], targetPoint[1]],
    ] as PathArray;
  }

  protected getKeyStyle(attributes: any): any {
    const base = super.getKeyStyle(attributes);
    const maData = (attributes as RoutedEdgeAttributes)?.maData;
    const visual = maData?.visual;

    return {
      ...base,
      stroke: visual ? hexAlpha(visual.strokeColor, visual.alpha) : '#94a3b8',
      lineWidth: visual ? visual.width : 1.15,
      lineCap: 'round',
      lineJoin: 'round',
      fill: 'none',
      endArrow: false,
      startArrow: false,
      cursor: 'pointer',
    };
  }

  public render(attributes: any = this.parsedAttributes, container: any = this): void {
    super.render(attributes, container);

    const maData = (attributes as RoutedEdgeAttributes)?.maData;
    const route = maData?.route;
    const visual = maData?.visual;
    const record = maData?.record;
    if (!route || !visual || !record || route.pts.length < 2) {
      this.stopFlowAnimations();
      return;
    }

    const theme = maData.theme ?? DEFAULT_GRAPH_THEME;
    const scale = Number.isFinite(maData.scale) && maData.scale > 0 ? maData.scale : 1;
    const animating = Boolean(maData.animating && record.active);
    const arrowLen = arrowLengthFor(visual.width, visual.arrowScale);
    const arrowCore = 0.9 * arrowLen;
    const stopLen = Math.max(1, route.totalLen - arrowCore + 0.6);
    const strokePath = buildTruncatedStrokePath(route.fullPath, route, Math.max(0, arrowCore - 0.6));

    // 1. Wide invisible hit-testing path along the EXACT routed centerline (easy pointer hit in dense handoffs).
    const hitWidth = Math.max(10, Math.min(18, 11 / Math.max(scale, 0.45)));
    this.upsert(
      'hit-area',
      'path',
      {
        d: route.fullPath,
        fill: 'none',
        stroke: 'rgba(0,0,0,0.001)',
        lineWidth: hitWidth,
        lineCap: 'round',
        lineJoin: 'round',
        cursor: 'pointer',
        zIndex: -2,
      },
      container
    );

    // 2. Background halo casing for cross-column & focused edges so crossings remain legible.
    this.upsert(
      'edge-halo',
      'path',
      visual.halo && !visual.dimmed
        ? {
            d: strokePath,
            fill: 'none',
            stroke: hexAlpha(theme.edgeHaloColor, visual.elevated ? 0.94 : 0.88),
            lineWidth: visual.width + (visual.elevated ? 3.2 : 2.4),
            lineCap: 'round',
            lineJoin: 'round',
            pointerEvents: 'none',
            zIndex: -1,
          }
        : false,
      container
    );

    // 3. Source port anchor dot (hollow ring when focused, compact dot otherwise).
    // 置于流光层上方，使流光自然从端口发出。
    const showDot = visual.showSourceDot && scale >= (visual.sourceDotRing ? 0.3 : 0.42);
    this.upsert(
      'source-dot',
      'circle',
      showDot
        ? visual.sourceDotRing
          ? {
              cx: route.startPt.x,
              cy: route.startPt.y,
              r: Math.max(2.5, visual.width * 1.15),
              fill: theme.surfaceBg,
              stroke: hexAlpha(visual.strokeColor, visual.alpha),
              lineWidth: Math.max(1.25, visual.width * 0.7),
              pointerEvents: 'none',
              zIndex: 8,
            }
          : {
              cx: route.startPt.x,
              cy: route.startPt.y,
              r: 1.8,
              fill: hexAlpha(visual.strokeColor, Math.min(1, visual.alpha + 0.15)),
              stroke: 'none',
              pointerEvents: 'none',
              zIndex: 8,
            }
        : false,
      container
    );

    // 箭头沿路径末段进入卡片，同列交接可从顶边或底边进入；层级高于流光，令流光在箭头前自然收束。
    const arrowPath = buildDartArrowPath(
      route.arrowTip.x,
      route.arrowTip.y,
      route.arrowAngle,
      arrowLen
    );
    const arrowColor = hexAlpha(visual.strokeColor, visual.alpha);
    this.upsert(
      'dart-arrow',
      'path',
      {
        d: arrowPath,
        fill: arrowColor,
        stroke: arrowColor,
        lineWidth: Math.max(0.8, visual.width * 0.75),
        lineJoin: 'miter',
        pointerEvents: 'none',
        zIndex: 8,
      },
      container
    );

    // 聚焦单条连线或暂停运行时才加方向标记，密集分支共用末端箭头表达流向。
    const startPad = 2;
    const endS = Math.max(startPad, route.totalLen - arrowCore);
    const span = endS - startPad;
    const spec = resolveMotionSpec(record.spec);
    const flowDim = visual.dimmed ? 0.45 : 1.0;

    let chevronPath: PathArray = [];
    let chevronColor = visual.strokeColor;
    let chevronAlpha = 0.88;

    if (record.active && !animating) {
      if (span >= 40 && scale >= 0.22) {
        chevronPath = buildPausedChevronPaths(route, startPad, endS);
        chevronColor = spec.flowColor;
        chevronAlpha = 0.88 * flowDim;
      }
    } else if (visual.showTraceChevrons && !record.active && scale >= 0.28) {
      const usable = stopLen - 16;
      if (usable >= 90) {
        const count = usable >= 460 ? 3 : usable >= 220 ? 2 : 1;
        for (let c = 1; c <= count; c++) {
          const desired = 12 + (usable * c) / (count + 1);
          const s = findClearChevronS(route, desired, 14, stopLen - 12);
          if (s > 0) {
            chevronPath.push(...buildChevronPath(pointAtLen(route, s)));
          }
        }
      }
    }

    this.upsert(
      'trace-chevrons',
      'path',
      chevronPath.length > 0
        ? {
            d: chevronPath,
            fill: 'none',
            stroke: hexAlpha(chevronColor, chevronAlpha),
            lineWidth: 1.5,
            lineCap: 'round',
            lineJoin: 'round',
            pointerEvents: 'none',
            zIndex: 4,
          }
        : false,
      container
    );

    // 6. Active layered comet flow along the exact routed path, terminating cleanly before arrowhead.
    const isReplay = Boolean(maData.replay);
    const flowPlan = computeEdgeFlowPlan({
      active: record.active,
      animating,
      span,
      scale,
      baseWidth: visual.width,
      dimmed: visual.dimmed,
      replay: isReplay,
      spec,
    });

    if (flowPlan.active && flowPlan.layers.length > 0) {
      // 流光路径比主描边再略提前收止，避免亮头与柔光圆帽越过箭头基部。
      const flowPath = buildTruncatedStrokePath(route.fullPath, route, Math.max(0, arrowCore + 1.4));
      const scaleTier = scale < OVERVIEW_MODE_SCALE ? 'ov' : scale >= 0.4 ? 'hi' : 'mid';
      const animKey = `${route.totalLen.toFixed(1)}|${flowPlan.dashCycle.toFixed(1)}|${flowPlan.duration}|${spec.subdued ? 1 : 0}|${isReplay ? 1 : 0}|${scaleTier}`;
      const needsRestart = !this.flowAnims || this.flowAnims.length === 0 || this.flowAnimKey !== animKey;

      const activeLayerNames = new Set(flowPlan.layers.map((layer) => layer.name));
      for (let i = 0; i < FLOW_LAYER_NAMES.length; i++) {
        const name = FLOW_LAYER_NAMES[i];
        if (!activeLayerNames.has(name)) {
          this.upsert(name, 'path', false, container);
        }
      }

      const targets: Array<{ shape: UpsertShape; layer: EdgeFlowLayerSpec }> = [];
      for (let i = 0; i < flowPlan.layers.length; i++) {
        const layer = flowPlan.layers[i];
        const gapLen = Math.max(1, flowPlan.dashCycle - layer.dashLen);
        const shapeAttrs: Record<string, unknown> = {
          d: flowPath,
          fill: 'none',
          stroke: layer.stroke,
          lineWidth: layer.lineWidth,
          lineCap: 'round',
          lineJoin: 'round',
          lineDash: [layer.dashLen, gapLen],
          pointerEvents: 'none',
          zIndex: layer.zIndex,
        };
        // 仅在首次创建或需重启时重置偏移，避免悬停/选中刷新时打断正在进行的相位。
        if (needsRestart) {
          shapeAttrs.lineDashOffset = layer.startOffset;
        }
        const shape = this.upsert(layer.name, 'path', shapeAttrs, container) as UpsertShape | undefined;
        if (shape) {
          targets.push({ shape, layer });
        }
      }

      this.syncFlowAnimations(targets, flowPlan.dashCycle, flowPlan.duration, animKey);
    } else {
      this.stopFlowAnimations();
      this.hideFlowShapes(container);
    }
  }

  private syncFlowAnimations(
    targets: Array<{ shape: UpsertShape; layer: EdgeFlowLayerSpec }>,
    dashCycle: number,
    duration: number,
    key: string
  ): void {
    if (targets.length === 0) {
      this.stopFlowAnimations();
      return;
    }
    if (this.flowAnims && this.flowAnims.length > 0 && this.flowAnimKey === key) {
      return;
    }
    this.stopFlowAnimations();
    try {
      const handles: GAnimationHandle[] = [];
      for (let i = 0; i < targets.length; i++) {
        const { shape, layer } = targets[i];
        if (typeof shape.animate !== 'function') continue;
        const handle = shape.animate(
          [
            { lineDashOffset: layer.startOffset },
            { lineDashOffset: layer.startOffset - dashCycle },
          ],
          { duration, iterations: Infinity, easing: 'linear' }
        );
        if (handle) {
          handles.push(handle);
        }
      }
      this.flowAnims = handles;
      this.flowAnimKey = handles.length > 0 ? key : '';
    } catch {
      this.stopFlowAnimations();
    }
  }

  public destroy(): void {
    this.stopFlowAnimations();
    super.destroy();
  }
}

let edgeRegistered = false;

export function ensureManyAgentEdgeRegistered(): void {
  if (edgeRegistered) return;
  register(ExtensionCategory.EDGE, MANYAGENT_EDGE_TYPE, ManyAgentRoutedEdge);
  edgeRegistered = true;
}
