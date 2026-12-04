package main

import (
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
)

// hostError 是返回给前端的失败；Code 稳定，Message 给用户看。对应 types.ts 的 HostError。
type hostError struct {
	Code      string `json:"code"`
	Message   string `json:"message"`
	Retryable bool   `json:"retryable"`
}

func (e *hostError) Error() string { return e.Message }

// 协议错误码，与 types.ts 的 HostErrorCode 一致。
func errBadRequest(what string) *hostError {
	return &hostError{Code: "bad-request", Message: "命令格式无效：" + what}
}
func errStale() *hostError {
	return &hostError{Code: "stale-source", Message: "对话已切换，请在当前对话重试", Retryable: true}
}
func errNotFound(what string) *hostError {
	return &hostError{Code: "not-found", Message: what}
}
func errInput(msg string) *hostError {
	return &hostError{Code: "invalid-input", Message: msg, Retryable: true}
}
func errIO(err error) *hostError {
	return &hostError{Code: "io", Message: err.Error(), Retryable: true}
}
func errDispatch(err error) *hostError {
	return &hostError{Code: "dispatch", Message: err.Error(), Retryable: true}
}
func errInternal(err error) *hostError {
	return &hostError{Code: "internal", Message: err.Error(), Retryable: true}
}
func errDenied(msg string) *hostError {
	return &hostError{Code: "denied", Message: msg}
}

// hostResult 是命令的响应载荷，对应 types.ts 的 HostResult。
// RequestID 与来源三元组总是填写：前端据此把响应对回命令，并丢弃过期来源的结果。
type hostResult struct {
	OK         bool        `json:"ok"`
	RequestID  string      `json:"requestId"`
	SourceID   string      `json:"sourceId"`
	Generation uint64      `json:"generation"`
	Data       interface{} `json:"data,omitempty"`
	Error      *hostError  `json:"error,omitempty"`
}

// bridgeNotice 对应 types.ts 的 notice 事件。
type bridgeNotice struct {
	Level   string `json:"level"`
	Message string `json:"message"`
}

// hostSink 接收宿主产生的消息；实现方保证按调用顺序送达前端。
type hostSink interface{ send(hostEnvelope) }

// discardSink 在传输层尚未挂载时丢弃消息，使初始化顺序无关紧要。
type discardSink struct{}

func (discardSink) send(hostEnvelope) {}

// scanRequest 描述一次后台磁盘扫描的发起上下文。结果回传时三段标识必须仍然相符。
type scanRequest struct {
	SourceID   string
	Revision   uint64
	Generation uint64
	Source     Source
}

// uiHost 把整窗前端的一条命令翻译成对 workbench 的操作，并产出要发回的消息。
//
// 它不依赖 Walk 或 WebView2。所有字段只在界面线程读写；磁盘读取与派工经 goBG
// 移到后台线程，后台任务拿不到 uiHost，只把算好的纯数据经闭包交回界面线程。
type uiHost struct {
	wb        *workbench     // 工作区状态。
	proj      graphProjector // 图补丁的增量基线；重连或重新初始化时重置。
	seq       uint64         // 已发出的最大消息序号。
	status    string         // 状态栏文字，随 state 下发。
	sink      hostSink       // 传输层。
	animating bool           // 活跃动效开关；由拥有者按系统动画设置与回放状态设置。
	closed    atomic.Bool    // 关闭后拒绝新命令，后台任务的结果不再回传。后台线程也会读它。

	// 以下能力由拥有者注入。执行器为 nil 时（测试）就地同步运行；
	// scan / choose 为 nil 时对应命令返回明确的失败而不是崩溃。
	toUI              func(run func())  // 把闭包排回界面线程。
	goBG              func(work func()) // 在后台线程执行 work；work 经 toUI 回到界面线程。
	scan              func(scanRequest) // 请求一次磁盘扫描。
	choose            func() string     // 弹出原生目录对话框，取消返回空串。
	animationsEnabled func() bool       // 查询系统动画设置；未注入时默认开启。
	windowVisible     func() bool       // 查询主窗口是否可见且未最小化；未注入时默认可见。
}

func newUIHost(wb *workbench) *uiHost {
	return &uiHost{wb: wb, sink: discardSink{}, status: "正在读取本机派单记录"}
}

// emit 给消息盖上序号与来源三元组后交给传输层。
func (h *uiHost) emit(kind string, payload interface{}) {
	h.emitWithRequestID("", kind, payload)
}

// emitWithRequestID keeps command correlation on the envelope the WebView client matches.
func (h *uiHost) emitWithRequestID(requestID, kind string, payload interface{}) {
	h.seq++
	h.sink.send(hostEnvelope{V: bridgeProtocolVersion, Seq: h.seq, Kind: kind, RequestID: requestID, SourceID: h.wb.src.ID, Generation: h.wb.generation, Payload: payload})
}

// reply 结束一条命令：成功带数据，失败带错误。响应里的来源是宿主的当前值，不是命令声称的值。
func (h *uiHost) reply(requestID string, data interface{}, err *hostError) {
	r := hostResult{RequestID: requestID, SourceID: h.wb.src.ID, Generation: h.wb.generation, Data: data}
	if err != nil {
		r.Error = err
	} else {
		r.OK = true
	}
	h.emitWithRequestID(requestID, kindResult, r)
}

func (h *uiHost) say(level, message string) {
	h.emit(kindNotice, bridgeNotice{Level: level, Message: message})
}

// inBackground 把磁盘或派工工作移出界面线程。没有注入执行器时（测试）就地同步执行。
func (h *uiHost) inBackground(work func()) {
	if h.goBG == nil {
		work()
		return
	}
	h.goBG(work)
}

// stale 判断命令声称的来源是否已过期。未声明 sourceId 的命令不参与来源判断。
func (h *uiHost) stale(sourceID string, generation *uint64) bool {
	if sourceID != "" && sourceID != h.wb.src.ID {
		return true
	}
	return generation != nil && *generation != h.wb.generation
}

// ---------------------------------------------------------------------------
// 解析与分发
// ---------------------------------------------------------------------------

// bridgeCommandLimit 是单条前端命令的上限。派单正文是用户写的中文，每字 3 字节，
// 再加上多份附件 ID，远超图点击那种短消息；4 MiB 足够长简报，仍能挡住失控输入。
// 宿主 → 前端 的详情与事件响应不经过这里，不受此限。
const bridgeCommandLimit = 4 << 20

// handle 处理前端发来的一条原始消息，返回它是否是一条可识别的命令。
// 非法消息不回响应：没有可靠的 requestId 可回显。
func (h *uiHost) handle(raw string) bool {
	if h.closed.Load() || len(raw) > bridgeCommandLimit {
		return false
	}
	// 不允许未知字段：拼错的命令或载荷字段应当立刻暴露，而不是被静默忽略后变成“没反应”。
	dec := json.NewDecoder(strings.NewReader(raw))
	dec.DisallowUnknownFields()
	var env clientEnvelope
	if dec.Decode(&env) != nil || strings.TrimSpace(env.RequestID) == "" {
		return false
	}
	h.dispatch(&env)
	return true
}

// hostSnapshot 是发起后台命令那一刻的只读视图。
// 后台函数只能拿到它，拿不到 uiHost 或 workbench：场景、记录、选择在命令期间怎么变都不影响这次读取。
// 其中的切片与 map 归界面线程所有，后台只读。
type hostSnapshot struct {
	src      Source
	scene    Scene
	live     []Job // 实时记录。
	visible  []Job // 当前视图的记录（回放时是截至当前帧的）。
	events   []Activity
	selected string
	edgeID   string          // 当前选中边的稳定 ID；未选中边时为空。
	edges    map[string]Edge // 边 ID → 边。
	frame    int
	replay   bool
	playing  bool
}

// snapshot 在界面线程取当前状态的只读视图。
func (h *uiHost) snapshot() hostSnapshot {
	s := hostSnapshot{src: h.wb.src, scene: h.wb.scene, live: h.wb.live, visible: h.wb.visible, events: h.wb.events,
		selected: h.wb.selected, edges: h.proj.edgeLookup, frame: h.wb.frame, replay: h.wb.replay, playing: h.wb.playing}
	for id, e := range h.proj.edgeLookup {
		if h.wb.edge != nil && e == *h.wb.edge {
			s.edgeID = id
		}
	}
	return s
}

// commandSpec 描述一种命令在哪个线程执行、是否与当前来源绑定。
//
//   - run：整条命令在界面线程同步完成（选择、搜索、回放……只读写内存）。
//     处理函数自己回复；返回非 nil 时由 dispatch 回一条失败响应。
//   - bg + done：bg 在后台线程拿只读快照算出纯数据；done 回到界面线程用这份数据
//     更新状态并推送消息。成功响应由 dispatch 统一发，done 不回复。
//
// bg 的参数里没有 uiHost，所以后台线程在类型上就碰不到界面状态。
type commandSpec struct {
	// sourceless 的命令（初始化、目录选择、折叠）不做来源过期检查。
	sourceless bool
	run        func(h *uiHost, env *clientEnvelope) *hostError
	bg         func(app *App, snap hostSnapshot, env *clientEnvelope) (interface{}, *hostError)
	done       func(h *uiHost, data interface{}) *hostError
}

// payload 把命令载荷解码到具体类型。缺失载荷按零值处理，类型不符返回 bad-request。
func payload(env *clientEnvelope, in interface{}) *hostError {
	if env.Payload == nil {
		return nil
	}
	raw, err := json.Marshal(env.Payload)
	if err != nil || json.Unmarshal(raw, in) != nil {
		return errBadRequest(env.Type)
	}
	return nil
}

// commands 是宿主支持的全部命令。新增命令在此登记一行。
var commands = map[string]commandSpec{
	"host.initialize":        {sourceless: true, run: (*uiHost).initialize},
	"source.select":          {run: (*uiHost).selectSource},
	"source.chooseDirectory": {sourceless: true, run: (*uiHost).chooseDirectory},
	"project.setCollapsed":   {sourceless: true, run: (*uiHost).setCollapsed},
	"search":                 {run: (*uiHost).search},
	"locate":                 {run: (*uiHost).locate},
	"selection.select":       {run: (*uiHost).selectItem},
	"replay.enter":           {run: (*uiHost).replayEnter},
	"replay.play":            {run: (*uiHost).replayPlay},
	"replay.pause":           {run: (*uiHost).replayPause},
	"replay.seek":            {run: (*uiHost).replaySeek},
	"replay.exit":            {run: (*uiHost).replayExit},
	"source.import":          {bg: registerDirectory, done: (*uiHost).importedSource},
	"source.rename":          {bg: renameDirectory, done: (*uiHost).renamedSource},
	"source.remove":          {bg: removeDirectory, done: (*uiHost).removedSource},
	"detail.get":             {bg: readDetail},
	"events.list":            {bg: readEvents},
	"dispatch.context":       {run: (*uiHost).dispatchContext},
	"dispatch.create":        {bg: launchDispatch, done: (*uiHost).dispatchLaunched},
	"job.stop":               {bg: requestStopJob, done: (*uiHost).stopRequested},
}

// dispatch 按命令表执行：过期检查 → 在合适的线程运行 → 回响应。
func (h *uiHost) dispatch(env *clientEnvelope) {
	defer func() {
		// 一条命令处理中的意外不能让整个窗口消失；转成一条失败响应。
		if r := recover(); r != nil {
			h.reply(env.RequestID, nil, errInternal(fmt.Errorf("处理命令时出错：%v", r)))
		}
	}()
	spec, known := commands[env.Type]
	if !known {
		h.reply(env.RequestID, nil, &hostError{Code: "unknown-command", Message: "宿主不支持命令：" + env.Type})
		return
	}
	// 过期检查只对绑定来源的命令生效；响应里的来源始终是宿主的当前值。
	if !spec.sourceless && h.stale(env.SourceID, env.Generation) {
		h.reply(env.RequestID, nil, errStale())
		return
	}
	if spec.run != nil {
		if err := spec.run(h, env); err != nil {
			h.reply(env.RequestID, nil, err)
		}
		return
	}
	// 后台命令：在界面线程记下快照、App、代次与 requestId，再交给后台线程。
	app, snap, requestID, generation := h.wb.app, h.snapshot(), env.RequestID, h.wb.generation
	h.inBackground(func() {
		data, err := spec.bg(app, snap, env)
		h.onUI(func() {
			// 回到界面线程后代次变了就整体丢弃（含 A→B→A：sourceId 相同但代次不同），
			// 过期响应因此永远不会到达前端。
			if h.closed.Load() || h.wb.generation != generation {
				return
			}
			if err == nil && spec.done != nil {
				err = spec.done(h, data)
			}
			h.reply(requestID, data, err)
		})
	})
}

// onUI 把闭包排回界面线程。没有注入执行器时（测试）就地执行。
func (h *uiHost) onUI(run func()) {
	if h.toUI == nil {
		run()
		return
	}
	h.toUI(run)
}

// ---------------------------------------------------------------------------
// 快照与状态
// ---------------------------------------------------------------------------

// sceneHasActiveNodes 检查当前拓扑中是否存在活跃派单（实时执行/停止中，或回放中的执行中任务）。
func sceneHasActiveNodes(s Scene, replay bool) bool {
	for _, n := range s.Nodes {
		if activeVisualFor(n, replay).active {
			return true
		}
	}
	return false
}

// motionAllowed 仅在存在活跃任务、非暂停回放、窗口可见且系统允许动画时开启动效。
func motionAllowed(active, replay, playing, visible, animations bool) bool {
	return active && (!replay || playing) && visible && animations
}

// computeAnimating 按当前场景、回放播放状态、窗口可见性与系统动画设置计算实时动效开关。
func (h *uiHost) computeAnimating() bool {
	active := sceneHasActiveNodes(h.wb.scene, h.wb.replay)
	if !active || (h.wb.replay && !h.wb.playing) {
		return false
	}
	visible := h.windowVisible == nil || h.windowVisible()
	if !visible {
		return false
	}
	animations := h.animationsEnabled == nil || h.animationsEnabled()
	return motionAllowed(active, h.wb.replay, h.wb.playing, visible, animations)
}

// syncMotion 在系统动画设置或窗口最小化/恢复变化时按需推送 animating 变更。
func (h *uiHost) syncMotion() {
	if h.closed.Load() {
		return
	}
	next := h.computeAnimating()
	if next == h.animating {
		return
	}
	h.animating = next
	// 首次快照前由 initialize 统一携带初始 animating，避免抢发增量补丁。
	if h.proj.initialized {
		h.pushGraph()
	}
}

// graphInput 是当前场景的投影输入。每次投影前刷新 animating，保证与场景和回放状态同步。
func (h *uiHost) graphInput() graphProjectionInput {
	h.animating = h.computeAnimating()
	return graphProjectionInput{
		SourceID: h.wb.src.ID, Scene: h.wb.scene, Replay: h.wb.replay,
		Animating: h.animating, BaselineReady: h.wb.loaded, Selected: h.wb.selected, Edge: h.wb.edge,
	}
}

// summary 统计当前视图的工作量。警告逐条下发，前端自行排版。
func (h *uiHost) summary() bridgeSummary {
	running, stopping := h.wb.sceneCounts()
	return bridgeSummary{
		Jobs: len(h.wb.visible), Running: running, Stopping: stopping,
		Nodes: len(h.wb.scene.Nodes), Edges: len(h.wb.scene.Edges),
		Warnings: append([]string{}, h.wb.warningsList...),
	}
}

// state 是来源列表、折叠、摘要与能力；来源或折叠变化时前端据此重建侧栏。
func (h *uiHost) state() bridgeState {
	collapsed := map[string]bool{}
	for k, v := range h.wb.collapsed {
		collapsed[k] = v
	}
	return bridgeState{
		Revision: h.seq, SourceID: h.wb.src.ID, Sources: slices.Clone(h.wb.sources), Collapsed: collapsed,
		Summary: h.summary(), CanDispatch: h.canDispatch(), Status: h.status,
	}
}

// canDispatch 与 HTTP API 的判断一致：派工器脚本与 Python 都在。
func (h *uiHost) canDispatch() bool {
	if h.wb.app == nil {
		return false
	}
	_, scriptErr := os.Stat(h.wb.app.dispatcher)
	_, pythonErr := exec.LookPath("python")
	return scriptErr == nil && pythonErr == nil
}

// selection 返回宿主确认的当前选择；没有选择时为 nil。
func (h *uiHost) selection() *selectionPayload {
	if h.wb.selected == "" && h.wb.edge == nil {
		return nil
	}
	sel := selectionPayload{SourceID: h.wb.src.ID, Frame: h.wb.frame}
	if h.wb.edge != nil {
		sel.Kind, sel.ID = "edge", stableEdgeKey(*h.wb.edge, 0)
		for id, e := range h.proj.edgeLookup {
			if e == *h.wb.edge {
				sel.ID = id
			}
		}
	} else {
		sel.Kind, sel.ID = "node", h.wb.selected
	}
	if n, ok := h.wb.scene.node(h.wb.selected); ok {
		sel.JobID = n.Job
	}
	return &sel
}

// replayState 返回当前回放状态。
func (h *uiHost) replayState() bridgeReplayState {
	r := bridgeReplayState{Active: h.wb.replay, Playing: h.wb.playing, FrameCount: len(h.wb.events)}
	if h.wb.replay && h.wb.frame >= 0 && h.wb.frame < len(h.wb.events) {
		ev := h.wb.events[h.wb.frame]
		r.Frame, r.At, r.Label = h.wb.frame, clockAt(ev.At), ev.Label
	}
	return r
}

// initialize 响应前端在图就绪后发出的初始化请求。首次连接与重连走同一条命令：
// 每次都返回一份完整快照（图部分 reset=true），之后的补丁都相对这份快照。
func (h *uiHost) initialize(env *clientEnvelope) *hostError {
	h.proj = graphProjector{}
	patch, _ := h.proj.diff(h.graphInput())
	collapsed := map[string]bool{}
	for k, v := range h.wb.collapsed {
		collapsed[k] = v
	}
	h.reply(env.RequestID, bridgeSnapshot{
		ProtocolVersion: bridgeProtocolVersion, Revision: h.seq, Generation: h.wb.generation,
		SourceID: h.wb.src.ID, Sources: slices.Clone(h.wb.sources), Collapsed: collapsed, Graph: patch,
		Summary: h.summary(), Selection: h.selection(), Replay: h.replayState(),
		CanDispatch: h.canDispatch(), Workspace: h.workspace(), Status: h.status,
	}, nil)
	if h.scan != nil {
		h.scan(scanRequest{SourceID: h.wb.src.ID, Revision: h.wb.sourceRevision, Generation: h.wb.generation, Source: h.wb.src})
	}
	return nil
}

// pushGraph 发出当前场景相对上一条的增量；场景没变时不发。
func (h *uiHost) pushGraph() {
	if patch, changed := h.proj.diff(h.graphInput()); changed {
		h.emit(kindGraph, patch)
	}
}

// pushSelection 发出宿主确认的选择。
func (h *uiHost) pushSelection() {
	h.emit(kindSelection, h.selection())
}

// pushReplay 发出回放状态。
func (h *uiHost) pushReplay() {
	h.emit(kindReplay, h.replayState())
}

// workspace 是新派单的默认工作区。
func (h *uiHost) workspace() string {
	if h.wb.app == nil {
		return ""
	}
	return h.wb.app.workspace
}

// ---------------------------------------------------------------------------
// 来源管理
// ---------------------------------------------------------------------------

// selectSource 切换来源。记住选择、清空场景、启动一次扫描。
func (h *uiHost) selectSource(env *clientEnvelope) *hostError {
	var in selectSourceCmd
	if err := payload(env, &in); err != nil {
		return err
	}
	idx := slices.IndexFunc(h.wb.sources, func(s Source) bool { return s.ID == in.SourceID })
	if idx < 0 {
		return errNotFound("未找到对话")
	}
	h.activateSource(h.wb.sources[idx])
	h.reply(env.RequestID, bridgeAck{Accepted: true}, nil)
	return nil
}

// seed 是整窗模式启动时的初始来源选择：读来源列表，选中 focus（找不到则取第一个），
// 不改动上次记住的选择。之后由调用方触发首次扫描。
func (h *uiHost) seed(focus string) error {
	list, err := h.wb.app.sources()
	if err != nil {
		return err
	}
	h.wb.sources = list
	h.wb.resetSource(pickSource(list, focus))
	h.status = "正在读取  ·  " + h.wb.src.Path
	if h.wb.src.ID == "" {
		h.status = "导入派单目录以查看对话"
	}
	return nil
}

// pickSource 在列表里找到指定 ID 的来源；找不到时取第一个，列表为空返回零值。
// 被删掉的来源由列表首项接替。
func pickSource(list []Source, focus string) Source {
	for _, s := range list {
		if s.ID == focus {
			return s
		}
	}
	if len(list) == 0 {
		return Source{}
	}
	return list[0]
}

// Close 关闭命令层：之后拒绝新命令，正在后台的任务回来时结果被丢弃。
func (h *uiHost) Close() {
	h.closed.Store(true)
	h.sink = discardSink{}
}

// activateSource 切到指定来源，推进切换代次，发出新的完整状态与空场景，并记住这次选择。
// 重选当前来源不做任何事。
func (h *uiHost) activateSource(src Source) {
	if !h.wb.resetSource(src) {
		return
	}
	_ = os.WriteFile(filepath.Join(h.wb.app.home, "desktop-source"), []byte(src.ID), 0600)
	h.status = "正在读取  ·  " + src.Path
	if src.ID == "" {
		h.status = "导入派单目录以查看对话"
	}
	h.emit(kindState, h.state())
	h.pushGraph()
	if h.scan != nil {
		h.scan(scanRequest{SourceID: h.wb.src.ID, Revision: h.wb.sourceRevision, Generation: h.wb.generation, Source: src})
	}
}
