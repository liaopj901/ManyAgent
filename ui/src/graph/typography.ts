import { CARD_W, COLUMN_GAP, DEFAULT_FONT_FAMILY } from './constants';
import type { ColumnStageStat, GraphNodeRecord } from './types';

interface TextMeasurer {
  measure(fontSpec: string, text: string): number;
}

const widthCache = new Map<string, number>();
const fitCache = new Map<string, string>();
let canvasMeasurer: CanvasRenderingContext2D | null | undefined;

function getCanvasCtx(): CanvasRenderingContext2D | null {
  if (canvasMeasurer !== undefined) return canvasMeasurer;
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
    canvasMeasurer = null;
    return null;
  }
  try {
    const canvas = document.createElement('canvas');
    canvasMeasurer = canvas.getContext('2d');
  } catch {
    canvasMeasurer = null;
  }
  return canvasMeasurer;
}

/**
 * Fallback deterministic character-width estimator for headless/Node environments
 * (e.g. unit tests without canvas) matching Go's chipTextWidth CJK/ASCII ratio.
 */
export function estimateTextWidthFallback(text: string, fontSizePx: number, bold: boolean): number {
  const scale = fontSizePx / 11;
  const weightBoost = bold ? 1.05 : 1.0;
  let units = 0;
  for (let i = 0; i < text.length; i++) {
    const cp = text.codePointAt(i) ?? 0;
    if (cp > 0xffff) i++;
    if (cp >= 0x2e80) {
      units += 11;
    } else if (cp === 0x20 || cp === 0xb7) {
      units += 3.5;
    } else if ((cp >= 0x41 && cp <= 0x5a) || cp === 0x5f) {
      units += 6.8;
    } else {
      units += 6.0;
    }
  }
  return units * scale * weightBoost;
}

function parseFontSpec(fontSpec: string): { size: number; bold: boolean } {
  const sizeMatch = /(\d+(?:\.\d+)?)px/.exec(fontSpec);
  const size = sizeMatch ? Number.parseFloat(sizeMatch[1]) : 11;
  const bold = /\b(600|700|800|bold)\b/i.test(fontSpec);
  return { size: Number.isFinite(size) && size > 0 ? size : 11, bold };
}

export function measureTextWidth(fontSpec: string, text: string, measurer?: TextMeasurer): number {
  if (!text) return 0;
  if (measurer) return measurer.measure(fontSpec, text);

  const key = `${fontSpec}|${text}`;
  const hit = widthCache.get(key);
  if (hit !== undefined) return hit;

  const ctx = getCanvasCtx();
  let width: number;
  if (ctx) {
    ctx.font = fontSpec;
    width = ctx.measureText(text).width;
  } else {
    const { size, bold } = parseFontSpec(fontSpec);
    width = estimateTextWidthFallback(text, size, bold);
  }

  if (widthCache.size > 4096) widthCache.clear();
  widthCache.set(key, width);
  return width;
}

/**
 * Truncates text with single-character ellipsis (`…`) using binary search so long Chinese
 * strings, model IDs, and previews never overflow card or chip bounds.
 */
export function fitTextToWidth(
  fontSpec: string,
  text: string,
  maxWidth: number,
  measurer?: TextMeasurer
): string {
  if (!text || maxWidth <= 4) return '';

  const cacheable = !measurer;
  const bucket = Math.floor(maxWidth);
  const key = `${fontSpec}|${bucket}|${text}`;
  if (cacheable) {
    const hit = fitCache.get(key);
    if (hit !== undefined) return hit;
  }

  const safeMax = Math.max(0, maxWidth - 0.5);
  if (measureTextWidth(fontSpec, text, measurer) <= safeMax) {
    if (cacheable) {
      if (fitCache.size > 4096) fitCache.clear();
      fitCache.set(key, text);
    }
    return text;
  }

  const ellipsis = '…';
  const ellW = measureTextWidth(fontSpec, ellipsis, measurer);
  if (safeMax <= ellW) {
    if (cacheable) fitCache.set(key, '');
    return '';
  }

  const chars = Array.from(text);
  let lo = 0;
  let hi = chars.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    const candidate = chars.slice(0, mid).join('');
    if (measureTextWidth(fontSpec, candidate, measurer) + ellW <= safeMax) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  const result = lo > 0 ? chars.slice(0, lo).join('') + ellipsis : '';
  if (cacheable) {
    if (fitCache.size > 4096) fitCache.clear();
    fitCache.set(key, result);
  }
  return result;
}

/**
 * Snaps a world-space font size to whole physical pixels on high-DPI displays so
 * DirectWrite / Canvas text stays crisp under non-integer zoom & Windows scaling (125%, 150%).
 */
export function snapFontSizeForDpr(baseWorldPx: number, scale: number, dpr: number): number {
  const safeDpr = Math.max(1, Number.isFinite(dpr) ? dpr : 1);
  const safeScale = Math.max(0.03, Number.isFinite(scale) ? scale : 1);
  const devPx = Math.max(6, Math.round(baseWorldPx * safeScale * safeDpr));
  return devPx / safeDpr;
}

export interface ChipRowLayout {
  showRow: boolean;
  modelX: number;
  modelW: number;
  modelText: string;
  effortX: number;
  effortW: number;
  effortText: string;
}

/**
 * Allocates horizontal widths for the Model + Thinking Effort chip row inside a card.
 * The effort chip ALWAYS reserves its full width first so long model identifiers never squeeze it out.
 */
export function computeChipRowLayout(
  node: Pick<GraphNodeRecord, 'model' | 'sub' | 'effortChip'>,
  contentW = CARD_W - 20,
  padX = 10,
  fontFamily = DEFAULT_FONT_FAMILY,
  measurer?: TextMeasurer
): ChipRowLayout {
  const hasModel = Boolean(node.model || node.sub);
  const hasEffort = Boolean(node.effortChip);
  if (!hasModel && !hasEffort) {
    return {
      showRow: false,
      modelX: padX,
      modelW: 0,
      modelText: '',
      effortX: padX,
      effortW: 0,
      effortText: '',
    };
  }

  const gap = 6;
  const effortFont = `700 10px ${fontFamily}`;
  const modelFont = `400 10.6px ${fontFamily}`;

  let effortW = 0;
  let modelW = contentW;

  if (hasEffort) {
    const measured = Math.ceil(measureTextWidth(effortFont, node.effortChip, measurer)) + 14;
    effortW = Math.min(contentW, Math.max(52, measured));
    modelW = contentW - effortW - gap;
    if (modelW < 18) {
      modelW = 0;
    }
  }

  const rawModel = node.model || node.sub || '';
  const modelText =
    modelW > 0 && rawModel
      ? fitTextToWidth(modelFont, rawModel, Math.max(0, modelW - 12), measurer)
      : '';
  const effortText =
    effortW > 0 && hasEffort
      ? fitTextToWidth(effortFont, node.effortChip, Math.max(0, effortW - 8), measurer)
      : '';

  return {
    showRow: Boolean(modelText || effortText),
    modelX: padX,
    modelW: modelText ? modelW : 0,
    modelText,
    effortX: padX + contentW - effortW,
    effortW: effortText ? effortW : 0,
    effortText,
  };
}

export interface ColumnPillLayout {
  text: string;
  width: number;
  height: number;
}

/**
 * Selects the longest stage pill title that fits inside the column budget
 * (`longTitle -> shortTitle -> minTitle`).
 */
export function computeColumnPillLayout(
  col: ColumnStageStat,
  fontFamily = DEFAULT_FONT_FAMILY,
  measurer?: TextMeasurer
): ColumnPillLayout {
  const fontSpec = `700 11px ${fontFamily}`;
  const maxW = Math.min(256, COLUMN_GAP - 22);
  const extraPad = 28;

  let text = col.longTitle;
  let pw = Math.ceil(measureTextWidth(fontSpec, text, measurer)) + extraPad;
  if (pw > maxW) {
    text = col.shortTitle;
    pw = Math.ceil(measureTextWidth(fontSpec, text, measurer)) + extraPad;
  }
  if (pw > maxW) {
    text = col.minTitle;
    pw = Math.ceil(measureTextWidth(fontSpec, text, measurer)) + extraPad;
  }

  const width = Math.min(maxW, Math.max(76, pw));
  const fitted = fitTextToWidth(fontSpec, text, Math.max(4, width - 24), measurer);
  return {
    text: fitted,
    width,
    height: 22,
  };
}

export function clearTypographyCaches(): void {
  widthCache.clear();
  fitCache.clear();
}
