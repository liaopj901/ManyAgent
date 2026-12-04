package main

import (
	"embed"
	"io/fs"
	"net/url"
	"path"
	"strings"
)

// 整窗前端的离线资源。ui/dist 由前端构建产出（2 负责），这里原样嵌入可执行文件，
// 运行时不访问网络、开发服务器或 CDN。
//
// 这个目录必须至少包含 index.html，否则 Go 编译失败——这是有意的：
// 产物缺失时应当在构建期暴露，而不是让用户双击后看到白屏。
//
//go:embed all:ui/dist
var uiDistFS embed.FS

const (
	uiOrigin   = "https://manyagent.local"
	uiEntryURL = uiOrigin + "/index.html"
	// 整窗界面比纯图页面多需要：内联样式（Ant Design 的 CSS-in-JS）、blob 字体的图片形式、
	// 以及 G6/Web Worker。仍然不允许任何外部来源、不允许 connect（消息桥不走 HTTP）。
	uiCSP = "default-src 'none'; script-src 'self'; worker-src 'self'; style-src 'self' 'unsafe-inline'; " +
		"img-src 'self' data: blob:; font-src 'self' data:; connect-src 'none'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"
)

// uiContentTypes 是允许嵌入的文件类型。未列出的扩展名一律拒绝——
// 源映射、原始 TS、JSON 数据都不该出现在发布物里。
var uiContentTypes = map[string]string{
	".html":        "text/html; charset=utf-8",
	".js":          "application/javascript; charset=utf-8",
	".mjs":         "application/javascript; charset=utf-8",
	".css":         "text/css; charset=utf-8",
	".svg":         "image/svg+xml",
	".png":         "image/png",
	".jpg":         "image/jpeg",
	".jpeg":        "image/jpeg",
	".webp":        "image/webp",
	".gif":         "image/gif",
	".ico":         "image/x-icon",
	".woff":        "font/woff",
	".woff2":       "font/woff2",
	".ttf":         "font/ttf",
	".otf":         "font/otf",
	".txt":         "text/plain; charset=utf-8",
	".webmanifest": "application/manifest+json",
}

// uiBlockedFiles 是即使扩展名允许也不提供的内容：源映射会把原始源码泄露给任何能打开页面的人。
var uiBlockedSuffixes = []string{".map", ".ts", ".tsx", ".jsx", ".json"}

// uiAssetPath 把请求 URI 映射到嵌入路径。只接受本应用来源、规范路径与允许的类型；
// 任何外部域名、路径穿越、未登记类型都返回空串。
func uiAssetPath(rawURI string) string {
	u, err := url.Parse(rawURI)
	if err != nil || !strings.EqualFold(u.Scheme, "https") || !strings.EqualFold(u.Host, "manyagent.local") {
		return ""
	}
	if u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return ""
	}
	cleaned := path.Clean("/" + strings.TrimPrefix(u.Path, "/"))
	// path.Clean 已消除 ".."；再次确认结果仍在根下，防止编码变体绕过。
	if strings.Contains(cleaned, "..") || !strings.HasPrefix(cleaned, "/") {
		return ""
	}
	if cleaned == "/" {
		cleaned = "/index.html"
	}
	// 只有入口和 assets/ 下的构建产物可被请求；其他位置即使存在文件也不提供。
	if cleaned != "/index.html" && !strings.HasPrefix(cleaned, "/assets/") {
		return ""
	}
	for _, blocked := range uiBlockedSuffixes {
		if strings.HasSuffix(strings.ToLower(cleaned), blocked) {
			return ""
		}
	}
	if _, allowed := uiContentTypes[strings.ToLower(path.Ext(cleaned))]; !allowed {
		return ""
	}
	return strings.TrimPrefix(cleaned, "/")
}

// uiContentType 返回嵌入路径对应的内容类型；未登记的类型返回空串。
func uiContentType(assetPath string) string {
	return uiContentTypes[strings.ToLower(path.Ext(assetPath))]
}

// uiReadAsset 读取一个嵌入资源。
func uiReadAsset(assetPath string) ([]byte, string, bool) {
	if assetPath == "" {
		return nil, "", false
	}
	raw, err := uiDistFS.ReadFile("ui/dist/" + assetPath)
	if err != nil {
		return nil, "", false
	}
	ct := uiContentType(assetPath)
	return raw, ct, ct != ""
}

// uiDistInventory 列出实际嵌入的前端文件，供测试与启动日志核对。
func uiDistInventory() []string {
	var out []string
	fs.WalkDir(uiDistFS, "ui/dist", func(p string, d fs.DirEntry, err error) error {
		if err == nil && !d.IsDir() {
			out = append(out, strings.TrimPrefix(p, "ui/dist/"))
		}
		return nil
	})
	return out
}

// uiDistReady 判断嵌入的前端产物是否可用于整窗模式。
func uiDistReady() bool {
	raw, err := uiDistFS.ReadFile("ui/dist/index.html")
	return err == nil && len(raw) > 0 && strings.Contains(string(raw), "id=\"root\"")
}

// uiResponseHeaders 是整窗前端每个资源响应的头：严格离线 CSP、禁止类型嗅探、不缓存。
func uiResponseHeaders(contentType string) string {
	return "Content-Type: " + contentType + "\r\n" +
		"Content-Security-Policy: " + uiCSP + "\r\n" +
		"X-Content-Type-Options: nosniff\r\n" +
		"Cache-Control: no-store\r\n"
}
