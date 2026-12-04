package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/jchv/go-webview2/webviewloader"

	"github.com/lxn/win"
)

// uiProbe 是整窗前端报告的自身状态，由测试脚本从页面里读出。
type uiProbe struct {
	HasWebView       bool   `json:"hasWebView"`       // 页面能看到 window.chrome.webview。
	HostInjected     bool   `json:"hostInjected"`     // window.manyAgentHost 是否存在。
	RootChildren     int    `json:"rootChildren"`     // React 是否已挂载。
	Title            string `json:"title"`            // 文档标题。
	Scripts          int    `json:"scripts"`          // 页面里的脚本数。
	StyleSheets      int    `json:"styleSheets"`      // 已加载的样式表数。
	FailedResources  int    `json:"failedResources"`  // 加载失败的资源数。
	ExternalRequests int    `json:"externalRequests"` // 指向 manyagent.local 之外的资源请求数。
	HostOrigin       string `json:"hostOrigin"`       // 页面的协议与来源。
}

func hasWebView2Runtime(t *testing.T) {
	t.Helper()
	if version, err := webviewloader.GetInstalledVersion(); err != nil || version == "" {
		t.Skipf("当前环境未安装 WebView2 Runtime：%v", err)
	}
}

// liveUIWindow 搭一个真实的整窗 WebView2 并加载嵌入的前端产物，返回已就绪的窗口与泵消息的辅助函数。
func liveUIWindow(t *testing.T) (*uiWindow, *uiHost, chan string, chan string, func(time.Duration, func() bool) bool) {
	t.Helper()
	hasWebView2Runtime(t)
	runtime.LockOSThread()
	t.Cleanup(runtime.UnlockOSThread)
	win.OleInitialize()
	t.Cleanup(win.OleUninitialize)

	h, _, _ := testHost(t, sampleWorkflow(time.Now().Add(-time.Hour))...)
	rescan(t, h)
	desktop := &desktop{}
	def := desktop.windowDefinition()
	if err := def.Create(); err != nil {
		t.Fatalf("创建测试窗口失败：%v", err)
	}
	mw := desktop.window
	mw.StatusBar().SetVisible(false)
	t.Cleanup(func() { mw.Dispose() })

	dataDir := t.TempDir()
	ui, err := newUIWindow(mw, desktop.webSurface, dataDir, h)
	if err != nil {
		t.Fatalf("整窗 WebView2 初始化失败：%v", err)
	}
	// 关闭控制器后浏览器进程是异步退出的，会再占用数据目录几百毫秒；
	// 等它释放再让 TempDir 清理，否则 RemoveAll 报 Access is denied。
	t.Cleanup(func() {
		ui.Close()
		waitDirReleased(filepath.Join(dataDir, "webview2-ui"))
	})
	// 拦在命令层与传输层之间：记录前端发来的命令类型和宿主发出的消息种类。
	gotCommand := make(chan string, 64)
	sentKinds := make(chan string, 256)
	h.sink = &probeSink{inner: ui, kinds: sentKinds}
	origMessage := ui.chromium.MessageCallback
	ui.chromium.MessageCallback = func(raw string) {
		var env struct {
			Type      string `json:"type"`
			RequestID string `json:"requestId"`
		}
		if json.Unmarshal([]byte(raw), &env) == nil && env.RequestID != "" {
			select {
			case gotCommand <- env.Type:
			default:
			}
		}
		origMessage(raw)
	}
	pumpUntil := func(timeout time.Duration, pred func() bool) bool {
		deadline := time.Now().Add(timeout)
		var msg win.MSG
		for time.Now().Before(deadline) {
			if pred() {
				return true
			}
			for win.PeekMessage(&msg, 0, 0, 0, win.PM_REMOVE) {
				win.TranslateMessage(&msg)
				win.DispatchMessage(&msg)
			}
			time.Sleep(15 * time.Millisecond)
		}
		return pred()
	}
	return ui, h, gotCommand, sentKinds, pumpUntil
}

// TestUIWindowBridgeRoundTripWithRealWebView2 验证消息桥在真实 WebView2 里双向连通：
// 页面发 host.initialize → 命令层处理 → 快照经 PostWebMessageAsJSON 回到页面并被 JS 收到。
//
// 页面里挂的是测试专用的最小客户端，不依赖应用代码如何选择宿主：
// 应用入口与桥的接线归 2，这里只证明宿主一侧的契约在真实运行时成立。
func TestUIWindowBridgeRoundTripWithRealWebView2(t *testing.T) {
	ui, h, gotCommand, sentKinds, pumpUntil := liveUIWindow(t)

	// ── 第一段：离线启动 ── 页面脚本执行完才有标题与样式表；等到 React 挂载为止。
	var probe uiProbe
	if !pumpUntil(15*time.Second, func() bool {
		probe = readUIProbe(ui, pumpUntil)
		return probe.RootChildren > 0 && probe.StyleSheets > 0
	}) {
		t.Fatalf("嵌入的前端没有在真实 WebView2 里启动：%+v", probe)
	}
	if !probe.HasWebView || probe.Scripts == 0 || probe.FailedResources != 0 || probe.ExternalRequests != 0 {
		t.Fatalf("整窗页面状态异常：%+v", probe)
	}
	if probe.HostOrigin != uiOrigin {
		t.Errorf("页面来源应为 %s，实际 %s", uiOrigin, probe.HostOrigin)
	}
	t.Logf("整窗页面离线启动：origin=%s title=%q scripts=%d styles=%d rootChildren=%d",
		probe.HostOrigin, probe.Title, probe.Scripts, probe.StyleSheets, probe.RootChildren)
	// 白名单之外的资源：即使来自页面自身，也拿不到内容。
	// 探测是异步的（fetch 返回 Promise），结果经一条专门的消息回传。
	leakCh := make(chan string, 1)
	prevLeak := ui.chromium.MessageCallback
	ui.chromium.MessageCallback = func(raw string) {
		if after, ok := strings.CutPrefix(raw, "__leak__:"); ok {
			select {
			case leakCh <- after:
			default:
			}
			return
		}
		prevLeak(raw)
	}
	ui.chromium.Eval(`(async () => {
		let result;
		try { const r = await fetch("https://manyagent.local/main.go");
			result = "status " + r.status + (r.ok ? " LEAKED:" + (await r.text()).slice(0, 40) : " blocked"); }
		catch (e) { result = "blocked (" + (e && e.name) + ")"; }
		window.chrome.webview.postMessage("__leak__:" + result);
	})()`)
	var leaked string
	pumpUntil(3*time.Second, func() bool {
		select {
		case leaked = <-leakCh:
			return true
		default:
			return false
		}
	})
	ui.chromium.MessageCallback = prevLeak
	// 必须明确看到被拒绝：拿不到结果不算通过。
	if !strings.Contains(leaked, "blocked") && !strings.Contains(leaked, "403") {
		t.Fatalf("白名单之外的资源未被拒绝（或探测没有返回结果）：%q", leaked)
	}
	t.Logf("对 main.go 的请求：%s", leaked)

	// ── 第二段：消息桥往返 ──

	// 除真实应用自身的客户端外，再挂一个只记录宿主消息的探针。对象是宿主消息，
	// 字符串是绑定层对页面命令的回显；探针只记录、不回发，避免形成回声风暴。
	ui.chromium.Eval(`(() => {
		window.__rx = [];
		window.chrome.webview.addEventListener("message", (ev) => {
			if (typeof ev.data === "object" && ev.data && ev.data.kind !== undefined) window.__rx.push(ev.data);
		});
		window.chrome.webview.postMessage(JSON.stringify({type: "host.initialize", requestId: "live-1", payload: {reason: "initial"}}));
	})()`)

	if !pumpUntil(5*time.Second, func() bool {
		select {
		case <-gotCommand:
			return true
		default:
			return false
		}
	}) {
		t.Fatal("页面发出的 host.initialize 没有到达宿主")
	}
	if !ui.ready {
		t.Fatal("收到命令后握手应标记完成")
	}
	if !pumpUntil(5*time.Second, func() bool {
		for _, k := range drainKinds(sentKinds) {
			if k == kindResult {
				return true
			}
		}
		return false
	}) {
		t.Fatal("宿主没有发出 host.initialize 的响应")
	}

	// 宿主发出 ≠ 页面已处理：PostWebMessageAsJSON 是异步投递的。等到页面的监听器真的收到为止。
	// 由宿主主动读取页面记录的信封，不经页面回发，避免回声。
	var env hostEnvelope
	if !pumpUntil(5*time.Second, func() bool {
		raw := evalToString(t, ui, pumpUntil, `JSON.stringify(window.__rx.find(e => e.kind === "result") || null)`)
		return json.Unmarshal([]byte(raw), &env) == nil && env.Kind == kindResult
	}) {
		t.Fatalf("页面没有收到宿主响应；宿主已发：%v", drainKinds(sentKinds))
	}
	// 页面把宿主消息当对象收到：协议版本、序号与来源三元组原样到达。
	if env.V != bridgeProtocolVersion || env.Seq == 0 || env.RequestID != "live-1" || env.SourceID != h.wb.src.ID || env.Generation != h.wb.generation {
		t.Fatalf("页面收到的信封不完整：%+v", env)
	}
	var res hostResult
	if err := json.Unmarshal(mustJSON(env.Payload), &res); err != nil {
		t.Fatal(err)
	}
	if !res.OK || res.RequestID != "live-1" || res.SourceID != h.wb.src.ID || res.Generation != h.wb.generation {
		t.Fatalf("响应必须回显 requestId 与来源三元组：%+v", res)
	}
	var snapshot bridgeSnapshot
	if err := json.Unmarshal(mustJSON(res.Data), &snapshot); err != nil {
		t.Fatal(err)
	}
	if !snapshot.Graph.Reset || snapshot.SourceID != h.wb.src.ID || snapshot.Generation != h.wb.generation || len(snapshot.Graph.UpsertNodes) != 4 {
		t.Fatalf("页面收到的快照不完整：%+v", snapshot)
	}
	// 回声不得被当成命令：再发一条 search，宿主必须恰好处理一次、恰好回应一次。
	// 绑定层会把这条命令回显给页面；若宿主把回声也当命令，这里会看到两次。
	ui.chromium.Eval(`window.chrome.webview.postMessage(JSON.stringify({type: "search", requestId: "live-2", payload: {query: "read_file"}}))`)
	deadline := time.Now().Add(5 * time.Second)
	results := "0"
	for time.Now().Before(deadline) && results == "0" {
		results = evalToString(t, ui, pumpUntil, `String(window.__rx.filter(e => e.kind === "result" && e.payload && e.payload.requestId === "live-2").length)`)
		if results == "0" {
			pumpUntil(50*time.Millisecond, func() bool { return false })
		}
	}
	if results == "0" {
		t.Fatalf("宿主没有回应 search：收到命令=%v，ready=%v，closed=%v", drainKinds(gotCommand), ui.ready, h.closed.Load())
	}
	// 多泵一会儿：若命令或响应重复，探针会看到多于一条同 requestId 的结果。
	pumpUntil(400*time.Millisecond, func() bool { return false })
	searches := 0
	for {
		select {
		case c := <-gotCommand:
			if c == "search" {
				searches++
			}
			continue
		default:
		}
		break
	}
	results = evalToString(t, ui, pumpUntil, `String(window.__rx.filter(e => e.kind === "result" && e.payload && e.payload.requestId === "live-2").length)`)
	if searches != 1 || results != "1" {
		t.Fatalf("命令应恰好处理并回应一次：处理 %d 次，响应 %s 次", searches, results)
	}
	t.Logf("真实 WebView2 往返：v=%d seq=%d requestId=%s sourceId=%s generation=%d nodes=%d；命令只处理一次",
		env.V, env.Seq, res.RequestID, res.SourceID, res.Generation, len(snapshot.Graph.UpsertNodes))
}

// evalToString 在页面里求值一个返回字符串的表达式，并取回结果。
// 结果经一次专门的消息回传；该消息会被绑定层回显，但它的前缀不会被误认为别的测试信号。
func evalToString(t *testing.T, ui *uiWindow, pumpUntil func(time.Duration, func() bool) bool, expr string) string {
	t.Helper()
	ch := make(chan string, 1)
	const prefix = "__eval__:"
	prev := ui.chromium.MessageCallback
	ui.chromium.MessageCallback = func(raw string) {
		if after, ok := strings.CutPrefix(raw, prefix); ok {
			select {
			case ch <- after:
			default:
			}
			return
		}
		prev(raw)
	}
	ui.chromium.Eval(`window.chrome.webview.postMessage("` + prefix + `" + (` + expr + `))`)
	var out string
	pumpUntil(3*time.Second, func() bool {
		select {
		case out = <-ch:
			return true
		default:
			return false
		}
	})
	ui.chromium.MessageCallback = prev
	return out
}

// 直接驱动发布页面的目录表单，覆盖 Go 主动切源后 React 丢掉新来源的回归。
func TestWorkbenchImportRemoveThroughWebView(t *testing.T) {
	ui, host, _, _, pump := liveUIWindow(t)
	waitPage := func(expr string) {
		t.Helper()
		if !pump(6*time.Second, func() bool { return evalToString(t, ui, pump, expr) == "true" }) {
			t.Fatalf("页面未达到条件 %s；正文 %.600s", expr, evalToString(t, ui, pump, `document.body.innerText`))
		}
	}
	initial := host.wb.src
	dir := t.TempDir()
	writeTestJob(t, dir, sampleWorkflow(time.Now().Add(-time.Hour))...)
	waitPage(`document.querySelector('.wa-top-title')?.textContent === '测试对话'`)
	ui.chromium.Eval(`document.querySelector('button[aria-label="导入派单父目录"]').click()`)
	waitPage(`!!document.querySelector('[role="dialog"] input')`)
	// 走 React 的输入事件和提交按钮，以覆盖真实的桥接信封与代次。
	ui.chromium.Eval(`(() => {
		const inputs = document.querySelectorAll('[role="dialog"] input');
		const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
		for (const [index, value] of [` + string(mustJSON(dir)) + `, '导入验收'].entries()) {
			set.call(inputs[index], value);
			inputs[index].dispatchEvent(new Event('input', {bubbles: true}));
		}
	})()`)
	ui.chromium.Eval(`document.querySelector('[role="dialog"] .ant-modal-footer .ant-btn-primary').click()`)
	waitPage(`document.querySelector('.wa-top-title')?.textContent === '导入验收'`)
	// 顶部显示 Go 的摘要，页脚显示前端实际接收的图节点数，两者独立。
	src := host.wb.src
	jobs, warnings, err := host.wb.app.store.snapshot(src)
	if err != nil {
		t.Fatal(err)
	}
	host.acceptScan(scanRequest{SourceID: src.ID, Source: src, Revision: host.wb.sourceRevision, Generation: host.wb.generation}, host.wb.sources, jobs, warnings, nil)
	waitPage(`/[1-9]\d* 节点/.test(document.querySelector('.wa-status-main')?.textContent)`)
	ui.chromium.Eval(`document.querySelector('button[aria-label="移除当前对话"]').click()`)
	waitPage(`document.querySelector('[role="dialog"] .ant-modal-title')?.textContent === '移除对话'`)
	ui.chromium.Eval(`document.querySelector('[role="dialog"] .ant-modal-footer .ant-btn-primary').click()`)
	waitPage(`document.querySelector('.wa-top-title')?.textContent === '测试对话'`)
	if host.wb.src.ID != initial.ID {
		t.Fatal("宿主未返回原对话")
	}
	if _, err := os.Stat(dir); err != nil {
		t.Fatalf("移除后目录应保留：%v", err)
	}
}

func count(items []string, want string) int {
	n := 0
	for _, it := range items {
		if it == want {
			n++
		}
	}
	return n
}

// waitDirReleased 等浏览器进程放开数据目录：Windows 上目录被占用时无法重命名，用重命名探测。
// 探测期间继续泵窗口消息，COM 回调才有机会完成。
func waitDirReleased(dir string) {
	probe := dir + "-probe"
	deadline := time.Now().Add(10 * time.Second)
	var msg win.MSG
	for time.Now().Before(deadline) {
		if err := os.Rename(dir, probe); err == nil {
			_ = os.Rename(probe, dir)
			return
		}
		for win.PeekMessage(&msg, 0, 0, 0, win.PM_REMOVE) {
			win.TranslateMessage(&msg)
			win.DispatchMessage(&msg)
		}
		time.Sleep(50 * time.Millisecond)
	}
}

func mustJSON(v interface{}) []byte {
	raw, _ := json.Marshal(v)
	return raw
}

// probeSink 把宿主消息转给真实 WebView2，同时记下发出的消息种类。
type probeSink struct {
	inner *uiWindow
	kinds chan string
}

func (p *probeSink) send(e hostEnvelope) {
	select {
	case p.kinds <- e.Kind:
	default:
	}
	p.inner.send(e)
}

// drainKinds 取走目前记录到的全部消息种类。
func drainKinds(ch chan string) []string {
	var out []string
	for {
		select {
		case k := <-ch:
			out = append(out, k)
		default:
			return out
		}
	}
}

// readUIProbe 在页面里执行一段脚本，把页面状态回传给宿主。
// uiProbeScript 在页面里收集自身状态并回传给宿主。
const uiProbeScript = `(() => {
	const res = performance.getEntriesByType("resource");
	window.chrome.webview.postMessage("__probe__:" + JSON.stringify({
		hasWebView: !!(window.chrome && window.chrome.webview),
		hostInjected: !!window.manyAgentHost,
		rootChildren: document.getElementById("root") ? document.getElementById("root").children.length : -1,
		title: document.title,
		scripts: document.scripts.length,
		styleSheets: document.styleSheets.length,
		failedResources: res.filter(e => e.responseStatus && e.responseStatus >= 400).length,
		externalRequests: res.filter(e => !/^https:\/\/manyagent\.local\//i.test(e.name)).length,
		hostOrigin: location.protocol + "//" + location.host
	}));
})()`

// readUIProbe 向页面要一次状态。页面尚未响应时返回零值，调用方在轮询里重试。
func readUIProbe(ui *uiWindow, pumpUntil func(time.Duration, func() bool) bool) uiProbe {
	var probe uiProbe
	got := false
	prev := ui.chromium.MessageCallback
	ui.chromium.MessageCallback = func(raw string) {
		if strings.HasPrefix(raw, "__probe__:") {
			if json.Unmarshal([]byte(strings.TrimPrefix(raw, "__probe__:")), &probe) == nil {
				got = true
			}
			return
		}
		prev(raw)
	}
	ui.chromium.Eval(uiProbeScript)
	pumpUntil(2*time.Second, func() bool { return got })
	ui.chromium.MessageCallback = prev
	return probe
}
