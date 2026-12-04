package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"sort"
	"strings"
	"testing"
)

// 协议的两半必须逐字段一致：Go 结构体的 json 标签 ↔ ui/src/bridge/types.ts 的 interface。
// 类型检查管不到消息桥上的 JSON，这个测试是唯一的机械保障——改了一边没改另一边，这里立刻红。
//
// wireFields 列出所有跨桥结构。Go 类型 → TS interface 名。
var wireFields = map[string]string{
	"hostEnvelope":          "HostEnvelope",
	"clientEnvelope":        "ClientEnvelope",
	"hostResult":            "HostResult",
	"hostError":             "HostError",
	"Source":                "Source",
	"selectionPayload":      "Selection",
	"bridgeReplayState":     "ReplayState",
	"bridgeSummary":         "WorkspaceSummary",
	"bridgeState":           "StatePayload",
	"bridgeSnapshot":        "WorkspaceSnapshot",
	"graphPatchPayload":     "GraphPatch",
	"graphNodeRecord":       "GraphNode",
	"graphEdgeRecord":       "GraphEdge",
	"graphPalette":          "Palette",
	"graphActiveVisual":     "ActiveVisual",
	"graphMotionSpec":       "MotionSpec",
	"graphEffortColors":     "EffortColors",
	"graphStatusStyle":      "StatusStyle",
	"bridgeMaterial":        "DetailMaterial",
	"bridgeProgress":        "DetailProgress",
	"bridgeDetailMeta":      "DetailMeta",
	"bridgeDetail":          "DetailPayload",
	"bridgeActivity":        "ActivityItem",
	"bridgeEvents":          "EventsListResult",
	"bridgeReplayEvent":     "ReplayEvent",
	"bridgeTimeline":        "ReplayTimeline",
	"bridgeSearch":          "SearchResult",
	"bridgeReturnedJob":     "ReturnedJobOption",
	"bridgeJobSeed":         "DispatchJobSeed",
	"bridgeDispatchContext": "DispatchContextResult",
	"bridgeDispatchResult":  "DispatchResult",
	"bridgeChooseDir":       "ChooseDirectoryResult",
	"bridgeAck":             "Ack",
	"bridgeLocate":          "LocatePayload",
	"selectSourceCmd":       "SelectSourceCmd",
	"importSourceCmd":       "ImportSourceCmd",
	"renameSourceCmd":       "RenameSourceCmd",
	"removeSourceCmd":       "RemoveSourceCmd",
	"setCollapsedCmd":       "SetCollapsedCmd",
	"searchCmd":             "SearchCmd",
	"locateCmd":             "LocateCmd",
	"selectCmd":             "SelectCmd",
	"getDetailCmd":          "GetDetailCmd",
	"listEventsCmd":         "ListEventsCmd",
	"seekReplayCmd":         "SeekReplayCmd",
	"dispatchContextCmd":    "DispatchContextCmd",
	"createDispatchCmd":     "CreateDispatchCmd",
	"stopJobCmd":            "StopJobCmd",
}

// goWireFields 返回 Go 结构体在线上出现的字段名（json 标签，去掉 omitempty 等选项）。
func goWireFields(t *testing.T, v any) []string {
	t.Helper()
	typ := reflect.TypeOf(v)
	for typ.Kind() == reflect.Ptr {
		typ = typ.Elem()
	}
	if typ.Kind() != reflect.Struct {
		t.Fatalf("%T 不是结构体", v)
	}
	var out []string
	for i := 0; i < typ.NumField(); i++ {
		tag, ok := typ.Field(i).Tag.Lookup("json")
		if !ok || tag == "-" {
			continue
		}
		out = append(out, strings.Split(tag, ",")[0])
	}
	sort.Strings(out)
	return out
}

var (
	// interface 头：允许 extends 与泛型参数；正文到第一个行首的 "}" 为止。
	tsInterfaceRe = regexp.MustCompile(`(?ms)^export interface (\w+)(?:<[^>]*>)?(?: extends \w+)? \{(.*?)^\}`)
	tsFieldRe     = regexp.MustCompile(`(?m)^\s+(?:readonly )?(\w+)\??:`)
	// HostCommand 联合的成员名（每行一个 "| XxxCmd"，首个成员前只有一个空格）。
	tsUnionMemberRe = regexp.MustCompile(`(?m)^\s*\|? ?([A-Z]\w+Cmd)\s*$`)
)

// tsTypeLiteral 返回某个命令接口里 type 字段的字面量，即线上命令名。
func tsTypeLiteral(t *testing.T, src, iface string) string {
	t.Helper()
	body := tsInterfaceBody(t, src, iface)
	m := regexp.MustCompile(`(?m)^\s+type: '([^']+)'`).FindStringSubmatch(body)
	if m == nil {
		t.Fatalf("interface %s 没有 type 字面量", iface)
	}
	return m[1]
}

// tsInterfaceBody 返回 interface 花括号内的源码。
func tsInterfaceBody(t *testing.T, src, name string) string {
	t.Helper()
	for _, m := range tsInterfaceRe.FindAllStringSubmatch(src, -1) {
		if m[1] == name {
			return m[2]
		}
	}
	t.Fatalf("types.ts 里没有 interface %s", name)
	return ""
}

// tsWireFields 从 types.ts 源码解析指定 interface 的字段名。
// 命令载荷接口（*Cmd）里的 type 字面量不计入：线上它位于命令信封上，不在载荷里；
// 信封自身（ClientEnvelope）的 type 则是真实字段。
func tsWireFields(t *testing.T, src, name string) []string {
	t.Helper()
	skipType := strings.HasSuffix(name, "Cmd")
	var out []string
	for _, f := range tsFieldRe.FindAllStringSubmatch(tsInterfaceBody(t, src, name), -1) {
		if skipType && f[1] == "type" {
			continue
		}
		out = append(out, f[1])
	}
	sort.Strings(out)
	return out
}

// tsCommandNames 列出 HostCommand 联合里每个成员的 type 字面量，即全部命令名。
func tsCommandNames(t *testing.T, src string) []string {
	t.Helper()
	// HostCommand 定义在 CommandContext 之前；只在这一段里找成员，避免误抓 HostEvent。
	start := strings.Index(src, "export type HostCommand =")
	end := strings.Index(src[start:], "\n}\n")
	if start < 0 || end < 0 {
		t.Fatal("types.ts 里找不到 HostCommand 联合")
	}
	var out []string
	for _, m := range tsUnionMemberRe.FindAllStringSubmatch(src[start:][:end], -1) {
		out = append(out, tsTypeLiteral(t, src, m[1]))
	}
	sort.Strings(out)
	return out
}

func TestBridgeWireFieldsMatchTypes(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("ui", "src", "bridge", "types.ts"))
	if err != nil {
		t.Fatalf("读不到协议类型文件：%v", err)
	}
	src := string(raw)
	// 真实值驱动反射：每个 Go 类型给一个零值即可。
	samples := map[string]any{
		"hostEnvelope": hostEnvelope{}, "clientEnvelope": clientEnvelope{}, "hostResult": hostResult{}, "hostError": hostError{},
		"Source": Source{}, "selectionPayload": selectionPayload{}, "bridgeReplayState": bridgeReplayState{}, "bridgeSummary": bridgeSummary{},
		"bridgeState": bridgeState{}, "bridgeSnapshot": bridgeSnapshot{}, "graphPatchPayload": graphPatchPayload{}, "graphNodeRecord": graphNodeRecord{},
		"graphEdgeRecord": graphEdgeRecord{}, "graphPalette": graphPalette{}, "graphActiveVisual": graphActiveVisual{}, "graphMotionSpec": graphMotionSpec{},
		"graphEffortColors": graphEffortColors{}, "graphStatusStyle": graphStatusStyle{}, "bridgeMaterial": bridgeMaterial{}, "bridgeProgress": bridgeProgress{},
		"bridgeDetailMeta": bridgeDetailMeta{}, "bridgeDetail": bridgeDetail{}, "bridgeActivity": bridgeActivity{}, "bridgeEvents": bridgeEvents{},
		"bridgeReplayEvent": bridgeReplayEvent{}, "bridgeTimeline": bridgeTimeline{}, "bridgeSearch": bridgeSearch{}, "bridgeReturnedJob": bridgeReturnedJob{},
		"bridgeJobSeed": bridgeJobSeed{}, "bridgeDispatchContext": bridgeDispatchContext{}, "bridgeDispatchResult": bridgeDispatchResult{},
		"bridgeChooseDir": bridgeChooseDir{}, "bridgeAck": bridgeAck{}, "bridgeLocate": bridgeLocate{},
		"selectSourceCmd": selectSourceCmd{}, "importSourceCmd": importSourceCmd{}, "renameSourceCmd": renameSourceCmd{}, "removeSourceCmd": removeSourceCmd{},
		"setCollapsedCmd": setCollapsedCmd{}, "searchCmd": searchCmd{}, "locateCmd": locateCmd{}, "selectCmd": selectCmd{}, "getDetailCmd": getDetailCmd{},
		"listEventsCmd": listEventsCmd{}, "seekReplayCmd": seekReplayCmd{}, "dispatchContextCmd": dispatchContextCmd{}, "createDispatchCmd": createDispatchCmd{},
		"stopJobCmd": stopJobCmd{},
	}
	// 新增跨桥结构时两个表都要登记，避免悄悄绕过核对。
	if len(samples) != len(wireFields) {
		t.Fatalf("samples（%d）与 wireFields（%d）登记的结构数量不一致", len(samples), len(wireFields))
	}
	for goType, tsName := range wireFields {
		sample, ok := samples[goType]
		if !ok {
			t.Fatalf("%s 没有登记零值样本", goType)
		}
		got := strings.Join(goWireFields(t, sample), " ")
		want := strings.Join(tsWireFields(t, src, tsName), " ")
		if got != want {
			t.Errorf("%s ↔ %s 字段不一致\n  Go: %s\n  TS:  %s", goType, tsName, got, want)
		}
	}
}

// 命令名两边也必须一致：Go 命令表的键 = TS HostCommand 联合里每个成员的 type 字面量。
func TestBridgeCommandNamesMatchTypes(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("ui", "src", "bridge", "types.ts"))
	if err != nil {
		t.Fatal(err)
	}
	var goCommands []string
	for name := range commands {
		goCommands = append(goCommands, name)
	}
	sort.Strings(goCommands)
	tsCommands := tsCommandNames(t, string(raw))
	if len(tsCommands) < 20 {
		t.Fatalf("只从 types.ts 解析出 %d 个命令，解析器可能失效：%v", len(tsCommands), tsCommands)
	}
	if strings.Join(tsCommands, " ") != strings.Join(goCommands, " ") {
		t.Fatalf("命令集合不一致\n  Go: %v\n  TS:  %v", goCommands, tsCommands)
	}
}

// 宿主发出的消息种类 = TS HostEnvelope.kind 的取值。
func TestBridgeMessageKindsMatchTypes(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("ui", "src", "bridge", "types.ts"))
	if err != nil {
		t.Fatal(err)
	}
	re := regexp.MustCompile(`kind: ((?:'[a-z]+' \| ?)+)'([a-z]+)'`)
	m := re.FindStringSubmatch(string(raw))
	if m == nil {
		t.Fatal("types.ts 里找不到 HostEnvelope.kind 的联合类型")
	}
	want := map[string]bool{}
	for _, k := range append(regexp.MustCompile(`'([a-z]+)'`).FindAllStringSubmatch(m[1], -1), []string{"", m[2]}) {
		want[k[1]] = true
	}
	for _, k := range []string{kindResult, kindGraph, kindState, kindSelection, kindReplay, kindLocate, kindNotice} {
		if !want[k] {
			t.Errorf("Go 发出的消息种类 %q 不在 TS 的 HostEnvelope.kind 里", k)
		}
		delete(want, k)
	}
	for k := range want {
		t.Errorf("TS 的 HostEnvelope.kind 含 Go 不会发的种类 %q", k)
	}
}

// 每条跨桥消息都能被 JSON 往返：字段带正确的标签，没有不可序列化的类型混进来。
func TestBridgeMessagesRoundTripJSON(t *testing.T) {
	for name, v := range map[string]any{
		"envelope":  hostEnvelope{V: bridgeProtocolVersion, Seq: 3, Kind: kindGraph, SourceID: "s", Generation: 2, Payload: graphPatchPayload{SourceID: "s"}},
		"snapshot":  bridgeSnapshot{ProtocolVersion: 1, Graph: graphPatchPayload{SourceID: "s"}, Sources: []Source{}, Collapsed: map[string]bool{}},
		"detail":    bridgeDetail{Selection: selectionPayload{Kind: "node", ID: "job/a", SourceID: "s"}, Meta: &bridgeDetailMeta{Progress: &bridgeProgress{}}},
		"events":    bridgeEvents{Items: []bridgeActivity{{}}, Replay: false},
		"timeline":  bridgeTimeline{Events: []bridgeReplayEvent{{}}},
		"dispatch":  bridgeDispatchContext{ReturnedJobs: []bridgeReturnedJob{{}}},
		"result":    hostResult{OK: true, RequestID: "r", Data: bridgeAck{Accepted: true}},
		"failure":   hostResult{RequestID: "r", Error: &hostError{Code: "stale-source", Message: "m", Retryable: true}},
		"locate":    bridgeLocate{NodeID: "job/a", X: 115, Y: 47.5},
		"selection": selectionPayload{Kind: "edge", ID: "e", SourceID: "s", JobID: "a", Frame: 3},
	} {
		raw, err := json.Marshal(v)
		if err != nil {
			t.Fatalf("%s 无法序列化：%v", name, err)
		}
		var generic map[string]any
		if err := json.Unmarshal(raw, &generic); err != nil {
			t.Fatalf("%s 不是合法 JSON 对象：%v", name, err)
		}
		// generation 必须总是出现在线上，哪怕是 0：omitempty 会让前端分不清“代次 0”和“没有代次”。
		if name == "envelope" || name == "result" {
			var probe map[string]json.RawMessage
			_ = json.Unmarshal(raw, &probe)
			if _, ok := probe["generation"]; !ok {
				t.Errorf("%s 的 generation 被 omitempty 省略了：%s", name, raw)
			}
		}
	}
}
