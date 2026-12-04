package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

// activityIndex 复用所有来源的轻量扫描结果。桌面每秒刷新时只重复 stat 状态和
// 事件文件，简报、回执与已解析的事件正文不会因为轮询被重新加载。
// 缓存按来源拥有，扫描一个来源时不会遍历其他来源的派单目录。
type activityIndex struct {
	mu      sync.Mutex
	sources map[string]*sourceActivityCache // 由来源规范化路径的 pathKey 索引。
}

// sourceActivityCache 保存一个来源下各派单的缓存。
type sourceActivityCache struct {
	jobs map[string]*jobActivityCache // 由派单目录的 pathKey 索引。
}

// fileStamp 用大小和修改时间判断文件是否变化。修改时间只用于失效判断，
// 绝不当作业务时间，否则复制记录或改目录名就会把旧会话顶到最前。
type fileStamp struct {
	size     int64
	modified int64
}

func stampOf(path string) (fileStamp, bool) {
	info, err := os.Stat(path)
	if err != nil || info.IsDir() {
		return fileStamp{}, false
	}
	return fileStamp{size: info.Size(), modified: info.ModTime().UnixNano()}, true
}

// jobActivity 是一张真实派单在排序与项目归并中可见的只读证据。
type jobActivity struct {
	valid     bool
	started   time.Time
	updated   time.Time
	last      time.Time // started、updated 与完整事件时间的最大值。
	origin    string    // 显式来源项目，已规范化。
	workspace string    // 旧派单的执行目录，仅在缺少显式来源时作为回退证据。
}

// jobActivityCache 缓存一张派单的轻量元数据；状态和事件各自按文件签名复用。
// 事件日志一旦变化就整篇重读当前这一份，单份日志很小，不需要偏移或指纹。
type jobActivityCache struct {
	statusStamp fileStamp
	statusRead  bool
	job         jobActivity

	eventsStamp fileStamp
	eventsRead  bool
	eventsLast  time.Time
}

// sourceActivity 汇总一个来源的排序时间与项目投影。
type sourceActivity struct {
	last    time.Time
	project string
	mixed   bool
}

// orderSources 在同一次扫描中计算每个来源的排序时间和项目投影。
func (a *App) orderSources(records map[string]Source) ([]Source, map[string]time.Time) {
	list := make([]Source, 0, len(records))
	last := make(map[string]time.Time, len(records))
	a.history.mu.Lock()
	defer a.history.mu.Unlock()
	for id, s := range records {
		if s.Removed {
			continue
		}
		act := a.scanSourceActivityLocked(s)
		s.ProjectPath, s.ProjectMixed = act.project, act.mixed
		last[id] = act.last
		list = append(list, s)
	}
	// 已移除来源的缓存随登记一起清理；离线来源仍在上面的列表中，缓存保留。
	a.pruneActivityLocked(list)
	return list, last
}

// scanSourceActivity 扫描单个来源，供按 ID 查询时复用同一套项目投影。
func (a *App) scanSourceActivity(src Source) sourceActivity {
	a.history.mu.Lock()
	defer a.history.mu.Unlock()
	return a.scanSourceActivityLocked(src)
}

func (a *App) scanSourceActivityLocked(src Source) sourceActivity {
	var out sourceActivity
	if a.history.sources == nil {
		a.history.sources = make(map[string]*sourceActivityCache)
	}
	entries, err := os.ReadDir(src.Path)
	if err != nil {
		// 离线或暂时不可读的来源保留登记并置后，恢复后再自然计入。
		return out
	}
	sourceKey := pathKey(filepath.Clean(src.Path))
	cache := a.history.sources[sourceKey]
	if cache == nil {
		cache = &sourceActivityCache{jobs: make(map[string]*jobActivityCache)}
		a.history.sources[sourceKey] = cache
	}
	seen := make(map[string]bool, len(entries))
	explicit := make(map[string]string)
	legacy := make(map[string]string)
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		dir := filepath.Join(src.Path, entry.Name())
		key := pathKey(dir)
		seen[key] = true
		job, ok := cache.readJobActivityLocked(dir, key)
		if !ok {
			continue
		}
		if job.last.After(out.last) {
			out.last = job.last
		}
		if job.origin != "" {
			explicit[pathKey(job.origin)] = job.origin
		}
		if job.workspace != "" {
			legacy[pathKey(job.workspace)] = job.workspace
		}
	}
	// 目录被删除或改名后不能继续用旧证据置顶；只清理本来源的缓存。
	for key := range cache.jobs {
		if !seen[key] {
			delete(cache.jobs, key)
		}
	}
	out.project, out.mixed = projectOf(explicit, legacy)
	return out
}

// pruneActivityLocked 丢弃不再对应任何已登记来源的缓存项。
func (a *App) pruneActivityLocked(sources []Source) {
	keep := make(map[string]bool, len(sources))
	for _, s := range sources {
		keep[pathKey(filepath.Clean(s.Path))] = true
	}
	for key := range a.history.sources {
		if !keep[key] {
			delete(a.history.sources, key)
		}
	}
}

// readJobActivityLocked 读取一张派单的轻量证据。坏记录、写了一半的状态和
// 临时缺失的事件文件只影响这一单，不会中断整个会话列表。
func (c *sourceActivityCache) readJobActivityLocked(dir, key string) (jobActivity, bool) {
	statusPath := filepath.Join(dir, "status.json")
	stamp, ok := stampOf(statusPath)
	if !ok {
		delete(c.jobs, key)
		return jobActivity{}, false
	}
	cached := c.jobs[key]
	if cached == nil {
		cached = &jobActivityCache{}
		c.jobs[key] = cached
	}
	if !cached.statusRead || cached.statusStamp != stamp {
		// 只有真正读到内容才记签名；瞬时打不开时下一轮重试，保留上次结果。
		if raw, err := os.ReadFile(statusPath); err == nil {
			cached.statusRead, cached.statusStamp = true, stamp
			// 解析失败时缓存的是“签名未变则仍然无效”，落盘变化后会重新读取。
			cached.job = jobActivity{}
			var status Status
			if json.Unmarshal(bytes.TrimPrefix(raw, utf8BOM), &status) == nil && status.Agent != "" && !status.Started.IsZero() {
				cached.job = jobActivity{
					valid:     true,
					started:   status.Started,
					updated:   status.Updated,
					origin:    projectPath(status.OriginProject),
					workspace: projectPath(status.Workspace),
				}
			}
		}
	}
	if !cached.job.valid {
		return jobActivity{}, false
	}
	eventsPath := filepath.Join(dir, "events.jsonl")
	if stamp, ok := stampOf(eventsPath); ok {
		cached.readEvents(eventsPath, stamp)
	} else {
		// 事件日志不存在或被删除时不能沿用旧时间。
		cached.eventsRead, cached.eventsStamp = false, fileStamp{}
		cached.eventsLast = time.Time{}
	}
	job := cached.job
	job.last = job.started
	if job.updated.After(job.last) {
		job.last = job.updated
	}
	if cached.eventsLast.After(job.last) {
		job.last = cached.eventsLast
	}
	return job, true
}

// readEvents 在事件文件签名变化时整篇重读一份日志，并只认完整行。
// 同一签名下直接复用上次结果，每秒轮询不会重复读取没有变化的历史；
// 整篇重读也天然覆盖“同长度、同前缀”的整体替换，不会残留旧日志的时间。
// 最后一行还没写完时留到下次，这样写到一半的事件不会提前把会话顶上去。
func (c *jobActivityCache) readEvents(path string, stamp fileStamp) {
	if c.eventsRead && c.eventsStamp == stamp {
		return
	}
	f, err := os.Open(path)
	if err != nil {
		// 暂时打不开（例如正被替换）时不记签名，下一轮继续尝试；
		// 保留上次已确认的时间，避免一次瞬时失败让会话在列表里跳动。
		c.eventsRead, c.eventsStamp = false, fileStamp{}
		return
	}
	defer f.Close()
	var last time.Time
	complete := true
	reader := bufio.NewReaderSize(f, 32*1024)
	for {
		line, readErr := reader.ReadBytes('\n')
		if len(line) > 0 && line[len(line)-1] == '\n' {
			var event struct {
				Time time.Time `json:"time"`
			}
			body := bytes.TrimSpace(bytes.TrimPrefix(line, utf8BOM))
			if len(body) > 0 && json.Unmarshal(body, &event) == nil && event.Time.After(last) {
				last = event.Time
			}
		}
		if readErr != nil {
			// EOF 是正常结束；其他读取错误不记签名，下次重新读取这一份日志。
			complete = errors.Is(readErr, io.EOF)
			break
		}
	}
	c.eventsLast = last
	if complete {
		c.eventsRead, c.eventsStamp = true, stamp
	} else {
		c.eventsRead, c.eventsStamp = false, fileStamp{}
	}
}

// projectPath 规范化派单记录中的项目路径。相对路径和空值不可靠，按缺失处理。
func projectPath(raw string) string {
	raw = strings.TrimSpace(raw)
	if raw == "" || !filepath.IsAbs(raw) {
		return ""
	}
	return filepath.Clean(raw)
}

// projectOf 按“显式来源优先、旧派单工作区回退”的规则合成项目。
// 多个不同来源只标记混合，不猜测其中一个，避免把派单归到错误项目。
func projectOf(explicit, legacy map[string]string) (string, bool) {
	if len(explicit) > 0 {
		if len(explicit) == 1 {
			for _, project := range explicit {
				return project, false
			}
		}
		return "", true
	}
	if len(legacy) == 1 {
		for _, project := range legacy {
			return project, false
		}
	}
	return "", len(legacy) > 1
}

// compareSourceActivity 按最近活动降序；没有记录的来源置后，
// 同一时刻（或都未知）用规范化路径和 ID 作为稳定键，轮询不会来回抖动。
func compareSourceActivity(x, y Source, lx, ly time.Time) int {
	switch {
	case lx.Equal(ly):
	case lx.IsZero():
		return 1
	case ly.IsZero():
		return -1
	case lx.After(ly):
		return -1
	default:
		return 1
	}
	if kx, ky := pathKey(x.Path), pathKey(y.Path); kx != ky {
		return strings.Compare(kx, ky)
	}
	return strings.Compare(x.ID, y.ID)
}
