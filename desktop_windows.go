package main

import (
	"runtime"

	"github.com/lxn/walk"
	d "github.com/lxn/walk/declarative"
	"github.com/lxn/win"
)

// desktop 的唯一子窗口承载 WebView2，布局尺寸由 Walk 随主窗口同步。
type desktop struct {
	window     *walk.MainWindow   // 桌面窗口和消息循环。
	webSurface *walk.CustomWidget // WebView2 控制器的父窗口。
}

func (u *desktop) windowDefinition() d.MainWindow {
	return d.MainWindow{
		AssignTo: &u.window, Title: "ManyAgent · 协作拓扑", Name: "ManyAgentDesktop", Visible: false,
		MinSize: d.Size{Width: 840, Height: 520}, Size: d.Size{Width: 1360, Height: 840},
		Background: d.SolidColorBrush{Color: walk.RGB(0xf3, 0xf5, 0xf8)},
		Layout:     d.VBox{MarginsZero: true, SpacingZero: true},
		Children: []d.Widget{
			d.CustomWidget{AssignTo: &u.webSurface, Name: "WebWorkbench", Style: win.WS_CLIPCHILDREN, StretchFactor: 1},
		},
	}
}

func reportStartupError(err error) { walk.MsgBox(nil, "ManyAgent", err.Error(), walk.MsgBoxIconError) }

func runDesktop(a *App, focus string) error {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	u := &desktop{}
	def := u.windowDefinition()
	if err := def.Create(); err != nil {
		return err
	}
	defer u.window.Dispose()
	u.window.StatusBar().SetVisible(false)
	if ico, err := walk.NewIconFromResourceId(2); err == nil {
		u.window.SetIcon(ico)
	}
	session, err := startUI(a, u.window, u.webSurface, focus)
	if err != nil {
		return err
	}
	defer session.Close()
	win.ShowWindow(u.window.Handle(), win.SW_SHOWMAXIMIZED)
	u.window.Run()
	return session.startupErr
}
