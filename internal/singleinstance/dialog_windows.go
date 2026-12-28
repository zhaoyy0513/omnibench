//go:build windows

package singleinstance

import (
	"fmt"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

const (
	mbYesNoCancel   = 0x00000003
	mbIconQuestion  = 0x00000020
	mbTopmost       = 0x00040000
	mbSetForeground = 0x00010000

	idYes = 6
	idNo  = 7
)

var (
	user32          = syscall.NewLazyDLL("user32.dll")
	procMessageBoxW = user32.NewProc("MessageBoxW")
)

func promptVersionConflict(oldVer, newVer string) ConflictChoice {
	title, err := syscall.UTF16PtrFromString("OmniBench 已在运行 · 检测到新版本")
	if err != nil {
		return ChoiceUseOld
	}
	body := fmt.Sprintf(
		"检测到旧版本正在后台运行：\n\n  • 正在运行版本：%s\n  • 当前启动版本：%s\n\n是否关闭旧版本并启动新版本？\n\n  [是] 关闭旧版并打开新版\n  [否] 保留旧版并从右下角唤起\n  [取消] 退出本次启动",
		oldVer, newVer,
	)
	msg, err := syscall.UTF16PtrFromString(body)
	if err != nil {
		return ChoiceUseOld
	}
	flags := uintptr(mbYesNoCancel | mbIconQuestion | mbTopmost | mbSetForeground)
	ret, _, _ := procMessageBoxW.Call(0, uintptr(unsafe.Pointer(msg)), uintptr(unsafe.Pointer(title)), flags)
	switch ret {
	case idYes:
		return ChoiceUseNew
	case idNo:
		return ChoiceUseOld
	default:
		return ChoiceCancel
	}
}

func processAlive(pid int) bool {
	if pid <= 0 {
		return false
	}
	h, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, uint32(pid))
	if err != nil {
		return false
	}
	defer windows.CloseHandle(h)
	var code uint32
	if err := windows.GetExitCodeProcess(h, &code); err != nil {
		return false
	}
	const stillActive = 259
	return code == stillActive
}
