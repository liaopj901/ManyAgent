package main

import (
	"path/filepath"
	"strings"
)

// originForDispatch 决定桌面新派单的发起项目：会话已知唯一项目则沿用，
// 未知或多项目时退回所选工作区，让下游总能得到确定的项目归属。
func originForDispatch(src Source, workspace string) string {
	if p := strings.TrimSpace(src.ProjectPath); p != "" && !src.ProjectMixed {
		return filepath.Clean(p)
	}
	return filepath.Clean(strings.TrimSpace(workspace))
}
