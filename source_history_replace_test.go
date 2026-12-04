package main

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestReplacedEventLogUpdatesHistoryOrder(t *testing.T) {
	a := &App{home: t.TempDir()}
	at := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	src, err := a.register(t.TempDir(), "导入的历史")
	if err != nil {
		t.Fatal(err)
	}
	dir := writeHistoryJob(t, src.Path, "job", historyStatus("claude", "", at))
	events := filepath.Join(dir, "events.jsonl")
	// 重新导入同一段历史时，两份日志可能共用长前缀，最后一条事件才有区别。
	prefix := fmt.Sprintf("{\"time\":%q,\"label\":%q}\n", at.Format(time.RFC3339), strings.Repeat("x", 600))
	for _, day := range []int{10, 2} {
		want := at.AddDate(0, 0, day)
		writeHistoryFile(t, events+".new", []byte(prefix+fmt.Sprintf("{\"time\":%q}\n", want.Format(time.RFC3339))))
		if err := os.Rename(events+".new", events); err != nil {
			t.Fatal(err)
		}
		if got := a.scanSourceActivity(src).last; !got.Equal(want) {
			t.Fatalf("替换后最近活动为 %v，应为 %v", got, want)
		}
	}
}
