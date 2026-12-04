package main

import (
	"strings"
)

// 派单与停止。全部复用 App.start / App.requestStop：
// 校验、附件核对、“只派一次”（派工器独占创建任务目录）与 cancel 落盘都在那里，这里不另写规则。

// dispatchContext 给派单表单提供默认值：默认工作区、可随单的成功回执、交接或重试的种子。
// 全部来自内存中的实时记录。
func (h *uiHost) dispatchContext(env *clientEnvelope) *hostError {
	var in dispatchContextCmd
	if err := payload(env, &in); err != nil {
		return err
	}
	if in.Mode != "new" && in.Mode != "handoff" && in.Mode != "retry" {
		return errBadRequest("dispatch.context.mode")
	}
	if h.wb.src.ID == "" {
		return errInput("请先选择一个对话")
	}
	ctx := bridgeDispatchContext{Mode: in.Mode, SourceName: h.wb.src.Name, DefaultWorkspace: h.workspace(), ReturnedJobs: []bridgeReturnedJob{}}
	for _, j := range h.wb.live {
		if j.Status.Status != "returned" {
			continue
		}
		ctx.ReturnedJobs = append(ctx.ReturnedJobs, bridgeReturnedJob{ID: j.ID, Agent: j.Agent, Model: modelLabel(j), Workspace: j.Workspace})
	}
	switch in.Mode {
	case "handoff":
		// 交给下游：目标必须是已交回的任务，它会被预选为随单材料，工作区沿用原单。
		j, ok := jobOf(h.wb.live, in.JobID)
		if !ok || j.Status.Status != "returned" {
			return errNotFound("所选上游没有成功回执")
		}
		seed := jobSeed(j)
		ctx.HandoffJob = &seed
		ctx.DefaultWorkspace = j.Workspace
	case "retry":
		// 重试：沿用原单的执行者、工作区、写权限与去掉指令头的简报。失败单之外的任务不提供重试。
		j, ok := jobOf(h.wb.live, in.JobID)
		if !ok || j.Status.Status != "failed" {
			return errNotFound("未找到要重试的失败任务")
		}
		seed := jobSeed(j)
		ctx.RetryJob = &seed
		ctx.DefaultWorkspace = j.Workspace
	}
	if ctx.DefaultWorkspace == "" && in.JobID != "" {
		if j, ok := jobOf(h.wb.live, in.JobID); ok {
			ctx.DefaultWorkspace = j.Workspace
		}
	}
	h.reply(env.RequestID, ctx, nil)
	return nil
}

// jobSeed 把一张派单变成表单种子。
func jobSeed(j Job) bridgeJobSeed {
	return bridgeJobSeed{ID: j.ID, Agent: j.Agent, Workspace: j.Workspace, Brief: briefText(j.Brief), Edit: j.Edit, Status: j.Status.Status}
}

// launchDispatch 在后台启动派工器。App.start 在简报、运行状态落盘并持有 owner 锁后才返回，
// 所以这里返回成功就意味着那一单已经真实存在；重复提交由派工器的独占创建挡下。
func launchDispatch(app *App, snap hostSnapshot, env *clientEnvelope) (interface{}, *hostError) {
	var in createDispatchCmd
	if err := payload(env, &in); err != nil {
		return nil, err
	}
	if in.Brief == "" {
		return nil, errInput("请输入派单说明")
	}
	if len(in.Attach) > maxDispatchAttachments {
		return nil, errInput("随单材料过多")
	}
	id, err := app.start(snap.src, DispatchRequest{Agent: in.Agent, Workspace: in.Workspace, Brief: in.Brief, Attach: in.Attach, Edit: in.Edit})
	if err != nil {
		return nil, errDispatch(err)
	}
	return bridgeDispatchResult{ID: id}, nil
}

// maxDispatchAttachments 是单次派单可随附的上游回执数上限；正常工作流远达不到，只挡失控输入。
const maxDispatchAttachments = 256

// dispatchLaunched 派单成功后立即重读，新任务节点随之出现。
func (h *uiHost) dispatchLaunched(_ interface{}) *hostError {
	h.rescan()
	return nil
}

// requestStopJob 在后台写 cancel 文件。复用 App.requestStop：只有运行中的任务可停。
func requestStopJob(app *App, snap hostSnapshot, env *clientEnvelope) (interface{}, *hostError) {
	var in stopJobCmd
	if err := payload(env, &in); err != nil {
		return nil, err
	}
	if err := app.requestStop(snap.src, in.JobID); err != nil {
		if strings.Contains(err.Error(), "已结束或不存在") {
			return nil, &hostError{Code: "not-running", Message: err.Error()}
		}
		return nil, errIO(err)
	}
	return bridgeAck{Accepted: true}, nil
}

// stopRequested 停止请求已落盘：立即重读，让卡片进入“停止中”。
func (h *uiHost) stopRequested(_ interface{}) *hostError {
	h.rescan()
	return nil
}

// rescan 请求拥有者在后台重读当前来源。
func (h *uiHost) rescan() {
	if h.scan != nil {
		h.scan(scanRequest{SourceID: h.wb.src.ID, Revision: h.wb.sourceRevision, Generation: h.wb.generation, Source: h.wb.src})
	}
}
