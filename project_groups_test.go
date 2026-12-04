package main

import (
	"testing"
)

func TestOriginForDispatch(t *testing.T) {
	known := Source{ID: "a", ProjectPath: `D:\work\alpha`}
	if got := originForDispatch(known, `C:\other`); got != `D:\work\alpha` {
		t.Fatalf("已知项目未沿用：%q", got)
	}
	mixed := Source{ID: "b", ProjectPath: `D:\work\alpha`, ProjectMixed: true}
	if got := originForDispatch(mixed, `C:\other`); got != `C:\other` {
		t.Fatalf("混合项目应退回工作区：%q", got)
	}
	unknown := Source{ID: "c"}
	if got := originForDispatch(unknown, `C:\other`); got != `C:\other` {
		t.Fatalf("未知项目应退回工作区：%q", got)
	}
	// 绝对路径保留且不做盘符大小写改写，避免篡改用户输入的原始路径。
	fuzzy := Source{ID: "d", ProjectPath: ` D:\Repo\Proj `}
	if got := originForDispatch(fuzzy, ""); got != `D:\Repo\Proj` {
		t.Fatalf("路径清洗异常：%q", got)
	}
}
