package main

import (
	"os"
	"os/exec"
	"strings"
	"syscall"
	"unsafe"
)

func pathKey(s string) string { return strings.ToLower(s) }

var lockFile = syscall.NewLazyDLL("kernel32.dll").NewProc("LockFileEx")

func lockRegistry(file *os.File) error {
	var offset syscall.Overlapped
	// 注册表写入须等待其他写者释放首字节；进程退出或关闭句柄会释放锁。
	const exclusive = 2
	ok, _, err := lockFile.Call(file.Fd(), exclusive, 0, 1, 0, uintptr(unsafe.Pointer(&offset)))
	if ok == 0 {
		return err
	}
	return nil
}

func abandoned(path string) bool {
	f, err := os.OpenFile(path, os.O_RDWR, 0)
	if err != nil {
		return false
	}
	defer f.Close()
	// 与 Python msvcrt.locking 的首字节排他锁互操作；关闭句柄自动释放探测锁。
	var offset syscall.Overlapped
	ok, _, _ := lockFile.Call(f.Fd(), 3, 0, 1, 0, uintptr(unsafe.Pointer(&offset)))
	return ok != 0
}
func configureDispatch(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: 0x08000000}
}
