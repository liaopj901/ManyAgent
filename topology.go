package main

import (
	"fmt"
	"sort"
	"strings"
	"time"
)

// Point 保存独立于窗口大小的逻辑坐标。
type Point struct {
	X, Y float64 /* 横向和纵向位置，单位为 96 DPI 逻辑像素。 */
}

const (
	cardW     = 230
	cardH     = 95
	columnGap = 306
	rowGap    = 123
)

// GraphNode 表示可检查的真实派单、产物或事件。
type GraphNode struct {
	Key      string // 稳定的记录标识。
	Job      string // 所属派单。
	Kind     string // 节点在交互中的角色。
	Status   string // 派单或结果的结构化状态（running/returned/failed/interrupted/cancelled）。
	Stopping bool   // 派单已发出停止请求，正等待客户端退出。
	Title    string // 主要显示名。
	Sub      string // 执行者、来源或数据量。
	Executor string // 执行卡顶部的客户端名称。
	Model    string // 卡片正文的模型名，独立排版以保留强度的位置。
	Effort   string // 执行卡单独展示的思考强度，避免长模型名挤掉它。
	Meta     string // 状态和时间。
	Preview  string // 任务或材料的首行摘要。
	Body     string // 供详情和复制使用的原文。
	Pos      Point  // 世界坐标。
	Col      int    // 依赖层。
}

// Edge 将事件定位回接收方实际收到的原文。
type Edge struct {
	From, To    string // 两端节点键。
	Kind        string // 派发、交接、工具或回执。
	Title, Body string // 交互名称与接收时的内容。
}

// Scene 仅包含当前时刻可见的记录。
type Scene struct {
	Nodes []GraphNode    // 时间顺序。
	Edges []Edge         // 有记录依据的交互。
	Index map[string]int // 定位节点的索引。
}

// Placement 在同一工作流的增量更新之间保留已占用位置。
type Placement struct {
	focusStep string          // 单独检查的事件键。
	slots     map[string]cell // 已定位节点。
	used      map[cell]bool   // 保留回放期间暂不可见的格子。
}
type cell struct {
	Col, Row int /* 依赖列与并行行。 */
}

func (p *Placement) claim(key string, col, row int) cell {
	if s, ok := p.slots[key]; ok {
		return s
	}
	if p.slots == nil {
		p.slots = map[string]cell{}
		p.used = map[cell]bool{}
	}
	s := cell{col, row}
	for p.used[s] {
		s.Row++
	}
	p.slots[key] = s
	p.used[s] = true
	return s
}
func (s *Scene) add(p *Placement, n GraphNode, col, row int) cell {
	if n.Preview == "" {
		n.Preview = firstLine(n.Body)
	}
	at := p.claim(n.Key, col, row)
	n.Col = at.Col
	n.Pos = Point{float64(at.Col * columnGap), float64(at.Row * rowGap)}
	s.Index[n.Key] = len(s.Nodes)
	s.Nodes = append(s.Nodes, n)
	return at
}
func (s Scene) node(key string) (GraphNode, bool) {
	i, ok := s.Index[key]
	if !ok {
		return GraphNode{}, false
	}
	return s.Nodes[i], true
}

var agentTitle = map[string]string{"claude": "Claude Code", "agy": "Antigravity", "codex": "Codex CLI", "deepseek": "DeepSeek"}
var statusTitle = map[string]string{"running": "执行中", "returned": "已交回", "needs_input": "待主 agent 决定", "failed": "失败", "interrupted": "已中断", "cancelled": "已取消"}

// agentName 返回可读的执行者名称，兼容旧数据或未知客户端标识。
func agentName(agent string) string {
	if name := agentTitle[agent]; name != "" {
		return name
	}
	if s := strings.TrimSpace(agent); s != "" {
		return s
	}
	return "未知执行者"
}

// statusName 将结构化派单状态转为中文显示名，并优先区分正在停止。
func statusName(status string, stopping bool) string {
	if stopping {
		return "正在停止"
	}
	if name := statusTitle[status]; name != "" {
		return name
	}
	if s := strings.TrimSpace(status); s != "" {
		return s
	}
	return "未知状态"
}

// jobStatusLabel 在详情与记录头部区分实时执行中、正在停止与历史回放中的执行状态。
func jobStatusLabel(j Job, replay bool) string {
	if replay && j.Status.Status == "running" {
		return "执行中（回放）"
	}
	return statusName(j.Status.Status, j.Stopping)
}

// modelUnknown 只用于确实没有本单证据的记录，绝不回退到客户端名或全局配置。
const modelUnknown = "模型未上报"

// modelLabel 返回这一单的模型名；同一客户端的不同派单各自取自己的记录。
func modelLabel(j Job) string {
	if j.Model != "" {
		return j.Model
	}
	return modelUnknown
}
func modelOrigin(source string) string {
	switch source {
	case "init":
		return "客户端自报"
	case "reported":
		return "本次运行记录"
	case "requested":
		return "派工命令指定"
	}
	return ""
}

// effortUnknown 只用于没有本次强度证据的记录；不按模型名或客户端配置补默认值。
const effortUnknown = "未上报"

// effortLabel 返回执行卡上的强度文字。旧记录会明确显示未上报，而不是留白后被误读为默认强度。
func effortLabel(j Job) string {
	if effort := cleanEffort(j.Effort); effort != "" {
		return effort
	}
	return effortUnknown
}

// effortEvidence 供详情展示强度及其本次证据来源。
func effortEvidence(j Job) string {
	effort := cleanEffort(j.Effort)
	if effort == "" {
		return effortUnknown + "（本单没有可核对的强度记录）"
	}
	if origin := modelOrigin(j.EffortSource); origin != "" {
		return effort + "（来源：" + origin + "）"
	}
	return effort
}

func clockAt(t time.Time) string { return t.Local().Format("15:04:05") }
func kindTitle(k string) string {
	return map[string]string{"root": "调度", "job": "派单", "file": "输入文件", "result": "回执", "question": "提问", "error": "异常", "tool": "工具事件", "model": "模型", "transfer": "材料交接", "dispatch": "任务派发"}[k]
}

// 图与时间线共用终态分类，提问保留正文和原执行者，便于负责人续办。
func (j Job) outcome() (kind, title, body string) {
	switch j.Status.Status {
	case "returned":
		return "result", "result.md", j.Result
	case "needs_input":
		return "question", "提交问题给主 agent", j.Result
	default:
		return "error", statusName(j.Status.Status, false), j.Detail
	}
}
func taskKey(id string) string   { return "job/" + id }
func resultKey(id string) string { return "result/" + id }
func (p *Placement) build(jobs []Job) Scene {
	s := Scene{Index: map[string]int{}}
	if len(jobs) == 0 {
		return s
	}
	s.add(p, GraphNode{Key: "root", Kind: "root", Title: "本机调度", Sub: "local-agent-dispatch", Preview: "分发任务与上游材料", Meta: fmt.Sprintf("%d 张派单", len(jobs))}, 0, 1)
	for _, j := range jobs {
		p.addJob(&s, j)
	}
	return s
}

// 新旧派工器都用首个空行分隔指令头与用户简报。重派和摘要共用这条边界。
func briefText(body string) string {
	if strings.HasPrefix(body, "你是当前对话点名的执行者。") || strings.HasPrefix(body, "你是当前 Codex 负责人点名的执行者。") {
		if _, rest, ok := strings.Cut(strings.ReplaceAll(body, "\r\n", "\n"), "\n\n"); ok {
			return rest
		}
	}
	return body
}
func firstLine(body string) string {
	body = strings.TrimSpace(briefText(strings.TrimSpace(body)))
	line, _, _ := strings.Cut(body, "\n")
	r := []rune(strings.TrimSpace(line))
	if len(r) > 90 {
		return string(r[:90])
	}
	return string(r)
}
func (p *Placement) addJob(s *Scene, j Job) {
	col, row, count := 1, 0, 0
	for _, m := range j.Materials {
		if up, ok := p.slots[resultKey(m.From)]; m.From != "" && ok {
			col = max(col, up.Col+1)
			row += up.Row
			count++
		}
	}
	if count > 0 {
		row /= count
	}
	status := statusName(j.Status.Status, j.Stopping)
	key := taskKey(j.ID)
	at := s.add(p, GraphNode{Key: key, Job: j.ID, Kind: "job", Status: j.Status.Status, Stopping: j.Stopping, Title: j.ID, Sub: agentName(j.Agent) + "  ·  " + modelLabel(j), Executor: agentName(j.Agent), Model: modelLabel(j), Effort: effortLabel(j), Meta: status + "  ·  " + clockAt(j.Started), Body: j.Brief, Preview: progressOf(j).summary()}, col, row)
	if count == 0 {
		s.Edges = append(s.Edges, Edge{"root", key, "dispatch", "派发给 " + agentName(j.Agent) + "  ·  " + modelLabel(j), j.Brief})
	}
	for i, m := range j.Materials {
		src := resultKey(m.From)
		if _, ok := s.Index[src]; m.From == "" || !ok {
			src = fmt.Sprintf("file/%s/%d", j.ID, i)
			s.add(p, GraphNode{Key: src, Job: j.ID, Kind: "file", Title: m.Name, Sub: "输入快照", Meta: fmt.Sprintf("%d B", m.Size), Body: m.Body}, max(0, at.Col-1), at.Row)
		}
		s.Edges = append(s.Edges, Edge{src, key, "transfer", m.Name, m.Body})
	}
	// 预留下游回执的位置。稍后到达的工具事件和完成回执不会挤走旧节点。
	p.claim(resultKey(j.ID), at.Col+1, at.Row)
	if j.Status.Status != "running" {
		kind, title, body := j.outcome()
		s.add(p, GraphNode{Key: resultKey(j.ID), Job: j.ID, Kind: kind, Status: j.Status.Status, Title: title, Sub: j.ID, Meta: status + "  ·  " + clockAt(j.Updated), Body: body}, at.Col+1, at.Row)
		s.Edges = append(s.Edges, Edge{key, resultKey(j.ID), kind, title, body})
	}
	// 明细只展开当前事件，新的工具事件不能挤占主图空间。
	if !strings.HasPrefix(p.focusStep, "step/"+j.ID+"/") {
		return
	}
	for i, step := range j.Steps {
		target := fmt.Sprintf("step/%s/%d", j.ID, i)
		if target != p.focusStep {
			continue
		}

		kind := "tool"
		label, body := step.Label, step.Data
		if step.State == "init" || step.State == "reported" || step.State == "requested" {
			kind = "model"
		}
		if kind == "model" {
			label = stepModel(step, j.Agent)
			if label == "" {
				label = modelUnknown
			}
			if step.State == "requested" {
				label = "请求模型 · " + step.Label
			}
			body = label + "\n来源：" + modelOrigin(step.State)
			// 强度只复述客户端明确上报的元数据，不读取或展示任何思考正文。
			if effort := stepEffort(step); effort != "" {
				body += "\n思考强度：" + effort
			}
		}
		s.add(p, GraphNode{Key: target, Job: j.ID, Kind: kind, Title: label, Sub: j.ID, Meta: step.State + "  ·  " + clockAt(step.Time), Body: body}, at.Col+1, at.Row+1)
		s.Edges = append(s.Edges, Edge{key, target, kind, label, body})
	}
}

// Activity 将时间线与回放关联到相同的节点，同时承载结构化事件摘要与详情。
type Activity struct {
	At     time.Time // 落盘时间。
	Key    string    // 可定位节点键。
	Label  string    // 供回放状态栏使用的简短描述。
	Job    string    // 所属派单 ID。
	Agent  string    // 所属执行者名称。
	Kind   string    // 事件类别：dispatch/material/model/plan/tool/result/error。
	Stage  string    // 面向用户的中文类别或状态标签。
	Call   string    // 工具调用标识；旧日志以稳定的步骤序号代替。
	Action string    // 做了什么（单行摘要）。
	Effort string    // 模型事件中客户端明确上报的思考强度，其他事件为空。
	Meta   string    // 选中后在原文上方展示的短元数据。
	Detail string    // 引用落盘正文，仅在选中事件时拼装显示。
}

// stepActivity 将单条 Step 记录转为结构化 Activity，兼容模型、计划、工具与旧格式事件。
func stepActivity(j Job, idx int, step Step) Activity {
	key := fmt.Sprintf("step/%s/%d", j.ID, idx)
	who := agentName(j.Agent)
	if step.State == "init" || step.State == "reported" || step.State == "requested" {
		model := stepModel(step, j.Agent)
		if step.State == "requested" {
			model = strings.TrimSpace(step.Label)
		}
		if model == "" {
			model = modelUnknown
		}
		origin := modelOrigin(step.State)
		effort := stepEffort(step)
		action := origin + " · " + model
		meta := ""
		if effort != "" {
			action += " · 思考 " + effort
			meta = "思考强度：" + effort + "（来源：" + origin + "）"
		}
		return Activity{
			At:     step.Time,
			Key:    key,
			Label:  model + "  ·  " + step.State,
			Job:    j.ID,
			Agent:  who,
			Kind:   "model",
			Stage:  "模型",
			Action: action,
			Effort: effort,
			Meta:   meta,
			Detail: step.Data,
		}
	}

	upper := strings.ToUpper(strings.TrimSpace(step.State))
	name := strings.TrimSpace(step.Label)
	if name == "" {
		name = "未命名事件"
	}
	kind := "tool"
	stage := "工具事件"
	switch upper {
	case "PLAN":
		kind = "plan"
		stage = "计划"
	case "ACTIVE", "RUNNING":
		stage = "执行工具"
	case "DONE":
		stage = "工具完成"
	case "ERROR", "FAILED":
		kind = "error"
		stage = "工具失败"
	default:
		if s := strings.TrimSpace(step.State); s != "" {
			stage = s
		}
	}

	// 事件索引只保存参数与结果的原文引用，浏览回放时无需逐条解码工具输出。
	action := name
	if upper == "PLAN" && step.Total > 0 {
		action = fmt.Sprintf("%s（%d/%d）", name, step.Done, step.Total)
	}

	call := ""
	if kind == "tool" || kind == "error" {
		if step.Call == "" {
			call = fmt.Sprintf("步骤 %d", idx+1)
		} else {
			call = "#" + step.Call
		}
	}

	return Activity{
		At:     step.Time,
		Call:   call,
		Key:    key,
		Label:  step.Label + "  ·  " + step.State,
		Job:    j.ID,
		Agent:  who,
		Kind:   kind,
		Stage:  stage,
		Action: action,
		Detail: step.Data,
	}
}

func activities(jobs []Job) []Activity {
	var a []Activity
	for _, j := range jobs {
		who := agentName(j.Agent)
		// 派发发生时可能还没有模型证据，模型名在相应运行事件到达后出现。
		promptBody := j.Prompt
		if promptBody == "" {
			promptBody = j.Brief
		}
		permission := "只读"
		if j.Edit {
			permission = "允许修改工作区文件"
		}
		dispatchMeta := "权限：" + permission
		if j.Coordinator != "" {
			dispatchMeta = "派工方：" + agentName(j.Coordinator) + "\n" + dispatchMeta
		}
		if j.Workspace != "" {
			dispatchMeta += "\n工作区：" + j.Workspace
		}
		a = append(a, Activity{
			At:     j.Started,
			Key:    taskKey(j.ID),
			Label:  "派发  ·  " + who + "  ·  " + j.ID,
			Job:    j.ID,
			Agent:  who,
			Kind:   "dispatch",
			Stage:  "派发",
			Action: "派发给 " + who,
			Meta:   dispatchMeta,
			Detail: promptBody,
		})

		for _, m := range j.Materials {
			matAction := fmt.Sprintf("输入材料 %s (%d B)", m.Name, m.Size)
			if m.From != "" {
				matAction = fmt.Sprintf("接收上游 %s · %s (%d B)", m.From, m.Name, m.Size)
			}
			a = append(a, Activity{
				At:     j.Started,
				Key:    taskKey(j.ID),
				Label:  "材料  ·  " + m.Name + " → " + j.ID,
				Job:    j.ID,
				Agent:  who,
				Kind:   "material",
				Stage:  "材料",
				Action: matAction,
				Detail: m.Body,
			})
		}

		for i, step := range j.Steps {
			a = append(a, stepActivity(j, i, step))
		}

		if j.Status.Status != "running" && j.Status.Status != "interrupted" {
			st := statusName(j.Status.Status, false)
			kind, action, body := j.outcome()
			if kind == "result" {
				action = "提交回执 result.md"
			}
			meta := ""
			if !j.Started.IsZero() && !j.Updated.IsZero() && !j.Updated.Before(j.Started) {
				meta = "执行耗时：" + j.Updated.Sub(j.Started).Round(time.Second).String()
			}
			a = append(a, Activity{
				At:     j.Updated,
				Key:    resultKey(j.ID),
				Label:  statusTitle[j.Status.Status] + "  ·  " + j.ID,
				Job:    j.ID,
				Agent:  who,
				Kind:   kind,
				Stage:  st,
				Action: action,
				Meta:   meta,
				Detail: body,
			})
		}
	}
	sort.SliceStable(a, func(i, j int) bool { return a[i].At.Before(a[j].At) })
	return a
}
func jobsAt(jobs []Job, t time.Time) []Job {
	var out []Job
	for _, j := range jobs {
		if j.Started.After(t) {
			continue
		}
		if j.Updated.After(t) {
			j.Status.Status = "running"
			j.Detail = ""
			j.Result = ""
		}
		// cancel 文件只描述当前停止请求，历史帧没有可据以还原它的时间戳。
		j.Stopping = false
		steps := make([]Step, 0, len(j.Steps))
		for _, s := range j.Steps {
			if !s.Time.After(t) {
				steps = append(steps, s)
			}
		}
		j.Steps = steps
		// 模型与强度只在该单的证据已到达时出现，回放不提前展示未来的设置。
		j.Model, j.ModelSource, j.Effort, j.EffortSource = deriveRunInfo(steps, j.Agent)
		out = append(out, j)
	}
	return out
}
func findNodes(s Scene, q string) []string {
	q = strings.ToLower(strings.TrimSpace(q))
	var hits []string
	for _, n := range s.Nodes {
		if q != "" && strings.Contains(strings.ToLower(n.Title+" "+n.Sub+" "+n.Effort+" "+n.Meta+" "+n.Job), q) {
			hits = append(hits, n.Key)
		}
	}
	return hits
}
