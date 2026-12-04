package main

import (
	"strings"
	"testing"
)

// 整窗前端只能从嵌入的离线资源加载：核对本地产物、内容类型与白名单，拒绝一切外部来源。
func TestUIDistEmbeddedWithTypeWhitelist(t *testing.T) {
	if !uiDistReady() {
		t.Fatal("ui/dist/index.html 缺失或不是可挂载的前端入口")
	}
	// 入口引用的每个资源都必须真的嵌入，且类型是允许的。
	index, _, ok := uiReadAsset("index.html")
	if !ok {
		t.Fatal("读不到嵌入的 index.html")
	}
	referenced := referencedAssets(string(index))
	if len(referenced) == 0 {
		t.Fatal("入口没有引用任何资源")
	}
	for _, ref := range referenced {
		p := uiAssetPath(uiOrigin + "/" + ref)
		if p == "" {
			t.Fatalf("入口引用的资源 %q 不在白名单内", ref)
		}
		data, ct, ok := uiReadAsset(p)
		if !ok || len(data) == 0 || ct == "" {
			t.Fatalf("入口引用的资源 %q 未嵌入或类型未知（ok=%v len=%d ct=%q）", ref, ok, len(data), ct)
		}
	}
	// 嵌入的每个文件都有已知类型；没有源映射或源码混进发布物。
	for _, name := range uiDistInventory() {
		if uiContentType(name) == "" {
			t.Errorf("嵌入的 %s 没有登记内容类型", name)
		}
		if p := uiAssetPath(uiOrigin + "/" + name); p == "" {
			t.Errorf("嵌入的 %s 被自己的白名单拒绝", name)
		}
	}
	// 本地产物里不能引用外部域名：离线打开时任何外链都会静默失败或更糟——联网加载。
	for _, name := range uiDistInventory() {
		raw, _, _ := uiReadAsset(name)
		for _, external := range []string{"https://unpkg.com", "https://cdn.jsdelivr.net", "http://fonts.googleapis.com", "https://fonts.googleapis.com", "//unpkg", "//cdn."} {
			if strings.Contains(string(raw), external) {
				t.Errorf("%s 引用了外部来源 %q", name, external)
			}
		}
	}
}

// referencedAssets 从 index.html 里抽出 src/href 引用的相对资源路径。
func referencedAssets(html string) []string {
	var out []string
	for _, attr := range []string{"src=\"", "href=\""} {
		for rest := html; ; {
			i := strings.Index(rest, attr)
			if i < 0 {
				break
			}
			rest = rest[i+len(attr):]
			end := strings.Index(rest, "\"")
			if end < 0 {
				break
			}
			ref := rest[:end]
			rest = rest[end:]
			if strings.HasPrefix(ref, "./") && !strings.HasSuffix(ref, ".ico") {
				out = append(out, strings.TrimPrefix(ref, "./"))
			}
		}
	}
	return out
}

func TestUIAssetsRejectExternalAndUnregistered(t *testing.T) {
	good := map[string]string{
		"https://manyagent.local/":                "index.html",
		"https://manyagent.local/index.html":      "index.html",
		"https://manyagent.local/assets/a.js":     "assets/a.js",
		"https://manyagent.local/assets/f.woff2":  "assets/f.woff2",
		"https://manyagent.local/assets/i.svg":    "assets/i.svg",
		"https://manyagent.local/assets/w.js?x=1": "",
		"https://MANYAGENT.LOCAL/assets/a.js":     "assets/a.js",
		"https://manyagent.local/assets/a.js?v=1": "",
	}
	for uri, want := range good {
		if got := uiAssetPath(uri); got != want {
			t.Errorf("uiAssetPath(%q) = %q，期望 %q", uri, got, want)
		}
	}
	bad := []string{
		"", "not a uri",
		// 外部域名与其他协议
		"https://unpkg.com/index.html", "http://manyagent.local/index.html", "file:///C:/Windows/win.ini",
		"https://manyagent.local.evil.com/assets/a.js", "https://evil@manyagent.local/assets/a.js",
		"https://manyagent.local:8443/index.html", "about:blank", "data:text/html,x",
		// 路径穿越与非规范路径
		"https://manyagent.local/../main.go", "https://manyagent.local/assets/../../main.go",
		"https://manyagent.local/%2e%2e/main.go", "https://manyagent.local/assets/..%2f..%2fmain.go",
		// 白名单之外的位置：仓库源码、Go 文件、旧图页面
		"https://manyagent.local/main.go", "https://manyagent.local/ui/src/bridge/types.ts",
		"https://manyagent.local/visboard/board.js", "https://manyagent.local/vendor/vis-network.min.js",
		// 不提供的类型：源映射、源码、数据文件
		"https://manyagent.local/assets/a.js.map", "https://manyagent.local/assets/b.ts",
		"https://manyagent.local/assets/data.json", "https://manyagent.local/assets/x.wasm",
		"https://manyagent.local/.env", "https://manyagent.local/assets/",
	}
	for _, uri := range bad {
		if got := uiAssetPath(uri); got != "" {
			t.Errorf("不应放行 %q，得到 %q", uri, got)
		}
	}
	// 嵌入目录里即使碰巧存在不该发布的文件，也读不出来。
	if _, _, ok := uiReadAsset("assets/x.js.map"); ok {
		t.Error("源映射不应可读")
	}
}

func TestUIResponseHeadersAreOfflineOnly(t *testing.T) {
	hdr := uiResponseHeaders("text/html; charset=utf-8")
	for _, want := range []string{"Content-Security-Policy:", "connect-src 'none'", "default-src 'none'", "object-src 'none'", "X-Content-Type-Options: nosniff"} {
		if !strings.Contains(hdr, want) {
			t.Errorf("响应头缺少 %q：%s", want, hdr)
		}
	}
	if strings.Contains(hdr, "http://") || strings.Contains(hdr, "https://") {
		t.Errorf("CSP 不应放行任何网络来源：%s", hdr)
	}
}
