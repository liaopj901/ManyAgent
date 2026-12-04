package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// 每张派单只展示自己的强度证据；旧记录明确显示未上报，不能借用其他客户端或默认档位。
func TestEffortEvidenceIsolatedAndLegacyUnknown(t *testing.T) {
	stamp := time.Date(2026, 12, 3, 10, 0, 0, 0, time.UTC)
	jobs := []Job{
		{ID: "run-a", Status: Status{Agent: "claude", Status: "returned", Started: stamp, Updated: stamp},
			Steps: []Step{{Time: stamp, Label: "model-a", State: "init", Model: "model-a", Effort: "high"}}},
		{ID: "legacy", Status: Status{Agent: "claude", Status: "returned", Started: stamp, Updated: stamp},
			Steps: []Step{{Time: stamp, Label: "model-b", State: "init", Model: "model-b"}}},
	}
	for i := range jobs {
		jobs[i].Model, jobs[i].ModelSource, jobs[i].Effort, jobs[i].EffortSource = deriveRunInfo(jobs[i].Steps, jobs[i].Agent)
	}
	if jobs[0].Effort != "high" || jobs[0].EffortSource != "init" {
		t.Fatalf("本次强度证据 %q/%q", jobs[0].Effort, jobs[0].EffortSource)
	}
	if jobs[1].Effort != "" || effortLabel(jobs[1]) != effortUnknown {
		t.Fatalf("旧记录不应猜强度：%q", effortLabel(jobs[1]))
	}
	if got := effortEvidence(jobs[1]); !strings.Contains(got, "没有可核对") {
		t.Fatalf("未上报说明缺失：%q", got)
	}
	if got := effortEvidence(jobs[0]); got != "high（来源：客户端自报）" {
		t.Fatalf("强度来源 %q", got)
	}

	scene := (&Placement{}).build(jobs)
	for key, want := range map[string]string{"job/run-a": "high", "job/legacy": effortUnknown} {
		n, ok := scene.node(key)
		if !ok || n.Effort != want {
			t.Fatalf("%s 执行卡强度 %q，期望 %q", key, n.Effort, want)
		}
	}
	if hits := findNodes(scene, "high"); len(hits) != 1 || hits[0] != "job/run-a" {
		t.Fatalf("按强度定位节点异常：%v", hits)
	}
}

// 回放只展示当时已到达的强度；后续只报模型时保留最后一条明确强度证据。
func TestEffortReplayRevealsAndKeepsLastEvidence(t *testing.T) {
	start := time.Date(2026, 12, 3, 10, 0, 0, 0, time.UTC)
	j := Job{ID: "a", Status: Status{Agent: "claude", Status: "running", Started: start, Updated: start.Add(time.Minute)},
		Steps: []Step{
			{Time: start.Add(10 * time.Second), Label: "model-a", State: "init", Model: "model-a", Effort: "high"},
			{Time: start.Add(20 * time.Second), Label: "model-b", State: "reported", Model: "model-b"},
		}}
	for at, want := range map[time.Time]string{
		start.Add(5 * time.Second):  "",
		start.Add(15 * time.Second): "high",
		start.Add(25 * time.Second): "high",
	} {
		if got := jobsAt([]Job{j}, at)[0].Effort; got != want {
			t.Fatalf("%s 强度 %q，期望 %q", at, got, want)
		}
	}
}

// dsh 的模型与强度来自同一次请求头。切换模型但没有新强度时，不能沿用旧模型的强度；
// 同一模型后续只报模型，以及其他客户端的上报顺序，仍保留最后一条明确证据。
func TestDeepSeekModelSwitchDropsOldEffort(t *testing.T) {
	switchSteps := []Step{
		{Label: "model-a", State: "reported", Model: "model-a", Effort: "high"},
		{Label: "model-b", State: "reported", Model: "model-b"},
	}
	if model, _, effort, _ := deriveRunInfo(switchSteps, "deepseek"); model != "model-b" || effort != "" {
		t.Fatalf("dsh 切换模型后强度 %q/%q，期望 model-b/空", model, effort)
	}
	sameSteps := []Step{
		{Label: "model-a", State: "reported", Model: "model-a", Effort: "high"},
		{Label: "model-a", State: "reported", Model: "model-a"},
	}
	if model, _, effort, _ := deriveRunInfo(sameSteps, "deepseek"); model != "model-a" || effort != "high" {
		t.Fatalf("同一模型应保留本次强度 %q/%q", model, effort)
	}
	newEffort := []Step{
		{Label: "model-a", State: "reported", Model: "model-a", Effort: "high"},
		{Label: "model-b", State: "reported", Model: "model-b", Effort: "low"},
	}
	if model, _, effort, _ := deriveRunInfo(newEffort, "deepseek"); model != "model-b" || effort != "low" {
		t.Fatalf("dsh 新模型的强度 %q/%q，期望 model-b/low", model, effort)
	}
	if _, _, effort, _ := deriveRunInfo(switchSteps, "claude"); effort != "high" {
		t.Fatalf("其他客户端的旧强度兼容被改动：%q", effort)
	}
}

// 模型事件、时间线详情和执行记录都复用同一条强度证据，不写入思考正文。
func TestEffortActivityAndSearch(t *testing.T) {
	stamp := time.Date(2026, 12, 3, 10, 0, 0, 0, time.UTC)
	step := Step{Time: stamp, Label: "model-a", State: "init", Model: "model-a", Effort: "high", Data: "只有公开初始化字段"}
	j := Job{ID: "a", Status: Status{Agent: "claude", Status: "running", Started: stamp, Updated: stamp}, Steps: []Step{step}}
	ev := stepActivity(j, 0, step)
	if ev.Effort != "high" || !strings.Contains(ev.Action, "思考 high") {
		t.Fatalf("模型事件强度异常：%#v", ev)
	}
	hits := searchWorkflow((&Placement{}).build([]Job{j}), []Job{j}, "high")
	if len(hits) != 1 || hits[0] != "step/a/0" {
		t.Fatalf("执行记录搜索未覆盖强度：%v", hits)
	}
}

// readSteps 兼容旧记录缺少 effort 的现状，新字段按原样读取。
func TestReadStepsEffortCompatibility(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "events.jsonl")
	lines := "{\"state\":\"reported\",\"model\":\"m\",\"label\":\"m\"}\n" +
		"{\"state\":\"reported\",\"model\":\"m\",\"label\":\"m\",\"effort\":\"high\"}\n"
	if err := os.WriteFile(path, []byte(lines), 0o600); err != nil {
		t.Fatal(err)
	}
	steps, err := readSteps(path)
	if err != nil {
		t.Fatal(err)
	}
	if len(steps) != 2 || steps[0].Effort != "" || steps[1].Effort != "high" {
		t.Fatalf("事件读取兼容异常：%#v", steps)
	}
}

// 任务汇总从 events.jsonl 读取本次强度，旧任务没有字段时保持空值。
func TestReadJobEffortChain(t *testing.T) {
	dir := t.TempDir()
	status := `{"agent":"claude","workspace":"C:\\work","started":"2026-12-03T10:00:00Z","updated":"2026-12-03T10:01:00Z","status":"returned"}`
	events := "{\"state\":\"reported\",\"model\":\"model-a\",\"label\":\"model-a\",\"effort\":\"high\"}\n"
	if err := os.WriteFile(filepath.Join(dir, "status.json"), []byte(status), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "events.jsonl"), []byte(events), 0o600); err != nil {
		t.Fatal(err)
	}
	store := &Store{cache: map[string]cacheEntry{}}
	job, err := store.readJob(dir)
	if err != nil {
		t.Fatal(err)
	}
	if job.Model != "model-a" || job.ModelSource != "reported" || job.Effort != "high" || job.EffortSource != "reported" {
		t.Fatalf("任务汇总强度链路异常：%#v", job)
	}
	legacyDir := t.TempDir()
	if err := os.WriteFile(filepath.Join(legacyDir, "status.json"), []byte(status), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(legacyDir, "events.jsonl"), []byte("{\"state\":\"reported\",\"model\":\"model-a\",\"label\":\"model-a\"}\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	legacy, err := store.readJob(legacyDir)
	if err != nil {
		t.Fatal(err)
	}
	if legacy.Effort != "" || legacy.EffortSource != "" {
		t.Fatalf("旧任务不应补默认强度：%#v", legacy)
	}
}
