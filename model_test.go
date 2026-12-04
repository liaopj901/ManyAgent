package main

import (
	"testing"
	"time"
)

// 每张派单只展示自己目录里的模型证据，同一客户端不同模型不得串用。
func TestJobModelIsolatedPerDispatch(t *testing.T) {
	stamp := time.Date(2026, 12, 3, 10, 0, 0, 0, time.UTC)
	jobs := []Job{
		{ID: "claude-a", Status: Status{Agent: "claude", Status: "returned", Started: stamp, Updated: stamp},
			Steps: []Step{{Time: stamp, Label: "claude-opus-5-5", State: "init", Model: "claude-opus-5-5"}}},
		{ID: "claude-b", Status: Status{Agent: "claude", Status: "returned", Started: stamp, Updated: stamp},
			Steps: []Step{{Time: stamp, Label: "claude-sonnet-5-5", State: "init", Model: "claude-sonnet-5-5"}}},
		{ID: "codex-a", Status: Status{Agent: "codex", Status: "running", Started: stamp, Updated: stamp}},
	}
	for i := range jobs {
		jobs[i].Model, jobs[i].ModelSource = deriveModel(jobs[i].Steps, jobs[i].Agent)
	}
	s := (&Placement{}).build(jobs)
	want := map[string]string{
		"job/claude-a": "Claude Code  ·  claude-opus-5-5",
		"job/claude-b": "Claude Code  ·  claude-sonnet-5-5",
		"job/codex-a":  "Codex CLI  ·  " + modelUnknown,
	}
	for key, sub := range want {
		n, ok := s.node(key)
		if !ok || n.Sub != sub {
			t.Fatalf("%s 副标题 %q，期望 %q", key, n.Sub, sub)
		}
	}
	for _, n := range s.Nodes {
		if n.Kind == "model" && n.Job == "codex-a" {
			t.Fatal("没有证据时不应生成模型节点")
		}
	}
}

// 旧 agy 记录把模型名放在 label；label 是客户端名时视为未上报。
func TestLegacyAgyModelFromLabel(t *testing.T) {
	legacy := []Step{{State: "init", Label: "gemini-3-pro"}}
	if m, src := deriveModel(legacy, "agy"); m != "gemini-3-pro" || src != "init" {
		t.Fatalf("旧 agy 记录 %q/%q", m, src)
	}
	placeholder := []Step{{State: "init", Label: "agy"}}
	if m, _ := deriveModel(placeholder, "agy"); m != "" {
		t.Fatalf("客户端名不应被当成模型：%q", m)
	}
	if m, _ := deriveModel([]Step{{State: "init", Label: "claude"}}, "claude"); m != "" {
		t.Fatalf("claude 占位不应被当成模型：%q", m)
	}
}

// 客户端自报优先；缺少实际证据时保留未知，且不跨单继承。
func TestModelSourcePrecedence(t *testing.T) {
	steps := []Step{
		{State: "requested", Label: "claude-sonnet-5-5", Model: "claude-sonnet-5-5"},
		{State: "init", Label: "claude-opus-5-5", Model: "claude-opus-5-5"},
	}
	if m, src := deriveModel(steps, "claude"); m != "claude-opus-5-5" || src != "init" {
		t.Fatalf("自报应优先：%q/%q", m, src)
	}
	if m, src := deriveModel(steps[:1], "claude"); m != "" || src != "" {
		t.Fatalf("请求模型不应当作实际模型：%q/%q", m, src)
	}
	// 消息级自报弱于会话启动帧，但强于派工命令的猜测。
	message := []Step{
		{State: "requested", Label: "claude-haiku-5-5", Model: "claude-haiku-5-5"},
		{State: "reported", Label: "claude-sonnet-5-5", Model: "claude-sonnet-5-5"},
	}
	if m, src := deriveModel(message, "claude"); m != "claude-sonnet-5-5" || src != "reported" {
		t.Fatalf("消息自报应优先于命令指定：%q/%q", m, src)
	}
	if m, src := deriveModel(nil, "claude"); m != "" || src != "" {
		t.Fatalf("无证据不得编造：%q/%q", m, src)
	}
}

// 回放只展示当时已经落盘的模型证据，按时间推进。
func TestReplayRevealsModelInTime(t *testing.T) {
	start := time.Date(2026, 12, 3, 10, 0, 0, 0, time.UTC)
	j := Job{ID: "a", Status: Status{Agent: "claude", Status: "running", Started: start, Updated: start.Add(time.Minute)},
		Steps: []Step{{Time: start.Add(10 * time.Second), Label: "claude-opus-5-5", State: "init", Model: "claude-opus-5-5"}}}
	if got := jobsAt([]Job{j}, start.Add(5*time.Second))[0].Model; got != "" {
		t.Fatalf("init 之前不应显示模型：%q", got)
	}
	if got := jobsAt([]Job{j}, start.Add(20*time.Second))[0].Model; got != "claude-opus-5-5" {
		t.Fatalf("init 之后应显示模型：%q", got)
	}
}
