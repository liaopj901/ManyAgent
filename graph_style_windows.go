package main

import (
	"strings"
)

// nodePalette 定义每种节点类型的克制中性底色与精选强调色组合。
type nodePalette struct {
	accent    uint32 // 类型强调色（端口、徽标圆点、高亮连线）。
	edge      uint32 // 常态连线色（柔和低饱和，让活跃流向自然脱颖而出）。
	headerBg  uint32 // 节点顶部柔和底色。
	divider   uint32 // 头部与正文分隔线。
	badgeBg   uint32 // 类型徽标胶囊底色。
	badgeText uint32 // 类型徽标文字色。
	border    uint32 // 常态描边。
}

// effortChipText 给执行卡一个独立的强度徽标。旧记录也明确写出未上报，
// 不把空白误读成某个默认档位。
func effortChipText(effort string) string {
	if effort == "" || effort == effortUnknown {
		return "强度未上报"
	}
	return "思考 " + effort
}

// effortChipColors 按思考强度档位提供清晰可扫读的克制色阶，未上报保持静默中性灰。
func effortChipColors(effort string) (fill, border, fg uint32) {
	norm := strings.ToLower(strings.TrimSpace(effort))
	switch norm {
	case "", strings.ToLower(effortUnknown):
		return 0xf8fafc, 0xe2e8f0, 0x64748b
	case "xhigh", "max", "high":
		return 0xede9fe, 0xc4b5fd, 0x5b21b6
	case "medium", "mid", "normal", "default":
		return 0xe0f2fe, 0xbae6fd, 0x0369a1
	case "low", "minimal", "min", "none", "off":
		return 0xf1f5f9, 0xcbd5e1, 0x475569
	default:
		return 0xeef2ff, 0xc7d2fe, 0x3730a3
	}
}

func paletteFor(k string) nodePalette {
	switch k {
	case "root", "dispatch":
		return nodePalette{accent: 0x0d9488, edge: 0x8fbab5, headerBg: 0xf1fdfa, divider: 0xdcf3ee, badgeBg: 0xd4f7ef, badgeText: 0x0f766e, border: 0xcbe3de}
	case "job":
		return nodePalette{accent: 0x2563eb, edge: 0x98b4de, headerBg: 0xf4f8ff, divider: 0xe2ecfb, badgeBg: 0xddeafe, badgeText: 0x1d4ed8, border: 0xd0ddf0}
	case "result", "transfer":
		return nodePalette{accent: 0x059669, edge: 0x8cc2ae, headerBg: 0xedfbf5, divider: 0xd8f2e6, badgeBg: 0xd3f8e6, badgeText: 0x047857, border: 0xc8e3d6}
	case "file", "question":
		return nodePalette{accent: 0xd97706, edge: 0xd6b47c, headerBg: 0xfffcf0, divider: 0xf5e9c8, badgeBg: 0xfef3c7, badgeText: 0xb45309, border: 0xe6d7b5}
	case "error":
		return nodePalette{accent: 0xdc2626, edge: 0xdc8e8e, headerBg: 0xfef3f3, divider: 0xf7dddd, badgeBg: 0xfee2e2, badgeText: 0xb91c1c, border: 0xedc6c6}
	case "model":
		return nodePalette{accent: 0x4f46e5, edge: 0x9da3df, headerBg: 0xf0f3ff, divider: 0xdfe4fb, badgeBg: 0xe2e8ff, badgeText: 0x4338ca, border: 0xd3d9f0}
	default:
		return nodePalette{accent: 0x7c3aed, edge: 0xb09de0, headerBg: 0xf6f4ff, divider: 0xe7e2fb, badgeBg: 0xeeeafe, badgeText: 0x6d28d9, border: 0xdcd6f0}
	}
}

// activeVisual 描述活动期派单（执行中/正在停止/回放执行中）的固定视觉标识。
type activeVisual struct {
	active    bool   // 是否属于需要突出辨识的活动派单。
	accent    uint32 // 卡片主轮廓、左侧强调条与入边颜色。
	halo      uint32 // 静止外围柔光基色。
	headerBg  uint32 // 头部强调底色。
	divider   uint32 // 头部与正文分隔线。
	badgeBg   uint32 // 实心状态胶囊底色。
	badgeText uint32 // 实心状态胶囊文字色。
	metaText  uint32 // 头部右侧时间文字色。
	previewFg uint32 // 底部进度摘要文字色。
	miniFill  uint32 // 导航缩略图填充色。

	label      string // 常规缩放下的中文状态文字。
	shortLabel string // 缩小视图下的紧凑中文状态文字。
	glyph      string // 局部状态标记形态："dot"、"square" 或 "ring"。
}

// nodeRunState 优先读取结构化状态字段，缺失时回退兼容旧节点或手写测试数据。
func nodeRunState(n GraphNode) string {
	if n.Kind == "job" {
		if n.Stopping {
			return "stopping"
		}
		if n.Status != "" {
			return n.Status
		}
	}
	if n.Status != "" {
		return n.Status
	}
	switch {
	case n.Kind == "error" || strings.Contains(n.Meta, "失败"):
		return "failed"
	case strings.Contains(n.Meta, "正在停止"):
		return "stopping"
	case strings.Contains(n.Meta, "执行中"):
		return "running"
	case strings.Contains(n.Meta, "中断"):
		return "interrupted"
	case strings.Contains(n.Meta, "取消"):
		return "cancelled"
	case n.Kind == "result" || strings.Contains(n.Meta, "已交回"):
		return "returned"
	default:
		return ""
	}
}

// activeVisualFor 区分实时执行中、正在停止与历史回放中的运行派单；已交回等终态返回非活动样式。
func activeVisualFor(n GraphNode, replay bool) activeVisual {
	if n.Kind != "job" {
		return activeVisual{}
	}
	state := nodeRunState(n)
	if state != "running" && state != "stopping" {
		return activeVisual{}
	}
	if replay {
		return activeVisual{
			active:    true,
			accent:    0x4f46e5,
			halo:      0x6366f1,
			headerBg:  0xe8ebff,
			divider:   0xc7d2fe,
			badgeBg:   0x4338ca,
			badgeText: 0xffffff,
			metaText:  0x3730a3,
			previewFg: 0x3730a3,
			miniFill:  0x4f46e5,

			label:      "回放·执行中",
			shortLabel: "回放中",
			glyph:      "ring",
		}
	}
	if state == "stopping" {
		return activeVisual{
			active:    true,
			accent:    0xd97706,
			halo:      0xf59e0b,
			headerBg:  0xfef4d8,
			divider:   0xfde68a,
			badgeBg:   0xb45309,
			badgeText: 0xffffff,
			metaText:  0x92400e,
			previewFg: 0x92400e,
			miniFill:  0xd97706,

			label:      "正在停止",
			shortLabel: "停止中",
			glyph:      "square",
		}
	}
	return activeVisual{
		active:    true,
		accent:    0x2563eb,
		halo:      0x3b82f6,
		headerBg:  0xf0f6ff,
		divider:   0xbfdbfe,
		badgeBg:   0xe0edff,
		badgeText: 0x1856ac,
		metaText:  0x1e40af,
		previewFg: 0x516578,
		miniFill:  0x1d4ed8,

		label:      "执行中",
		shortLabel: "执行中",
		glyph:      "dot",
	}
}

// metaClock 提取节点头部元数据中的时间后缀，避免与实心状态胶囊重复显示状态词。
func metaClock(meta string) string {
	if _, clock, ok := strings.Cut(meta, "·"); ok {
		return strings.TrimSpace(clock)
	}
	return strings.TrimSpace(meta)
}

func nodeStatusStyle(n GraphNode) (color uint32, bold bool, dotted bool) {
	switch nodeRunState(n) {
	case "failed":
		return 0xb91c1c, true, true
	case "running":
		return 0x1d4ed8, true, true
	case "stopping", "interrupted", "cancelled", "needs_input":
		return 0xb45309, false, true
	case "returned":
		return 0x047857, false, true
	default:
		return 0x64748b, false, false
	}

}

// activeMotionSpec 保存 G6 根据派单状态绘制流动效果所需的颜色和速度。
type activeMotionSpec struct {
	edgeRail  uint32 // 活跃入边底轨色（抗锯齿细曲线）。
	flowColor uint32 // 连续渐变光束主色。
	flowGlow  uint32 // 流动光束外围柔和光晕色。

	flowHead  uint32 // 流动光点核心色。
	flowGlint uint32 // 流动光点中心高光色。

	flowSpeed float64 // 基准流速（96-DPI 逻辑像素/秒）。

	spinSpeed float64 // 节点局部状态环转速（圈/秒）。
	subdued   bool    // 正在停止时抑制高光与外晕，传达克制减速感。
}

// motionSpecFor 区分实时执行中（钴蓝活力）、正在停止（琥珀减速）与回放执行中（靛蓝克制）。
func motionSpecFor(n GraphNode, replay bool) activeMotionSpec {
	if replay {
		return activeMotionSpec{
			edgeRail:  0x949cf8,
			flowColor: 0x4f46e5,
			flowGlow:  0x818cf8,

			flowHead:  0x4338ca,
			flowGlint: 0xeef2ff,

			flowSpeed: 54,

			spinSpeed: 0.72,
		}
	}
	if nodeRunState(n) == "stopping" {
		return activeMotionSpec{
			edgeRail:  0xe8aa48,
			flowColor: 0xd97706,
			flowGlow:  0xf59e0b,

			flowHead:  0xb45309,
			flowGlint: 0xfffbeb,

			flowSpeed: 34,

			spinSpeed: 0.45,
			subdued:   true,
		}
	}
	return activeMotionSpec{
		edgeRail:  0x7fb0f5,
		flowColor: 0x2563eb,
		flowGlow:  0x60a5fa,

		flowHead:  0x1d4ed8,
		flowGlint: 0xffffff,

		flowSpeed: 84,

		spinSpeed: 1.05,
	}
}
