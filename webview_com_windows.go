package main

import (
	"fmt"
	"github.com/jchv/go-webview2/pkg/edge"
	"golang.org/x/sys/windows"
	"runtime"
	"syscall"
	"unsafe"
)

// These are slots in the original WebView2 COM interfaces. The pinned binding
// checks Win32 last-error for these calls even though COM returns HRESULT.
const (
	comIUnknownReleaseSlot                = 2
	icoreWebView2ReqGetURISlot            = 3
	icoreWebView2EnvCreateResponseSlot    = 4
	icoreWebView2ArgsPutResponseSlot      = 5
	icoreWebView2PostWebMessageAsJSONSlot = 32
	icoreWebView2AddResourceFilterSlot    = 57
	icoreWebView2ControllerCloseSlot      = 24
	icoreWebView2ControllerGetWebViewSlot = 25
)

var (
	kernel32DLL         = windows.NewLazySystemDLL("kernel32.dll")
	procSetLastError    = kernel32DLL.NewProc("SetLastError")
	shlwapiDLL          = windows.NewLazySystemDLL("shlwapi.dll")
	procSHCreateMemStrm = shlwapiDLL.NewProc("SHCreateMemStream")
	procReleaseStream   = shlwapiDLL.NewProc("IUnknown_AtomicRelease")
)

func clearLastError() {
	_, _, _ = procSetLastError.Call(0)
}

type comVtblSlots struct {
	slots [64]uintptr
}

type comObjectPtr struct {
	vtbl *comVtblSlots
}

func releaseCOMObject(ptr unsafe.Pointer) {
	if ptr == nil {
		return
	}
	obj := (*comObjectPtr)(ptr)
	_, _, _ = syscall.SyscallN(obj.vtbl.slots[comIUnknownReleaseSlot], uintptr(ptr))
}

func getWebResourceRequestURI(req *edge.ICoreWebView2WebResourceRequest) (string, error) {
	if req == nil {
		return "", fmt.Errorf("WebResourceRequest 为空")
	}
	var raw *uint16
	obj := (*comObjectPtr)(unsafe.Pointer(req))
	hr, _, _ := syscall.SyscallN(
		obj.vtbl.slots[icoreWebView2ReqGetURISlot],
		uintptr(unsafe.Pointer(req)),
		uintptr(unsafe.Pointer(&raw)),
	)
	if int32(hr) < 0 {
		return "", fmt.Errorf("GetUri failed: 0x%08x", uint32(hr))
	}
	if raw == nil {
		return "", nil
	}
	defer windows.CoTaskMemFree(unsafe.Pointer(raw))
	return windows.UTF16PtrToString(raw), nil
}

func createWebResourceResponse(env *edge.ICoreWebView2Environment, content []byte, statusCode int, reasonPhrase, headers string) (*edge.ICoreWebView2WebResourceResponse, error) {
	if env == nil {
		return nil, fmt.Errorf("WebView2 环境为空")
	}
	var stream uintptr
	if len(content) > 0 {
		ret, _, _ := procSHCreateMemStrm.Call(uintptr(unsafe.Pointer(&content[0])), uintptr(len(content)))
		runtime.KeepAlive(content)
		if ret == 0 {
			return nil, fmt.Errorf("SHCreateMemStream 失败")
		}
		stream = ret
		// The response keeps its own reference. Release the caller's even if header creation fails.
		defer procReleaseStream.Call(uintptr(unsafe.Pointer(&stream)))
	}
	reason, err := windows.UTF16PtrFromString(reasonPhrase)
	if err != nil {
		return nil, err
	}
	hdrs, err := windows.UTF16PtrFromString(headers)
	if err != nil {
		return nil, err
	}
	var resp *edge.ICoreWebView2WebResourceResponse
	obj := (*comObjectPtr)(unsafe.Pointer(env))
	hr, _, _ := syscall.SyscallN(
		obj.vtbl.slots[icoreWebView2EnvCreateResponseSlot],
		uintptr(unsafe.Pointer(env)),
		stream,
		uintptr(statusCode),
		uintptr(unsafe.Pointer(reason)),
		uintptr(unsafe.Pointer(hdrs)),
		uintptr(unsafe.Pointer(&resp)),
	)
	runtime.KeepAlive(reason)
	runtime.KeepAlive(hdrs)
	if int32(hr) < 0 {
		return nil, fmt.Errorf("CreateWebResourceResponse failed: 0x%08x", uint32(hr))
	}
	return resp, nil
}

func putWebResourceResponse(args *edge.ICoreWebView2WebResourceRequestedEventArgs, resp *edge.ICoreWebView2WebResourceResponse) error {
	if args == nil || resp == nil {
		return nil
	}
	obj := (*comObjectPtr)(unsafe.Pointer(args))
	hr, _, _ := syscall.SyscallN(
		obj.vtbl.slots[icoreWebView2ArgsPutResponseSlot],
		uintptr(unsafe.Pointer(args)),
		uintptr(unsafe.Pointer(resp)),
	)
	if int32(hr) < 0 {
		return fmt.Errorf("PutResponse failed: 0x%08x", uint32(hr))
	}
	return nil
}

func addWebResourceRequestedFilter(wv *edge.ICoreWebView2, uri string, ctx edge.COREWEBVIEW2_WEB_RESOURCE_CONTEXT) error {
	if wv == nil {
		return fmt.Errorf("WebView2 未初始化")
	}
	u16, err := windows.UTF16PtrFromString(uri)
	if err != nil {
		return err
	}
	obj := (*comObjectPtr)(unsafe.Pointer(wv))
	hr, _, _ := syscall.SyscallN(
		obj.vtbl.slots[icoreWebView2AddResourceFilterSlot],
		uintptr(unsafe.Pointer(wv)),
		uintptr(unsafe.Pointer(u16)),
		uintptr(ctx),
	)
	runtime.KeepAlive(u16)
	if int32(hr) < 0 {
		return fmt.Errorf("AddWebResourceRequestedFilter failed: 0x%08x", uint32(hr))
	}
	return nil
}

func getCoreWebView2(ctrl *edge.ICoreWebView2Controller) *edge.ICoreWebView2 {
	if ctrl == nil {
		return nil
	}
	var wv *edge.ICoreWebView2
	obj := (*comObjectPtr)(unsafe.Pointer(ctrl))
	hr, _, _ := syscall.SyscallN(
		obj.vtbl.slots[icoreWebView2ControllerGetWebViewSlot],
		uintptr(unsafe.Pointer(ctrl)),
		uintptr(unsafe.Pointer(&wv)),
	)
	if int32(hr) < 0 {
		return nil
	}
	return wv
}

func postWebMessageAsJSON(wv *edge.ICoreWebView2, payload []byte) error {
	if wv == nil {
		return fmt.Errorf("WebView2 尚未就绪")
	}
	u16, err := windows.UTF16PtrFromString(string(payload))
	if err != nil {
		return err
	}
	obj := (*comObjectPtr)(unsafe.Pointer(wv))
	hr, _, _ := syscall.SyscallN(
		obj.vtbl.slots[icoreWebView2PostWebMessageAsJSONSlot],
		uintptr(unsafe.Pointer(wv)),
		uintptr(unsafe.Pointer(u16)),
	)
	runtime.KeepAlive(u16)
	if int32(hr) < 0 {
		return fmt.Errorf("PostWebMessageAsJSON failed: 0x%08x", uint32(hr))
	}
	return nil
}

func closeWebViewController(ctrl *edge.ICoreWebView2Controller) {
	if ctrl == nil {
		return
	}
	obj := (*comObjectPtr)(unsafe.Pointer(ctrl))
	_, _, _ = syscall.SyscallN(
		obj.vtbl.slots[icoreWebView2ControllerCloseSlot],
		uintptr(unsafe.Pointer(ctrl)),
	)
}
