//go:build windows

package services

import (
	"fmt"
	"os/exec"
	"runtime"
	"syscall"
	"unsafe"
)

var (
	modOle32   = syscall.NewLazyDLL("ole32.dll")
	modShell32 = syscall.NewLazyDLL("shell32.dll")

	procCoInitializeEx             = modOle32.NewProc("CoInitializeEx")
	procCoUninitialize             = modOle32.NewProc("CoUninitialize")
	procILCreateFromPathW          = modShell32.NewProc("ILCreateFromPathW")
	procILFree                     = modShell32.NewProc("ILFree")
	procSHOpenFolderAndSelectItems = modShell32.NewProc("SHOpenFolderAndSelectItems")
)

const coInitApartmentThreaded = 0x2

// revealInExplorerOS uses Win32 Shell32 SHOpenFolderAndSelectItems (with raw
// CmdLine explorer.exe fallback) so paths with spaces, commas, or Unicode
// characters always select the exact item instead of falling back to Documents.
func revealInExplorerOS(absPath string) error {
	done := make(chan error, 1)
	go func() {
		runtime.LockOSThread()
		defer runtime.UnlockOSThread()

		hr, _, _ := procCoInitializeEx.Call(0, coInitApartmentThreaded)
		if hr == 0 || hr == 1 {
			defer procCoUninitialize.Call()
		}

		utf16Path, err := syscall.UTF16PtrFromString(absPath)
		if err != nil {
			done <- err
			return
		}
		pidl, _, _ := procILCreateFromPathW.Call(uintptr(unsafe.Pointer(utf16Path)))
		if pidl == 0 {
			done <- fmt.Errorf("ILCreateFromPathW failed")
			return
		}
		defer procILFree.Call(pidl)

		// cidl=0, apidl=NULL opens the parent folder and selects pidl itself.
		r, _, _ := procSHOpenFolderAndSelectItems.Call(pidl, 0, 0, 0)
		if r != 0 {
			done <- fmt.Errorf("SHOpenFolderAndSelectItems failed: 0x%x", r)
			return
		}
		done <- nil
	}()

	if err := <-done; err == nil {
		return nil
	}

	// Fallback: pass raw CmdLine so Go doesn't quote "/select," together with the path.
	cmd := exec.Command("explorer.exe")
	cmd.SysProcAttr = &syscall.SysProcAttr{
		CmdLine: fmt.Sprintf(`explorer.exe /select,"%s"`, absPath),
	}
	return cmd.Start()
}
