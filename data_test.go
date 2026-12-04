package main

import (
	"testing"
	"time"
)

// Windows 的原始回执用 CRLF，Python 交接时转成 LF；末尾空行属于材料。
func TestWindowsHandoff(t *testing.T) {
	raw := "任务\r\n\r\n上游材料 a/result.md（供核查）\r\n第一行\r\n第二行\r\n\r\n\r\n上游材料 project/file.py（供核查）\r\nprint(1)"
	prompt, items := splitBrief(raw)
	if prompt != "任务" || len(items) != 2 || items[0].Body != "第一行\n第二行\n" || items[1].Body != "print(1)" {
		t.Fatalf("解析错误：%q %#v", prompt, items)
	}
	now := time.Now()
	up := Job{Status: Status{Status: "returned", Updated: now}, Result: "第一行\r\n第二行\r\n"}
	downstream := Job{Status: Status{Started: now.Add(time.Second)}, Materials: items}
	connect(&downstream, map[string]Job{"a": up})
	if items[0].From != "a" || items[1].From != "" {
		t.Fatal("回执来源未匹配")
	}
	items[0].From = ""
	up.Result += "已修改"
	connect(&downstream, map[string]Job{"a": up})
	if items[0].From != "" {
		t.Fatal("同名但不同内容的回执不应形成连线")
	}
}
