package main

import (
	"fmt"
	"strings"
)

// taskProgress 汇总该派单已经观测到的工作量，计划与工具分别计数。
type taskProgress struct {
	Phase            string // 最新运行阶段或工具名。
	Done, Total      int    // 客户端上报的计划项完成数与总数。
	Finished, Failed int    // 结束的工具调用，Failed 是其中失败的数量。
}

func progressOf(j Job) taskProgress {
	p := taskProgress{Phase: "等待客户端响应"}
	seen := map[string]bool{}
	for _, s := range j.Steps {
		switch strings.ToUpper(s.State) {
		case "INIT", "REPORTED":
			if p.Phase == "等待客户端响应" {
				p.Phase = "模型已接入"
			}
		case "PLAN":
			p.Done, p.Total, p.Phase = s.Done, s.Total, s.Label
		case "ACTIVE", "RUNNING":
			p.Phase = "正在执行 " + s.Label
		case "DONE", "ERROR", "FAILED":
			// 一些客户端重复发送同一终态；旧日志无调用 ID，只能按终态记录计数。
			if s.Call != "" && seen[s.Call] {
				continue
			}
			seen[s.Call] = true
			p.Finished++
			p.Phase = "已执行 " + s.Label
			if s.State == "ERROR" || s.State == "FAILED" {
				p.Failed++
				p.Phase = "工具失败 " + s.Label
			}
		}
	}
	if j.Status.Status != "running" {
		p.Phase = statusTitle[j.Status.Status]
	}
	if j.Stopping {
		p.Phase = "正在停止"
	}
	return p
}
func (p taskProgress) summary() string {
	parts := []string{p.Phase}
	if p.Total > 0 {
		parts = append(parts, fmt.Sprintf("计划 %d/%d", p.Done, p.Total))
	}
	if p.Finished > 0 {
		parts = append(parts, fmt.Sprintf("%d 次工具调用已结束", p.Finished))
	}
	if p.Failed > 0 {
		parts = append(parts, fmt.Sprintf("%d 次失败", p.Failed))
	}
	return strings.Join(parts, "  ·  ")
}
