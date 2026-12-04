package main

import (
	"strings"
	"testing"
	"time"
)

// 同一个调用的重复通知只能计数一次，回放不能提前泄露下一帧的计划。
func TestProgressAndCollapsedEvents(t *testing.T) {
	now := time.Now()
	j := Job{ID: "a", Status: Status{Agent: "claude", Status: "running", Started: now}}
	j.Steps = []Step{{Label: "Read", State: "ACTIVE", Call: "one", Time: now}, {Label: "Read", State: "DONE", Call: "one", Time: now}, {Label: "Read", State: "DONE", Call: "one", Time: now}, {Label: "验收", State: "plan", Done: 1, Total: 3, Time: now.Add(time.Second)}}
	jobs := []Job{j}
	p := Placement{}
	s := p.build(jobs)
	if len(s.Nodes) != 2 || progressOf(j).Finished != 1 || progressOf(j).Done != 1 {
		t.Fatal(len(s.Nodes), progressOf(j))
	}
	if progressOf(jobsAt(jobs, now)[0]).Total != 0 {
		t.Fatal("回放显示了未来计划")
	}
	if len(searchWorkflow(s, jobs, "Read")) != 3 {
		t.Fatal("折叠事件不可搜索")
	}
	p.focusStep = "step/a/2"
	s = p.build(jobs)
	if n, ok := s.node(p.focusStep); !ok || n.Title != "Read" || len(s.Nodes) != 3 {
		t.Fatal(s.Nodes)
	}
}
func TestMarkdownEventPreview(t *testing.T) {
	raw := "{\"tool_result\":{\"content\":[{\"type\":\"text\",\"text\":\"## 成果\\n\\n**已完成**\"}]}}"
	text, md := detailPreview("tool", "执行记录", raw)
	if !md || !strings.HasPrefix(text, "## 成果") {
		t.Fatal(text, md)
	}
}
