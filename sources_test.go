package main

import (
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"testing"
)

func writeLegacySource(t *testing.T, registry, filename, path, name string) {
	t.Helper()
	dir := filepath.Join(registry, "sources")
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	raw, err := json.Marshal(map[string]string{"path": path, "name": name})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, filename), raw, 0600); err != nil {
		t.Fatal(err)
	}
}

func TestSourceLifecycle(t *testing.T) {
	a := &App{home: t.TempDir()}
	path := t.TempDir()
	id := sourceID(path)
	writeLegacySource(t, a.home, id+".json", path, "原名")
	job := filepath.Join(path, "running-job")
	if err := os.Mkdir(job, 0700); err != nil {
		t.Fatal(err)
	}
	files := map[string]string{"status.json": `{"agent":"codex","status":"running","started":"2026-01-01T00:00:00Z"}`,
		"brief.md": "任务\r\n", "result.md": "原文", "events.jsonl": "{\"label\":\"读取\"}\n", ".owner": "owner"}
	for filename, body := range files {
		if err := os.WriteFile(filepath.Join(job, filename), []byte(body), 0600); err != nil {
			t.Fatal(err)
		}
	}
	if err := a.renameSource(id, "  "); err == nil {
		t.Fatal("接受了空名称")
	}
	if err := a.renameSource(id, "原名"); err != nil {
		t.Fatal(err)
	}
	writeLegacySource(t, a.home, id+".json", path, "自动名称")
	if confirmed, err := a.source(id); err != nil || confirmed.Name != "原名" {
		t.Fatalf("用户确认的旧名称被覆盖 = %+v, %v", confirmed, err)
	}
	if err := a.renameSource(id, "  用户命名  "); err != nil {
		t.Fatal(err)
	}
	// 模拟桌面重启、旧 Python 延迟发布以及不同文件名的旧式重复登记。
	restart := &App{home: a.home}
	writeLegacySource(t, a.home, id+".json", path, "迟到的自动登记")
	writeLegacySource(t, a.home, "zzz.json", path, "旧副本")
	s, err := restart.registerSource(path, "本机派单", false)
	if err != nil || s.Name != "用户命名" || s.ID != id {
		t.Fatalf("重启后登记 = %+v, %v", s, err)
	}
	if err := restart.removeSource(id); err != nil {
		t.Fatal(err)
	}
	if err := restart.removeSource(id); err != nil {
		t.Fatal(err)
	}
	if err := a.renameSource(id, "过期的改名请求"); !errors.Is(err, errSourceMissing) {
		t.Fatalf("移除后改名 = %v", err)
	}
	writeLegacySource(t, a.home, id+".json", path, "移除后自动登记")
	if _, err := a.registerSource(path, "本机派单", false); err != nil {
		t.Fatal(err)
	}
	list, err := a.sources()
	if err != nil || len(list) != 0 {
		t.Fatalf("移除后仍可见 = %+v, %v", list, err)
	}
	if _, err := a.source(id); !errors.Is(err, errSourceMissing) {
		t.Fatalf("移除后仍可按 ID 查询 = %v", err)
	}
	restored, err := a.register(path, "")
	if err != nil || restored != s {
		t.Fatalf("重新导入 = %+v, %v，期望 %+v", restored, err, s)
	}
	list, err = restart.sources()
	if err != nil || !reflect.DeepEqual(list, []Source{s}) {
		t.Fatalf("恢复后 = %+v, %v", list, err)
	}
	entries, err := os.ReadDir(job)
	if err != nil || len(entries) != len(files) {
		t.Fatalf("任务目录内容变化 = %v, %v", entries, err)
	}
	for name, expected := range files {
		raw, err := os.ReadFile(filepath.Join(job, name))
		if err != nil || string(raw) != expected {
			t.Fatalf("原始文件 %s 发生变化 = %q, %v", name, raw, err)
		}
	}
}

func TestRemovedSourceSurvivesPythonAnnouncement(t *testing.T) {
	python, err := exec.LookPath("python")
	if err != nil {
		t.Skip("需要 Python 以执行真实观测器登记")
	}
	a := &App{home: t.TempDir()}
	s, err := a.register(t.TempDir(), "对话")
	if err != nil {
		t.Fatal(err)
	}
	if err := a.removeSource(s.ID); err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(python, "-B", "-c", "import sys; from pathlib import Path; from manyagent_observer import announce; announce(Path(sys.argv[1]))", s.Path)
	cmd.Dir = "integration"
	cmd.Env = append(os.Environ(), "MANYAGENT_HOME="+a.home)
	if output, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("Python 登记 = %s, %v", output, err)
	}
	if _, err := os.Stat(filepath.Join(a.home, "sources", s.ID+".json")); err != nil {
		t.Fatalf("未读到 Python 生成的登记 = %v", err)
	}
	list, err := a.sources()
	if err != nil || len(list) != 0 {
		t.Fatalf("Python 登记导致对话复现 = %+v, %v", list, err)
	}
}

func TestConcurrentSourceEdits(t *testing.T) {
	a := &App{home: t.TempDir()}
	s, err := a.register(t.TempDir(), "对话")
	if err != nil {
		t.Fatal(err)
	}
	start := make(chan struct{})
	results := make(chan error, 9)
	for range 8 {
		go func() {
			<-start
			// 每个独立 App 都使用同一注册表，排队的改名不能恢复已移除项。
			err := (&App{home: a.home}).renameSource(s.ID, "新名")
			if errors.Is(err, errSourceMissing) {
				err = nil
			}
			results <- err
		}()
	}
	go func() {
		<-start
		results <- a.removeSource(s.ID)
	}()
	close(start)
	for range 9 {
		if err := <-results; err != nil {
			t.Fatal(err)
		}
	}
	if _, err := a.source(s.ID); !errors.Is(err, errSourceMissing) {
		t.Fatalf("并发改名恢复了移除项 = %v", err)
	}
}
