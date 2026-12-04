package main

import (
	"encoding/json"
	"log"
	"os"
	"path/filepath"
	"strconv"
	"time"
	"unsafe"

	"github.com/jchv/go-webview2/pkg/edge"
	"github.com/jchv/go-webview2/webviewloader"
	"github.com/lxn/walk"
	"github.com/lxn/win"
)

// uiHandshakeTimeout 是前端从加载到发出第一条命令的最长等待。
// 超时就认定整窗界面起不来（脚本错误、资源损坏、渲染进程崩溃），由宿主报告启动失败。
const uiHandshakeTimeout = 20 * time.Second

// uiHandshakeTimeoutFor 返回实际生效的握手时限。MANYAGENT_UI_HANDSHAKE_MS 只供测试缩短等待，
// 非正数或无法解析时用默认值。
func uiHandshakeTimeoutFor() time.Duration {
	if ms, err := strconv.Atoi(os.Getenv("MANYAGENT_UI_HANDSHAKE_MS")); err == nil && ms > 0 {
		return time.Duration(ms) * time.Millisecond
	}
	return uiHandshakeTimeout
}

// uiWindow 用整窗 WebView2 承载前端，并把 uiHost 接到消息桥上。
//
// 它不含业务：进来的是前端命令（交给 uiHost.handle），出去的是 uiHost 产出的消息。
// 所有方法只在界面线程调用；后台任务经 goBG 离开，再经 Synchronize 回来。
//
// 页面只能从嵌入的离线资源加载：handleWebResourceRequested 拦截全部请求并对非白名单返回 403，
// 响应头里的 CSP 又是 default-src 'none'。这两层已由 TestUIAssets* 覆盖。
type uiWindow struct {
	chromium *edge.Chromium
	webview  *edge.ICoreWebView2
	host     *uiHost
	window   *walk.MainWindow
	ready    bool      // 前端已发出第一条命令。
	readyBy  time.Time // 握手截止时刻。
	closed   bool
}

// newUIWindow 创建整窗 WebView2，向启动方返回初始化错误。
func newUIWindow(window *walk.MainWindow, surface *walk.CustomWidget, dataHome string, host *uiHost) (*uiWindow, error) {
	if window == nil || surface == nil || surface.Handle() == 0 {
		return nil, errUI("缺少主窗口")
	}
	if !uiDistReady() {
		return nil, errUI("前端产物未构建")
	}
	version, err := webviewloader.GetInstalledVersion()
	if err != nil || version == "" {
		return nil, errUI("请先安装或修复 Microsoft Edge WebView2 Runtime，再打开 ManyAgent-desktop.exe")
	}
	dataDir := filepath.Join(dataHome, "webview2-ui")
	if err := os.MkdirAll(dataDir, 0700); err != nil {
		return nil, err
	}

	w := &uiWindow{window: window, host: host}
	ch := edge.NewChromium()
	ch.DataPath = dataDir
	// 整窗界面只读本机记录，不需要摄像头、定位或剪贴板读取：所有设备权限一律拒绝。
	ch.SetGlobalPermission(edge.CoreWebView2PermissionStateDeny)
	ch.WebResourceRequestedCallback = w.handleWebResourceRequested
	ch.MessageCallback = w.handleClientMessage
	ch.AcceleratorKeyCallback = w.handleAccelerator
	// 挂到 Walk 分配的子窗口，以便随客户区调整尺寸。
	if !ch.Embed(uintptr(surface.Handle())) {
		return nil, errUI("WebView2 嵌入主窗口失败")
	}
	w.chromium = ch
	w.webview = getCoreWebView2(ch.GetController())
	if w.webview == nil {
		w.Close()
		return nil, errUI("WebView2 控制器未就绪")
	}
	if err := w.applySettings(); err != nil {
		w.Close()
		return nil, err
	}
	if err := addWebResourceRequestedFilter(w.webview, "*", edge.COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL); err != nil {
		w.Close()
		return nil, err
	}
	surface.SizeChanged().Attach(func() {
		if !w.closed {
			ch.Resize()
		}
	})
	window.BoundsChanged().Attach(w.notifyPositionChanged)
	ch.Resize()
	if err := ch.Show(); err != nil {
		w.Close()
		return nil, err
	}
	w.readyBy = time.Now().Add(uiHandshakeTimeoutFor())
	ch.Navigate(uiEntryURL)
	return w, nil
}

// applySettings 关闭整窗界面用不到的浏览器能力。开发者工具只在显式开启时可用。
func (w *uiWindow) applySettings() error {
	settings, err := w.chromium.GetSettings()
	if err != nil || settings == nil {
		return errUI("读取 WebView2 设置失败")
	}
	defer releaseCOMObject(unsafe.Pointer(settings))
	_ = settings.PutAreDefaultContextMenusEnabled(false)
	_ = settings.PutAreDefaultScriptDialogsEnabled(false)
	_ = settings.PutAreDevToolsEnabled(os.Getenv("MANYAGENT_UI_DEVTOOLS") == "1")
	_ = settings.PutAreHostObjectsAllowed(false)
	_ = settings.PutIsBuiltInErrorPageEnabled(false)
	_ = settings.PutIsStatusBarEnabled(false)
	_ = settings.PutIsZoomControlEnabled(false)
	_ = settings.PutIsScriptEnabled(true)
	if err := settings.PutIsWebMessageEnabled(true); err != nil {
		return errUI("启用消息桥失败")
	}
	if ctrl := w.chromium.GetController(); ctrl != nil {
		if ctrl2 := ctrl.GetICoreWebView2Controller2(); ctrl2 != nil {
			defer releaseCOMObject(unsafe.Pointer(ctrl2))
			// 与前端画布底色一致，避免窗口显示瞬间闪白。
			_ = ctrl2.PutDefaultBackgroundColor(edge.COREWEBVIEW2_COLOR{A: 255, R: 0xf3, G: 0xf5, B: 0xf8})
		}
	}
	return nil
}

func errUI(what string) error { return &hostError{Code: "internal", Message: what} }

// handleWebResourceRequested 只从嵌入的离线资源应答；其余一律 403。
func (w *uiWindow) handleWebResourceRequested(req *edge.ICoreWebView2WebResourceRequest, args *edge.ICoreWebView2WebResourceRequestedEventArgs) {
	defer clearLastError()
	// 绑定把 GetRequest 返回的引用原样透传，这里负责释放。
	defer releaseCOMObject(unsafe.Pointer(req))
	if w.chromium == nil || w.chromium.Environment() == nil {
		return
	}
	uri, err := getWebResourceRequestURI(req)
	if err != nil {
		return
	}
	asset := uiAssetPath(uri)
	data, contentType, ok := uiReadAsset(asset)
	code, reason := 200, "OK"
	if !ok {
		code, reason, contentType = 403, "Forbidden", "text/plain; charset=utf-8"
		data = []byte("ManyAgent: 该资源不在离线包内")
	}
	if resp, err := createWebResourceResponse(w.chromium.Environment(), data, code, reason, uiResponseHeaders(contentType)); err == nil && resp != nil {
		_ = putWebResourceResponse(args, resp)
		releaseCOMObject(unsafe.Pointer(resp))
	}
}

// handleClientMessage 收到前端的一条命令，交给命令层。第一条命令到达即视为握手完成。
func (w *uiWindow) handleClientMessage(raw string) {
	defer clearLastError()
	if w.closed {
		return
	}
	if !w.host.handle(raw) {
		if len(raw) > 0 && raw[0] == '{' {
			log.Printf("整窗界面发来无法识别的消息（%d 字节）", len(raw))
		}
		return
	}
	if !w.ready {
		w.ready = true
	}
}

// handleAccelerator 处理必须由宿主接管的按键。其余按键交给网页，由 React 处理快捷键。
func (w *uiWindow) handleAccelerator(vk uint) bool {
	switch vk {
	case win.VK_F5, win.VK_F7, win.VK_F12,
		win.VK_BROWSER_BACK, win.VK_BROWSER_FORWARD, win.VK_BROWSER_REFRESH, win.VK_BROWSER_STOP:
		// 没有历史可前进后退，刷新会丢掉未提交的表单；F12 仅在显式开启时放行。
		return !(vk == win.VK_F12 && os.Getenv("MANYAGENT_UI_DEVTOOLS") == "1")
	}
	return false
}

func (w *uiWindow) notifyPositionChanged() {
	if w.closed || w.chromium == nil {
		return
	}
	_ = w.chromium.NotifyParentWindowPositionChanged()
}

// send 把一条宿主消息发给前端。
func (w *uiWindow) send(e hostEnvelope) {
	if w.closed || w.webview == nil {
		return
	}
	raw, err := json.Marshal(e)
	if err != nil {
		log.Printf("宿主消息无法序列化：%v", err)
		return
	}
	if err := postWebMessageAsJSON(w.webview, raw); err != nil {
		log.Printf("发送给整窗界面失败：%v", err)
	}
}

// handshakeExpired 在前端超过握手时限仍无响应时为真。
func (w *uiWindow) handshakeExpired() bool {
	return !w.closed && !w.ready && time.Now().After(w.readyBy)
}

// Close 释放 WebView2。之后不再接收命令，也不再发送消息。
func (w *uiWindow) Close() {
	if w == nil || w.closed {
		return
	}
	w.closed = true
	w.ready = false
	releaseCOMObject(unsafe.Pointer(w.webview))
	w.webview = nil
	if w.chromium != nil {
		closeWebViewController(w.chromium.GetController())
	}
}
