package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// 受控派工器：真实的 dispatch.py + manyagent_observer.py，只把客户端换成记录参数的替身。
// 于是“附件、写权限、只派一次”测的都是生产路径——派工器的独占创建、简报拼装与状态落盘原样执行。
// 不需要给 Go 加任何注入钩子：App.dispatcher 指向这份副本即可。

// fakeClient 是 clients.py 的替身。它记录收到的完整 prompt，并按环境变量决定回执。
const fakeClient = `"""测试替身：不启动任何真实客户端。"""
import json, os
from pathlib import Path

NAMES = ("agy", "claude", "codex", "deepseek")

class ClientFailed(ValueError):
    pass

class JobCancelled(InterruptedError):
    pass

def answer(name, prompt, timeout, workspace, edit=False, cancel=None, approval="skip"):
    record = Path(os.environ["FAKE_CLIENT_LOG"])
    with record.open("a", encoding="utf-8") as f:
        f.write(json.dumps({"agent": name, "prompt": prompt, "workspace": str(workspace), "edit": edit}, ensure_ascii=False) + "\n")
    if os.environ.get("FAKE_CLIENT_REPLY") == "fail":
        raise ClientFailed("客户端在测试中报告失败")
    return os.environ.get("FAKE_CLIENT_REPLY", "替身客户端的回执")
`

// controlledDispatcher 在临时目录搭一份受控派工器，返回 dispatch.py 的路径。
func controlledDispatcher(t *testing.T) string {
	t.Helper()
	src := filepath.Join("skills", "local-agent-dispatch", "scripts")
	dir := t.TempDir()
	for _, name := range []string{"dispatch.py", "manyagent_observer.py", "agy_generation.py"} {
		raw, err := os.ReadFile(filepath.Join(src, name))
		if err != nil {
			t.Fatalf("读不到派工器 %s：%v", name, err)
		}
		if err := os.WriteFile(filepath.Join(dir, name), raw, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(dir, "clients.py"), []byte(fakeClient), 0o600); err != nil {
		t.Fatal(err)
	}
	return filepath.Join(dir, "dispatch.py")
}

// dispatchableHost 搭一个能真正派单的宿主：临时 MANYAGENT_HOME、受控派工器、一个记录目录。
func dispatchableHost(t *testing.T, upstream ...Job) *uiHost {
	t.Helper()
	t.Setenv("FAKE_CLIENT_LOG", filepath.Join(t.TempDir(), "client.jsonl"))
	t.Setenv("FAKE_CLIENT_REPLY", "")
	home := t.TempDir()
	app := &App{home: home, workspace: home, dispatcher: controlledDispatcher(t), store: Store{cache: map[string]cacheEntry{}}}
	jobsDir := filepath.Join(home, "jobs")
	writeTestJob(t, jobsDir, upstream...)
	src, err := app.register(jobsDir, "受控对话")
	if err != nil {
		t.Fatal(err)
	}
	wb := &workbench{app: app, sources: []Source{src}, src: src}
	h := newUIHost(wb)
	h.sink = &recordingSink{}
	h.goBG = func(work func()) { work() }
	h.toUI = func(run func()) { run() }
	h.scan = func(scanRequest) {
		jobs, warnings, err := app.store.snapshot(src)
		h.acceptScan(scanRequest{SourceID: src.ID, Revision: wb.sourceRevision, Generation: wb.generation, Source: src}, wb.sources, jobs, warnings, err)
	}
	h.scan(scanRequest{SourceID: src.ID, Source: src})
	return h
}

// clientCalls 读取替身客户端收到的调用。
func clientCalls(t *testing.T) []map[string]any {
	t.Helper()
	raw, err := os.ReadFile(os.Getenv("FAKE_CLIENT_LOG"))
	if os.IsNotExist(err) {
		return nil
	}
	if err != nil {
		t.Fatal(err)
	}
	var out []map[string]any
	for _, line := range strings.Split(strings.TrimSpace(string(raw)), "\n") {
		if line == "" {
			continue
		}
		var call map[string]any
		if err := json.Unmarshal([]byte(line), &call); err != nil {
			t.Fatal(err)
		}
		out = append(out, call)
	}
	return out
}

func TestHostDispatchAttachesReceiptsHonoursPermissionAndLaunchesOnce(t *testing.T) {
	base := time.Date(2026, 12, 3, 9, 0, 0, 0, time.Local)
	upA := Job{ID: "up-a", Status: Status{Agent: "codex", Status: "returned", Started: base, Updated: base.Add(time.Minute)}, Result: "甲的回执正文"}
	upB := Job{ID: "up-b", Status: Status{Agent: "claude", Status: "returned", Started: base, Updated: base.Add(time.Minute)}, Result: "乙的回执正文"}
	running := Job{ID: "still-running", Status: Status{Agent: "agy", Status: "running", Started: base, Updated: base}}
	h := dispatchableHost(t, upA, upB, running)
	sink := h.sink.(*recordingSink)

	// 派单上下文：只有已交回的两单可随单；交接预选目标并沿用其工作区。
	h.send("dispatch.context", map[string]string{"mode": "handoff", "jobId": "up-b"})
	ctx := dataOf[bridgeDispatchContext](sink, t)
	if len(ctx.ReturnedJobs) != 2 || ctx.HandoffJob == nil || ctx.HandoffJob.ID != "up-b" || ctx.ReturnedJobs[0].ID == "still-running" {
		t.Fatalf("派单上下文异常：%+v", ctx)
	}
	// 运行中的任务不能作为交接目标，失败任务才能重试。
	h.send("dispatch.context", map[string]string{"mode": "handoff", "jobId": "still-running"})
	if res := sink.lastResult(t); res.OK || res.Error.Code != "not-found" {
		t.Fatalf("运行中的任务不应可交接：%+v", res)
	}

	// 没有成功回执的上游不能随单：派工器根本不会被启动。
	h.send("dispatch.create", map[string]any{"agent": "codex", "workspace": h.wb.app.workspace, "brief": "多份上游附件", "edit": false, "attach": []string{"up-a", "still-running"}})
	if res := sink.lastResult(t); res.OK || res.Error.Code != "dispatch" {
		t.Fatalf("随单一个未交回的上游应失败：%+v", res)
	}
	if len(clientCalls(t)) != 0 {
		t.Fatal("校验失败时不应启动客户端")
	}

	// 真正的派单：两份附件、允许修改。简报是一段长中文，远超旧的 8192 字节上限。
	longBrief := strings.Repeat("把配置迁移到配置中心，保留旧变量回退并补齐单元测试。", 400)
	sink.envelopes = nil
	h.send("dispatch.create", map[string]any{"agent": "claude", "workspace": h.wb.app.workspace, "brief": longBrief, "edit": true, "attach": []string{"up-a", "up-b"}})
	res := sink.lastResult(t)
	if !res.OK || res.RequestID != "r1" || res.SourceID != h.wb.src.ID || res.Generation != h.wb.generation {
		t.Fatalf("派单失败或响应缺少标识：%+v", res)
	}
	created := dataOf[bridgeDispatchResult](sink, t)
	if !strings.HasPrefix(created.ID, "claude-") {
		t.Fatalf("新任务 ID 应带执行者前缀：%q", created.ID)
	}

	// 核对派工器真实落盘的记录：写权限、附件全文都在简报里。
	statusRaw, err := os.ReadFile(filepath.Join(h.wb.src.Path, created.ID, "status.json"))
	if err != nil {
		t.Fatalf("派工器没有创建任务目录：%v", err)
	}
	var status Status
	if err := json.Unmarshal(statusRaw, &status); err != nil {
		t.Fatal(err)
	}
	if status.Agent != "claude" || !status.Edit || status.Workspace != h.wb.app.workspace {
		t.Fatalf("状态文件的执行者/写权限/工作区不符：%+v", status)
	}
	brief, _ := os.ReadFile(filepath.Join(h.wb.src.Path, created.ID, "brief.md"))
	briefText := string(brief)
	for _, want := range []string{longBrief, "上游材料 up-a/result.md（供核查）", "甲的回执正文", "上游材料 up-b/result.md（供核查）", "乙的回执正文"} {
		if !strings.Contains(briefText, want) {
			t.Fatalf("落盘简报缺少 %q", want)
		}
	}
	if strings.Contains(briefText, "still-running") {
		t.Fatal("未选中的任务不应出现在简报里")
	}
	calls := clientCalls(t)
	if len(calls) != 1 || calls[0]["agent"] != "claude" || calls[0]["edit"] != true {
		t.Fatalf("替身客户端应恰好被调用一次并收到写权限：%+v", calls)
	}
	if got := calls[0]["prompt"].(string); !strings.Contains(got, longBrief) {
		t.Fatal("客户端没有收到完整的长简报")
	}

	// 派单成功后宿主立即重读：新任务出现在场景里。
	if _, ok := h.wb.scene.node(taskKey(created.ID)); !ok {
		t.Fatal("派单后新任务应出现在场景里")
	}

	// 只派一次：同一任务目录不可能被第二次创建——这里验证的是重复提交会各自产生新的任务目录，
	// 而“同一次提交只产生一单”由派工器的独占创建保证（第二个同名目录会失败）。
	h.send("dispatch.create", map[string]any{"agent": "claude", "workspace": h.wb.app.workspace, "brief": "第二单", "edit": false, "attach": []string{}})
	second := dataOf[bridgeDispatchResult](sink, t)
	if second.ID == created.ID || len(clientCalls(t)) != 2 {
		t.Fatalf("两次提交应产生两个任务目录：%q / %q", created.ID, second.ID)
	}
	if err := os.Mkdir(filepath.Join(h.wb.src.Path, created.ID), 0o700); !os.IsExist(err) {
		t.Fatalf("已有任务目录必须无法再次创建：%v", err)
	}

	// 校验失败：空简报、相对路径、未知执行者——都不启动客户端。
	before := len(clientCalls(t))
	for _, bad := range []map[string]any{
		{"agent": "codex", "workspace": h.wb.app.workspace, "brief": "   ", "edit": false, "attach": []string{}},
		{"agent": "codex", "workspace": "相对路径", "brief": "任务", "edit": false, "attach": []string{}},
		{"agent": "unknown-agent", "workspace": h.wb.app.workspace, "brief": "任务", "edit": false, "attach": []string{}},
	} {
		h.send("dispatch.create", bad)
		if res := sink.lastResult(t); res.OK || res.Error.Code != "dispatch" && res.Error.Code != "bad-request" {
			t.Fatalf("非法派单应失败：%+v", res)
		}
	}
	if len(clientCalls(t)) != before {
		t.Fatal("校验失败时不应启动客户端")
	}
}

func TestHostStopWritesCancelOnlyForRunningJobsAndSurfacesIOErrors(t *testing.T) {
	base := time.Date(2026, 12, 3, 9, 0, 0, 0, time.Local)
	running := Job{ID: "live-job", Status: Status{Agent: "codex", Status: "running", Started: base, Updated: base}}
	done := Job{ID: "done-job", Status: Status{Agent: "codex", Status: "returned", Started: base, Updated: base}, Result: "完成"}
	h := dispatchableHost(t, running, done)
	sink := h.sink.(*recordingSink)

	// 已结束与不存在的任务不能停。
	for _, id := range []string{"done-job", "no-such-job"} {
		h.send("job.stop", map[string]string{"jobId": id})
		if res := sink.lastResult(t); res.OK || res.Error.Code != "not-running" {
			t.Fatalf("停止 %s 应返回 not-running：%+v", id, res)
		}
	}
	if _, err := os.Stat(filepath.Join(h.wb.src.Path, "done-job", "cancel")); !os.IsNotExist(err) {
		t.Fatal("已结束的任务不应被写入 cancel")
	}

	// 运行中的任务：cancel 落盘，重读后卡片进入停止中。
	h.send("job.stop", map[string]string{"jobId": "live-job"})
	if !sink.lastResult(t).OK {
		t.Fatalf("停止运行中的任务失败：%+v", sink.lastResult(t))
	}
	if _, err := os.Stat(filepath.Join(h.wb.src.Path, "live-job", "cancel")); err != nil {
		t.Fatalf("没有写入 cancel 文件：%v", err)
	}
	for _, j := range h.wb.live {
		if j.ID == "live-job" && !j.Stopping {
			t.Fatal("停止请求后任务应显示为停止中")
		}
	}
	if h.summary().Stopping != 1 {
		t.Fatalf("摘要应计入 1 个停止中：%+v", h.summary())
	}

	// 读不出记录时要作为 io 错误回到界面，而不是崩溃或静默成功。
	// 把记录目录挪走：requestStop 读不到快照，界面收到可重试的失败。
	if err := os.Rename(h.wb.src.Path, h.wb.src.Path+"-offline"); err != nil {
		t.Fatal(err)
	}
	h.send("job.stop", map[string]string{"jobId": "live-job"})
	if res := sink.lastResult(t); res.OK || res.Error.Code != "io" || !res.Error.Retryable {
		t.Fatalf("记录目录不可读时应返回可重试的 io 错误：%+v", res)
	}
	// 详情读的是内存里已加载的记录，不碰磁盘：目录暂时不可达时仍能看已加载的内容。
	// 这是有意的——用户正在读的回执不该因为一次磁盘抖动消失。
	h.send("detail.get", map[string]any{"selection": map[string]any{"kind": "node", "id": "job/live-job", "sourceId": h.wb.src.ID}})
	if res := sink.lastResult(t); !res.OK {
		t.Fatalf("目录不可达时已加载的详情仍应可读：%+v", res)
	}
	// 而新派单要读记录核对附件，目录不可达时必须失败，不能凭旧状态把单发出去。
	h.send("dispatch.create", map[string]any{"agent": "codex", "workspace": h.wb.app.workspace, "brief": "目录不可达时派单", "edit": false, "attach": []string{}})
	if res := sink.lastResult(t); res.OK || res.Error.Code != "dispatch" {
		t.Fatalf("目录不可达时派单应失败：%+v", res)
	}
	if len(clientCalls(t)) != 0 {
		t.Fatal("目录不可达时不应启动客户端")
	}
}
