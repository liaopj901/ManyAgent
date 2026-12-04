package main

import (
	"os"
	"testing"
	"time"
)

func TestUISessionClosesOnHandshakeTimeout(t *testing.T) {
	h, _, _ := testHost(t)
	stops := 0
	s := &uiSession{host: h, ui: &uiWindow{readyBy: time.Now().Add(-time.Second)}, stop: func() { stops++ }}
	s.tick()
	s.tick()
	s.Close()
	if stops != 1 || s.startupErr == nil || !h.closed.Load() || !s.ui.closed {
		t.Fatalf("握手超时应报告原因并只释放一次资源：%v，停止次数 %d", s.startupErr, stops)
	}
	if h.handle(`{"type":"host.initialize","requestId":"late","payload":{}}`) {
		t.Fatal("关闭后的宿主不应再处理命令")
	}
}

// TestUIWindowHandshakeExpiry 定义“握手完成”的时刻：第一条可识别的命令到达。
func TestUIWindowHandshakeExpiry(t *testing.T) {
	ui := &uiWindow{readyBy: time.Now().Add(time.Hour)}
	if ui.handshakeExpired() {
		t.Fatal("未到时限不应判定超时")
	}
	ui.readyBy = time.Now().Add(-time.Millisecond)
	if !ui.handshakeExpired() {
		t.Fatal("超过时限且前端未发命令应判定超时")
	}
	// 握手以“第一条可识别的命令到达”为准：真实页面发来 host.initialize 后不再超时。
	h, _, _ := testHost(t)
	ui.host = h
	ui.handleClientMessage(`{"type":"host.initialize","requestId":"r","payload":{}}`)
	if !ui.ready || ui.handshakeExpired() {
		t.Fatal("握手完成后不再判定超时")
	}
	ui.closed = true
	if ui.handshakeExpired() {
		t.Fatal("已关闭的窗口不再判定超时")
	}
}

// TestUISessionSeedPicksRememberedSource 启动时选中上次记住的来源；记不住时取第一个，空列表为空。
func TestUISessionSeedPicksRememberedSource(t *testing.T) {
	base := time.Date(2026, 12, 3, 9, 0, 0, 0, time.Local)
	h, _, app := testHost(t, sampleWorkflow(base)...)
	_ = h
	other, err := app.register(t.TempDir(), "另一个对话")
	if err != nil {
		t.Fatal(err)
	}
	list, err := app.sources()
	if err != nil {
		t.Fatal(err)
	}
	cases := map[string]string{h.wb.src.ID: h.wb.src.ID, other.ID: other.ID, "不存在的": list[0].ID}
	for focus, want := range cases {
		fresh := newUIHost(&workbench{app: app})
		if err := fresh.seed(focus); err != nil {
			t.Fatal(err)
		}
		if fresh.wb.src.ID != want || len(fresh.wb.sources) != 2 {
			t.Errorf("seed(%q) 选中 %q，期望 %q；来源数 %d", focus, fresh.wb.src.ID, want, len(fresh.wb.sources))
		}
	}
	// seed 不改写上次记住的选择。
	if raw, _ := os.ReadFile(app.home + string(os.PathSeparator) + "desktop-source"); len(raw) != 0 {
		t.Fatalf("seed 不应写入 desktop-source，实际写了 %q", raw)
	}
	empty := newUIHost(&workbench{app: &App{home: t.TempDir(), store: Store{cache: map[string]cacheEntry{}}}})
	if err := empty.seed("x"); err != nil || empty.wb.src.ID != "" || empty.status != "导入派单目录以查看对话" {
		t.Fatalf("没有任何来源时应停在空状态：%+v %v", empty.wb.src, err)
	}
}
