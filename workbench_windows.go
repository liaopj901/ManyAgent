package main

import (
	"reflect"
	"slices"
	"strings"
)

// workbench 保存当前来源、选择和回放，只在界面线程更新。
type workbench struct {
	app             *App            // 共享的记录库和派单器。
	sources         []Source        // 已发现的记录目录。
	collapsed       map[string]bool // 按项目键保存的侧栏折叠状态。
	sourceRevision  uint64          // 来源或选择变化后，让已发出的后台扫描失效。
	generation      uint64          // 来源切换代次；快速 A→B→A 时用它丢弃旧 A 的迟到结果。
	src             Source          // 当前工作流。
	live, visible   []Job           // 实时记录和当前视图的投影。
	events          []Activity      // 回放使用的有序时间线。
	placement       Placement       // 稳定节点位置。
	scene           Scene           // 当前拓扑。
	selected        string          // 选中的节点键。
	edge            *Edge           // 选中的交互。
	playing, replay bool            // 回放播放状态与模式。
	frame           int             // 当前回放位置。
	loaded          bool            // 当前来源至少成功扫描过一次，包括空场景。
	warnings        string          // 当前数据源的异常信息。
	warningsList    []string        // 同上，未拼接的原列表；供整窗界面逐条展示。
}

// nextSourceIndex 在新列表中为被删除的会话挑选后邻续选，尾部删除则往前找。
func nextSourceIndex(previous, list []Source, wanted string) int {
	if len(list) == 0 {
		return -1
	}
	indices := make(map[string]int, len(list))
	for i, s := range list {
		indices[s.ID] = i
	}
	if i, ok := indices[wanted]; ok {
		return i
	}
	old := slices.IndexFunc(previous, func(s Source) bool { return s.ID == wanted })
	if old < 0 {
		return 0
	}
	for _, next := range previous[old+1:] {
		if i, ok := indices[next.ID]; ok {
			return i
		}
	}
	for j := old - 1; j >= 0; j-- {
		if i, ok := indices[previous[j].ID]; ok {
			return i
		}
	}
	return 0
}

// resetSource 切换当前来源。改名等同 ID 的情况只更新名称，保留场景、选择和回放。
// 真正切换时递增切换代次：A→B→A 之后，旧 A 的迟到结果虽然 sourceId 相同，
// 但代次已经不同，前端与后台扫描都可据此丢弃。
func (w *workbench) resetSource(s Source) bool {
	if s.ID == w.src.ID {
		w.src = s
		return false
	}
	w.generation++
	w.src = s
	w.sourceRevision++
	w.live = nil
	w.visible = nil
	w.events = nil
	w.frame = 0
	w.scene = Scene{}
	w.placement = Placement{}
	w.selected = ""
	w.edge = nil
	w.warnings = ""
	w.warningsList = nil
	w.replay = false
	w.playing = false
	w.loaded = false
	return true
}

// acceptLive 接受当前来源的实时记录。记录或警告变化时重算场景；回放期间不动当前视图。
func (w *workbench) acceptLive(jobs []Job, warnings []string) {
	warn := strings.Join(warnings, "  ·  ")
	changed := !reflect.DeepEqual(jobs, w.live) || w.warnings != warn
	w.warnings, w.warningsList = warn, warnings
	w.live = jobs
	if changed && !w.replay {
		w.project(jobs)
	}
}

// project 用给定记录重算当前场景。focusStep 让被单独检查的工具事件占一格，已有节点坐标不变。
func (w *workbench) project(jobs []Job) {
	w.visible = jobs
	w.placement.focusStep = w.selected
	w.scene = w.placement.build(jobs)
}

// sceneCounts 统计当前视图中执行中与停止中的派单；回放帧里不显示停止态。
func (w *workbench) sceneCounts() (running, stopping int) {
	for _, j := range w.visible {
		if j.Stopping && !w.replay {
			stopping++
		} else if j.Status.Status == "running" {
			running++
		}
	}
	return running, stopping
}
