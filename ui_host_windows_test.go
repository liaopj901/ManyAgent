package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// recordingSink 按顺序记录宿主发出的消息，供断言消息次序与内容。
type recordingSink struct {
	envelopes []hostEnvelope
}

func (r *recordingSink) send(e hostEnvelope) { r.envelopes = append(r.envelopes, e) }

// kinds 返回消息种类序列，便于断言“先图后定位”这类顺序。
func (r *recordingSink) kinds() []string {
	out := make([]string, len(r.envelopes))
	for i, e := range r.envelopes {
		out[i] = e.Kind
	}
	return out
}

// payloadOf 把第一条指定种类消息的载荷解码到 dst。
func payloadOf[T any](r *recordingSink, t *testing.T, kind string) T {
	t.Helper()
	for _, e := range r.envelopes {
		if e.Kind != kind {
			continue
		}
		raw, _ := json.Marshal(e.Payload)
		var out T
		if err := json.Unmarshal(raw, &out); err != nil {
			t.Fatalf("%s 载荷无法解码：%v", kind, err)
		}
		return out
	}
	t.Fatalf("宿主没有发出 %s 消息；实际次序 %v", kind, r.kinds())
	var zero T
	return zero
}

// lastOf 把最近一条指定种类消息的载荷解码到 dst；同一轮里宿主可能多次推送同一种类。
func lastOf[T any](r *recordingSink, t *testing.T, kind string) T {
	t.Helper()
	for i := len(r.envelopes) - 1; i >= 0; i-- {
		if r.envelopes[i].Kind != kind {
			continue
		}
		raw, _ := json.Marshal(r.envelopes[i].Payload)
		var out T
		if err := json.Unmarshal(raw, &out); err != nil {
			t.Fatalf("%s 载荷无法解码：%v", kind, err)
		}
		return out
	}
	t.Fatalf("宿主没有发出 %s 消息；实际次序 %v", kind, r.kinds())
	var zero T
	return zero
}

// dataOf 返回最近一条成功响应的数据部分。
func dataOf[T any](r *recordingSink, t *testing.T) T {
	t.Helper()
	res := r.lastResult(t)
	raw, _ := json.Marshal(res.Data)
	var out T
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatalf("响应数据无法解码：%v", err)
	}
	return out
}

// lastResult 返回最近一条命令响应；没有则失败。
func (r *recordingSink) lastResult(t *testing.T) hostResult {
	t.Helper()
	for i := len(r.envelopes) - 1; i >= 0; i-- {
		if r.envelopes[i].Kind == kindResult {
			raw, _ := json.Marshal(r.envelopes[i].Payload)
			var res hostResult
			if err := json.Unmarshal(raw, &res); err != nil {
				t.Fatalf("响应无法解码：%v", err)
			}
			return res
		}
	}
	t.Fatal("宿主没有发出任何命令响应")
	return hostResult{}
}

// find 返回第一条指定种类的消息的载荷 JSON。
func (r *recordingSink) find(t *testing.T, kind string) string {
	t.Helper()
	for _, e := range r.envelopes {
		if e.Kind == kind {
			raw, _ := json.Marshal(e.Payload)
			return string(raw)
		}
	}
	t.Fatalf("宿主没有发出 %s 消息；实际次序 %v", kind, r.kinds())
	return ""
}

// testHost 用临时记录目录搭一个宿主：两个来源，当前为第一个。
func testHost(t *testing.T, jobs ...Job) (*uiHost, *recordingSink, *App) {
	t.Helper()
	home := t.TempDir()
	app := &App{home: home, workspace: home, store: Store{cache: map[string]cacheEntry{}}}
	dir := t.TempDir()
	writeTestJob(t, dir, jobs...)
	a, err := app.register(dir, "测试对话")
	if err != nil {
		t.Fatal(err)
	}
	wb := &workbench{app: app, sources: []Source{a}, src: a}
	h := newUIHost(wb)
	sink := &recordingSink{}
	h.sink = sink
	return h, sink, app
}

// writeTestJob 把任务写成派工器落盘的真实格式，让 Store.snapshot 能原样读回。
func writeTestJob(t *testing.T, dir string, jobs ...Job) {
	t.Helper()
	for _, j := range jobs {
		jobDir := filepath.Join(dir, j.ID)
		if err := os.MkdirAll(jobDir, 0700); err != nil {
			t.Fatal(err)
		}
		status := map[string]any{"agent": j.Agent, "workspace": j.Workspace, "edit": j.Edit, "status": j.Status.Status,
			"detail": j.Detail, "started": j.Started.UTC().Format(time.RFC3339), "updated": j.Updated.UTC().Format(time.RFC3339)}
		if j.Coordinator != "" {
			status["coordinator"] = j.Coordinator
		}
		if j.OriginProject != "" {
			status["origin_project"] = j.OriginProject
		}
		raw, _ := json.Marshal(status)
		files := map[string][]byte{"status.json": raw, "brief.md": []byte(j.Brief), "result.md": []byte(j.Result)}
		var events strings.Builder
		for _, step := range j.Steps {
			line, _ := json.Marshal(step)
			events.Write(line)
			events.WriteByte('\n')
		}
		files["events.jsonl"] = []byte(events.String())
		for name, body := range files {
			if err := os.WriteFile(filepath.Join(jobDir, name), body, 0600); err != nil {
				t.Fatal(err)
			}
		}
	}
}

// send 以给定上下文发一条命令，返回宿主是否接受了它的格式。
func (h *uiHost) send(typeName string, payload interface{}, context ...any) bool {
	raw, _ := json.Marshal(map[string]interface{}{"type": typeName, "requestId": "r1", "payload": payload})
	if len(context) == 2 {
		env := map[string]interface{}{"type": typeName, "requestId": "r1", "payload": payload}
		if id, ok := context[0].(string); ok && id != "" {
			env["sourceId"] = id
		}
		if g, ok := context[1].(uint64); ok {
			env["generation"] = g
		}
		raw, _ = json.Marshal(env)
	}
	return h.handle(string(raw))
}

func TestHostInitializeReturnsFullSnapshotWithGeneration(t *testing.T) {
	base := time.Date(2026, 12, 3, 9, 0, 0, 0, time.Local)
	h, sink, _ := testHost(t,
		Job{ID: "a", Status: Status{Agent: "codex", Status: "returned", Started: base, Updated: base.Add(time.Minute)}, Model: "gpt-5.3-codex", Brief: "任务甲", Result: "回执甲"},
		Job{ID: "b", Status: Status{Agent: "claude", Status: "running", Started: base.Add(time.Minute), Updated: base.Add(time.Minute)}, Model: "claude-sonnet-4.5", Brief: "任务乙",
			Materials: []Material{{Name: "a/result.md", From: "a", Size: len("回执甲"), Body: "回执甲"}}},
	)
	rescan(t, h)
	if !h.send("host.initialize", map[string]string{"reason": "initial"}) {
		t.Fatal("初始化命令被拒绝")
	}
	snap := dataOf[bridgeSnapshot](sink, t)
	if snap.ProtocolVersion != bridgeProtocolVersion || snap.SourceID != h.wb.src.ID || len(snap.Sources) != 1 {
		t.Fatalf("快照基础字段异常：%+v", snap)
	}
	// 图部分必须是完整场景：一条派发、一条交接、一个回执。
	if !snap.Graph.Reset || len(snap.Graph.UpsertNodes) != 4 || len(snap.Graph.UpsertEdges) != 3 {
		t.Fatalf("初始化的图不是完整快照：reset=%v nodes=%d edges=%d", snap.Graph.Reset, len(snap.Graph.UpsertNodes), len(snap.Graph.UpsertEdges))
	}
	if snap.Summary.Jobs != 2 || snap.Summary.Running != 1 || snap.Summary.Nodes != 4 {
		t.Fatalf("摘要与场景不一致：%+v", snap.Summary)
	}
	// 完整正文不能出现在图补丁里，只走详情。首行摘要除外。
	graph, _ := json.Marshal(snap.Graph)
	for _, secret := range []string{"要求：", "重点说明", "迁移完成\n\n"} {
		if strings.Contains(string(graph), secret) {
			t.Fatalf("图补丁泄露了正文 %q", secret)
		}
	}
	// 重连走同一条命令，再次拿到完整快照，且不改变来源与代次。
	before := h.wb.generation
	h.send("host.initialize", map[string]string{"reason": "reconnect"})
	second := sink.lastResult(t)
	if !second.OK || second.Generation != before || second.RequestID != "r1" {
		t.Fatalf("重连快照异常：%+v", second)
	}
}

// rescan 模拟拥有者的后台扫描：真实读取记录目录，再把结果交回宿主。
func rescan(t *testing.T, h *uiHost) {
	t.Helper()
	r := scanRequest{SourceID: h.wb.src.ID, Revision: h.wb.sourceRevision, Generation: h.wb.generation, Source: h.wb.src}
	list, err := h.wb.app.sources()
	if err != nil {
		t.Fatal(err)
	}
	jobs, warnings, err := h.wb.app.store.snapshot(h.wb.src)
	if err != nil {
		t.Fatal(err)
	}
	h.acceptScan(r, list, jobs, warnings, err)
}

func TestHostRejectsMalformedAndStaleCommands(t *testing.T) {
	h, sink, _ := testHost(t)
	before := *h.wb
	// 没有 requestId 的消息无法回响应，只能整体拒绝；eval 不是命令。
	for _, raw := range []string{`not json`, `{"type":"source.select"}`, ``, `{"type":"source.select","requestId":"x","payload":{"sourceId":"a"},"extra":1}`} {
		if h.handle(raw) {
			t.Fatalf("非法消息被接受：%s", raw)
		}
	}
	if h.handle(`{"type":"eval","requestId":"x","payload":{}}`) == false || len(sink.envelopes) != 1 {
		t.Fatal("未知命令应恰好产生一条失败响应")
	}
	if res := sink.lastResult(t); res.OK || res.Error.Code != "unknown-command" || res.RequestID != "x" {
		t.Fatalf("未知命令应返回 unknown-command 并回显 requestId：%+v", res)
	}
	// 过期：sourceId 指向别的来源。
	if !h.send("source.select", map[string]string{"sourceId": h.wb.src.ID}, "别的来源", h.wb.generation) {
		t.Fatal("命令格式应当合法")
	}
	if res := sink.lastResult(t); res.OK || res.Error.Code != "stale-source" || res.RequestID != "r1" {
		t.Fatalf("过期命令应返回 stale-source 并回显 requestId：%+v", res)
	}
	// 过期：代次不符（A→B→A 时旧 A 的命令）。
	h.send("source.select", map[string]string{"sourceId": h.wb.src.ID}, h.wb.src.ID, h.wb.generation+1)
	if res := sink.lastResult(t); res.OK || res.Error.Code != "stale-source" {
		t.Fatalf("代次不符应返回 stale-source：%+v", res)
	}
	// 载荷类型不符。
	if !h.send("source.select", map[string]int{"sourceId": 42}) {
		t.Fatal("命令格式应当合法")
	}
	if res := sink.lastResult(t); res.OK || res.Error.Code != "bad-request" {
		t.Fatalf("载荷类型不符应返回 bad-request：%+v", res)
	}
	if h.wb.src != before.src || h.wb.generation != before.generation || h.seq != uint64(len(sink.envelopes)) {
		t.Fatal("被拒绝的命令不应改动工作区状态")
	}
	// 超过上限的命令在解析前就被挡下；而一条 1.2 MB 的纯中文正文（远超旧的 8192 字节）必须能进入解析。
	if h.handle(`{"type":"search","requestId":"r1","payload":{"query":"` + strings.Repeat("长", int(bridgeCommandLimit)/3+10) + `"}}`) {
		t.Fatal("超过上限的命令不应被接受")
	}
	long := `{"type":"source.select","requestId":"r1","payload":{"sourceId":"` + h.wb.src.ID + `","note":"` + strings.Repeat("长", 400000) + `"}}`
	if !h.handle(long) {
		t.Fatal("长中文命令被错误拒绝")
	}
}

func TestHostSourceSwitchAdvancesGenerationAndRejectsOldResults(t *testing.T) {
	h, sink, app := testHost(t)
	second, err := app.register(t.TempDir(), "第二个")
	if err != nil {
		t.Fatal(err)
	}
	h.wb.sources = append(h.wb.sources, second)
	h.wb.sources[0].Name = "第一个"
	first := h.wb.src

	// A → B → A：sourceId 回到原值，但代次必须不同。
	gen0 := h.wb.generation
	for _, target := range []Source{second, first} {
		h.send("source.select", map[string]string{"sourceId": target.ID}, h.wb.src.ID, h.wb.generation)
		if res := sink.lastResult(t); !res.OK {
			t.Fatalf("切换到 %s 失败：%+v", target.Name, res)
		}
	}
	if h.wb.src.ID != first.ID || h.wb.generation != gen0+2 {
		t.Fatalf("A→B→A 后应在 A 且代次 +2：src=%s gen=%d", h.wb.src.ID, h.wb.generation)
	}
	// 用切换前的代次发命令：被判定过期，状态不变。
	h.send("source.select", map[string]string{"sourceId": first.ID}, first.ID, gen0)
	if res := sink.lastResult(t); res.OK || res.Error.Code != "stale-source" {
		t.Fatalf("旧代次的命令应被拒绝：%+v", res)
	}
	if h.wb.generation != gen0+2 {
		t.Fatal("被拒绝的命令不应改动代次")
	}
	// 每条响应与推送都带来源三元组。
	for _, e := range sink.envelopes {
		if e.V != bridgeProtocolVersion || e.Seq == 0 {
			t.Fatalf("消息缺少协议版本或序号：%+v", e)
		}
	}
	for i := 1; i < len(sink.envelopes); i++ {
		if sink.envelopes[i].Seq <= sink.envelopes[i-1].Seq {
			t.Fatal("消息序号必须严格递增")
		}
	}
	// 切换期间发起的扫描结果，回到界面时已过期：整体丢弃。
	stale := scanRequest{SourceID: second.ID, Revision: h.wb.sourceRevision - 1, Generation: h.wb.generation - 1, Source: second}
	n := len(sink.envelopes)
	h.acceptScan(stale, h.wb.sources, []Job{{ID: "过期"}}, nil, nil)
	if len(sink.envelopes) != n || len(h.wb.live) != 0 {
		t.Fatal("过期扫描结果被应用了")
	}
}

// sampleWorkflow 是一张带交接的两任务工作流：a 已交回，b 接收 a 的回执并在运行。
// 它同时提供两条含义不同的边（root→a 的派发、result/a→b 的交接）和一条可被搜索的工具事件。
func sampleWorkflow(base time.Time) []Job {
	// 派工器把上游回执以“上游材料 <任务>/<文件>（供核查）”标题写进接收方简报，
	// Store.snapshot 读回时据此重建材料并连线；只按派工器的真实格式构造，才能测到连线。
	const reply = "# 迁移完成\n\n新增配置中心读取。"
	a := Job{ID: "a", Status: Status{Agent: "codex", Status: "returned", Started: base, Updated: base.Add(time.Minute), Workspace: `D:\工作\支付`, Edit: true},
		Model: "gpt-5.3-codex", Effort: "high", Brief: "迁移支付渠道配置", Result: reply,
		Steps: []Step{{Time: base.Add(3 * time.Second), Label: "read_file", State: "DONE", Call: "c1", Data: `{"parameters":{"path":"config/env.go"}}`}}}
	b := Job{ID: "b", Status: Status{Agent: "claude", Status: "running", Started: base.Add(2 * time.Minute), Updated: base.Add(2 * time.Minute)},
		Model: "claude-sonnet-4.5", Brief: "补一份运维切换手册\n\n上游材料 a/result.md（供核查）\n" + reply}
	return []Job{a, b}
}

// edgeIDFor 返回场景里第一条从 from 到 to 的边的稳定 ID。
func edgeIDFor(t *testing.T, h *uiHost, from, to string) string {
	t.Helper()
	for id, e := range h.proj.edgeLookup {
		if e.From == from && e.To == to {
			return id
		}
	}
	t.Fatalf("场景里没有边 %s → %s", from, to)
	return ""
}

func TestHostLocateHiddenToolEventSendsGraphBeforeLocate(t *testing.T) {
	h, sink, _ := testHost(t, sampleWorkflow(time.Date(2026, 12, 3, 9, 0, 0, 0, time.Local))...)
	rescan(t, h)
	// 工具事件默认不占画布：场景里没有它，但搜索能找到。
	if _, ok := h.wb.scene.node("step/a/0"); ok {
		t.Fatal("工具事件不应默认出现在场景里")
	}
	h.send("search", map[string]string{"query": "read_file"})
	if got := dataOf[bridgeSearch](sink, t); got.Total != 1 || got.Hits[0] != "step/a/0" {
		t.Fatalf("搜索应命中未投影的工具事件：%+v", got)
	}

	// 定位它：消息次序必须是 selection → graph → locate → result。
	sink.envelopes = nil
	h.send("locate", map[string]string{"nodeId": "step/a/0"})
	if kinds := sink.kinds(); strings.Join(kinds, ",") != "selection,graph,locate,result" {
		t.Fatalf("定位隐藏事件的发送次序错误：%v", kinds)
	}
	patch := payloadOf[graphPatchPayload](sink, t, kindGraph)
	var located string
	for _, n := range patch.UpsertNodes {
		located += n.ID + " "
	}
	if !strings.Contains(located, "step/a/0 ") {
		t.Fatalf("定位前发出的图补丁必须已包含该节点：%s", located)
	}
	if patch.Reset {
		t.Fatal("展开一个工具事件不应重置整张图")
	}
	// 已有节点坐标不变：只有新节点是增量。
	if len(patch.UpsertNodes) != 1 || len(patch.RemoveNodes) != 0 {
		t.Fatalf("应只增量加入被定位的事件：%+v", patch)
	}
	pos := payloadOf[bridgeLocate](sink, t, kindLocate)
	n := h.wb.scene.Nodes[h.wb.scene.Index["step/a/0"]]
	if pos.NodeID != "step/a/0" || pos.X != n.Pos.X+cardW/2.0 || pos.Y != n.Pos.Y+cardH/2.0 {
		t.Fatalf("定位坐标应为卡片中心：%+v 节点 %+v", pos, n.Pos)
	}
	sel := payloadOf[*selectionPayload](sink, t, kindSelection)
	if sel == nil || sel.ID != "step/a/0" || sel.Kind != "node" || sel.SourceID != h.wb.src.ID {
		t.Fatalf("应同时确认选中：%+v", sel)
	}

	// 再定位到普通节点：之前展开的工具事件重新折叠，图里只剩一次移除。
	sink.envelopes = nil
	h.send("locate", map[string]string{"nodeId": "job/b"})
	if kinds := sink.kinds(); strings.Join(kinds, ",") != "selection,graph,locate,result" {
		t.Fatalf("定位次序错误：%v", kinds)
	}
	if patch := payloadOf[graphPatchPayload](sink, t, kindGraph); len(patch.RemoveNodes) != 1 || patch.RemoveNodes[0] != "step/a/0" {
		t.Fatalf("离开后工具事件应被折叠：%+v", patch)
	}

	// 不存在的节点：失败且不发任何推送。
	sink.envelopes = nil
	h.send("locate", map[string]string{"nodeId": "job/不存在"})
	if res := sink.lastResult(t); res.OK || res.Error.Code != "not-found" || len(sink.envelopes) != 1 {
		t.Fatalf("定位不存在的节点应只返回 not-found：%+v 消息 %v", res, sink.kinds())
	}
}

func TestHostSelectDistinguishesEdgeKindsAndKeepsBodiesApart(t *testing.T) {
	h, sink, _ := testHost(t, sampleWorkflow(time.Date(2026, 12, 3, 9, 0, 0, 0, time.Local))...)
	rescan(t, h)
	h.pushGraph()
	dispatchID := edgeIDFor(t, h, "root", "job/a")
	transferID := edgeIDFor(t, h, "result/a", "job/b")
	if dispatchID == transferID {
		t.Fatal("派发边与交接边必须有不同的稳定 ID")
	}

	pick := func(kind, id string) {
		h.send("selection.select", map[string]any{"selection": map[string]any{"kind": kind, "id": id, "sourceId": h.wb.src.ID}})
	}
	sink.envelopes = nil
	pick("edge", transferID)
	if res := sink.lastResult(t); !res.OK {
		t.Fatalf("选中交接边失败：%+v", res)
	}
	if h.wb.edge == nil || h.wb.edge.Kind != "transfer" || h.wb.edge.From != "result/a" || h.wb.selected != "job/b" {
		t.Fatalf("交接边未正确选中：%+v", h.wb.edge)
	}
	// 选中边后图补丁把它标为直接选中，节点选择清空。
	if patch := payloadOf[graphPatchPayload](sink, t, kindGraph); patch.SelectedEdge != transferID || patch.SelectedNode != "" {
		t.Fatalf("图补丁未反映选中的边：%+v", patch)
	}

	pick("edge", dispatchID)
	if h.wb.edge == nil || h.wb.edge.Kind != "dispatch" || h.wb.edge.Body != "迁移支付渠道配置" {
		t.Fatalf("派发边的正文应是简报：%+v", h.wb.edge)
	}

	// 不存在的边 ID 与未知 kind 都被拒绝，且不改动当前选择。
	pick("edge", "e:不存在")
	if res := sink.lastResult(t); res.OK || res.Error.Code != "not-found" || h.wb.edge == nil || h.wb.edge.Kind != "dispatch" {
		t.Fatalf("无效的边不应被选中：%+v edge=%+v", res, h.wb.edge)
	}
	pick("hyper", dispatchID)
	if res := sink.lastResult(t); res.OK || res.Error.Code != "bad-request" {
		t.Fatalf("未知的 selection.kind 应返回 bad-request：%+v", res)
	}
}

func TestHostReplayHidesFutureAndShowsNewReceiptsAfterExit(t *testing.T) {
	base := time.Date(2026, 12, 3, 9, 0, 0, 0, time.Local)
	jobs := sampleWorkflow(base)
	h, sink, _ := testHost(t, jobs...)
	rescan(t, h)

	h.send("replay.enter", nil)
	tl := dataOf[bridgeTimeline](sink, t)
	// 时间线：a 派发、a 的工具事件、a 回执、b 派发、b 材料 —— 共 5 帧，最新一帧在最后。
	if tl.Replay.FrameCount != len(h.wb.events) || len(tl.Events) != len(h.wb.events) || !tl.Replay.Active || !tl.Replay.Playing {
		t.Fatalf("进入回放的时间线异常：%+v", tl.Replay)
	}
	// 定位到 a 回执之前的那一帧：场景里不能有 result/a。
	seek := 1
	if tl.Events[seek].Kind == "result" {
		t.Fatal("测试前提：第 2 帧不应是回执")
	}
	h.send("replay.seek", map[string]int{"frame": seek})
	st := lastOf[bridgeReplayState](sink, t, kindReplay)
	if st.Frame != seek || st.Playing || st.At == "" || st.Label == "" {
		t.Fatalf("跳帧后的回放状态异常：%+v", st)
	}
	if _, ok := h.wb.scene.node("result/a"); ok {
		t.Fatal("回放到回执之前时不应看到未来的回执节点")
	}
	// 回放帧里运行中的任务标记为回放态，不显示停止态。
	if r := h.replayState(); !r.Active || r.Frame != seek {
		t.Fatalf("回放状态未更新：%+v", r)
	}

	// 回放期间磁盘上 b 交回了：新回执不能进入当前帧。
	done := sampleWorkflow(base)
	done[1].Status.Status = "returned"
	done[1].Status.Updated = base.Add(9 * time.Minute)
	done[1].Result = "# 切换手册\n\n先预发。"
	writeTestJob(t, h.wb.src.Path, done...)
	rescan(t, h)
	if _, ok := h.wb.scene.node("result/b"); ok {
		t.Fatal("回放期间抵达的新回执不应出现在历史帧里")
	}
	if len(h.wb.live) != 2 || h.wb.live[1].Status.Status != "returned" {
		t.Fatal("实时记录应已记下新回执，等待返回实时")
	}

	// 越界的帧号被拒绝；暂停与继续只改播放状态。
	h.send("replay.seek", map[string]int{"frame": len(h.wb.events)})
	if res := sink.lastResult(t); res.OK || res.Error.Code != "invalid-input" {
		t.Fatalf("越界帧号应被拒绝：%+v", res)
	}
	h.send("replay.play", nil)
	if lastOf[bridgeReplayState](sink, t, kindReplay).Playing != true {
		t.Fatal("继续播放失败")
	}
	h.send("replay.pause", nil)
	if lastOf[bridgeReplayState](sink, t, kindReplay).Playing != false {
		t.Fatal("暂停失败")
	}
	// 恢复播放后由时钟推进一帧：选择与图随之更新，顺序 replay → selection → graph。
	h.send("replay.play", nil)
	sink.envelopes = nil
	h.replayTick()
	if kinds := sink.kinds(); strings.Join(kinds, ",") != "replay,selection,graph" {
		t.Fatalf("回放推进的消息次序错误：%v", kinds)
	}

	// 返回实时：新回执出现。
	sink.envelopes = nil
	h.send("replay.exit", nil)
	if kinds := sink.kinds(); strings.Join(kinds, ",") != "replay,selection,graph,result" {
		t.Fatalf("退出回放的消息次序错误：%v", kinds)
	}
	if _, ok := h.wb.scene.node("result/b"); !ok || h.wb.replay || h.wb.events != nil {
		t.Fatal("返回实时后应出现期间新增的回执")
	}

	// 不在回放中时，播放/暂停/跳帧都是拒绝，退出是幂等的。
	for _, cmd := range []struct {
		typ     string
		payload interface{}
	}{{"replay.play", nil}, {"replay.pause", nil}, {"replay.seek", map[string]int{"frame": 0}}} {
		h.send(cmd.typ, cmd.payload)
		if res := sink.lastResult(t); res.OK || res.Error.Code != "denied" {
			t.Fatalf("不在回放中时 %s 应被拒绝：%+v", cmd.typ, res)
		}
	}
	h.send("replay.exit", nil)
	if !sink.lastResult(t).OK {
		t.Fatal("不在回放中时退出应当成功")
	}
}

func TestHostAnimatingTracksLiveReplaySystemAndWindowVisibility(t *testing.T) {
	base := time.Date(2026, 12, 3, 9, 0, 0, 0, time.Local)
	h, sink, _ := testHost(t, sampleWorkflow(base)...)
	sysAnim := true
	visible := true
	h.animationsEnabled = func() bool { return sysAnim }
	h.windowVisible = func() bool { return visible }

	rescan(t, h)
	sink.envelopes = nil
	if !h.send("host.initialize", map[string]string{"reason": "initial"}) {
		t.Fatal("初始化命令被拒绝")
	}
	snap := dataOf[bridgeSnapshot](sink, t)
	if !snap.Graph.Animating {
		t.Fatal("实时存在运行中任务且窗口可见、系统动画开启时，初始快照应为 animating=true")
	}

	// 窗口最小化时 syncMotion 应及时发出仅刷新 animating=false 的补丁。
	sink.envelopes = nil
	visible = false
	h.syncMotion()
	if patch := lastOf[graphPatchPayload](sink, t, kindGraph); patch.Animating {
		t.Fatalf("窗口隐藏后应关闭 animating：%+v", patch)
	}

	// 恢复可见后立即重新开启 animating=true。
	sink.envelopes = nil
	visible = true
	h.syncMotion()
	if patch := lastOf[graphPatchPayload](sink, t, kindGraph); !patch.Animating {
		t.Fatalf("窗口恢复后应重新开启 animating：%+v", patch)
	}

	// 关闭系统动画效果后应切换为静态标志。
	sink.envelopes = nil
	sysAnim = false
	h.syncMotion()
	if patch := lastOf[graphPatchPayload](sink, t, kindGraph); patch.Animating {
		t.Fatalf("系统减少动态效果时应关闭 animating：%+v", patch)
	}
	sink.envelopes = nil
	sysAnim = true
	h.syncMotion()
	if patch := lastOf[graphPatchPayload](sink, t, kindGraph); !patch.Animating {
		t.Fatalf("系统动画恢复后应开启 animating：%+v", patch)
	}

	// 进入回放自动播放第 1 帧（任务 a 刚派发、执行中）：应开启回放动效。
	sink.envelopes = nil
	h.send("replay.enter", nil)
	if patch := lastOf[graphPatchPayload](sink, t, kindGraph); !patch.Replay || !patch.Animating {
		t.Fatalf("正在播放且含活动节点的回放应开启 animating：%+v", patch)
	}

	// 暂停回放须推送 animating=false。
	sink.envelopes = nil
	h.send("replay.pause", nil)
	if patch := lastOf[graphPatchPayload](sink, t, kindGraph); patch.Animating {
		t.Fatalf("暂停回放必须关闭 animating：%+v", patch)
	}

	// 恢复播放须推送 animating=true。
	sink.envelopes = nil
	h.send("replay.play", nil)
	if patch := lastOf[graphPatchPayload](sink, t, kindGraph); !patch.Animating {
		t.Fatalf("恢复回放播放必须开启 animating：%+v", patch)
	}

	// 跳帧自动暂停：animating 必须为 false。
	sink.envelopes = nil
	h.send("replay.seek", map[string]int{"frame": 1})
	if patch := lastOf[graphPatchPayload](sink, t, kindGraph); patch.Animating {
		t.Fatalf("回放跳帧停住时不应继续 animating：%+v", patch)
	}

	// 退回实时且所有任务交回后，animating 关闭。
	h.send("replay.exit", nil)
	done := sampleWorkflow(base)
	done[1].Status.Status = "returned"
	done[1].Status.Updated = base.Add(9 * time.Minute)
	done[1].Result = "全部交回"
	writeTestJob(t, h.wb.src.Path, done...)
	sink.envelopes = nil
	rescan(t, h)
	if patch := lastOf[graphPatchPayload](sink, t, kindGraph); patch.Animating {
		t.Fatalf("全部任务结束后应关闭 animating：%+v", patch)
	}
}
