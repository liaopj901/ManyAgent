package main

import (
	"fmt"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

// 详情与执行记录：正文按需从只读快照读取，在后台线程执行，不碰界面状态。

// readDetail 拼装一次选择的完整正文。图补丁只有首行摘要，全文（可能数百 KB 的工具输出）只在这里出现。
func readDetail(_ *App, snap hostSnapshot, env *clientEnvelope) (interface{}, *hostError) {
	var in getDetailCmd
	if err := payload(env, &in); err != nil {
		return nil, err
	}
	sel := in.Selection
	if sel.Kind == "edge" {
		return edgeDetail(snap, sel)
	}
	n, ok := snap.scene.node(sel.ID)
	if !ok {
		return nil, errNotFound("节点已不在当前视图中")
	}
	return nodeDetail(snap, sel, n)
}

// nodeDetail 读取节点原文：任务给简报，回执给答复，异常给错误，工具事件给参数或回执。
func nodeDetail(snap hostSnapshot, sel selectionPayload, n GraphNode) (*bridgeDetail, *hostError) {
	d := &bridgeDetail{Selection: sel, Title: kindTitle(n.Kind) + "详情", Name: n.Title, Kind: n.Kind, Subtitle: n.Preview, Body: n.Body}
	if n.Kind == "root" {
		d.Body = snap.src.Path
	}
	d.Preview, d.Markdown = detailPreview(n.Kind, n.Title, d.Body)
	meta := &bridgeDetailMeta{JobID: n.Job, Kind: n.Kind, RunState: nodeRunState(n), SourcePath: snap.src.Path}
	if j, has := jobOf(snap.visible, n.Job); has {
		fillJobMeta(meta, j, snap)
		if task, ok := snap.scene.node(taskKey(j.ID)); ok && task.Sub != "" {
			// 执行卡顶部显示的是“客户端 · 模型”，详情沿用同一行。
			meta.Executor = task.Executor
		}
		if n.Kind == "job" {
			meta.Materials = make([]bridgeMaterial, len(j.Materials))
			for i, m := range j.Materials {
				meta.Materials[i] = bridgeMaterial{Name: m.Name, Size: m.Size, From: m.From}
			}
			// 回放中不允许写操作：停止、交接、重试都只属于实时视图。
			if !snap.replay {
				d.Actions = actionsFor(j)
			}
		}
	}
	d.Meta = meta
	return d, nil
}

// actionsFor 按派单状态列出可用操作：运行中可停止，已交回可交给下游，失败可重试。
func actionsFor(j Job) []string {
	switch j.Status.Status {
	case "running":
		return []string{"stop"}
	case "returned":
		return []string{"handoff"}
	case "failed":
		return []string{"retry"}
	}
	return nil
}

// edgeDetail 读取一条交互的原文。边的正文是接收方实际收到的内容：
// 派发边是简报，交接边是材料快照，回执边是答复——与节点详情互不替代。
func edgeDetail(snap hostSnapshot, sel selectionPayload) (*bridgeDetail, *hostError) {
	e, ok := snap.edges[sel.ID]
	if !ok {
		return nil, errNotFound("连线已不在当前视图中")
	}
	from, _ := snap.scene.node(e.From)
	to, _ := snap.scene.node(e.To)
	title := "交互详情"
	if k := kindTitle(e.Kind); k != "" {
		title = k + " · 交互详情"
	}
	d := &bridgeDetail{Selection: sel, Title: title, Name: e.Title, Kind: e.Kind,
		Subtitle: from.Title + " → " + to.Title, Body: e.Body}
	d.Preview, d.Markdown = detailPreview(e.Kind, e.Title, e.Body)
	meta := &bridgeDetailMeta{JobID: to.Job, Kind: e.Kind, RunState: nodeRunState(to), FromTitle: from.Title, ToTitle: to.Title}
	if receiver, has := jobOf(snap.visible, to.Job); has {
		fillJobMeta(meta, receiver, snap)
		if e.Kind == "transfer" {
			// 交接正文由上游产出：上游的模型与强度证据单列，不与接收方混在一起。
			if upstream, ok := jobOf(snap.visible, from.Job); ok {
				meta.SenderModel, meta.SenderModelSource = modelLabel(upstream), upstream.ModelSource
				meta.SenderEffort, meta.SenderEffortSource = effortLabel(upstream), upstream.EffortSource
			}
		}
	}
	d.Meta = meta
	return d, nil
}

// fillJobMeta 填写任务级元数据：状态、权限、时间、模型与强度证据、进度。
// 模型与强度只陈述本单记录里的证据，不按客户端配置补默认值。
func fillJobMeta(meta *bridgeDetailMeta, j Job, snap hostSnapshot) {
	meta.Status, meta.Stopping = jobStatusLabel(j, snap.replay), j.Stopping && !snap.replay
	meta.Permission = "只读"
	if j.Edit {
		meta.Permission = "可修改"
	}
	if j.Coordinator != "" {
		meta.Coordinator = agentName(j.Coordinator)
	}
	meta.StartedAt = j.Started.Local().Format(time.RFC3339)
	meta.UpdatedAt = j.Updated.Local().Format(time.RFC3339)
	meta.Started = "派发于 " + j.Started.Local().Format("2006-01-02 15:04:05")
	if j.Status.Status != "running" && j.Status.Status != "interrupted" {
		meta.Duration = j.Updated.Sub(j.Started).Round(time.Second).String()
	}
	meta.Workspace = j.Workspace
	meta.Model, meta.ModelSource, meta.ModelUnknown = modelLabel(j), j.ModelSource, j.Model == ""
	meta.Effort, meta.EffortSource = effortLabel(j), j.EffortSource
	p := progressOf(j)
	meta.Progress = &bridgeProgress{Phase: p.Phase, Done: p.Done, Total: p.Total, Finished: p.Finished, Failed: p.Failed, Summary: p.summary()}
}

func jobOf(jobs []Job, id string) (Job, bool) {
	for _, j := range jobs {
		if j.ID == id {
			return j, true
		}
	}
	return Job{}, false
}

// readEvents 生成执行记录。列表不带事件正文；正文由前端选中后另发 detail.get。
func readEvents(_ *App, snap hostSnapshot, env *clientEnvelope) (interface{}, *hostError) {
	var in listEventsCmd
	if err := payload(env, &in); err != nil {
		return nil, err
	}
	if in.Scope != "workflow" && in.Scope != "job" {
		return nil, errBadRequest("events.list.scope")
	}
	jobs, title, single := snap.visible, "事件时间线", false
	if in.Scope == "job" {
		j, ok := jobOf(snap.visible, in.JobID)
		if !ok {
			return nil, errNotFound("未找到任务")
		}
		jobs, title, single = []Job{j}, "执行记录 · "+j.ID, true
	}
	rows := activities(jobs)
	slices.Reverse(rows)
	items := make([]bridgeActivity, len(rows))
	for i, ev := range rows {
		items[i] = bridgeActivity{
			At: ev.At.Local().Format(time.RFC3339), Key: ev.Key, Label: ev.Label, Job: ev.Job, Agent: ev.Agent,
			Kind: ev.Kind, Stage: ev.Stage, Call: ev.Call, Action: ev.Action, Effort: ev.Effort, Meta: ev.Meta,
		}
	}
	out := &bridgeEvents{Items: items, ScopeSummary: eventsScopeSummary(snap, jobs, len(rows), single), Title: title, Replay: snap.replay}
	if snap.replay && snap.frame >= 0 && snap.frame < len(snap.events) {
		out.Frame, out.FrameCount, out.FrameAt = snap.frame, len(snap.events), clockAt(snap.events[snap.frame].At)
	}
	return out, nil
}

// eventsScopeSummary 是事件窗口顶部的范围说明，文字与原生 eventsScopeSummary 一致。
func eventsScopeSummary(snap hostSnapshot, jobs []Job, count int, single bool) string {
	prefix := ""
	if snap.replay && snap.frame >= 0 && snap.frame < len(snap.events) {
		prefix = fmt.Sprintf("回放帧 %d/%d（截至 %s） · ", snap.frame+1, len(snap.events), clockAt(snap.events[snap.frame].At))
	}
	if single && len(jobs) == 1 {
		j := jobs[0]
		return fmt.Sprintf("%s%s · %s · 思考 %s · %s · %d 条记录 · 最新优先", prefix, agentName(j.Agent), modelLabel(j), effortLabel(j), jobStatusLabel(j, snap.replay), count)
	}
	if prefix != "" {
		return fmt.Sprintf("%s%d 张派单 · %d 条事件 · 最新优先", prefix, len(jobs), count)
	}
	return fmt.Sprintf("全工作流 · %d 张派单 · %d 条事件 · 最新优先", len(jobs), count)
}

// ---------------------------------------------------------------------------
// 来源的写操作：登记、改名、移除都要写注册表，放在后台线程
// ---------------------------------------------------------------------------

// registerDirectory 登记目录。App.register 负责校验路径与写注册表；名称留空时沿用目录名。
func registerDirectory(app *App, _ hostSnapshot, env *clientEnvelope) (interface{}, *hostError) {
	var in importSourceCmd
	if err := payload(env, &in); err != nil {
		return nil, err
	}
	path := strings.TrimSpace(in.Path)
	if path == "" || !filepath.IsAbs(path) {
		return nil, errInput("请输入派单父目录的绝对路径")
	}
	src, err := app.register(path, in.Name)
	if err != nil {
		return nil, errIO(err)
	}
	return src, nil
}

// importedSource 把新来源放进列表并切换过去。重新导入已移除的目录即恢复它。
func (h *uiHost) importedSource(data interface{}) *hostError {
	src := data.(Source)
	if i := slices.IndexFunc(h.wb.sources, func(s Source) bool { return s.ID == src.ID }); i >= 0 {
		h.wb.sources[i] = src
	} else {
		h.wb.sources = append(slices.Clone(h.wb.sources), src)
	}
	h.activateSource(src)
	return nil
}

// renameDirectory 改写来源名称。
func renameDirectory(app *App, _ hostSnapshot, env *clientEnvelope) (interface{}, *hostError) {
	var in renameSourceCmd
	if err := payload(env, &in); err != nil {
		return nil, err
	}
	if strings.TrimSpace(in.Name) == "" {
		return nil, errInput("请输入对话名称")
	}
	if err := app.renameSource(in.SourceID, in.Name); err != nil {
		return nil, errIO(err)
	}
	src, err := app.source(in.SourceID)
	if err != nil {
		return nil, errIO(err)
	}
	return src, nil
}

// renamedSource 更新列表里的名称。同目录改名不切换场景、不打断回放。
func (h *uiHost) renamedSource(data interface{}) *hostError {
	src := data.(Source)
	for i := range h.wb.sources {
		if h.wb.sources[i].ID == src.ID {
			h.wb.sources[i].Name = src.Name
		}
	}
	h.wb.resetSource(src) // 同 ID：只更新名称
	h.emit(kindState, h.state())
	return nil
}

// removeDirectory 把来源标记为移除。磁盘记录不动，运行中的任务继续。
func removeDirectory(app *App, _ hostSnapshot, env *clientEnvelope) (interface{}, *hostError) {
	var in removeSourceCmd
	if err := payload(env, &in); err != nil {
		return nil, err
	}
	if err := app.removeSource(in.SourceID); err != nil {
		return nil, errIO(err)
	}
	return in.SourceID, nil
}

// removedSource 从列表摘掉来源；移除的是当前对话时切到邻项。
func (h *uiHost) removedSource(data interface{}) *hostError {
	id := data.(string)
	previous := h.wb.sources
	h.wb.sources = slices.DeleteFunc(slices.Clone(h.wb.sources), func(s Source) bool { return s.ID == id })
	if h.wb.src.ID != id {
		h.emit(kindState, h.state())
		return nil
	}
	if next := nextSourceIndex(previous, h.wb.sources, id); next >= 0 {
		h.activateSource(h.wb.sources[next])
	} else {
		h.activateSource(Source{})
	}
	return nil
}
