package main

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
)

// 不同项目各存一份偏好，两个窗口各自折叠项目时不会覆盖对方的决定。
func saveProjectFold(home, key string, collapsed bool) error {
	dir := filepath.Join(home, "collapsed-projects")
	path := filepath.Join(dir, sourceID(key)+".json")
	if !collapsed {
		err := os.Remove(path)
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return err
	}
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	return writeRegistryJSON(path, key)
}

func readCollapsedProjects(home string) map[string]bool {
	dir := filepath.Join(home, "collapsed-projects")
	entries, _ := os.ReadDir(dir)
	folds := make(map[string]bool, len(entries))
	for _, entry := range entries {
		if entry.IsDir() || filepath.Ext(entry.Name()) != ".json" {
			continue
		}
		var key string
		raw, err := os.ReadFile(filepath.Join(dir, entry.Name()))
		if err == nil && json.Unmarshal(raw, &key) == nil && key != "" {
			folds[key] = true
		}
	}
	return folds
}
