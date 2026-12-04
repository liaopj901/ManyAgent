import { describe, expect, it } from 'vitest';
import {
  buildDartArrowPath,
  buildPausedChevronPaths,
  buildRoutingDiagnostics,
  computeFocusState,
  computeRoutes,
  getEdgeVisualStyle,
  hitTestEdge,
  hitTestNode,
  pointAtLen,
} from '../routing';
import { buildParallelCrossColumnScenario, makeEdge, makeNode } from '../fixtures';

function card(id: string, col: number, row: number) {
  return makeNode({ id, col, row, kind: 'job', title: id });
}

function handoff(from: string, to: string) {
  return makeEdge({ id: `${from}->${to}`, from, to, kind: 'transfer' });
}

describe('routing geometry & dense handoff hit-testing', () => {
  it('gives opposite handoffs between stacked cards distinct vertical arrows and hit areas', () => {
    const nodes = [card('a', 0, 0), card('b', 0, 1), card('c', 1, 0)];
    const edges = [handoff('a', 'b'), handoff('b', 'a'), handoff('a', 'c')];
    const { routes, stats } = computeRoutes(nodes, edges);
    expect(stats.cardCollisionCount).toBe(0);
    expect(routes.get('a->c')!.startPt.y).toBe(nodes[0].y);
    for (const [id, angle] of [['a->b', Math.PI / 2], ['b->a', -Math.PI / 2]] as const) {
      const route = routes.get(id)!;
      expect(route.waypoints).toHaveLength(2);
      expect(route.arrowAngle).toBeCloseTo(angle);
      const mid = pointAtLen(route, route.totalLen / 2);
      expect(hitTestEdge(routes, mid.x, mid.y, 12)).toBe(id);
    }
  });

  it('uses the gutter when a third card blocks a vertical handoff', () => {
    const nodes = [card('a', 1, 0), card('middle', 1, 1), card('b', 1, 2)];
    const route = computeRoutes(nodes, [handoff('a', 'b')]).routes.get('a->b')!;
    expect(route.waypoints.length).toBeGreaterThan(2);
    expect(route.hitsCard).toBe(false);
  });

  it.each([false, true])('keeps the same-row branch straight inside a dense fan (inbound %s)', inbound => {
    const hub = card('hub', inbound ? 1 : 0, 0);
    const peers = Array.from({ length: 7 }, (_, i) => card(`peer${i}`, inbound ? 0 : 1, i));
    const edges = peers.map(p => inbound ? handoff(p.id, hub.id) : handoff(hub.id, p.id));
    const { routes, stats } = computeRoutes([hub, ...peers], edges);
    expect(stats.cardCollisionCount).toBe(0);
    const direct = routes.get(edges[0].id)!;
    expect(direct.waypoints).toHaveLength(2);
    expect(direct.startPt.y).toBe(direct.arrowTip.y);
    const ys = edges.map(e => inbound ? routes.get(e.id)!.arrowTip.y : routes.get(e.id)!.startPt.y);
    expect(new Set(ys).size).toBe(peers.length);
  });

  it.each([1, -1])('nests overlapping turns in endpoint order (direction %i)', dir => {
    const rows = [0, 1, 2];
    const sources = rows.map(i => card(`s${i}`, 0, dir > 0 ? i : i + 3));
    const targets = rows.map(i => card(`t${i}`, 1, dir > 0 ? i + 3 : i));
    const edges = rows.map(i => handoff(sources[i].id, targets[i].id));
    const nodes = [...sources, ...targets];
    const { routes } = computeRoutes(nodes, edges);
    const shuffled = computeRoutes(nodes.slice().reverse(), edges.slice().reverse());
    const lanes = edges.map(e => routes.get(e.id)!.laneX);
    expect((lanes[0] - lanes[1]) * dir).toBeGreaterThan(0);
    expect((lanes[1] - lanes[2]) * dir).toBeGreaterThan(0);
    for (const edge of edges) {
      expect(routes.get(edge.id)!.waypoints).toEqual(shuffled.routes.get(edge.id)!.waypoints);
    }
  });

  it('routes cross-column edges around intermediate blocking cards with zero collisions and horizontal arrows', () => {
    const scenario = buildParallelCrossColumnScenario();
    const nodes = scenario.patch.upsertNodes ?? [];
    const edges = scenario.patch.upsertEdges ?? [];

    const result = computeRoutes(nodes, edges);
    const diag = buildRoutingDiagnostics(result);

    expect(diag.stats.edgeCount).toBe(edges.length);
    expect(diag.stats.crossColumnCount).toBeGreaterThanOrEqual(1);
    expect(diag.stats.cardCollisionCount).toBe(0);

    const cross = result.routes.get(scenario.crossEdgeId);
    expect(cross).toBeDefined();
    expect(cross!.isCrossColumn).toBe(true);
    expect(cross!.waypoints.length).toBeGreaterThanOrEqual(6);
    expect(Math.abs(cross!.arrowAngle)).toBeLessThan(0.05);
    expect(cross!.hitsCard).toBe(false);

    // Midpoint on the cross-column horizontal corridor must hit the cross edge, not the blocking card.
    const wp = cross!.waypoints;
    const corridorMidX = (wp[2].x + wp[3].x) * 0.5;
    const corridorMidY = wp[2].y;
    expect(hitTestNode(nodes, corridorMidX, corridorMidY)).toBe('');
    expect(hitTestEdge(result.routes, corridorMidX, corridorMidY, 10)).toBe(scenario.crossEdgeId);

    // Center of the intermediate blocking card must hit the blocking node, never the cross edge.
    const blockNode = nodes.find((n) => n.id === scenario.blockingNodeId)!;
    expect(hitTestNode(nodes, blockNode.x, blockNode.y)).toBe(scenario.blockingNodeId);
    expect(hitTestEdge(result.routes, blockNode.x, blockNode.y, 10)).not.toBe(scenario.crossEdgeId);
  });

  it('keeps arrow, strokePath, hit-testing, and paused chevrons aligned on the exact same routed path', () => {
    const scenario = buildParallelCrossColumnScenario();
    const result = computeRoutes(
      scenario.patch.upsertNodes ?? [],
      scenario.patch.upsertEdges ?? []
    );

    const cross = result.routes.get(scenario.crossEdgeId)!;
    expect(cross.fullPath[0]).toEqual(['M', cross.startPt.x, cross.startPt.y]);
    const lastFull = cross.fullPath[cross.fullPath.length - 1];
    expect(lastFull[0]).toBe('L');
    if (lastFull[0] === 'L') {
      expect(lastFull[1]).toBeCloseTo(cross.arrowTip.x, 2);
      expect(lastFull[2]).toBeCloseTo(cross.arrowTip.y, 2);
    }

    // strokePath terminates cleanly before arrowTip by arrowCoreLen.
    const lastStroke = cross.strokePath[cross.strokePath.length - 1];
    expect(lastStroke[0]).toBe('L');
    if (lastStroke[0] === 'L') {
      expect(lastStroke[1]).toBeLessThan(cross.arrowTip.x);
    }

    // Dart arrow tip lands on exact arrowTip.
    const dart = buildDartArrowPath(
      cross.arrowTip.x,
      cross.arrowTip.y,
      cross.arrowAngle,
      cross.arrowLen
    );
    expect(dart[0]).toEqual(['M', cross.arrowTip.x, cross.arrowTip.y]);

    // Paused active chevrons are generated strictly along the sampled polyline.
    const chevrons = buildPausedChevronPaths(cross, 2, cross.totalLen - cross.arrowCoreLen);
    expect(chevrons.length).toBeGreaterThanOrEqual(3);
  });

  it('disambiguates dense parallel handoffs so clicking each wire resolves its exact edge ID', () => {
    const target = makeNode({
      id: 'job/merge',
      col: 1,
      row: 1,
      kind: 'job',
      kindTitle: '派单',
      runState: 'running',
      active: true,
      title: 'merge',
    });
    const sources = [0, 1, 2, 3].map((row) =>
      makeNode({
        id: `result/up-${row}`,
        col: 0,
        row,
        kind: 'result',
        kindTitle: '回执',
        runState: 'returned',
        title: `up-${row}.md`,
      })
    );
    const edges = sources.map((src) =>
      makeEdge({
        id: `e:"${src.id}":"${target.id}":"transfer"#0`,
        from: src.id,
        to: target.id,
        kind: 'transfer',
        active: true,
      })
    );

    const result = computeRoutes([...sources, target], edges);
    expect(result.stats.maxFanIn).toBe(4);
    expect(result.stats.cardCollisionCount).toBe(0);

    // Picking a point along each edge's unique departure/vertical segment hits THAT exact edge.
    for (const edge of edges) {
      const route = result.routes.get(edge.id)!;
      const samplePt = pointAtLen(route, Math.min(20, route.totalLen * 0.2));
      const hit = hitTestEdge(result.routes, samplePt.x, samplePt.y, 12);
      expect(hit).toBe(edge.id);
    }
  });

  it('highlights adjacent incoming/outgoing edges on node hover and dims unrelated edges', () => {
    const scenario = buildParallelCrossColumnScenario();
    const nodes = scenario.patch.upsertNodes ?? [];
    const edges = scenario.patch.upsertEdges ?? [];
    const result = computeRoutes(nodes, edges);

    const nodeMap = new Map(nodes.map((n) => [n.id, n]));
    const edgeMap = new Map(edges.map((e) => [e.id, e]));

    const focus = computeFocusState({
      nodeMap,
      edgeMap,
      edgeList: edges,
      hoveredNode: 'job/mid-step',
      hoveredEdge: '',
      selectedNode: '',
      selectedEdge: '',
    });

    const incoming = edgeMap.get('e:"result/fan-b":"job/mid-step":"transfer"#0')!;
    const outgoing = edgeMap.get('e:"job/mid-step":"result/mid-step":"result"#0')!;
    const unrelated = edgeMap.get('e:"root":"job/fan-c":"dispatch"#0')!;

    expect(focus.primaryEdges.has(incoming.id)).toBe(true);
    expect(focus.primaryEdges.has(outgoing.id)).toBe(true);
    expect(focus.primaryEdges.has(unrelated.id)).toBe(false);

    const inStyle = getEdgeVisualStyle(incoming, result.routes.get(incoming.id), focus, 1, true);
    const outStyle = getEdgeVisualStyle(outgoing, result.routes.get(outgoing.id), focus, 1, true);
    const dimStyle = getEdgeVisualStyle(unrelated, result.routes.get(unrelated.id), focus, 1, true);

    expect(inStyle.dimmed).toBe(false);
    expect(outStyle.dimmed).toBe(false);
    expect(inStyle.strokeColor).not.toBe(outStyle.strokeColor);
    expect(dimStyle.dimmed).toBe(true);
    expect(dimStyle.alpha).toBeLessThan(0.3);
  });
});
