package main

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

// App 保存本地服务配置及文件解析缓存。
type App struct {
	home       string        // 注册表和本机工作台目录。
	dispatcher string        // 已安装技能的入口。
	workspace  string        // 新派单的默认工作区。
	store      Store         // 任务文件读取器。
	history    activityIndex // 会话排序与项目投影的轻量扫描缓存。
}

func reply(w http.ResponseWriter, code int, data any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(data)
}
func problem(w http.ResponseWriter, err error) {
	reply(w, 400, map[string]string{"error": err.Error()})
}
func parse(w http.ResponseWriter, r *http.Request, dst any) bool {
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024*1024)).Decode(dst); err != nil {
		problem(w, err)
		return false
	}
	return true
}
func (a *App) sourceList(w http.ResponseWriter, r *http.Request) {
	list, err := a.sources()
	if err != nil {
		problem(w, err)
		return
	}
	_, scriptErr := os.Stat(a.dispatcher)
	_, pythonErr := exec.LookPath("python")
	reply(w, 200, map[string]any{"sources": list, "workspace": a.workspace, "canDispatch": scriptErr == nil && pythonErr == nil})
}
func (a *App) addSource(w http.ResponseWriter, r *http.Request) {
	var input struct{ Path, Name string }
	if !parse(w, r, &input) {
		return
	}
	src, err := a.register(input.Path, strings.TrimSpace(input.Name))
	if err != nil {
		problem(w, err)
		return
	}
	reply(w, 201, src)
}
func (a *App) read(w http.ResponseWriter, r *http.Request) {
	src, err := a.source(r.URL.Query().Get("source"))
	if err != nil {
		problem(w, err)
		return
	}
	jobs, warnings, err := a.store.snapshot(src)
	if err != nil {
		problem(w, err)
		return
	}
	if r.URL.Path == "/api/detail" {
		a.detail(w, r, jobs)
		return
	}
	data, err := json.Marshal(map[string]any{"jobs": jobs, "warnings": warnings})
	if err != nil {
		problem(w, err)
		return
	}
	sum := sha256.Sum256(data)
	tag := fmt.Sprintf("\"%x\"", sum[:12])
	w.Header().Set("ETag", tag)
	if r.Header.Get("If-None-Match") == tag {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	_, _ = w.Write(data)
}
func (a *App) detail(w http.ResponseWriter, r *http.Request, jobs []Job) {
	for _, job := range jobs {
		if job.ID == r.URL.Query().Get("job") {
			bodies := make([]string, len(job.Materials))
			for i, m := range job.Materials {
				bodies[i] = m.Body
			}
			reply(w, 200, map[string]any{"prompt": job.Prompt, "brief": job.Brief, "result": job.Result, "bodies": bodies})
			return
		}
	}
	problem(w, errors.New("未找到任务"))
}

// DispatchRequest 描述界面一次显式派工。
type DispatchRequest struct {
	Source    string   // 记录目录键。
	Agent     string   // 目标客户端。
	Workspace string   // 客户端实际工作区。
	Brief     string   // 用户给出的任务。
	Attach    []string // 来自本数据源的上游任务键。
	Edit      bool     // 用户选择的写入权限。
}

func (a *App) launch(w http.ResponseWriter, r *http.Request) {
	var input DispatchRequest
	if !parse(w, r, &input) {
		return
	}
	src, err := a.source(input.Source)
	if err != nil {
		problem(w, err)
		return
	}
	id, err := a.start(src, input)
	if err != nil {
		problem(w, err)
		return
	}
	reply(w, 201, map[string]string{"id": id})
}
func (a *App) start(src Source, in DispatchRequest) (string, error) {
	if !map[string]bool{"agy": true, "claude": true, "deepseek": true, "codex": true}[in.Agent] {
		return "", errors.New("未知执行者")
	}
	in.Brief = strings.TrimSpace(in.Brief)
	if in.Brief == "" {
		return "", errors.New("请输入派单说明")
	}
	if !filepath.IsAbs(in.Workspace) {
		return "", errors.New("工作区需要绝对路径")
	}
	info, err := os.Stat(in.Workspace)
	if err != nil {
		return "", err
	}
	if !info.IsDir() {
		return "", errors.New("工作区必须是目录")
	}
	if _, err = os.Stat(a.dispatcher); err != nil {
		return "", fmt.Errorf("读取 local-agent-dispatch 失败：%w", err)
	}
	jobs, _, err := a.store.snapshot(src)
	if err != nil {
		return "", err
	}
	var token [5]byte
	if _, err = rand.Read(token[:]); err != nil {
		return "", err
	}
	id := in.Agent + "-" + time.Now().Format("150405") + "-" + hex.EncodeToString(token[:])
	dir := filepath.Join(src.Path, id)
	// 简报暂存于任务目录之外。原派工器通过独占创建任务目录，防止重复派单。
	brief, err := os.CreateTemp("", "manyagent-brief-*.md")
	if err != nil {
		return "", err
	}
	defer os.Remove(brief.Name())
	_, err = brief.WriteString(in.Brief)
	closeErr := brief.Close()
	if err != nil {
		return "", err
	}
	if closeErr != nil {
		return "", closeErr
	}
	args := []string{"-B", a.dispatcher, "run", in.Agent, "--workspace", in.Workspace, "--brief", brief.Name(), "--job", dir}
	if in.Edit {
		args = append(args, "--edit")
	}
	completed := map[string]bool{}
	for _, j := range jobs {
		completed[j.ID] = j.Status.Status == "returned"
	}
	for _, up := range in.Attach {
		if !completed[up] {
			return "", errors.New("所选上游没有成功回执")
		}
		args = append(args, "--attach", filepath.Join(src.Path, up, "result.md"))
	}
	cmd := exec.Command("python", args...)
	configureDispatch(cmd)
	cmd.Env = append(os.Environ(), "PYTHONUTF8=1", "MANYAGENT_HOME="+a.home,
		// 通过子进程环境传递发起项目，旧版派工器也能照常启动。
		"MANYAGENT_ORIGIN_PROJECT="+originForDispatch(src, in.Workspace))
	// 派工器第一行在持有 owner 锁且简报、运行状态均落盘后发出，之后可以释放临时简报。
	pipe, err := cmd.StdoutPipe()
	if err != nil {
		return "", err
	}
	var stderr strings.Builder
	cmd.Stderr = &stderr
	if err = cmd.Start(); err != nil {
		return "", err
	}
	var first [512]byte
	n, readErr := pipe.Read(first[:])
	if n == 0 {
		waitErr := cmd.Wait()
		if msg := strings.TrimSpace(stderr.String()); msg != "" {
			return "", errors.New(msg)
		}
		return "", fmt.Errorf("派工器启动失败：%v，%v", readErr, waitErr)
	}
	go func() {
		_, _ = io.Copy(io.Discard, pipe)
		if err := cmd.Wait(); err != nil {
			log.Printf("派工 %s 已退出：%v", id, err)
		}
	}()
	return id, nil
}
func (a *App) cancel(w http.ResponseWriter, r *http.Request) {
	var in struct{ Source, Job string }
	if !parse(w, r, &in) {
		return
	}
	src, err := a.source(in.Source)
	if err != nil {
		problem(w, err)
		return
	}
	if err = a.requestStop(src, in.Job); err != nil {
		problem(w, err)
		return
	}
	reply(w, 202, map[string]bool{"requested": true})
}
func (a *App) requestStop(src Source, id string) error {
	jobs, _, err := a.store.snapshot(src)
	if err != nil {
		return err
	}
	for _, j := range jobs {
		if j.ID == id && j.Status.Status == "running" {
			f, err := os.OpenFile(filepath.Join(src.Path, j.ID, "cancel"), os.O_CREATE|os.O_WRONLY, 0600)
			if err != nil {
				return err
			}
			return f.Close()
		}
	}
	return errors.New("任务已结束或不存在")
}
func (a *App) handler(addr string) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/ping", func(w http.ResponseWriter, r *http.Request) { reply(w, 200, "ManyAgent") })
	mux.HandleFunc("GET /api/sources", a.sourceList)
	mux.HandleFunc("POST /api/sources", a.addSource)
	mux.HandleFunc("GET /api/state", a.read)
	mux.HandleFunc("GET /api/detail", a.read)
	mux.HandleFunc("POST /api/jobs", a.launch)
	mux.HandleFunc("POST /api/cancel", a.cancel)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// 限定本机 Host 和写请求来源，其他网页无法代用户派单或读取记录。
		if r.Host != addr || (r.Method == "POST" && (r.Header.Get("Origin") != "http://"+addr || !strings.HasPrefix(r.Header.Get("Content-Type"), "application/json"))) {
			http.Error(w, "来源无效", 403)
			return
		}
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; object-src 'none'; base-uri 'none'")
		w.Header().Set("Cache-Control", "no-cache")
		mux.ServeHTTP(w, r)
	})
}
func main() {
	port := flag.Int("port", 47321, "本机端口")
	silent := flag.Bool("no-open", false, "仅运行兼容的本机 HTTP API")
	jobsDir := flag.String("jobs", "", "登记一个已有的派单父目录")
	name := flag.String("name", "", "数据源名称")
	flag.Parse()
	cfg, err := os.UserConfigDir()
	if err != nil {
		log.Fatal(err)
	}
	base := filepath.Join(cfg, "ManyAgent")
	if v := os.Getenv("MANYAGENT_HOME"); v != "" {
		base = v
	}
	user, err := os.UserHomeDir()
	if err != nil {
		log.Fatal(err)
	}
	codexConfig := os.Getenv("CODEX_HOME")
	if codexConfig == "" {
		codexConfig = filepath.Join(user, ".codex")
	}
	cwd, err := os.Getwd()
	if err != nil {
		log.Fatal(err)
	}
	a := App{home: base, dispatcher: filepath.Join(codexConfig, "skills", "local-agent-dispatch", "scripts", "dispatch.py"), workspace: cwd, store: Store{cache: map[string]cacheEntry{}}}
	inbox := filepath.Join(base, "jobs")
	if err = os.MkdirAll(inbox, 0700); err != nil {
		log.Fatal(err)
	}
	if _, err = a.registerSource(inbox, "本机派单", false); err != nil {
		log.Fatal(err)
	}
	var focus string
	if *jobsDir != "" {
		abs, err := filepath.Abs(*jobsDir)
		if err != nil {
			log.Fatal(err)
		}
		src, err := a.register(abs, *name)
		if err != nil {
			log.Fatal(err)
		}
		focus = src.ID
	}
	if !*silent {
		if err := runDesktop(&a, focus); err != nil {
			reportStartupError(err)
		}
		return
	}
	addr := fmt.Sprintf("127.0.0.1:%d", *port)
	listener, err := net.Listen("tcp4", addr)
	if err != nil {
		log.Fatal(err)
	}
	addr = listener.Addr().String()
	fmt.Println("ManyAgent API", addr)
	server := http.Server{Handler: a.handler(addr), ReadHeaderTimeout: 5 * time.Second}
	log.Fatal(server.Serve(listener))
}
