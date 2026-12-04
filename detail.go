package main

import (
	"encoding/json"
	"fmt"
	"path/filepath"
	"strings"
)

// detailPreview 识别工具的结构化信封；复制和原文视图始终使用未加工的消息。
func detailPreview(kind, name, raw string) (string, bool) {
	if kind == "file" || kind == "transfer" {
		ext := strings.ToLower(filepath.Ext(name))
		return raw, ext == ".md" || ext == ".markdown" || ext == ".mdown" || ext == ""
	}
	if kind != "tool" {
		return raw, kind != "root" && kind != "model"
	}
	var envelope map[string]any
	if json.Unmarshal([]byte(raw), &envelope) != nil || envelope == nil {
		return raw, true
	}
	for _, key := range []string{"tool_result", "result", "output", "content"} {
		if body := toolText(envelope[key]); body != "" {
			return body, true
		}
	}
	return raw, false
}
func toolText(value any) string {
	switch v := value.(type) {
	case string:
		return v
	case map[string]any:
		for _, key := range []string{"text", "output", "content"} {
			if txt := toolText(v[key]); txt != "" {
				return txt
			}
		}
	case []any:
		var parts []string
		for _, item := range v {
			if txt := toolText(item); txt != "" {
				parts = append(parts, txt)
			}
		}
		return strings.Join(parts, "\n\n")
	}
	return ""
}

// 已折叠事件也参与搜索。只有被定位的一条事件才占用画布。
func searchWorkflow(scene Scene, jobs []Job, query string) []string {
	var hits []string
	for _, key := range findNodes(scene, query) {
		if !strings.HasPrefix(key, "step/") {
			hits = append(hits, key)
		}
	}
	query = strings.ToLower(strings.TrimSpace(query))
	if query == "" {
		return hits
	}
	for _, j := range jobs {
		for i, event := range j.Steps {
			key := fmt.Sprintf("step/%s/%d", j.ID, i)
			if strings.Contains(strings.ToLower(event.Label+" "+event.State+" "+event.Effort+" "+j.ID), query) {
				hits = append(hits, key)
			}
		}
	}
	return hits
}
