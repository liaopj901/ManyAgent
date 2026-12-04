//go:build linux || darwin

package main

import (
	"fmt"
	"os"
	"os/exec"
	"syscall"
)

func pathKey(s string) string { return s }
func lockRegistry(file *os.File) error {
	return syscall.Flock(int(file.Fd()), syscall.LOCK_EX)
}
func abandoned(path string) bool {
	f, err := os.OpenFile(path, os.O_RDWR, 0)
	if err != nil {
		return false
	}
	defer f.Close()
	return syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB) == nil
}
func configureDispatch(cmd *exec.Cmd)       {}
func runDesktop(a *App, focus string) error { return fmt.Errorf("桌面窗口需要 Windows") }
func reportStartupError(err error)          { fmt.Fprintln(os.Stderr, err) }
