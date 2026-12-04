package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
)

var errSourceMissing = errors.New("未找到数据源")

// 旧观测器可随时发布 <id>.json。用户操作单独原子发布同格式记录，
// 即使一个早已开始的 Python 登记最后才完成，用户的决定也优先。
func (a *App) sourceRecords() (map[string]Source, error) {
	dir := filepath.Join(a.home, "sources")
	entries, err := os.ReadDir(dir)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	records := make(map[string]Source)
	for _, entry := range entries {
		if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".json") {
			continue
		}
		raw, err := os.ReadFile(filepath.Join(dir, entry.Name()))
		if err != nil {
			// 旧版一直容许无法读取的观测记录；用户记录读取失败则保留当前视图。
			if strings.HasSuffix(entry.Name(), ".user.json") && !errors.Is(err, os.ErrNotExist) {
				return nil, err
			}
			continue
		}
		var s Source
		if json.Unmarshal(bytes.TrimPrefix(raw, utf8BOM), &s) != nil || !filepath.IsAbs(s.Path) {
			continue
		}
		s.ID = sourceID(s.Path)
		if _, seen := records[s.ID]; !seen || entry.Name() == s.ID+".user.json" {
			records[s.ID] = s
		}
	}
	return records, nil
}

func (a *App) sources() ([]Source, error) {
	records, err := a.sourceRecords()
	if err != nil {
		return nil, err
	}
	// 最近活动只用于排序，不写回登记文件，也不放进 Source：
	// 否则每秒变化的时间会让桌面反复重置列表。
	list, last := a.orderSources(records)
	slices.SortFunc(list, func(x, y Source) int {
		return compareSourceActivity(x, y, last[x.ID], last[y.ID])
	})
	return list, nil
}

func (a *App) source(id string) (Source, error) {
	records, err := a.sourceRecords()
	if err != nil {
		return Source{}, err
	}
	s, found := records[id]
	if !found || s.Removed {
		return Source{}, errSourceMissing
	}
	// 桌面内派单继承原项目时，按 ID 查询也要拿到同一套投影。
	act := a.scanSourceActivity(s)
	s.ProjectPath, s.ProjectMixed = act.project, act.mixed
	return s, nil
}

func (a *App) register(path, name string) (Source, error) {
	return a.registerSource(path, name, true)
}

func (a *App) registerSource(path, name string, explicit bool) (Source, error) {
	name = strings.TrimSpace(name)
	s, err := sourceFor(path, name)
	if err != nil {
		return Source{}, err
	}
	return a.editSource(s.ID, func(old Source) (Source, error) {
		if old.ID == "" {
			return s, nil
		}
		// 启动发现只能补缺。用户重新选择目录时恢复上次使用的名称。
		if !explicit {
			return old, nil
		}
		old.Removed = false
		if name != "" {
			old.Name = name
		}
		return old, nil
	})
}

func (a *App) renameSource(id, name string) error {
	name = strings.TrimSpace(name)
	if name == "" {
		return errors.New("请输入对话名称")
	}
	_, err := a.editSource(id, func(s Source) (Source, error) {
		if s.ID == "" || s.Removed {
			return Source{}, errSourceMissing
		}
		s.Name = name
		return s, nil
	})
	return err
}

func (a *App) removeSource(id string) error {
	_, err := a.editSource(id, func(s Source) (Source, error) {
		if s.ID == "" {
			return Source{}, errSourceMissing
		}
		s.Removed = true
		return s, nil
	})
	return err
}

func (a *App) editSource(id string, edit func(Source) (Source, error)) (Source, error) {
	dir := filepath.Join(a.home, "sources")
	if err := os.MkdirAll(dir, 0700); err != nil {
		return Source{}, err
	}
	// 多个桌面窗口及 HTTP 进程共用此目录，必须在同一把锁内读取并修改。
	lock, err := os.OpenFile(filepath.Join(dir, ".lock"), os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return Source{}, err
	}
	defer lock.Close()
	if err := lockRegistry(lock); err != nil {
		return Source{}, err
	}
	records, err := a.sourceRecords()
	if err != nil {
		return Source{}, err
	}
	old := records[id]
	s, err := edit(old)
	if err != nil {
		return Source{}, err
	}
	dest := filepath.Join(dir, s.ID+".user.json")
	if old == s {
		// 同名保存也要接管旧记录，否则迟到的自动登记仍可改掉用户确认的名字。
		if _, err := os.Stat(dest); !errors.Is(err, os.ErrNotExist) {
			return s, err
		}
	}
	return s, writeRegistryJSON(dest, s)
}

func writeRegistryJSON(dest string, value any) error {
	dir := filepath.Dir(dest)
	file, err := os.CreateTemp(dir, "source-*.tmp")
	if err != nil {
		return err
	}
	defer os.Remove(file.Name())
	err = json.NewEncoder(file).Encode(value)
	closeErr := file.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	return os.Rename(file.Name(), dest)
}
