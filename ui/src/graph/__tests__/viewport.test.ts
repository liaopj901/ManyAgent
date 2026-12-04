import { describe, expect, it } from 'vitest';
import { buildParallelCrossColumnScenario } from '../fixtures';
import { computeSceneBounds } from '../state';
import {
  ViewportMemory,
  computeFitViewport,
  computeLocateViewport,
  computeMinimapTransform,
  computeOpenSceneViewport,
  computePannedCenter,
  computeResizePreservedViewport,
  computeZoomScale,
  minimapPointToWorld,
  normalizeWheelDelta,
  resolveWheelGesture,
  shouldShowMinimap,
  viewportToWorldPoint,
  worldBoundsToMinimapViewportRect,
  worldToViewportPoint,
} from '../viewport';

describe('viewport preservation, per-source memory, and minimap geometry', () => {
  it('opens wide workflows at 100% readable scale and restores saved viewport on A -> B -> A switch', () => {
    const memory = new ViewportMemory();
    const wide = buildParallelCrossColumnScenario('conv-a');
    const boundsA = computeSceneBounds(wide.patch.upsertNodes ?? [])!;

    // First visit to wide workflow conv-a in 1120x720 window opens at 100% readable scale.
    const initA = computeOpenSceneViewport('conv-a', boundsA, 1120, 720, memory);
    expect(initA.scale).toBeCloseTo(1.0, 4);

    // User zooms to 132% and pans.
    const zoomedA = {
      scale: computeZoomScale(initA.scale, 1.32),
      centerX: initA.centerX + 180,
      centerY: initA.centerY + 45,
    };
    memory.save('conv-a', zoomedA);

    // Switch to conv-b: opens cleanly at its own initial view.
    const boundsB = { minX: 0, minY: 0, maxX: 600, maxY: 220, width: 600, height: 220 };
    const initB = computeOpenSceneViewport('conv-b', boundsB, 1120, 720, memory);
    expect(initB.scale).toBeCloseTo(1.15, 2);
    memory.save('conv-b', initB);

    // Switch back to conv-a: restores exact saved zoom & center!
    const restoredA = computeOpenSceneViewport('conv-a', boundsA, 1120, 720, memory);
    expect(restoredA.scale).toBeCloseTo(1.32, 4);
    expect(restoredA.centerX).toBeCloseTo(zoomedA.centerX, 4);
    expect(restoredA.centerY).toBeCloseTo(zoomedA.centerY, 4);
  });

  it('preserves zoom scale and top-left world anchor across detail drawer open/close and window resize', () => {
    const vp = { scale: 0.78, centerX: 500, centerY: 180 };
    const topLeftBefore = viewportToWorldPoint({ x: 0, y: 0 }, vp, 1120, 720);

    // Open 380px right detail drawer -> canvas narrows to 740px.
    const afterOpen = computeResizePreservedViewport({
      prevScale: vp.scale,
      prevTopLeftWorld: topLeftBefore,
      nextWidth: 740,
      nextHeight: 720,
    });
    expect(afterOpen.scale).toBeCloseTo(vp.scale, 6);
    const topLeftAfterOpen = viewportToWorldPoint({ x: 0, y: 0 }, afterOpen, 740, 720);
    expect(topLeftAfterOpen.x).toBeCloseTo(topLeftBefore.x, 4);
    expect(topLeftAfterOpen.y).toBeCloseTo(topLeftBefore.y, 4);

    // Close drawer -> canvas widens back to 1120px; scale and center match original.
    const afterClose = computeResizePreservedViewport({
      prevScale: afterOpen.scale,
      prevTopLeftWorld: topLeftAfterOpen,
      nextWidth: 1120,
      nextHeight: 720,
    });
    expect(afterClose.scale).toBeCloseTo(vp.scale, 6);
    expect(afterClose.centerX).toBeCloseTo(vp.centerX, 4);
    expect(afterClose.centerY).toBeCloseTo(vp.centerY, 4);
  });

  it('preserves user zoom when locating a node and keeps it centered even if detail drawer opens simultaneously', () => {
    const target = { x: 1033, y: 170.5 };
    const located = computeLocateViewport(target, 0.55);
    expect(located.scale).toBeCloseTo(0.55, 6);
    expect(located.centerX).toBe(target.x);
    expect(located.centerY).toBe(target.y);

    // Detail drawer opens during locate grace window -> target stays dead center in narrower canvas!
    const topLeft = viewportToWorldPoint({ x: 0, y: 0 }, located, 1120, 720);
    const afterSimultaneousResize = computeResizePreservedViewport({
      prevScale: located.scale,
      prevTopLeftWorld: topLeft,
      nextWidth: 740,
      nextHeight: 720,
      activeLocateTarget: target,
    });
    expect(afterSimultaneousResize.scale).toBeCloseTo(0.55, 6);
    expect(afterSimultaneousResize.centerX).toBe(target.x);
    expect(afterSimultaneousResize.centerY).toBe(target.y);

    const screenPt = worldToViewportPoint(target, afterSimultaneousResize, 740, 720);
    expect(screenPt.x).toBeCloseTo(370, 4);
    expect(screenPt.y).toBeCloseTo(360, 4);
  });

  it('maps minimap click coordinates accurately back to world coordinates and respects visibility thresholds', () => {
    expect(shouldShowMinimap(540, 350, true)).toBe(false);
    expect(shouldShowMinimap(900, 600, false)).toBe(false);
    expect(shouldShowMinimap(900, 600, true)).toBe(true);

    const bounds = { minX: 0, minY: 0, maxX: 1800, maxY: 400, width: 1800, height: 400 };
    const transform = computeMinimapTransform(bounds, 192, 92);
    const worldCenter = { x: 900, y: 200 };
    const miniX = worldCenter.x * transform.sc + transform.ox;
    const miniY = worldCenter.y * transform.sc + transform.oy;

    const roundtrip = minimapPointToWorld(miniX, miniY, transform);
    expect(roundtrip.x).toBeCloseTo(worldCenter.x, 4);
    expect(roundtrip.y).toBeCloseTo(worldCenter.y, 4);

    const fitVp = computeFitViewport(bounds, 1000, 640);
    const tl = viewportToWorldPoint({ x: 0, y: 0 }, fitVp, 1000, 640);
    const br = viewportToWorldPoint({ x: 1000, y: 640 }, fitVp, 1000, 640);
    const rect = worldBoundsToMinimapViewportRect(tl, br, transform, 192, 92);
    expect(rect).not.toBeNull();
    expect(rect!.width).toBeGreaterThan(20);
    expect(rect!.height).toBeGreaterThan(10);

    const panned = computePannedCenter({ x: 500, y: 200 }, 1.25, -100, 50);
    expect(panned.x).toBeCloseTo(580, 4);
    expect(panned.y).toBeCloseTo(160, 4);
  });

  it('resolves wheel gestures: normal wheel pans vertically without zooming, only Ctrl+wheel zooms symmetrically', () => {
    // Line and page wheel modes normalize to CSS pixels.
    expect(normalizeWheelDelta(3, 1, 720)).toBe(96);
    expect(normalizeWheelDelta(1, 2, 720)).toBeCloseTo(612, 4);
    expect(normalizeWheelDelta(0, 0, 720)).toBe(0);

    // Normal wheel down -> view moves down (dyScreen < 0), scale unchanged.
    const down = resolveWheelGesture({ deltaX: 0, deltaY: 100, deltaMode: 0, ctrlKey: false }, 1.0, 1120, 720);
    expect(down).toEqual({ kind: 'pan', dxScreen: -0, dyScreen: -100 });

    // Normal wheel up -> view moves up (dyScreen > 0), scale unchanged.
    const up = resolveWheelGesture({ deltaX: 0, deltaY: -100, deltaMode: 0, ctrlKey: false }, 1.0, 1120, 720);
    expect(up).toEqual({ kind: 'pan', dxScreen: -0, dyScreen: 100 });

    // Shift + vertical wheel falls back to horizontal pan when deltaX is 0.
    const shiftPan = resolveWheelGesture(
      { deltaX: 0, deltaY: 80, deltaMode: 0, ctrlKey: false, shiftKey: true },
      1.0,
      1120,
      720
    );
    expect(shiftPan).toEqual({ kind: 'pan', dxScreen: -80, dyScreen: -0 });

    // Ctrl + wheel up zooms in by 1.2x; Ctrl + wheel down reverses symmetrically back to 1.0x.
    const zoomIn = resolveWheelGesture({ deltaX: 0, deltaY: -100, deltaMode: 0, ctrlKey: true }, 1.0, 1120, 720);
    expect(zoomIn.kind).toBe('zoom');
    if (zoomIn.kind === 'zoom') {
      expect(zoomIn.nextScale).toBeCloseTo(1.2, 6);
      const zoomOut = resolveWheelGesture(
        { deltaX: 0, deltaY: 100, deltaMode: 0, ctrlKey: true },
        zoomIn.nextScale,
        1120,
        720
      );
      expect(zoomOut.kind).toBe('zoom');
      if (zoomOut.kind === 'zoom') {
        expect(zoomOut.nextScale).toBeCloseTo(1.0, 6);
      }
    }

    // Releasing Ctrl immediately returns to pan without any keyup state machine.
    const afterRelease = resolveWheelGesture({ deltaX: 0, deltaY: 100, deltaMode: 0, ctrlKey: false }, 1.2, 1120, 720);
    expect(afterRelease).toEqual({ kind: 'pan', dxScreen: -0, dyScreen: -100 });
  });
});
