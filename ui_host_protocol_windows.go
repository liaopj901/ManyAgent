package main

// 整窗前端的宿主协议：Go 侧类型。
// 每个字段的 json 标签都与 ui/src/bridge/types.ts 逐字对应，
// TestBridgeWireFieldsMatchTypes 用反射核对，改动任一方都要同步。

// bridgeProtocolVersion 在协议有不兼容变化时递增；前端收到不同版本的消息直接忽略。
const bridgeProtocolVersion = 1

// 宿主 → 前端 的消息种类（hostEnvelope.Kind 的取值）。
const (
	kindResult    = "result"    // 对某条命令的响应。
	kindGraph     = "graph"     // 图补丁。
	kindState     = "state"     // 来源列表、摘要等非图状态。
	kindSelection = "selection" // 宿主确认的选中节点或边。
	kindReplay    = "replay"    // 回放状态。
	kindLocate    = "locate"    // 让图把某节点移到视野中央，保留倍率。
	kindNotice    = "notice"    // 给用户的一句话提示。
)

// hostEnvelope 是宿主发出的每条消息。Seq 严格递增；RequestID 回显触发它的命令。
type hostEnvelope struct {
	V          int         `json:"v"`
	Seq        uint64      `json:"seq"`
	Kind       string      `json:"kind"`
	RequestID  string      `json:"requestId,omitempty"`
	SourceID   string      `json:"sourceId,omitempty"`
	Generation uint64      `json:"generation"`
	Payload    interface{} `json:"payload"`
}

// clientEnvelope 是前端发来的每条命令。
type clientEnvelope struct {
	Type       string      `json:"type"`
	RequestID  string      `json:"requestId"`
	SourceID   string      `json:"sourceId,omitempty"`
	Generation *uint64     `json:"generation,omitempty"`
	Payload    interface{} `json:"payload,omitempty"`
}

// 以下命令载荷结构与 types.ts 的 *Cmd 一一对应。
type initializeCmd struct {
	Reason string `json:"reason"`
}
type selectSourceCmd struct {
	SourceID string `json:"sourceId"`
}
type importSourceCmd struct {
	Path string `json:"path"`
	Name string `json:"name,omitempty"`
}
type renameSourceCmd struct {
	SourceID string `json:"sourceId"`
	Name     string `json:"name"`
}
type removeSourceCmd struct {
	SourceID string `json:"sourceId"`
}
type setCollapsedCmd struct {
	ProjectKey string `json:"projectKey"`
	Collapsed  bool   `json:"collapsed"`
}
type searchCmd struct {
	Query string `json:"query"`
}
type locateCmd struct {
	NodeID string `json:"nodeId"`
}
type selectionPayload struct {
	Kind     string `json:"kind"`
	ID       string `json:"id"`
	SourceID string `json:"sourceId"`
	JobID    string `json:"jobId,omitempty"`
	Frame    int    `json:"frame,omitempty"`
}
type selectCmd struct {
	Selection selectionPayload `json:"selection"`
}
type getDetailCmd struct {
	Selection selectionPayload `json:"selection"`
}
type listEventsCmd struct {
	Scope string `json:"scope"`
	JobID string `json:"jobId,omitempty"`
}
type seekReplayCmd struct {
	Frame int `json:"frame"`
}
type dispatchContextCmd struct {
	Mode  string `json:"mode"`
	JobID string `json:"jobId,omitempty"`
}
type createDispatchCmd struct {
	Agent     string   `json:"agent"`
	Workspace string   `json:"workspace"`
	Brief     string   `json:"brief"`
	Edit      bool     `json:"edit"`
	Attach    []string `json:"attach"`
}
type stopJobCmd struct {
	JobID string `json:"jobId"`
}

// bridgeReplayState 对应 types.ts 的 ReplayState。
type bridgeReplayState struct {
	Active     bool   `json:"active"`
	Playing    bool   `json:"playing"`
	Frame      int    `json:"frame"`
	FrameCount int    `json:"frameCount"`
	At         string `json:"at,omitempty"`
	Label      string `json:"label,omitempty"`
}

// bridgeSummary 对应 types.ts 的 WorkspaceSummary。
type bridgeSummary struct {
	Jobs     int      `json:"jobs"`
	Running  int      `json:"running"`
	Stopping int      `json:"stopping"`
	Nodes    int      `json:"nodes"`
	Edges    int      `json:"edges"`
	Warnings []string `json:"warnings"`
}

// bridgeState 对应 types.ts 的 StatePayload。
type bridgeState struct {
	Revision    uint64          `json:"revision"`
	SourceID    string          `json:"sourceId"`
	Sources     []Source        `json:"sources"`
	Collapsed   map[string]bool `json:"collapsed"`
	Summary     bridgeSummary   `json:"summary"`
	CanDispatch bool            `json:"canDispatch"`
	Status      string          `json:"status"`
}

// bridgeSnapshot 是 host.initialize 的返回，对应 types.ts 的 WorkspaceSnapshot。
type bridgeSnapshot struct {
	ProtocolVersion int               `json:"protocolVersion"`
	Revision        uint64            `json:"revision"`
	Generation      uint64            `json:"generation"`
	SourceID        string            `json:"sourceId"`
	Sources         []Source          `json:"sources"`
	Collapsed       map[string]bool   `json:"collapsed"`
	Graph           graphPatchPayload   `json:"graph"`
	Summary         bridgeSummary     `json:"summary"`
	Selection       *selectionPayload `json:"selection"`
	Replay          bridgeReplayState `json:"replay"`
	CanDispatch     bool              `json:"canDispatch"`
	Workspace       string            `json:"workspace"`
	Status          string            `json:"status"`
}

// bridgeMaterial 对应 types.ts 的 DetailMaterial。
type bridgeMaterial struct {
	Name string `json:"name"`
	Size int    `json:"size"`
	From string `json:"from,omitempty"`
}

// bridgeProgress 对应 types.ts 的 DetailProgress。
type bridgeProgress struct {
	Phase    string `json:"phase"`
	Done     int    `json:"done"`
	Total    int    `json:"total"`
	Finished int    `json:"finished"`
	Failed   int    `json:"failed"`
	Summary  string `json:"summary"`
}

// bridgeDetailMeta 对应 types.ts 的 DetailMeta。
// 文本是给用户看的显示名；另带结构化字段供前端分组展示，不互相推导。
type bridgeDetailMeta struct {
	JobID              string           `json:"jobId,omitempty"`
	Kind               string           `json:"kind,omitempty"`
	RunState           string           `json:"runState,omitempty"`
	Status             string           `json:"status,omitempty"`
	Stopping           bool             `json:"stopping,omitempty"`
	Executor           string           `json:"executor,omitempty"`
	Model              string           `json:"model,omitempty"`
	ModelUnknown       bool             `json:"modelUnknown,omitempty"`
	ModelSource        string           `json:"modelSource,omitempty"`
	Effort             string           `json:"effort,omitempty"`
	EffortSource       string           `json:"effortSource,omitempty"`
	SenderModel        string           `json:"senderModel,omitempty"`
	SenderModelSource  string           `json:"senderModelSource,omitempty"`
	SenderEffort       string           `json:"senderEffort,omitempty"`
	SenderEffortSource string           `json:"senderEffortSource,omitempty"`
	FromTitle          string           `json:"fromTitle,omitempty"`
	ToTitle            string           `json:"toTitle,omitempty"`
	Permission         string           `json:"permission,omitempty"`
	Coordinator        string           `json:"coordinator,omitempty"`
	StartedAt          string           `json:"startedAt,omitempty"`
	UpdatedAt          string           `json:"updatedAt,omitempty"`
	Started            string           `json:"started,omitempty"`
	Duration           string           `json:"duration,omitempty"`
	Workspace          string           `json:"workspace,omitempty"`
	SourcePath         string           `json:"sourcePath,omitempty"`
	Materials          []bridgeMaterial `json:"materials,omitempty"`
	Progress           *bridgeProgress  `json:"progress,omitempty"`
}

// bridgeDetail 对应 types.ts 的 DetailPayload。
type bridgeDetail struct {
	Selection selectionPayload  `json:"selection"`
	Title     string            `json:"title"`
	Name      string            `json:"name"`
	Subtitle  string            `json:"subtitle,omitempty"`
	Kind      string            `json:"kind"`
	Markdown  bool              `json:"markdown"`
	Body      string            `json:"body"`
	Preview   string            `json:"preview,omitempty"`
	Meta      *bridgeDetailMeta `json:"meta,omitempty"`
	Actions   []string          `json:"actions,omitempty"`
}

// bridgeActivity 对应 types.ts 的 ActivityItem。
// Detail 留空：列表不带正文，前端按需用 detail.get 读取。
type bridgeActivity struct {
	At     string `json:"at"`
	Key    string `json:"key"`
	Label  string `json:"label"`
	Job    string `json:"job"`
	Agent  string `json:"agent"`
	Kind   string `json:"kind"`
	Stage  string `json:"stage"`
	Call   string `json:"call,omitempty"`
	Action string `json:"action"`
	Effort string `json:"effort,omitempty"`
	Meta   string `json:"meta,omitempty"`
	Detail string `json:"detail,omitempty"`
}

// bridgeEvents 对应 types.ts 的 EventsListResult。
type bridgeEvents struct {
	Items        []bridgeActivity `json:"items"`
	ScopeSummary string           `json:"scopeSummary"`
	Title        string           `json:"title"`
	Replay       bool             `json:"replay"`
	Frame        int              `json:"frame,omitempty"`
	FrameCount   int              `json:"frameCount,omitempty"`
	FrameAt      string           `json:"frameAt,omitempty"`
}

// bridgeReplayEvent 对应 types.ts 的 ReplayEvent。
type bridgeReplayEvent struct {
	At    string `json:"at"`
	Key   string `json:"key"`
	Label string `json:"label"`
	Job   string `json:"job"`
	Kind  string `json:"kind"`
}

// bridgeTimeline 对应 types.ts 的 ReplayTimeline。
type bridgeTimeline struct {
	Replay bridgeReplayState   `json:"replay"`
	Events []bridgeReplayEvent `json:"events"`
}

// bridgeSearch 对应 types.ts 的 SearchResult。
type bridgeSearch struct {
	Hits  []string `json:"hits"`
	Total int      `json:"total"`
}

// bridgeReturnedJob 对应 types.ts 的 ReturnedJobOption。
type bridgeReturnedJob struct {
	ID        string `json:"id"`
	Agent     string `json:"agent"`
	Model     string `json:"model"`
	Workspace string `json:"workspace"`
}

// bridgeJobSeed 对应 types.ts 的 DispatchJobSeed。
type bridgeJobSeed struct {
	ID        string `json:"id"`
	Agent     string `json:"agent"`
	Workspace string `json:"workspace"`
	Brief     string `json:"brief"`
	Edit      bool   `json:"edit"`
	Status    string `json:"status"`
}

// bridgeDispatchContext 对应 types.ts 的 DispatchContextResult。
type bridgeDispatchContext struct {
	Mode             string              `json:"mode"`
	SourceName       string              `json:"sourceName"`
	DefaultWorkspace string              `json:"defaultWorkspace"`
	ReturnedJobs     []bridgeReturnedJob `json:"returnedJobs"`
	HandoffJob       *bridgeJobSeed      `json:"handoffJob,omitempty"`
	RetryJob         *bridgeJobSeed      `json:"retryJob,omitempty"`
}

// bridgeDispatchResult 对应 types.ts 的 DispatchResult。
type bridgeDispatchResult struct {
	ID string `json:"id"`
}

// bridgeChooseDir 对应 types.ts 的 ChooseDirectoryResult。
type bridgeChooseDir struct {
	Path string `json:"path"`
}

// bridgeAck 对应 types.ts 的 Ack。
type bridgeAck struct {
	Accepted bool `json:"accepted"`
}

// bridgeLocate 对应 types.ts 的 LocatePayload。坐标取自当前场景，是卡片中心的世界坐标。
type bridgeLocate struct {
	NodeID string  `json:"nodeId"`
	X      float64 `json:"x"`
	Y      float64 `json:"y"`
}
