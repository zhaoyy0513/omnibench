//go:build windows

package dockerexec

import (
	"fmt"
	"os"
	"os/exec"
	"strings"
	"sync"
	"syscall"
	"unicode/utf16"
	"unsafe"

	"golang.org/x/sys/windows"

	"omnibench/internal/target"
)

type conptySession struct {
	hpc      windows.Handle
	proc     windows.Handle
	thread   windows.Handle
	inWrite  *os.File
	outRead  *os.File
	readDone chan struct{}
	once     sync.Once
}

func startLocalPTY(t target.Target, containerID, shell string, cols, rows int, onOutput func(string)) (Session, error) {
	dockerPath, err := exec.LookPath("docker")
	if err != nil {
		return nil, fmt.Errorf("未找到本机 docker 可执行文件: %w", err)
	}

	var ptyInRead, hostInWrite windows.Handle
	if err := windows.CreatePipe(&ptyInRead, &hostInWrite, nil, 0); err != nil {
		return nil, fmt.Errorf("创建终端输入管道失败: %w", err)
	}
	var hostOutRead, ptyOutWrite windows.Handle
	if err := windows.CreatePipe(&hostOutRead, &ptyOutWrite, nil, 0); err != nil {
		_ = windows.CloseHandle(ptyInRead)
		_ = windows.CloseHandle(hostInWrite)
		return nil, fmt.Errorf("创建终端输出管道失败: %w", err)
	}

	var hpc windows.Handle
	coord := windows.Coord{X: int16(cols), Y: int16(rows)}
	if err := windows.CreatePseudoConsole(coord, ptyInRead, ptyOutWrite, 0, &hpc); err != nil {
		_ = windows.CloseHandle(ptyInRead)
		_ = windows.CloseHandle(hostInWrite)
		_ = windows.CloseHandle(hostOutRead)
		_ = windows.CloseHandle(ptyOutWrite)
		return nil, fmt.Errorf("创建 Windows ConPTY 失败: %w", err)
	}
	// ConPTY duplicates the pipe ends it needs; close our copies so EOF
	// propagates cleanly when the child process exits.
	_ = windows.CloseHandle(ptyInRead)
	_ = windows.CloseHandle(ptyOutWrite)

	attrList, err := windows.NewProcThreadAttributeList(1)
	if err != nil {
		windows.ClosePseudoConsole(hpc)
		_ = windows.CloseHandle(hostInWrite)
		_ = windows.CloseHandle(hostOutRead)
		return nil, fmt.Errorf("初始化进程属性列表失败: %w", err)
	}
	defer attrList.Delete()

	if err := attrList.Update(
		windows.PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE,
		unsafe.Pointer(hpc),
		unsafe.Sizeof(hpc),
	); err != nil {
		windows.ClosePseudoConsole(hpc)
		_ = windows.CloseHandle(hostInWrite)
		_ = windows.CloseHandle(hostOutRead)
		return nil, fmt.Errorf("绑定 ConPTY 属性失败: %w", err)
	}

	args := append([]string{dockerPath}, buildShellArgs(containerID, shell)...)
	cmdLine, err := windows.UTF16PtrFromString(buildWindowsCommandLine(args))
	if err != nil {
		windows.ClosePseudoConsole(hpc)
		_ = windows.CloseHandle(hostInWrite)
		_ = windows.CloseHandle(hostOutRead)
		return nil, err
	}

	env := append([]string{}, os.Environ()...)
	env = append(env, "TERM=xterm-256color")
	if !t.IsLocal && t.ConnMethod == target.ConnTCP {
		port := t.Port
		if port == 0 {
			port = 2375
		}
		env = append(env, fmt.Sprintf("DOCKER_HOST=tcp://%s:%d", t.Host, port))
	}
	envBlock := createUTF16EnvBlock(env)

	var si windows.StartupInfoEx
	si.Cb = uint32(unsafe.Sizeof(si))
	// Critical Win32 ConPTY quirk for GUI (-H windowsgui) and piped parents:
	// without STARTF_USESTDHANDLES + zeroed handles, kernelbase copies the
	// parent's non-console std handles into the child instead of binding the
	// PseudoConsole's console handles.
	si.Flags = windows.STARTF_USESTDHANDLES
	si.StdInput = 0
	si.StdOutput = 0
	si.StdErr = 0
	si.ProcThreadAttributeList = attrList.List()

	var pi windows.ProcessInformation
	flags := uint32(windows.EXTENDED_STARTUPINFO_PRESENT | windows.CREATE_UNICODE_ENVIRONMENT)
	if err := windows.CreateProcess(
		nil,
		cmdLine,
		nil,
		nil,
		false,
		flags,
		&envBlock[0],
		nil,
		&si.StartupInfo,
		&pi,
	); err != nil {
		windows.ClosePseudoConsole(hpc)
		_ = windows.CloseHandle(hostInWrite)
		_ = windows.CloseHandle(hostOutRead)
		return nil, fmt.Errorf("启动本机 docker exec 进程失败: %w", err)
	}

	inFile := os.NewFile(uintptr(hostInWrite), "conpty-in")
	outFile := os.NewFile(uintptr(hostOutRead), "conpty-out")
	readDone := make(chan struct{})

	go func() {
		defer close(readDone)
		buf := make([]byte, 4096)
		for {
			n, rerr := outFile.Read(buf)
			if n > 0 {
				onOutput(string(buf[:n]))
			}
			if rerr != nil {
				return
			}
		}
	}()

	return &conptySession{
		hpc:      hpc,
		proc:     pi.Process,
		thread:   pi.Thread,
		inWrite:  inFile,
		outRead:  outFile,
		readDone: readDone,
	}, nil
}

func (s *conptySession) Write(p []byte) error {
	_, err := s.inWrite.Write(p)
	return err
}

func (s *conptySession) Resize(cols, rows int) error {
	if cols <= 0 || rows <= 0 {
		return nil
	}
	return windows.ResizePseudoConsole(s.hpc, windows.Coord{X: int16(cols), Y: int16(rows)})
}

func (s *conptySession) Wait() error {
	_, err := windows.WaitForSingleObject(s.proc, windows.INFINITE)
	// Closing the pseudo console drains and terminates the output pipe reader.
	_ = s.Close()
	<-s.readDone
	return err
}

func (s *conptySession) Close() error {
	s.once.Do(func() {
		windows.ClosePseudoConsole(s.hpc)
		_ = s.inWrite.Close()
		_ = windows.TerminateProcess(s.proc, 0)
		_ = s.outRead.Close()
		_ = windows.CloseHandle(s.thread)
		_ = windows.CloseHandle(s.proc)
	})
	return nil
}

func buildWindowsCommandLine(args []string) string {
	escaped := make([]string, len(args))
	for i, a := range args {
		escaped[i] = syscall.EscapeArg(a)
	}
	return strings.Join(escaped, " ")
}

func createUTF16EnvBlock(env []string) []uint16 {
	var total []uint16
	for _, e := range env {
		if strings.IndexByte(e, 0) != -1 {
			continue
		}
		u := utf16.Encode([]rune(e))
		total = append(total, u...)
		total = append(total, 0)
	}
	total = append(total, 0)
	return total
}
