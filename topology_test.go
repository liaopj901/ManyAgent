package main

import (
	"fmt"
	"strings"
	"testing"
	"time"
)

// 状态变化、工具流追加和新分支必须同时保留全部已有节点的位置。
func TestLiveLayoutStability(t *testing.T) {
	stamp := time.Now()
	base := Job{ID: "a", Status: Status{Agent: "agy", Status: "running", Started: stamp, Updated: stamp}}
	p := Placement{}
	s := p.build([]Job{base})
	saved := map[string]Point{}
	for _, n := range s.Nodes {
		saved[n.Key] = n.Pos
	}
	base.Status.Status = "returned"
	base.Result = "ack"
	jobs := []Job{base}
	for i := 0; i < 120; i++ {
		j := base
		j.ID = fmt.Sprintf("fan-%03d", i)
		j.Materials = []Material{{Name: "a/result.md", From: "a", Body: "ack"}}
		j.Steps = []Step{{Time: stamp, Label: "read", State: "ACTIVE"}, {Time: stamp, Label: "read", State: "DONE"}}
		jobs = append(jobs, j)
	}
	expanded := p.build(jobs)
	if len(expanded.Nodes) != 243 {
		t.Fatalf("节点数 %d", len(expanded.Nodes))
	}
	coords := map[Point]string{}
	for _, n := range expanded.Nodes {
		if old, ok := coords[n.Pos]; ok {
			t.Fatalf("%s 重叠 %s", old, n.Key)
		}
		coords[n.Pos] = n.Key
		if want, ok := saved[n.Key]; ok && want != n.Pos {
			t.Fatalf("%s 跳动", n.Key)
		}
	}
	replay := p.build(jobs[:1])
	back := p.build(jobs)
	if len(replay.Nodes) != 3 {
		t.Fatal("回放节点数量异常")
	}
	for _, n := range back.Nodes {
		if coords[n.Pos] != n.Key {
			t.Fatal("回放引起重排")
		}
	}
}
func TestQuestionAndContinuation(t *testing.T) {
	now := time.Now()
	question := Job{ID: "original", Status: Status{Status: "needs_input", Started: now, Updated: now}, Result: "选哪个格式？\r\n"}
	resumed := Job{ID: "original-reply", Status: Status{Status: "running", Started: now.Add(time.Second)},
		Materials: []Material{{Name: "original/question.md", Body: "选哪个格式？\n"}, {Name: "original/result.md", Body: "选哪个格式？\n"}}}
	connect(&resumed, map[string]Job{question.ID: question})
	if resumed.Materials[0].From != question.ID || resumed.Materials[1].From != "" {
		t.Fatal("续单只能从提问文件连线", resumed.Materials)
	}
	var placement Placement
	scene := placement.build([]Job{question, resumed})
	node, ok := scene.node(resultKey(question.ID))
	if !ok || node.Kind != "question" || node.Body != question.Result {
		t.Fatal("提问正文未显示", node)
	}
}

func TestStructuredNodeStatusAndActivities(t *testing.T) {
	base := time.Date(2026, 12, 3, 10, 0, 0, 0, time.Local)
	longOut := strings.Repeat("详细输出内容", 30)
	jobs := []Job{
		{
			ID:     "run-1",
			Status: Status{Agent: "claude", Status: "running", Started: base, Updated: base},
			Prompt: "排查并发状态展示",
			Steps: []Step{
				{Time: base.Add(2 * time.Second), Label: "claude-sonnet-4", State: "init", Model: "claude-sonnet-4"},
				{Time: base.Add(4 * time.Second), Label: "read_file", State: "DONE", Data: `{"path":"main.go","tool_result":"` + longOut + `"}`},
			},
		},
		{
			ID:       "stop-1",
			Status:   Status{Agent: "codex", Status: "running", Started: base.Add(time.Second), Updated: base.Add(time.Second)},
			Stopping: true,
		},
		{
			ID:     "done-1",
			Status: Status{Agent: "agy", Status: "returned", Started: base.Add(2 * time.Second), Updated: base.Add(10 * time.Second)},
			Result: "已完成修改\n第二行明细",
		},
	}

	p := Placement{}
	scene := p.build(jobs)
	runNode, ok := scene.node(taskKey("run-1"))
	if !ok || runNode.Status != "running" || runNode.Stopping {
		t.Fatalf("运行中节点结构化状态异常：%#v", runNode)
	}
	stopNode, ok := scene.node(taskKey("stop-1"))
	if !ok || stopNode.Status != "running" || !stopNode.Stopping {
		t.Fatalf("正在停止节点结构化状态异常：%#v", stopNode)
	}
	doneNode, ok := scene.node(taskKey("done-1"))
	if !ok || doneNode.Status != "returned" || doneNode.Stopping {
		t.Fatalf("已交回节点结构化状态异常：%#v", doneNode)
	}

	evs := activities(jobs)
	if len(evs) != 6 {
		t.Fatalf("事件数量异常：%d", len(evs))
	}
	var foundTool bool
	for _, ev := range evs {
		if ev.Key == "step/run-1/1" {
			foundTool = true
			if ev.Job != "run-1" || ev.Stage != "工具完成" || !strings.Contains(ev.Action, "read_file") || ev.Detail != jobs[0].Steps[1].Data || strings.Contains(ev.Action, longOut) {
				t.Fatalf("工具事件结构化字段异常：%#v", ev)
			}
		}
	}
	if !foundTool {
		t.Fatal("未找到工具事件")
	}

	// 回放到中间时刻时，已交回任务应还原为 running 且 Stopping=false。
	mid := jobsAt(jobs, base.Add(5*time.Second))
	if len(mid) != 3 || mid[2].Status.Status != "running" || mid[2].Stopping {
		t.Fatalf("回放快照状态异常：%#v", mid)
	}
}

func TestReplayOmitsUndatedStop(t *testing.T) {
	at := time.Now()
	job := Job{ID: "a", Status: Status{Status: "running", Started: at, Updated: at}, Stopping: true}
	for _, frame := range []time.Time{at, at.Add(time.Second)} {
		j := jobsAt([]Job{job}, frame)[0]
		if j.Stopping || jobStatusLabel(j, true) != "执行中（回放）" || progressOf(j).Phase == "正在停止" {
			t.Fatalf("历史帧混入实时停止请求：%#v", j)
		}
	}
}
