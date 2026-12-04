package main

import (
	"testing"
)

func TestSourceSelectionAfterListChanges(t *testing.T) {
	a := Source{ID: "a", Name: "同名", Path: "A"}
	b := Source{ID: "b", Name: "同名", Path: "B"}
	c := Source{ID: "c", Name: "工作", Path: "C"}
	newcomer := Source{ID: "new", Name: "新对话"}
	old := []Source{a, b, c}
	for _, tc := range []struct {
		name  string
		list  []Source
		id    string
		index int
	}{
		{"同名重排", []Source{c, b, a}, "a", 2},
		{"删除中间项并发现新项", []Source{newcomer, a, c}, "b", 2},
		{"删除尾项", []Source{b, a}, "c", 0},
		{"删除首项", []Source{c, b}, "a", 1},
		{"删除全部", []Source{}, "b", -1},
		{"空列表发现新项", []Source{newcomer}, "", 0},
	} {
		if i := nextSourceIndex(old, tc.list, tc.id); i != tc.index {
			t.Errorf("%s = %d，期望 %d", tc.name, i, tc.index)
		}
	}
}

func TestSourceRenamePreservesReplay(t *testing.T) {
	s := Source{ID: "a", Name: "原名"}
	jobs := []Job{{ID: "job"}}
	w := workbench{src: s, live: jobs, visible: jobs, replay: true, playing: true, frame: 3, selected: "focus"}
	s.Name = "新名"
	if w.resetSource(s) || w.src.Name != s.Name {
		t.Fatal("改名触发了来源切换")
	}
	w.acceptLive([]Job{{ID: "job"}, {ID: "new"}}, nil)
	if len(w.live) != 2 || len(w.visible) != 1 || !w.replay || !w.playing || w.frame != 3 || w.selected != "focus" {
		t.Fatal("改名或实时扫描覆盖了当前回放")
	}
}
func TestStaleSourceScanCannotRestoreClearedView(t *testing.T) {
	s := Source{ID: "a"}
	jobs := []Job{{ID: "old"}}
	u := workbench{src: s, live: jobs, visible: jobs, selected: "old", edge: &Edge{},
		scene: Scene{Nodes: []GraphNode{{Key: "old"}}}, events: []Activity{{}},
		replay: true, playing: true, frame: 7, warnings: "旧警告"}
	revision, generation := u.sourceRevision, u.generation
	u.resetSource(Source{})
	if revision == u.sourceRevision || generation == u.generation {
		t.Fatal("切换来源必须同时推进修订号与切换代次")
	}
	if len(u.live)+len(u.visible)+len(u.events)+len(u.scene.Nodes) != 0 || u.replay || u.playing ||
		u.frame != 0 || u.selected != "" || u.edge != nil || u.warnings != "" {
		t.Fatal("来源清空后仍有残留状态")
	}
	// A→空→A：sourceId 回到原值，但代次已变，首次选择 A 时发出的扫描仍是过期的。
	u.resetSource(s)
	if u.generation == generation || u.sourceRevision == revision {
		t.Fatal("返回原目录未产生新的代次")
	}
	if u.live != nil {
		t.Fatal("返回原目录后沿用了旧记录")
	}
}
func TestActiveVisualDistinctionAndLegacyFallback(t *testing.T) {
	runLive := activeVisualFor(GraphNode{Kind: "job", Status: "running"}, false)
	stopLive := activeVisualFor(GraphNode{Kind: "job", Status: "running", Stopping: true}, false)
	runReplay := activeVisualFor(GraphNode{Kind: "job", Status: "running"}, true)
	returned := activeVisualFor(GraphNode{Kind: "job", Status: "returned"}, false)
	legacyRun := activeVisualFor(GraphNode{Kind: "job", Meta: "执行中  ·  10:00:00"}, false)

	if !runLive.active || runLive.label != "执行中" || runLive.glyph != "dot" {
		t.Fatalf("实时执行样式异常：%#v", runLive)
	}
	if !stopLive.active || stopLive.label != "正在停止" || stopLive.glyph != "square" || stopLive.accent == runLive.accent {
		t.Fatalf("正在停止样式未区分：%#v", stopLive)
	}
	if !runReplay.active || runReplay.label != "回放·执行中" || runReplay.glyph != "ring" || runReplay.accent == runLive.accent {
		t.Fatalf("回放执行样式未区分：%#v", runReplay)
	}
	if returned.active {
		t.Fatalf("已交回不应标记为活动态：%#v", returned)
	}
	if !legacyRun.active || legacyRun.label != "执行中" {
		t.Fatalf("旧节点 Meta 回退兼容失败：%#v", legacyRun)
	}
}
