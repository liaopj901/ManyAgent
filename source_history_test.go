package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"testing"
	"time"
)

// historyStatus 构造一张真实派单的最小状态，时间统一用 UTC 落盘。
func historyStatus(agent, workspace string, started time.Time) map[string]any {
	return map[string]any{
		"agent":     agent,
		"workspace": workspace,
		"started":   started.UTC().Format(time.RFC3339Nano),
		"status":    "running",
	}
}

func writeHistoryJob(t *testing.T, jobsDir, id string, status map[string]any, lines ...string) string {
	t.Helper()
	dir := filepath.Join(jobsDir, id)
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	raw, err := json.Marshal(status)
	if err != nil {
		t.Fatal(err)
	}
	writeHistoryFile(t, filepath.Join(dir, "status.json"), raw)
	if len(lines) > 0 {
		writeHistoryFile(t, filepath.Join(dir, "events.jsonl"), []byte(strings.Join(lines, "\n")+"\n"))
	}
	return dir
}

func writeHistoryFile(t *testing.T, path string, raw []byte) {
	t.Helper()
	if err := os.WriteFile(path, raw, 0600); err != nil {
		t.Fatal(err)
	}
}

func appendHistoryEvent(t *testing.T, dir string, at time.Time) {
	t.Helper()
	line, err := json.Marshal(map[string]any{"time": at.UTC(), "label": "read_file", "state": "DONE"})
	if err != nil {
		t.Fatal(err)
	}
	f, err := os.OpenFile(filepath.Join(dir, "events.jsonl"), os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0600)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.Write(append(line, '\n')); err != nil {
		_ = f.Close()
		t.Fatal(err)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}
}

func sourceIDs(list []Source) []string {
	ids := make([]string, len(list))
	for i, s := range list {
		ids[i] = s.ID
	}
	return ids
}

func mustSources(t *testing.T, a *App) []Source {
	t.Helper()
	list, err := a.sources()
	if err != nil {
		t.Fatal(err)
	}
	return list
}

// 未选中会话追加完整工具事件后，应在下一次刷新时置顶；空来源始终置后。
func TestSourcesOrderByRecentActivityAcrossUnselectedSources(t *testing.T) {
	a := &App{home: t.TempDir()}
	t0 := time.Date(2026, 11, 2, 9, 0, 0, 0, time.UTC)
	older, newer, idle := t.TempDir(), t.TempDir(), t.TempDir()
	so, err := a.register(older, "旧会话")
	if err != nil {
		t.Fatal(err)
	}
	sn, err := a.register(newer, "新会话")
	if err != nil {
		t.Fatal(err)
	}
	si, err := a.register(idle, "没有记录")
	if err != nil {
		t.Fatal(err)
	}
	dir := writeHistoryJob(t, older, "run", historyStatus("codex", "", t0))
	writeHistoryJob(t, newer, "run", historyStatus("codex", "", t0.Add(time.Minute)))

	if got, want := sourceIDs(mustSources(t, a)), []string{sn.ID, so.ID, si.ID}; !reflect.DeepEqual(got, want) {
		t.Fatalf("按 started 排序 = %v，期望 %v", got, want)
	}
	// 没有选中“旧会话”，但它的新事件仍然影响会话顺序。
	appendHistoryEvent(t, dir, t0.Add(2*time.Hour))
	if got, want := sourceIDs(mustSources(t, a)), []string{so.ID, sn.ID, si.ID}; !reflect.DeepEqual(got, want) {
		t.Fatalf("未选中会话的新事件未置顶 = %v，期望 %v", got, want)
	}
	// 完成状态同样只依赖状态里的时间。
	status := historyStatus("codex", "", t0.Add(30*time.Minute))
	status["status"] = "returned"
	status["updated"] = t0.Add(3 * time.Hour).UTC().Format(time.RFC3339Nano)
	writeHistoryJob(t, newer, "run", status)
	if got, want := sourceIDs(mustSources(t, a)), []string{sn.ID, so.ID, si.ID}; !reflect.DeepEqual(got, want) {
		t.Fatalf("完成时间未参与排序 = %v，期望 %v", got, want)
	}
}

// 相同时间必须用稳定键，未知时间置后；重复轮询不能因 map 顺序抖动。
func TestSourceOrderTiesAndUnknownActivity(t *testing.T) {
	a := &App{home: t.TempDir()}
	t0 := time.Date(2026, 11, 2, 10, 0, 0, 0, time.UTC)
	left, right, unknown := t.TempDir(), t.TempDir(), t.TempDir()
	sl, err := a.register(left, "左")
	if err != nil {
		t.Fatal(err)
	}
	sr, err := a.register(right, "右")
	if err != nil {
		t.Fatal(err)
	}
	su, err := a.register(unknown, "未知")
	if err != nil {
		t.Fatal(err)
	}
	writeHistoryJob(t, left, "run", historyStatus("codex", "", t0))
	writeHistoryJob(t, right, "run", historyStatus("codex", "", t0))

	list := mustSources(t, a)
	if len(list) != 3 || list[2].ID != su.ID {
		t.Fatalf("未知活动未置后 = %v", sourceIDs(list))
	}
	want := []string{sl.ID, sr.ID}
	if pathKey(sl.Path) > pathKey(sr.Path) {
		want = []string{sr.ID, sl.ID}
	}
	if got := sourceIDs(list[:2]); !reflect.DeepEqual(got, want) {
		t.Fatalf("同时间排序 = %v，期望稳定键 %v", got, want)
	}
	for range 3 {
		if got := sourceIDs(mustSources(t, a)); !reflect.DeepEqual(got, sourceIDs(list)) {
			t.Fatalf("重复扫描顺序抖动 = %v，原为 %v", got, sourceIDs(list))
		}
	}
}

// 项目投影与时间来自同一次扫描：显式来源优先，旧派单才回退到工作区。
func TestSourceProjectProjection(t *testing.T) {
	t0 := time.Date(2026, 11, 2, 11, 0, 0, 0, time.UTC)
	projectOne := filepath.Join(t.TempDir(), "项目一")
	projectTwo := filepath.Join(t.TempDir(), "项目二")
	workspaceOne, workspaceTwo := t.TempDir(), t.TempDir()

	newSource := func(t *testing.T) (*App, Source) {
		t.Helper()
		a := &App{home: t.TempDir()}
		jobs := t.TempDir()
		s, err := a.register(jobs, "会话")
		if err != nil {
			t.Fatal(err)
		}
		return a, s
	}

	t.Run("显式来源优先于旧工作区", func(t *testing.T) {
		a, s := newSource(t)
		explicit := historyStatus("codex", workspaceOne, t0)
		explicit["origin_project"] = projectOne
		writeHistoryJob(t, s.Path, "a", explicit)
		writeHistoryJob(t, s.Path, "b", historyStatus("codex", workspaceTwo, t0.Add(time.Second)))
		list := mustSources(t, a)
		if len(list) != 1 || list[0].ProjectPath != projectOne || list[0].ProjectMixed {
			t.Fatalf("显式项目投影 = %+v", list)
		}
		byID, err := a.source(s.ID)
		if err != nil || byID.ProjectPath != projectOne || byID.ProjectMixed {
			t.Fatalf("按 ID 投影 = %+v, %v", byID, err)
		}
	})

	t.Run("显式多项目标记混合", func(t *testing.T) {
		a, s := newSource(t)
		first := historyStatus("codex", workspaceOne, t0)
		first["origin_project"] = projectOne
		second := historyStatus("codex", workspaceOne, t0.Add(time.Second))
		second["origin_project"] = projectTwo
		writeHistoryJob(t, s.Path, "a", first)
		writeHistoryJob(t, s.Path, "b", second)
		list := mustSources(t, a)
		if len(list) != 1 || list[0].ProjectPath != "" || !list[0].ProjectMixed {
			t.Fatalf("多显式项目 = %+v", list)
		}
	})

	t.Run("旧派单唯一工作区作为项目", func(t *testing.T) {
		a, s := newSource(t)
		writeHistoryJob(t, s.Path, "a", historyStatus("codex", workspaceOne, t0))
		writeHistoryJob(t, s.Path, "b", historyStatus("claude", workspaceOne, t0.Add(time.Minute)))
		list := mustSources(t, a)
		if len(list) != 1 || list[0].ProjectPath != workspaceOne || list[0].ProjectMixed {
			t.Fatalf("旧派单工作区投影 = %+v", list)
		}
	})

	t.Run("旧派单多工作区标记混合", func(t *testing.T) {
		a, s := newSource(t)
		writeHistoryJob(t, s.Path, "a", historyStatus("codex", workspaceOne, t0))
		writeHistoryJob(t, s.Path, "b", historyStatus("codex", workspaceTwo, t0.Add(time.Minute)))
		list := mustSources(t, a)
		if len(list) != 1 || list[0].ProjectPath != "" || !list[0].ProjectMixed {
			t.Fatalf("多工作区投影 = %+v", list)
		}
	})

	t.Run("缺少记录为空", func(t *testing.T) {
		a, s := newSource(t)
		if err := os.MkdirAll(filepath.Join(s.Path, "half"), 0700); err != nil {
			t.Fatal(err)
		}
		writeHistoryFile(t, filepath.Join(s.Path, "half", "status.json"), []byte(`{"agent":"codex","started":"`))
		list := mustSources(t, a)
		if len(list) != 1 || list[0].ProjectPath != "" || list[0].ProjectMixed {
			t.Fatalf("坏记录仍投影 = %+v", list)
		}
	})

	t.Run("平台路径键归一大小写", func(t *testing.T) {
		if runtime.GOOS != "windows" {
			t.Skip("大小写不敏感是 Windows 路径语义")
		}
		a, s := newSource(t)
		upper := historyStatus("codex", workspaceOne, t0)
		upper["origin_project"] = strings.ToUpper(projectOne)
		lower := historyStatus("codex", workspaceOne, t0.Add(time.Second))
		lower["origin_project"] = projectOne
		writeHistoryJob(t, s.Path, "a", lower)
		writeHistoryJob(t, s.Path, "b", upper)
		list := mustSources(t, a)
		if len(list) != 1 || list[0].ProjectMixed || pathKey(list[0].ProjectPath) != pathKey(projectOne) {
			t.Fatalf("大小写被当成不同项目 = %+v", list)
		}
	})
}

// 旧记录带 BOM 仍可读；写了一半的状态和未换行的最后一条事件不构成证据。
func TestLegacyRecordTolerance(t *testing.T) {
	a := &App{home: t.TempDir()}
	t0 := time.Date(2026, 11, 2, 12, 0, 0, 0, time.UTC)
	jobs := t.TempDir()
	s, err := a.register(jobs, "旧记录")
	if err != nil {
		t.Fatal(err)
	}
	bom := append(append([]byte{}, utf8BOM...), []byte(`{"agent":"codex","started":"`+t0.Format(time.RFC3339)+`"}`)...)
	if err := os.MkdirAll(filepath.Join(jobs, "bom"), 0700); err != nil {
		t.Fatal(err)
	}
	writeHistoryFile(t, filepath.Join(jobs, "bom", "status.json"), bom)

	// 最后一行没有换行，说明工具事件还没有完整落盘。
	partial := filepath.Join(jobs, "bom", "events.jsonl")
	line, err := json.Marshal(map[string]any{"time": t0.Add(2 * time.Hour)})
	if err != nil {
		t.Fatal(err)
	}
	writeHistoryFile(t, partial, line)

	// 同一来源里再放一张写了一半的状态，扫描不能因此失败或把它计入。
	if err := os.MkdirAll(filepath.Join(jobs, "half"), 0700); err != nil {
		t.Fatal(err)
	}
	writeHistoryFile(t, filepath.Join(jobs, "half", "status.json"), []byte(`{"agent":`))

	list := mustSources(t, a)
	if len(list) != 1 {
		t.Fatalf("坏记录中断了会话列表 = %v", sourceIDs(list))
	}

	// 另一个来源在 t0+1h 有活动；半截事件在 t0+2h，若被误读就会排在前面。
	later := t.TempDir()
	sl, err := a.register(later, "较新")
	if err != nil {
		t.Fatal(err)
	}
	writeHistoryJob(t, later, "run", historyStatus("codex", "", t0.Add(time.Hour)))
	if got, want := sourceIDs(mustSources(t, a)), []string{sl.ID, s.ID}; !reflect.DeepEqual(got, want) {
		t.Fatalf("半截事件参与了排序 = %v，期望 %v", got, want)
	}
}

// 文件时间、复制记录和目录改名都不是业务活动。
func TestSourceActivityIgnoresFileTimesAndCopies(t *testing.T) {
	a := &App{home: t.TempDir()}
	t0 := time.Date(2026, 11, 2, 13, 0, 0, 0, time.UTC)
	oldDir, freshDir, copyDir := t.TempDir(), t.TempDir(), t.TempDir()
	old, err := a.register(oldDir, "旧")
	if err != nil {
		t.Fatal(err)
	}
	fresh, err := a.register(freshDir, "新")
	if err != nil {
		t.Fatal(err)
	}
	copySource, err := a.register(copyDir, "副本")
	if err != nil {
		t.Fatal(err)
	}
	source := writeHistoryJob(t, oldDir, "run", historyStatus("codex", "", t0))
	writeHistoryJob(t, freshDir, "run", historyStatus("codex", "", t0.Add(time.Minute)))

	// 复制整份旧记录到新目录：文件时间是全新的，业务时间仍是 t0。
	if err := os.MkdirAll(filepath.Join(copyDir, "run"), 0700); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"status.json", "events.jsonl"} {
		raw, err := os.ReadFile(filepath.Join(source, name))
		if err != nil && !os.IsNotExist(err) {
			t.Fatal(err)
		}
		if raw != nil {
			writeHistoryFile(t, filepath.Join(copyDir, "run", name), raw)
		}
	}
	// 目录改名也不改变记录内容。
	renamed := filepath.Join(oldDir, "run-renamed")
	if err := os.Rename(source, renamed); err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	for _, name := range []string{"status.json", "events.jsonl"} {
		path := filepath.Join(renamed, name)
		if _, err := os.Stat(path); err == nil {
			if err := os.Chtimes(path, now, now); err != nil {
				t.Fatal(err)
			}
		}
	}

	list := mustSources(t, a)
	if len(list) != 3 || list[0].ID != fresh.ID {
		t.Fatalf("复制或改时间把旧记录置顶 = %v", sourceIDs(list))
	}
	tie := []string{old.ID, copySource.ID}
	if pathKey(list[1].Path) > pathKey(list[2].Path) {
		tie = []string{copySource.ID, old.ID}
	}
	if got := sourceIDs(list[1:]); !reflect.DeepEqual(got, tie) {
		t.Fatalf("同时间稳定排序 = %v，期望 %v", got, tie)
	}
}

// 来源排序取该来源内最新的派单，但同一工作流的回放次序仍按开始时间。
func TestSourceUsesLatestJobWhileSnapshotKeepsWorkflowOrder(t *testing.T) {
	a := &App{home: t.TempDir(), store: Store{cache: map[string]cacheEntry{}}}
	t0 := time.Date(2026, 11, 2, 14, 0, 0, 0, time.UTC)
	jobs, other := t.TempDir(), t.TempDir()
	s, err := a.register(jobs, "多任务")
	if err != nil {
		t.Fatal(err)
	}
	so, err := a.register(other, "另一会话")
	if err != nil {
		t.Fatal(err)
	}
	first := writeHistoryJob(t, jobs, "a", historyStatus("codex", "", t0))
	writeHistoryJob(t, jobs, "b", historyStatus("codex", "", t0.Add(time.Minute)))
	appendHistoryEvent(t, first, t0.Add(2*time.Hour))
	writeHistoryJob(t, other, "run", historyStatus("codex", "", t0.Add(time.Hour)))

	if got, want := sourceIDs(mustSources(t, a)), []string{s.ID, so.ID}; !reflect.DeepEqual(got, want) {
		t.Fatalf("来源未取最新派单 = %v，期望 %v", got, want)
	}
	snapshot, warnings, err := a.store.snapshot(s)
	if err != nil {
		t.Fatal(err)
	}
	if len(warnings) != 0 || len(snapshot) != 2 || snapshot[0].ID != "a" || snapshot[1].ID != "b" {
		t.Fatalf("工作流次序被排序改动 = %+v, %v", snapshot, warnings)
	}
}

// 排序只读派生，源登记文件不能被改写。
func TestSourceOrderDoesNotRewriteRegistry(t *testing.T) {
	a := &App{home: t.TempDir()}
	jobs := t.TempDir()
	s, err := a.register(jobs, "会话")
	if err != nil {
		t.Fatal(err)
	}
	writeHistoryJob(t, jobs, "run", historyStatus("codex", t.TempDir(), time.Now().UTC()))
	registry := filepath.Join(a.home, "sources", s.ID+".user.json")
	before, err := os.ReadFile(registry)
	if err != nil {
		t.Fatal(err)
	}
	_ = mustSources(t, a)
	after, err := os.ReadFile(registry)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(before, after) {
		t.Fatalf("排序改写了源登记：\n%s\n%s", before, after)
	}
}

// 离线目录保留登记但置后，恢复后重新计入。
func TestOfflineSourceStaysListed(t *testing.T) {
	a := &App{home: t.TempDir()}
	offline := t.TempDir()
	s, err := a.register(offline, "离线")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.RemoveAll(offline); err != nil {
		t.Fatal(err)
	}
	list := mustSources(t, a)
	if len(list) != 1 || list[0].ID != s.ID {
		t.Fatalf("离线来源被删除 = %v", sourceIDs(list))
	}
	if err := os.MkdirAll(offline, 0700); err != nil {
		t.Fatal(err)
	}
	writeHistoryJob(t, offline, "run", historyStatus("codex", "", time.Now().UTC()))
	if list := mustSources(t, a); len(list) != 1 || list[0].ProjectPath != "" {
		t.Fatalf("恢复后扫描异常 = %+v", list)
	}
}

// 事件日志被替换而不是追加时，不能把旧时间留在缓存里。
func TestReplacedEventLogResetsActivity(t *testing.T) {
	a := &App{home: t.TempDir()}
	t0 := time.Date(2026, 11, 2, 15, 0, 0, 0, time.UTC)
	jobs, other := t.TempDir(), t.TempDir()
	s, err := a.register(jobs, "会话")
	if err != nil {
		t.Fatal(err)
	}
	so, err := a.register(other, "对照")
	if err != nil {
		t.Fatal(err)
	}
	dir := writeHistoryJob(t, jobs, "run", historyStatus("codex", "", t0))
	appendHistoryEvent(t, dir, t0.Add(2*time.Hour))
	writeHistoryJob(t, other, "run", historyStatus("codex", "", t0.Add(time.Hour)))
	if got, want := sourceIDs(mustSources(t, a)), []string{s.ID, so.ID}; !reflect.DeepEqual(got, want) {
		t.Fatalf("初始顺序 = %v，期望 %v", got, want)
	}
	// 用新的短日志替换旧日志，内容里的时间是更早的。
	writeHistoryFile(t, filepath.Join(dir, "events.jsonl"), []byte(fmt.Sprintf("{\"time\":%q}\n", t0.Format(time.RFC3339))))
	if got, want := sourceIDs(mustSources(t, a)), []string{so.ID, s.ID}; !reflect.DeepEqual(got, want) {
		t.Fatalf("替换事件日志后仍用旧时间 = %v，期望 %v", got, want)
	}
}
