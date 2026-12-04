package main

import (
	"fmt"
	"sort"
)

func hexColor(c uint32) string {
	return fmt.Sprintf("#%06x", c&0xffffff)
}

type graphPalette struct {
	Accent    string `json:"accent"`
	HeaderBg  string `json:"headerBg"`
	Divider   string `json:"divider"`
	BadgeBg   string `json:"badgeBg"`
	BadgeText string `json:"badgeText"`
	Border    string `json:"border"`
}

type graphActiveVisual struct {
	Accent     string `json:"accent"`
	Halo       string `json:"halo"`
	HeaderBg   string `json:"headerBg"`
	Divider    string `json:"divider"`
	BadgeBg    string `json:"badgeBg"`
	BadgeText  string `json:"badgeText"`
	MetaText   string `json:"metaText"`
	PreviewFg  string `json:"previewFg"`
	MiniFill   string `json:"miniFill"`
	Label      string `json:"label"`
	ShortLabel string `json:"shortLabel"`
	Glyph      string `json:"glyph"`
}

type graphMotionSpec struct {
	EdgeRail  string  `json:"edgeRail"`
	FlowColor string  `json:"flowColor"`
	FlowGlow  string  `json:"flowGlow"`
	FlowHead  string  `json:"flowHead"`
	FlowGlint string  `json:"flowGlint"`
	FlowSpeed float64 `json:"flowSpeed"`
	SpinSpeed float64 `json:"spinSpeed"`
	Subdued   bool    `json:"subdued"`
}

type graphEffortColors struct {
	Fill   string `json:"fill"`
	Border string `json:"border"`
	Fg     string `json:"fg"`
}

type graphStatusStyle struct {
	Color  string `json:"color"`
	Bold   bool   `json:"bold"`
	Dotted bool   `json:"dotted"`
}

// graphNodeRecord 仅投影卡片展示与稳定坐标所需字段，不向浏览器传递完整任务/回执长文。
type graphNodeRecord struct {
	ID           string            `json:"id"`
	X            float64           `json:"x"`
	Y            float64           `json:"y"`
	Col          int               `json:"col"`
	Kind         string            `json:"kind"`
	KindTitle    string            `json:"kindTitle"`
	RunState     string            `json:"runState"`
	Title        string            `json:"title"`
	Sub          string            `json:"sub"`
	Executor     string            `json:"executor"`
	Model        string            `json:"model"`
	ModelUnknown bool              `json:"modelUnknown"`
	JobID        string            `json:"jobId"` // 所属任务；root 与输入文件之外的任务产物都带。
	Effort       string            `json:"effort"`
	EffortChip   string            `json:"effortChip"`
	Meta         string            `json:"meta"`
	MetaClock    string            `json:"metaClock"`
	Preview      string            `json:"preview"`
	Active       bool              `json:"active"`
	Pal          graphPalette      `json:"pal"`
	AV           graphActiveVisual `json:"av"`
	Spec         graphMotionSpec   `json:"spec"`
	EffortColors graphEffortColors `json:"effortColors"`
	StatusStyle  graphStatusStyle  `json:"statusStyle"`
}

type graphEdgeRecord struct {
	ID             string          `json:"id"`
	From           string          `json:"from"`
	To             string          `json:"to"`
	Kind           string          `json:"kind"`
	Active         bool            `json:"active"`
	DirectSelected bool            `json:"directSelected"`
	Connected      bool            `json:"connected"`
	EdgeColor      string          `json:"edgeColor"`
	Accent         string          `json:"accent"`
	Spec           graphMotionSpec `json:"spec"`
}

type graphPatchPayload struct {
	Reset         bool              `json:"reset,omitempty"`
	BaselineReady bool              `json:"baselineReady"` // 当前来源已成功扫描，包括空场景。
	SourceID      string            `json:"sourceId"`
	Replay        bool              `json:"replay"`
	EmptyTitle    string            `json:"emptyTitle"`
	EmptyHint     string            `json:"emptyHint"`
	UpsertNodes   []graphNodeRecord `json:"upsertNodes,omitempty"`
	RemoveNodes   []string          `json:"removeNodes,omitempty"`
	UpsertEdges   []graphEdgeRecord `json:"upsertEdges,omitempty"`
	RemoveEdges   []string          `json:"removeEdges,omitempty"`
	SelectedNode  string            `json:"selectedNode"`
	SelectedEdge  string            `json:"selectedEdge"`
	Animating     bool              `json:"animating"`
	OpenScene     bool              `json:"openScene,omitempty"`
}

type graphProjectionInput struct {
	SourceID      string
	Scene         Scene
	Replay        bool
	Animating     bool
	BaselineReady bool
	Selected      string
	Edge          *Edge
}

// graphProjector 将 Go Scene 稳定 ID 与坐标增量投影为 G6 图数据补丁。
type graphProjector struct {
	initialized   bool
	sourceID      string
	replay        bool
	animating     bool
	baselineReady bool
	selectedNode  string
	selectedEdge  string
	emptyTitle    string
	emptyHint     string
	opened        bool
	nodes         map[string]graphNodeRecord
	edges         map[string]graphEdgeRecord
	edgeLookup    map[string]Edge
}

func (p *graphProjector) edgeByID(id string) (Edge, bool) {
	if p.edgeLookup == nil {
		return Edge{}, false
	}
	e, ok := p.edgeLookup[id]
	return e, ok
}

func makeGraphPalette(pal nodePalette) graphPalette {
	return graphPalette{
		Accent:    hexColor(pal.accent),
		HeaderBg:  hexColor(pal.headerBg),
		Divider:   hexColor(pal.divider),
		BadgeBg:   hexColor(pal.badgeBg),
		BadgeText: hexColor(pal.badgeText),
		Border:    hexColor(pal.border),
	}
}

func makeGraphActiveVisual(av activeVisual) graphActiveVisual {
	return graphActiveVisual{
		Accent:     hexColor(av.accent),
		Halo:       hexColor(av.halo),
		HeaderBg:   hexColor(av.headerBg),
		Divider:    hexColor(av.divider),
		BadgeBg:    hexColor(av.badgeBg),
		BadgeText:  hexColor(av.badgeText),
		MetaText:   hexColor(av.metaText),
		PreviewFg:  hexColor(av.previewFg),
		MiniFill:   hexColor(av.miniFill),
		Label:      av.label,
		ShortLabel: av.shortLabel,
		Glyph:      av.glyph,
	}
}

func makeGraphMotionSpec(spec activeMotionSpec) graphMotionSpec {
	return graphMotionSpec{
		EdgeRail:  hexColor(spec.edgeRail),
		FlowColor: hexColor(spec.flowColor),
		FlowGlow:  hexColor(spec.flowGlow),
		FlowHead:  hexColor(spec.flowHead),
		FlowGlint: hexColor(spec.flowGlint),
		FlowSpeed: spec.flowSpeed,
		SpinSpeed: spec.spinSpeed,
		Subdued:   spec.subdued,
	}
}

func stableEdgeKey(e Edge, dup int) string {
	// 模型名可能在执行中才上报。显示标题变化时，同一条派单连线应保留身份。
	return fmt.Sprintf("e:%q:%q:%q#%d", e.From, e.To, e.Kind, dup)
}

// diff 比较新旧 Scene，仅返回新增/变化/移除的节点与边以及状态变化。
func (p *graphProjector) diff(in graphProjectionInput) (graphPatchPayload, bool) {
	sourceChanged := !p.initialized || p.sourceID != in.SourceID
	// 静止节点也经过相同的颜色校验。速度保持为零，颜色使用合法的 RGB 零值。
	idleMotion := makeGraphMotionSpec(activeMotionSpec{})

	nextNodes := make(map[string]graphNodeRecord, len(in.Scene.Nodes))
	for _, n := range in.Scene.Nodes {
		pal := paletteFor(n.Kind)
		av := activeVisualFor(n, in.Replay)
		spec := idleMotion
		if av.active {
			spec = makeGraphMotionSpec(motionSpecFor(n, in.Replay))
		}
		efFill, efBorder, efFg := effortChipColors(n.Effort)
		stCol, stBold, stDot := nodeStatusStyle(n)
		effortChip := ""
		if n.Effort != "" {
			effortChip = effortChipText(n.Effort)
		}
		rec := graphNodeRecord{
			ID:           n.Key,
			X:            n.Pos.X + cardW/2.0,
			Y:            n.Pos.Y + cardH/2.0,
			Col:          n.Col,
			Kind:         n.Kind,
			KindTitle:    kindTitle(n.Kind),
			RunState:     nodeRunState(n),
			Title:        n.Title,
			Sub:          n.Sub,
			Executor:     n.Executor,
			Model:        n.Model,
			ModelUnknown: n.Model == modelUnknown,
			JobID:        n.Job,
			Effort:       n.Effort,
			EffortChip:   effortChip,
			Meta:         n.Meta,
			MetaClock:    metaClock(n.Meta),
			Preview:      n.Preview,
			Active:       av.active,
			Pal:          makeGraphPalette(pal),
			AV:           makeGraphActiveVisual(av),
			Spec:         spec,
			EffortColors: graphEffortColors{
				Fill:   hexColor(efFill),
				Border: hexColor(efBorder),
				Fg:     hexColor(efFg),
			},
			StatusStyle: graphStatusStyle{
				Color:  hexColor(stCol),
				Bold:   stBold,
				Dotted: stDot,
			},
		}
		nextNodes[n.Key] = rec
	}

	nextEdges := make(map[string]graphEdgeRecord, len(in.Scene.Edges))
	nextLookup := make(map[string]Edge, len(in.Scene.Edges))
	dupCounter := make(map[string]int, len(in.Scene.Edges))
	selectedEdgeID := ""

	for _, e := range in.Scene.Edges {
		base := e.From + "\x00" + e.To + "\x00" + e.Kind
		dup := dupCounter[base]
		dupCounter[base] = dup + 1
		id := stableEdgeKey(e, dup)

		directSelected := in.Edge != nil && *in.Edge == e
		if directSelected && selectedEdgeID == "" {
			selectedEdgeID = id
		}
		connected := false
		if in.Edge != nil {
			connected = directSelected
		} else if in.Selected != "" {
			connected = in.Selected == e.From || in.Selected == e.To
		}

		pal := paletteFor(e.Kind)
		var active bool
		var accentCol uint32 = pal.accent
		spec := idleMotion
		if toNode, ok := in.Scene.node(e.To); ok {
			if av := activeVisualFor(toNode, in.Replay); av.active {
				active = true
				accentCol = av.accent
				spec = makeGraphMotionSpec(motionSpecFor(toNode, in.Replay))
			}
		}

		nextEdges[id] = graphEdgeRecord{
			ID:             id,
			From:           e.From,
			To:             e.To,
			Kind:           e.Kind,
			Active:         active,
			DirectSelected: directSelected,
			Connected:      connected,
			EdgeColor:      hexColor(pal.edge),
			Accent:         hexColor(accentCol),
			Spec:           spec,
		}
		nextLookup[id] = e
	}

	selectedNode := in.Selected
	if _, ok := nextNodes[selectedNode]; !ok {
		selectedNode = ""
	}
	if selectedEdgeID != "" {
		selectedNode = ""
	}

	emptyTitle, emptyHint := "等待派单记录", "点击「新建派单」开始协作"
	if in.SourceID == "" {
		emptyTitle, emptyHint = "还没有对话", "点击左侧「＋ 目录」导入派单记录"
	}

	openScene := false
	if sourceChanged {
		p.opened = false
	}
	if len(nextNodes) > 0 && !p.opened {
		openScene = true
		p.opened = true
	}

	var upsertNodes []graphNodeRecord
	var removeNodes []string
	var upsertEdges []graphEdgeRecord
	var removeEdges []string

	if sourceChanged {
		for _, n := range in.Scene.Nodes {
			upsertNodes = append(upsertNodes, nextNodes[n.Key])
		}
		edgeIDs := make([]string, 0, len(nextEdges))
		for id := range nextEdges {
			edgeIDs = append(edgeIDs, id)
		}
		sort.Strings(edgeIDs)
		for _, id := range edgeIDs {
			upsertEdges = append(upsertEdges, nextEdges[id])
		}
	} else {
		for id := range p.nodes {
			if _, ok := nextNodes[id]; !ok {
				removeNodes = append(removeNodes, id)
			}
		}
		sort.Strings(removeNodes)
		for _, n := range in.Scene.Nodes {
			rec := nextNodes[n.Key]
			if old, ok := p.nodes[n.Key]; !ok || old != rec {
				upsertNodes = append(upsertNodes, rec)
			}
		}

		for id := range p.edges {
			if _, ok := nextEdges[id]; !ok {
				removeEdges = append(removeEdges, id)
			}
		}
		sort.Strings(removeEdges)
		edgeIDs := make([]string, 0, len(nextEdges))
		for id := range nextEdges {
			edgeIDs = append(edgeIDs, id)
		}
		sort.Strings(edgeIDs)
		for _, id := range edgeIDs {
			rec := nextEdges[id]
			if old, ok := p.edges[id]; !ok || old != rec {
				upsertEdges = append(upsertEdges, rec)
			}
		}
	}

	metaChanged := sourceChanged ||
		p.replay != in.Replay ||
		p.animating != in.Animating ||
		p.baselineReady != in.BaselineReady ||
		p.selectedNode != selectedNode ||
		p.selectedEdge != selectedEdgeID ||
		p.emptyTitle != emptyTitle ||
		p.emptyHint != emptyHint ||
		openScene

	hasDiff := metaChanged || len(upsertNodes) > 0 || len(removeNodes) > 0 || len(upsertEdges) > 0 || len(removeEdges) > 0

	p.initialized = true
	p.sourceID = in.SourceID
	p.replay = in.Replay
	p.animating = in.Animating
	p.baselineReady = in.BaselineReady
	p.selectedNode = selectedNode
	p.selectedEdge = selectedEdgeID
	p.emptyTitle = emptyTitle
	p.emptyHint = emptyHint
	p.nodes = nextNodes
	p.edges = nextEdges
	p.edgeLookup = nextLookup

	if !hasDiff {
		return graphPatchPayload{}, false
	}

	return graphPatchPayload{
		Reset:         sourceChanged,
		SourceID:      in.SourceID,
		Replay:        in.Replay,
		EmptyTitle:    emptyTitle,
		EmptyHint:     emptyHint,
		UpsertNodes:   upsertNodes,
		RemoveNodes:   removeNodes,
		UpsertEdges:   upsertEdges,
		RemoveEdges:   removeEdges,
		SelectedNode:  selectedNode,
		SelectedEdge:  selectedEdgeID,
		Animating:     in.Animating,
		BaselineReady: in.BaselineReady,
		OpenScene:     openScene,
	}, true
}
