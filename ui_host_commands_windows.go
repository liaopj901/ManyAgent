package main

import (
	"fmt"
	"slices"
	"strconv"
	"strings"
	"time"
)

//
// 同步命令 run(h, env) *hostError：在界面线程执行，自己回复。
// 后台命令 bg(app, snap, env)：在后台线程执行，只读快照，返回纯数据；
// done(h, data)：回到界面线程更新状态，不回复，由 dispatch 统一发响应。

// acceptScan 把一次后台扫描的结果套到工作区并刷新界面。
// 发起时的来源、修订号或代次任一不符即整份丢弃：A→B→A 时旧 A 的扫描不能盖住新 A。
func (h *uiHost) acceptScan(r scanRequest, list []Source, jobs []Job, warnings []string, err error) {
	if h.closed.Load() || r.Generation != h.wb.generation || r.Revision != h.wb.sourceRevision || r.SourceID != h.wb.src.ID {
		return
	}
	if list != nil {
		h.wb.sources = list
		// 外部移除了当前来源：选后邻续接，尾部删除则往前找。
		if r.SourceID != "" && !slices.ContainsFunc(list, func(s Source) bool { return s.ID == r.SourceID }) {
			if next := nextSourceIndex([]Source{r.Source}, list, r.SourceID); next >= 0 {
				h.activateSource(list[next])
			} else {
				h.activateSource(Source{})
			}
			return
		}
	}
	switch {
	case r.SourceID == "":
		h.status = "导入派单目录以查看对话"
	case err != nil:
		// 读不出记录时界面仍可用：保留上一次的场景，只在状态栏说明。
		h.status = err.Error()
	default:
		// 先重算场景再发摘要：state 与紧随其后的 graph 补丁描述同一时刻。
		h.wb.loaded = true
		h.wb.acceptLive(jobs, warnings)
		h.status = h.statusLine()
	}
	h.emit(kindState, h.state())
	h.pushGraph()
}

// statusLine 生成当前视图的状态栏文字。
func (h *uiHost) statusLine() string {
	running, stopping := h.wb.sceneCounts()
	info := "实时"
	if h.wb.replay {
		info = "回放"
	}
	info += fmt.Sprintf(" · %d 项执行中", running)
	if stopping > 0 {
		info += fmt.Sprintf(" · %d 项正在停止", stopping)
	}
	if h.wb.warnings != "" {
		info = h.wb.warnings
	}
	return info
}

// chooseDirectory 让拥有者弹出原生目录对话框。取消返回空路径，不是失败。
func (h *uiHost) chooseDirectory(env *clientEnvelope) *hostError {
	if h.choose == nil {
		h.reply(env.RequestID, nil, errInput("当前宿主无法打开目录选择框"))
		return nil
	}
	h.reply(env.RequestID, bridgeChooseDir{Path: h.choose()}, nil)
	return nil
}

// search 找出匹配的节点键，包含尚未投影的工具事件。定位由前端再发 locate 完成，
// 这样 Enter 循环到下一个命中时不必重新搜索。
func (h *uiHost) search(env *clientEnvelope) *hostError {
	var in searchCmd
	if err := payload(env, &in); err != nil {
		return err
	}
	hits := searchWorkflow(h.wb.scene, h.wb.visible, in.Query)
	h.reply(env.RequestID, bridgeSearch{Hits: hits, Total: len(hits)}, nil)
	return nil
}

// focusOn 把选择落到一个节点上，并保证场景与它一致，然后按序推送 selection 与 graph。
//
// 工具事件（step/…）默认不占画布，只有被选中的那一个才投影出来；所以选中 step 时先重算
// 场景把它加进来，离开 step 时再重算把旧的折叠掉。两种情况是同一条规则：
// “场景跟随 focusStep”，由 workbench.project 统一处理，这里不分别打补丁。
func (h *uiHost) focusOn(key string) {
	h.wb.selected, h.wb.edge = key, nil
	if strings.HasPrefix(key, "step/") || strings.HasPrefix(h.wb.placement.focusStep, "step/") {
		h.wb.project(h.wb.visible)
	}
	h.pushSelection()
	h.pushGraph()
}

// selectItem 确认图上的一次点选。ID 必须在当前场景里；不存在的选择被拒绝，
// 前端据此结束“等待确认”状态，而不是永远挂着。
func (h *uiHost) selectItem(env *clientEnvelope) *hostError {
	var in selectCmd
	if err := payload(env, &in); err != nil {
		return err
	}
	switch in.Selection.Kind {
	case "node":
		if _, ok := h.wb.scene.node(in.Selection.ID); !ok {
			return errNotFound("节点已不在当前视图中")
		}
	case "edge":
		e, ok := h.proj.edgeLookup[in.Selection.ID]
		if !ok {
			return errNotFound("连线已不在当前视图中")
		}
		ec := e
		h.wb.selected, h.wb.edge = e.To, &ec
		h.pushSelection()
		h.pushGraph()
		h.reply(env.RequestID, bridgeAck{Accepted: true}, nil)
		return nil
	default:
		return errBadRequest("selection.kind")
	}
	h.focusOn(in.Selection.ID)
	h.reply(env.RequestID, bridgeAck{Accepted: true}, nil)
	return nil
}

// locate 定位一个节点。命中尚未投影的工具事件时，focusOn 先把它投影进场景并发新图，
// 再发定位：前端按顺序收到“图里有它了”和“移到它那里”，两步之间节点一定存在。
func (h *uiHost) locate(env *clientEnvelope) *hostError {
	var in locateCmd
	if err := payload(env, &in); err != nil {
		return err
	}
	key := in.NodeID
	// 先确认节点能出现在场景里，再改选择：定位失败时不留下半截状态。
	if strings.HasPrefix(key, "step/") {
		if !stepExists(h.wb.visible, key) {
			return errNotFound("事件已不在当前视图中")
		}
	} else if _, ok := h.wb.scene.node(key); !ok {
		return errNotFound("节点已不在当前视图中")
	}
	h.focusOn(key)
	n := h.wb.scene.Nodes[h.wb.scene.Index[key]]
	h.emit(kindLocate, bridgeLocate{NodeID: key, X: n.Pos.X + cardW/2.0, Y: n.Pos.Y + cardH/2.0})
	h.reply(env.RequestID, bridgeAck{Accepted: true}, nil)
	return nil
}

// stepExists 判断一条工具事件键（step/<任务>/<序号>）是否对应 visible 里的真实事件。
func stepExists(jobs []Job, key string) bool {
	rest, ok := strings.CutPrefix(key, "step/")
	if !ok {
		return false
	}
	id, index, ok := strings.Cut(rest, "/")
	if !ok {
		return false
	}
	n, err := strconv.Atoi(index)
	if err != nil || n < 0 {
		return false
	}
	for _, j := range jobs {
		if j.ID == id {
			return n < len(j.Steps)
		}
	}
	return false
}

// projectFrame 把回放定位到某一帧：选中该帧事件，用 jobsAt 得到该时刻的记录后重算场景。
// jobsAt 保证回放中的任务看不到未来的回执与模型证据，也不显示停止态。
func (h *uiHost) projectFrame(i int) {
	if i < 0 || i >= len(h.wb.events) {
		return
	}
	h.wb.frame = i
	h.wb.selected, h.wb.edge = h.wb.events[i].Key, nil
	h.wb.project(jobsAt(h.wb.live, h.wb.events[i].At))
}

// pushFrame 发出回放状态、选择与该帧的场景。
func (h *uiHost) pushFrame() {
	h.pushReplay()
	h.pushSelection()
	h.pushGraph()
}

// timeline 是回放条需要的时间线刻度。
func (h *uiHost) timeline() bridgeTimeline {
	events := make([]bridgeReplayEvent, len(h.wb.events))
	for i, ev := range h.wb.events {
		events[i] = bridgeReplayEvent{At: ev.At.Local().Format(time.RFC3339), Key: ev.Key, Label: ev.Label, Job: ev.Job, Kind: ev.Kind}
	}
	return bridgeTimeline{Replay: h.replayState(), Events: events}
}

// replayEnter 进入回放：从实时记录建时间线并停在第一帧。没有任何事件时不动。
func (h *uiHost) replayEnter(env *clientEnvelope) *hostError {
	if h.wb.src.ID == "" {
		return errInput("请先选择一个对话")
	}
	h.wb.events = activities(h.wb.live)
	if len(h.wb.events) == 0 {
		return errInput("当前工作流还没有可回放的事件")
	}
	h.wb.replay, h.wb.playing = true, true
	h.projectFrame(0)
	h.pushFrame()
	h.reply(env.RequestID, h.timeline(), nil)
	return nil
}

// replayPlay 继续播放。已到末尾时从头开始。
func (h *uiHost) replayPlay(env *clientEnvelope) *hostError {
	if !h.wb.replay {
		return errDenied("当前不在回放中")
	}
	h.wb.playing = true
	if h.wb.frame == len(h.wb.events)-1 {
		h.projectFrame(0)
		h.pushFrame()
		h.reply(env.RequestID, h.timeline(), nil)
		return nil
	}
	h.pushReplay()
	// 恢复播放若重新允许活跃动效，须同步发图补丁刷新 animating。
	h.pushGraph()
	h.reply(env.RequestID, bridgeAck{Accepted: true}, nil)
	return nil
}

// replayPause 暂停播放，当前帧保持不动。
func (h *uiHost) replayPause(env *clientEnvelope) *hostError {
	if !h.wb.replay {
		return errDenied("当前不在回放中")
	}
	h.wb.playing = false
	h.pushReplay()
	// 暂停回放须及时切回静态方向标与状态环。
	h.pushGraph()
	h.reply(env.RequestID, bridgeAck{Accepted: true}, nil)
	return nil
}

// replaySeek 跳到指定帧并暂停。越界的帧号被拒绝，而不是悄悄夹到端点。
func (h *uiHost) replaySeek(env *clientEnvelope) *hostError {
	var in seekReplayCmd
	if err := payload(env, &in); err != nil {
		return err
	}
	if !h.wb.replay {
		return errDenied("当前不在回放中")
	}
	if in.Frame < 0 || in.Frame >= len(h.wb.events) {
		return errInput(fmt.Sprintf("回放帧 %d 超出范围（共 %d 帧）", in.Frame, len(h.wb.events)))
	}
	h.wb.playing = false
	h.projectFrame(in.Frame)
	h.pushFrame()
	h.reply(env.RequestID, h.timeline(), nil)
	return nil
}

// replayExit 退出回放，回到实时记录。回放期间抵达的新回执此刻出现。
func (h *uiHost) replayExit(env *clientEnvelope) *hostError {
	if !h.wb.replay {
		h.reply(env.RequestID, bridgeAck{Accepted: true}, nil)
		return nil
	}
	h.wb.replay, h.wb.playing = false, false
	h.wb.events, h.wb.frame = nil, 0
	h.wb.selected, h.wb.edge = "", nil
	h.wb.project(h.wb.live)
	h.pushFrame()
	h.reply(env.RequestID, bridgeAck{Accepted: true}, nil)
	return nil
}

// replayTick 由拥有者的秒级时钟调用：播放中推进一帧，到末尾自动停止。
func (h *uiHost) replayTick() {
	if !h.wb.replay || !h.wb.playing {
		return
	}
	if h.wb.frame+1 >= len(h.wb.events) {
		h.wb.playing = false
		h.pushReplay()
		h.pushGraph()
		return
	}
	h.projectFrame(h.wb.frame + 1)
	h.pushFrame()
}

// setCollapsed 折叠或展开一个项目分组并持久化，重启后保留。
func (h *uiHost) setCollapsed(env *clientEnvelope) *hostError {
	var in setCollapsedCmd
	if err := payload(env, &in); err != nil {
		return err
	}
	if in.ProjectKey == "" {
		return errInput("缺少项目标识")
	}
	if err := saveProjectFold(h.wb.app.home, in.ProjectKey, in.Collapsed); err != nil {
		return errIO(err)
	}
	if in.Collapsed {
		if h.wb.collapsed == nil {
			h.wb.collapsed = map[string]bool{}
		}
		h.wb.collapsed[in.ProjectKey] = true
	} else {
		delete(h.wb.collapsed, in.ProjectKey)
	}
	h.emit(kindState, h.state())
	h.reply(env.RequestID, bridgeAck{Accepted: true}, nil)
	return nil
}
