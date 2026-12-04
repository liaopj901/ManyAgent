package main

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
)

func TestGraphProjectorIncrementalDiffAndStableIDs(t *testing.T) {
	base := time.Date(2026, 12, 3, 12, 0, 0, 0, time.Local)
	runJob := Job{
		ID:     "job-run",
		Status: Status{Agent: "codex", Status: "running", Started: base, Updated: base},
		Model:  "gpt-5.3-codex-very-long-model-identifier",
		Effort: "xhigh",
		Brief:  "敏感任务正文 </script><script>alert(1)</script> `backtick` \x00",
		Result: "秘密长文回执不应传入前端",
	}
	doneJob := Job{
		ID:     "job-done",
		Status: Status{Agent: "claude", Status: "returned", Started: base.Add(time.Second), Updated: base.Add(5 * time.Second)},
		Model:  "claude-sonnet-4",
		Effort: "medium",
		Brief:  "已完成任务",
		Result: "完成结果摘要\n第二行长文回执不应传入前端",
	}

	var placement Placement
	scene1 := placement.build([]Job{runJob, doneJob})

	var proj graphProjector
	patch1, changed := proj.diff(graphProjectionInput{
		SourceID:  "src-1",
		Scene:     scene1,
		Replay:    false,
		Animating: true,
		Selected:  taskKey("job-run"),
	})
	if !changed || !patch1.Reset || !patch1.OpenScene {
		t.Fatalf("首次投影应触发 Reset 与 OpenScene：changed=%v reset=%v open=%v", changed, patch1.Reset, patch1.OpenScene)
	}
	if len(patch1.UpsertNodes) != len(scene1.Nodes) || len(patch1.UpsertEdges) != len(scene1.Edges) {
		t.Fatalf("首次投影数量不符：nodes=%d/%d edges=%d/%d", len(patch1.UpsertNodes), len(scene1.Nodes), len(patch1.UpsertEdges), len(scene1.Edges))
	}

	// 核验节点保留稳定 ID、中心世界坐标、执行者、模型和思考强度，且不泄露完整任务正文。
	var gotRun *graphNodeRecord
	for i := range patch1.UpsertNodes {
		if patch1.UpsertNodes[i].ID == taskKey("job-run") {
			gotRun = &patch1.UpsertNodes[i]
		}
	}
	if gotRun == nil {
		t.Fatal("投影缺少运行中任务节点")
	}
	origRun, _ := scene1.node(taskKey("job-run"))
	if gotRun.X != origRun.Pos.X+cardW/2.0 || gotRun.Y != origRun.Pos.Y+cardH/2.0 {
		t.Fatalf("节点中心坐标未与 Scene 对齐：got=(%.1f,%.1f) orig=(%.1f,%.1f)", gotRun.X, gotRun.Y, origRun.Pos.X, origRun.Pos.Y)
	}
	if gotRun.Executor != "Codex CLI" || gotRun.Model != runJob.Model || gotRun.Effort != "xhigh" || gotRun.EffortChip != "思考 xhigh" || !gotRun.Active {
		t.Fatalf("运行节点元数据异常：%+v", gotRun)
	}

	rawPatch, err := json.Marshal(patch1)
	if err != nil {
		t.Fatalf("补丁序列化失败：%v", err)
	}
	if strings.Contains(string(rawPatch), "秘密长文回执不应传入前端") || strings.Contains(string(rawPatch), "第二行长文回执不应传入前端") {
		t.Fatal("补丁不应向前端传递完整任务/回执长文 Body")
	}

	// 相同输入二次投影必须返回无变更。
	if _, changed2 := proj.diff(graphProjectionInput{
		SourceID:  "src-1",
		Scene:     scene1,
		Replay:    false,
		Animating: true,
		Selected:  taskKey("job-run"),
	}); changed2 {
		t.Fatal("无变化轮询不应产生增量补丁")
	}

	// 仅让 job-run 完成：应只增量更新 job-run 与新增 result/job-run，不重传 root / job-done / result/job-done。
	runJob.Status.Status = "returned"
	runJob.Status.Updated = base.Add(10 * time.Second)
	runJob.Result = "已交回"
	scene2 := placement.build([]Job{runJob, doneJob})
	patch2, changed := proj.diff(graphProjectionInput{
		SourceID:  "src-1",
		Scene:     scene2,
		Replay:    false,
		Animating: false,
		Selected:  taskKey("job-run"),
	})
	if !changed || patch2.Reset || patch2.OpenScene {
		t.Fatalf("增量投影不应重置视口：changed=%v reset=%v open=%v", changed, patch2.Reset, patch2.OpenScene)
	}
	upserted := map[string]bool{}
	for _, n := range patch2.UpsertNodes {
		upserted[n.ID] = true
	}
	if !upserted[taskKey("job-run")] || !upserted[resultKey("job-run")] {
		t.Fatalf("增量投影缺少变更节点：%v", upserted)
	}
	if upserted["root"] || upserted[taskKey("job-done")] || upserted[resultKey("job-done")] {
		t.Fatalf("增量投影不应重传未变更节点：%v", upserted)
	}

	// 验证边 ID 可以反查回精确的 Edge 结构，供交互详情面板展示。
	var foundEdgeID string
	for _, e := range patch2.UpsertEdges {
		if e.From == taskKey("job-run") && e.To == resultKey("job-run") {
			foundEdgeID = e.ID
			break
		}
	}
	if foundEdgeID == "" {
		t.Fatal("增量投影缺少新建回执连线")
	}
	edgeObj, ok := proj.edgeByID(foundEdgeID)
	if !ok || edgeObj.From != taskKey("job-run") || edgeObj.To != resultKey("job-run") || edgeObj.Body != "已交回" {
		t.Fatalf("边反查结果异常：ok=%v edge=%+v", ok, edgeObj)
	}

	// 回放退回早期帧时应仅移除不可见节点与边。
	sceneReplay := placement.build([]Job{doneJob})
	patch3, changed := proj.diff(graphProjectionInput{
		SourceID:  "src-1",
		Scene:     sceneReplay,
		Replay:    true,
		Animating: false,
		Selected:  taskKey("job-done"),
	})
	if !changed || patch3.Reset || len(patch3.RemoveNodes) != 2 {
		t.Fatalf("回放裁剪增量异常：changed=%v reset=%v removed=%v", changed, patch3.Reset, patch3.RemoveNodes)
	}

	// 切换数据源时应触发 Reset 与新的 OpenScene。
	patch4, changed := proj.diff(graphProjectionInput{
		SourceID:  "src-2",
		Scene:     sceneReplay,
		Replay:    false,
		Animating: false,
	})
	if !changed || !patch4.Reset || !patch4.OpenScene {
		t.Fatalf("切换数据源应重置前端图数据 并重新取景：changed=%v reset=%v open=%v", changed, patch4.Reset, patch4.OpenScene)
	}
}
