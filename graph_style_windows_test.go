package main

import (
	"testing"
)

func TestMotionSpecDistinction(t *testing.T) {
	liveRun := motionSpecFor(GraphNode{Kind: "job", Status: "running"}, false)
	liveStop := motionSpecFor(GraphNode{Kind: "job", Status: "running", Stopping: true}, false)
	replayRun := motionSpecFor(GraphNode{Kind: "job", Status: "running"}, true)

	if liveRun.edgeRail == liveStop.edgeRail || liveRun.edgeRail == replayRun.edgeRail || liveStop.edgeRail == replayRun.edgeRail {
		t.Fatalf("三种活动语义应使用不同底轨色：%#x / %#x / %#x", liveRun.edgeRail, liveStop.edgeRail, replayRun.edgeRail)
	}
	if !(liveStop.flowSpeed < replayRun.flowSpeed && replayRun.flowSpeed < liveRun.flowSpeed) {
		t.Fatalf("流速层次应满足 停止中 < 回放 < 实时：%.1f / %.1f / %.1f", liveStop.flowSpeed, replayRun.flowSpeed, liveRun.flowSpeed)
	}
	if !liveStop.subdued || liveRun.subdued {
		t.Fatalf("正在停止应为克制模式：%v / %v", liveStop.subdued, liveRun.subdued)
	}

}
func TestEffortChipSemanticColors(t *testing.T) {
	fHigh, _, fgHigh := effortChipColors("xhigh")
	fMed, _, _ := effortChipColors("medium")
	fLow, _, _ := effortChipColors("low")
	fUnk, _, fgUnk := effortChipColors(effortUnknown)
	if fHigh == fMed || fMed == fLow || fHigh == fUnk || fgHigh == fgUnk {
		t.Fatalf("不同思考强度档位应具备清晰可区分的配色：%#x/%#x/%#x/%#x", fHigh, fMed, fLow, fUnk)
	}
}
