import { describe, expect, it } from 'vitest';
import { CARD_W, formatZoomPercent, resolveGraphTheme } from '../constants';
import { computeColumnStageStats } from '../state';
import {
  computeChipRowLayout,
  computeColumnPillLayout,
  fitTextToWidth,
  measureTextWidth,
  snapFontSizeForDpr,
} from '../typography';
import { makeNode } from '../fixtures';

describe('typography, long Chinese truncation, high-DPI snapping, and chip reservation', () => {
  it('reserves thinking effort chip width first so ultra-long model names never squeeze it out', () => {
    const contentW = CARD_W - 20;
    const layout = computeChipRowLayout({
      model: 'gpt-5.3-codex-enterprise-preview-20261203-super-long-identifier',
      sub: 'Codex CLI · gpt-5.3-codex',
      effortChip: '思考 xhigh',
    });

    expect(layout.showRow).toBe(true);
    expect(layout.effortW).toBeGreaterThanOrEqual(52);
    expect(layout.effortText).toBe('思考 xhigh');
    expect(layout.modelW).toBeGreaterThan(0);
    expect(layout.modelX + layout.modelW).toBeLessThan(layout.effortX);
    expect(layout.effortX + layout.effortW).toBeLessThanOrEqual(10 + contentW);
    expect(layout.modelText.endsWith('…')).toBe(true);
  });

  it('truncates long Chinese task titles within card width without overflow', () => {
    const longChinese =
      '在隔离工作区完成支付渠道迁移、回滚脚本校验、长中文路径兼容与多附件上下文传递验收';
    const font = '700 12.5px "Microsoft YaHei UI", sans-serif';
    const maxW = CARD_W - 20;
    const fitted = fitTextToWidth(font, longChinese, maxW);

    expect(fitted.endsWith('…')).toBe(true);
    expect(measureTextWidth(font, fitted)).toBeLessThanOrEqual(maxW);
  });

  it('snaps non-integer zoom & Windows high-DPI (125%, 150%) font sizes to physical pixel multiples', () => {
    const css125 = snapFontSizeForDpr(12.5, 0.83, 1.25);
    expect(Math.round(css125 * 1.25)).toBeCloseTo(css125 * 1.25, 6);

    const css150 = snapFontSizeForDpr(11, 1.17, 1.5);
    expect(Math.round(css150 * 1.5)).toBeCloseTo(css150 * 1.5, 6);

    expect(formatZoomPercent(1.246)).toBe('125%');
    expect(formatZoomPercent(0.554)).toBe('55%');
  });

  it('builds column stage pills with active/stopping/replay counts and progressive shortening', () => {
    const nodes = [
      makeNode({ id: 'root', col: 0, kind: 'root', title: '本机调度' }),
      makeNode({ id: 'job/1', col: 1, row: 0, kind: 'job', runState: 'running', active: true, title: 'j1' }),
      makeNode({ id: 'job/2', col: 1, row: 1, kind: 'job', runState: 'stopping', active: true, title: 'j2' }),
      makeNode({ id: 'result/3', col: 2, row: 0, kind: 'result', runState: 'returned', title: 'result.md' }),
    ];

    const liveCols = computeColumnStageStats(nodes, false);
    expect(liveCols.map((c) => c.col)).toEqual([0, 1, 2]);
    expect(liveCols[0].longTitle).toContain('调度入口');
    expect(liveCols[1].longTitle).toContain('第 1 层派单');
    expect(liveCols[1].longTitle).toContain('1 执行中 · 1 停止中');
    expect(liveCols[2].longTitle).toContain('产物与交互');

    const replayCols = computeColumnStageStats(nodes, true);
    expect(replayCols[1].longTitle).toContain('1 回放执行中');

    const pill = computeColumnPillLayout(liveCols[1]);
    expect(pill.width).toBeGreaterThanOrEqual(76);
    expect(pill.width).toBeLessThanOrEqual(256);
    expect(pill.text.length).toBeGreaterThan(0);
  });

  it('adapts workbench shell GraphTheme cleanly into internal theme tokens', () => {
    const resolved = resolveGraphTheme({
      fontFamily: '"Microsoft YaHei UI", sans-serif',
      fontSize: { nodeTitle: 13, nodeMeta: 11, nodePreview: 12, badge: 11, edge: 11 },
      tone: {
        text: '#0f172a',
        muted: '#64748b',
        border: '#dbe4ea',
        surface: '#ffffff',
        canvas: '#f8fafc',
        grid: '#e8eef3',
        selection: '#12675a',
        edge: '#9aabb8',
        edgeActive: '#12675a',
      },
      status: { failed: '#b91c1c' },
    });

    expect(resolved.canvasBg).toBe('#f8fafc');
    expect(resolved.dotColor).toBe('#e8eef3');
    expect(resolved.edgeErrorColor).toBe('#b91c1c');
    expect(resolved.edgeIncomingColor).toBe('#12675a');
  });
});
