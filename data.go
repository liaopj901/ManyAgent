package main

import (
	"bufio"
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode"
)

// Source 指向一批派单的父目录，键由规范化路径生成，目录改名不会误用旧任务。
type Source struct {
	ID           string `json:"id"`                     // 浏览器用的不透明键。
	Name         string `json:"name"`                   // 显示名称。
	Path         string `json:"path"`                   // dispatch.py 的 --job 父目录。
	Removed      bool   `json:"removed,omitempty"`      // 保留登记以记住移除操作，显式导入可恢复。
	ProjectPath  string `json:"projectPath,omitempty"`  // 由本次任务扫描派生的项目目录。
	ProjectMixed bool   `json:"projectMixed,omitempty"` // 记录指向多个项目时不再猜测唯一值。
}

// Status 对应已有派工器落盘的状态。
type Status struct {
	Coordinator   string    `json:"coordinator,omitempty"`    // 发起对话的客户端，旧派单未记录。
	Agent         string    `json:"agent"`                    // 本机客户端。
	Workspace     string    `json:"workspace"`                // 实际执行目录。
	OriginProject string    `json:"origin_project,omitempty"` // 派单时声明的原项目，旧派单未记录。
	Started       time.Time `json:"started"`                  // 开始时间。
	Updated       time.Time `json:"updated"`                  // 最后一次状态转换。
	Status        string    `json:"status"`                   // 派工器状态。
	Detail        string    `json:"detail"`                   // 原始错误。
	Edit          bool      `json:"edit"`                     // 简报授予的写权限。
}

// Material 是接收方简报中保存的材料快照。
type Material struct {
	Name string `json:"name"`           // 派单时使用的文件标签。
	From string `json:"from,omitempty"` // 内容匹配的上游任务。
	Size int    `json:"size"`           // UTF-8 字节数。
	Body string `json:"-"`              // 实际交接正文，按需取用。
}

// Step 仅保存客户端可见的模型初始化、强度参数和工具事件。
type Step struct {
	Time   time.Time `json:"time"`             // 观测时间。
	Label  string    `json:"label"`            // 工具名或模型名。
	State  string    `json:"state"`            // 协议报告的状态。
	Data   string    `json:"data,omitempty"`   // 实际工具参数或回执。
	Model  string    `json:"model,omitempty"`  // 客户端自报的模型，旧记录没有此字段。
	Effort string    `json:"effort,omitempty"` // 客户端明确上报的本次思考强度，旧记录没有此字段。
	Call   string    `json:"call,omitempty"`   // 客户端工具调用 ID。
	Done   int       `json:"done,omitempty"`   // 最近一次计划中的已完成项。
	Total  int       `json:"total,omitempty"`  // 同一份计划的项目总数。
}

// Job 合并一次派单的状态、输入、回执和交接材料。
type Job struct {
	Status
	ID           string     `json:"id"`                     // 任务目录名。
	Model        string     `json:"model,omitempty"`        // 本单实际运行的模型。
	ModelSource  string     `json:"modelSource,omitempty"`  // 本单最近一次模型证据的事件类型。
	Effort       string     `json:"effort,omitempty"`       // 本单实际运行的思考强度。
	EffortSource string     `json:"effortSource,omitempty"` // 本单最近一次强度证据的事件类型。
	Brief        string     `json:"-"`                      // 完整原始简报。
	Prompt       string     `json:"-"`                      // 拆出附件后的任务说明。
	Result       string     `json:"-"`                      // 客户端实际答复。
	Materials    []Material `json:"materials"`              // 输入材料，与简报顺序一致。
	Steps        []Step     `json:"steps"`                  // 有观测记录的客户端活动。
	Stopping     bool       `json:"stopping"`               // 已存在 cancel 请求。
}

// cacheEntry 使页面刷新只读取发生变化的任务文件。
type cacheEntry struct {
	signature string // 文件时间与长度的组合。
	job       Job    // 解析后且未跨任务连线的值。
}

// Store 的互斥锁串行化缓存更新，磁盘始终是状态来源。
type Store struct {
	mu    sync.Mutex            // 保护 cache。
	cache map[string]cacheEntry // 由绝对任务路径索引。
}

func sourceID(path string) string {
	digest := sha256.Sum256([]byte(pathKey(filepath.Clean(path))))
	return hex.EncodeToString(digest[:12])
}

func sourceFor(path, name string) (Source, error) {
	path = strings.TrimSpace(path)
	if !filepath.IsAbs(path) {
		return Source{}, errors.New("请输入 jobs 目录的绝对路径")
	}
	path, err := filepath.EvalSymlinks(filepath.Clean(path))
	if err != nil {
		return Source{}, err
	}
	info, err := os.Stat(path)
	if err != nil {
		return Source{}, err
	}
	if !info.IsDir() {
		return Source{}, errors.New("数据源必须是目录")
	}
	if name == "" {
		name = filepath.Base(path)
		if name == "jobs" {
			name = filepath.Base(filepath.Dir(path))
		}
	}
	return Source{ID: sourceID(path), Name: name, Path: path}, nil
}

var materialHeading = regexp.MustCompile("(?m)^上游材料 ([^\r\n]+?)（供核查）\r?$")

func splitBrief(raw string) (string, []Material) {
	// Python 派工器写入的是接收时的副本。即使原文件已变，也展示当时收到的正文。
	normalized := strings.ReplaceAll(raw, "\r\n", "\n")
	matches := materialHeading.FindAllStringSubmatchIndex(normalized, -1)
	if len(matches) == 0 {
		return strings.TrimSpace(normalized), nil
	}
	parts := make([]Material, 0, len(matches))
	for i, m := range matches {
		end := len(normalized)
		if i+1 < len(matches) {
			end = matches[i+1][0] - 1
		}
		body := strings.TrimPrefix(normalized[m[1]:end], "\n")
		// compose 用两个换行分隔材料，最后一份没有分隔符。
		if i+1 < len(matches) {
			body = strings.TrimSuffix(body, "\n")
		}
		parts = append(parts, Material{Name: normalized[m[2]:m[3]], Size: len(body), Body: body})
	}
	return strings.TrimSpace(normalized[:matches[0][0]]), parts
}

// utf8BOM 是旧派工器偶尔写进记录开头的字节序标记。
var utf8BOM = []byte{0xef, 0xbb, 0xbf}

func readText(path string) (string, error) {
	b, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return "", nil
	}
	return strings.TrimPrefix(string(b), "\ufeff"), err
}

func readSteps(path string) ([]Step, error) {
	f, err := os.Open(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	defer f.Close()
	var steps []Step
	r := bufio.NewReader(f)
	for {
		line, e := r.ReadBytes('\n')
		if len(line) > 0 && line[len(line)-1] == '\n' {
			var step Step
			if err = json.Unmarshal(bytes.TrimSpace(line), &step); err != nil {
				return steps, err
			}
			steps = append(steps, step)
		}
		if e != nil {
			break
		}
	}
	return steps, nil
}

func (s *Store) readJob(dir string) (Job, error) {
	var key strings.Builder
	for _, name := range []string{"status.json", "brief.md", "result.md", "question.md", "events.jsonl", "cancel"} {
		info, err := os.Stat(filepath.Join(dir, name))
		if err == nil {
			fmt.Fprintf(&key, "%s=%d/%d ", name, info.Size(), info.ModTime().UnixNano())
		}
	}
	signature := key.String()
	if cached, ok := s.cache[dir]; ok && cached.signature == signature {
		return cached.job, nil
	}
	job := Job{ID: filepath.Base(dir)}
	raw, err := os.ReadFile(filepath.Join(dir, "status.json"))
	if err != nil {
		return job, err
	}
	if err = json.Unmarshal(bytes.TrimPrefix(raw, utf8BOM), &job.Status); err != nil {
		return job, err
	}
	if job.Agent == "" || job.Started.IsZero() {
		return job, errors.New("缺少 agent / started 字段")
	}
	job.Brief, err = readText(filepath.Join(dir, "brief.md"))
	if err != nil {
		return job, err
	}
	job.Result, err = readText(filepath.Join(dir, job.replyFile()))
	if err != nil {
		return job, err
	}
	job.Prompt, job.Materials = splitBrief(job.Brief)
	job.Steps, err = readSteps(filepath.Join(dir, "events.jsonl"))
	if err != nil {
		return job, err
	}
	job.Model, job.ModelSource, job.Effort, job.EffortSource = deriveRunInfo(job.Steps, job.Agent)
	if job.Agent == "agy" && job.Detail == "客户端返回空答案" {
		// 早期版本只保存空回执提示；本次工具事件有明确拒绝时可以还原具体原因。
		for _, step := range job.Steps {
			var details struct {
				Error struct{ Message string }
			}
			if step.State == "ERROR" && json.Unmarshal([]byte(step.Data), &details) == nil && strings.Contains(strings.ToLower(details.Error.Message), "denied permission") {
				job.Detail = step.Label + " 需要交互确认，agy 在非交互派单中拒绝了该工具，随后返回空回执。"
				break
			}
		}
	}
	_, err = os.Stat(filepath.Join(dir, "cancel"))
	job.Stopping = err == nil && job.Status.Status == "running"
	s.cache[dir] = cacheEntry{signature, job}
	return job, nil
}

// stepModel 只信任运行记录。早期 agy 在缺少模型时把客户端名写进 label。
func stepModel(s Step, agent string) string {
	if s.State != "reported" && s.State != "init" {
		return ""
	}
	if model := strings.TrimSpace(s.Model); model != "" {
		return model
	}
	if agent == "agy" && s.State == "init" && !strings.EqualFold(strings.TrimSpace(s.Label), agent) {
		return strings.TrimSpace(s.Label)
	}
	return ""
}

// cleanEffort 只接受单行可见文本。强度是客户端元数据，不承载任何思考正文。
func cleanEffort(value string) string {
	value = strings.Trim(value, " ")
	if value == "" || len([]rune(value)) > 32 {
		return ""
	}
	for _, r := range value {
		if !unicode.IsPrint(r) {
			return ""
		}
	}
	return value
}

// stepEffort 只信任本次运行明确上报的状态。派工命令里的 requested 不是执行证据，
// 旧记录没有该字段时保持空值，不能按模型名或客户端配置猜一个默认强度。
func stepEffort(s Step) string {
	if s.State != "reported" && s.State != "init" {
		return ""
	}
	return cleanEffort(s.Effort)
}

// deriveRunInfo 按观察顺序合并模型与强度证据。模型和强度各自取最后一条
// 明确上报；后续消息只报模型时不抹掉已确认的强度，也不按模型名补默认值。
// DeepSeek Harness 的请求头本来就把模型和强度放在一起；切到新模型却没有
// 同时上报强度时，旧强度属于上一个模型，不能继续配到新模型上。
func deriveRunInfo(steps []Step, agent string) (model, modelSource, effort, effortSource string) {
	for _, s := range steps {
		if m := stepModel(s, agent); m != "" {
			if agent == "deepseek" && model != "" && m != model && stepEffort(s) == "" {
				effort, effortSource = "", ""
			}
			model, modelSource = m, s.State
		}
		if e := stepEffort(s); e != "" {
			effort, effortSource = e, s.State
		}
	}
	return
}

// 按观察顺序取最后一次确认的模型，回放调用方只传截至该帧的事件。
func deriveModel(steps []Step, agent string) (string, string) {
	model, source, _, _ := deriveRunInfo(steps, agent)
	return model, source
}

func (s *Store) snapshot(src Source) ([]Job, []string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	dirs, err := os.ReadDir(src.Path)
	if err != nil {
		return nil, nil, err
	}
	jobs := []Job{}
	var warnings []string
	byID := map[string]Job{}
	for _, d := range dirs {
		if !d.IsDir() {
			continue
		}
		dir := filepath.Join(src.Path, d.Name())
		job, err := s.readJob(dir)
		if errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err != nil {
			warnings = append(warnings, d.Name()+" · "+err.Error())
			continue
		}
		if job.Status.Status == "running" && abandoned(filepath.Join(dir, ".owner")) {
			job.Status.Status = "interrupted"
			job.Stopping = false
		}
		job.Materials = append([]Material(nil), job.Materials...)
		jobs = append(jobs, job)
		byID[job.ID] = job
	}
	for i := range jobs {
		connect(&jobs[i], byID)
	}
	sort.Slice(jobs, func(i, j int) bool { return jobs[i].Started.Before(jobs[j].Started) })
	return jobs, warnings, nil
}

// 提问单只产出问题文件。续单按收到的原文连线，不能把提问作为成功回执传递。
func (j Job) replyFile() string {
	if j.Status.Status == "needs_input" {
		return "question.md"
	}
	return "result.md"
}

func connect(job *Job, upstream map[string]Job) {
	for i, m := range job.Materials {
		id, leaf, ok := strings.Cut(m.Name, "/")
		if !ok {
			continue
		}
		src, ok := upstream[id]
		// 同名文件不足以证明依赖。回执必须已产生，且快照内容也要一致。
		// Python 读取附件会把 Windows 换行统一为 LF，再将正文交给客户端。
		sent := strings.ReplaceAll(src.Result, "\r\n", "\n")
		hasReply := src.Status.Status == "returned" || src.Status.Status == "needs_input"
		if ok && hasReply && src.replyFile() == leaf && !src.Updated.After(job.Started) && sent == m.Body {
			job.Materials[i].From = id
		}
	}
}
