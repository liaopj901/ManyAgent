package main

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unsafe"

	"github.com/lxn/walk"
	"github.com/lxn/win"
)

const spiGetClientAreaAnimation = 0x1042 // Windows 客户区动画辅助功能首选项。

// querySystemAnimations 读取 Windows“动画效果”开关；查询失败时按允许动效处理。
func querySystemAnimations() bool {
	var enabled int32
	return !win.SystemParametersInfo(spiGetClientAreaAnimation, 0, unsafe.Pointer(&enabled), 0) || enabled != 0
}

// uiSession 是一次整窗模式的运行：命令层、WebView2 容器与驱动它们的时钟。
type uiSession struct {
	host       *uiHost
	ui         *uiWindow
	stop       func() // 停止时钟；由 startClock 设置。
	startupErr error  // 握手失败由主消息循环退出后统一报告。
}

// startUI 在界面线程初始化来源、消息桥与刷新时钟。
func startUI(app *App, window *walk.MainWindow, surface *walk.CustomWidget, focus string) (*uiSession, error) {
	host := newUIHost(&workbench{app: app, collapsed: readCollapsedProjects(app.home)})
	if focus == "" {
		b, _ := os.ReadFile(filepath.Join(app.home, "desktop-source"))
		focus = strings.TrimSpace(string(b))
	}
	if err := host.seed(focus); err != nil {
		return nil, err
	}
	ui, err := newUIWindow(window, surface, app.home, host)
	if err != nil {
		return nil, err
	}
	s := &uiSession{host: host, ui: ui}
	host.sink = ui
	host.toUI = func(run func()) {
		// 已关闭时直接执行：此时没有消息循环，结果会被 uiHost.closed 丢弃，不能让 goroutine 悬住。
		if window.IsDisposed() || host.closed.Load() {
			run()
			return
		}
		window.Synchronize(run)
	}
	host.goBG = func(work func()) { go work() }
	host.choose = func() string { return chooseDirectory(window) }
	host.scan = func(r scanRequest) { go s.scan(r) }
	host.animationsEnabled = querySystemAnimations
	host.windowVisible = func() bool {
		if window == nil || window.IsDisposed() {
			return false
		}
		hwnd := window.Handle()
		return hwnd != 0 && win.IsWindowVisible(hwnd) && !win.IsIconic(hwnd)
	}
	// 窗口最小化、恢复或首次显示时及时同步动效，不必等到下一次秒级轮询。
	window.BoundsChanged().Attach(func() { host.syncMotion() })
	window.VisibleChanged().Attach(func() { host.syncMotion() })
	s.startClock()
	host.rescan()
	return s, nil
}

// startClock 启动秒级时钟：推进回放、检查握手超时、刷新记录。只在界面线程触碰宿主。
func (s *uiSession) startClock() {
	window := s.ui.window
	done := make(chan struct{})
	s.stop = func() { close(done) }
	go func() {
		tick := time.NewTicker(time.Second)
		defer tick.Stop()
		for {
			select {
			case <-done:
				return
			case <-tick.C:
				window.Synchronize(func() {
					if !window.IsDisposed() {
						s.tick()
					}
				})
			}
		}
	}()
}

// tick 是整窗模式的秒级心跳。
func (s *uiSession) tick() {
	if s.host.closed.Load() {
		return
	}
	if s.ui.handshakeExpired() {
		// 先停止刷新、释放控制器，再退出消息循环，避免用户停在空白窗口。
		s.startupErr = errors.New("React 工作台启动超时，未收到页面就绪消息。请重新打开 ManyAgent-desktop.exe；若持续失败，请检查 Microsoft Edge WebView2 Runtime。")
		s.Close()
		if s.ui.window != nil {
			s.ui.window.Close()
		}
		return
	}
	s.host.replayTick()
	s.host.syncMotion()
	s.host.rescan()
}

// scan 在后台读取一个来源，再回到界面线程套用结果。
func (s *uiSession) scan(r scanRequest) {
	list, err := s.host.wb.app.sources()
	var jobs []Job
	var warnings []string
	// 已移除的目录可能也已离线，只扫描本轮仍列出的来源。
	if err == nil && r.SourceID != "" && containsSource(list, r.SourceID) {
		jobs, warnings, err = s.host.wb.app.store.snapshot(r.Source)
	}
	s.host.toUI(func() { s.host.acceptScan(r, list, jobs, warnings, err) })
}

// Close 关闭整窗界面并停止时钟。之后宿主不再接受命令，也不再发出消息。
func (s *uiSession) Close() {
	if s == nil || s.host.closed.Load() {
		return
	}
	s.host.Close()
	if s.stop != nil {
		s.stop()
	}
	s.ui.Close()
}

func containsSource(list []Source, id string) bool {
	for _, s := range list {
		if s.ID == id {
			return true
		}
	}
	return false
}

// chooseDirectory 弹出系统的选择文件夹对话框。取消返回空串。
func chooseDirectory(owner *walk.MainWindow) string {
	dlg := walk.FileDialog{Title: "选择包含各派单子目录的文件夹"}
	ok, err := dlg.ShowBrowseFolder(owner)
	if err != nil || !ok {
		return ""
	}
	return dlg.FilePath
}
