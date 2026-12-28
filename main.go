package main

import (
	"embed"
	"log"
	"sync/atomic"

	"omnibench/internal/appdata"
	"omnibench/internal/gitops"
	"omnibench/internal/project"
	"omnibench/internal/settings"
	"omnibench/internal/singleinstance"
	"omnibench/internal/target"
	"omnibench/internal/version"
	"omnibench/services"

	"github.com/wailsapp/wails/v3/pkg/application"
)

//go:embed all:frontend/dist
var assets embed.FS

//go:embed frontend/public/brand-avatar.png
var appIcon []byte

func main() {
	var winSvcPtr atomic.Pointer[services.WindowService]
	verInfo := version.Info()
	dataDir, dirErr := appdata.ResolveDir()
	var guard *singleinstance.Guard
	if dirErr != nil {
		log.Printf("singleinstance dir warning: %v", dirErr)
	} else {
		var shouldContinue bool
		var siErr error
		guard, shouldContinue, siErr = singleinstance.AcquireOrHandoff(
			dataDir,
			verInfo.FullVersion,
			verInfo.BuildDate,
			func() {
				if ws := winSvcPtr.Load(); ws != nil {
					ws.RestoreLauncherFromTray("single-instance")
				}
			},
			func() {
				if ws := winSvcPtr.Load(); ws != nil {
					ws.QuitApp(false)
				}
			},
		)
		if siErr != nil {
			log.Printf("singleinstance init warning: %v", siErr)
		}
		if !shouldContinue {
			return
		}
		defer guard.Close()
	}

	targetStore, err := target.NewStore()
	if err != nil {
		log.Fatal(err)
	}
	projectStore, err := project.NewStore()
	if err != nil {
		log.Fatal(err)
	}
	settingsStore, err := settings.NewStore()
	if err != nil {
		log.Fatal(err)
	}
	gitStore, err := gitops.NewStore()
	if err != nil {
		log.Fatal(err)
	}

	targetService := services.NewTargetService(targetStore)
	dockerService := services.NewDockerService(targetStore)
	terminalService := services.NewTerminalService(targetStore)
	projectService := services.NewProjectService(projectStore)
	buildService := services.NewBuildService(projectStore, targetStore, settingsStore)
	composeService := services.NewComposeService(targetStore)
	sftpService := services.NewSftpService(targetStore)
	portService := services.NewPortService()
	devToolsService := services.NewDevToolsService()
	settingsService := services.NewSettingsService(settingsStore)
	settingsService.SetRelocateHandler(func(newDir string) {
		settingsStore.Relocate(newDir)
		targetStore.Relocate(newDir)
		projectStore.Relocate(newDir)
		gitStore.Relocate(newDir)
	})
	translateService := services.NewTranslateService(settingsStore)
	gitService := services.NewGitService(gitStore, projectStore, settingsStore)
	windowService := services.NewWindowService(settingsStore)
	winSvcPtr.Store(windowService)

	app := application.New(application.Options{
		Name:        "OmniBench",
		Description: "All-in-One Productivity Workspace · Deploy / Markdown / Translator / Git",
		Icon:        appIcon,
		Services: []application.Service{
			application.NewService(targetService),
			application.NewService(dockerService),
			application.NewService(terminalService),
			application.NewService(projectService),
			application.NewService(buildService),
			application.NewService(composeService),
			application.NewService(sftpService),
			application.NewService(portService),
			application.NewService(devToolsService),
			application.NewService(settingsService),
			application.NewService(translateService),
			application.NewService(gitService),
			application.NewService(windowService),
		},
		Assets: application.AssetOptions{
			Handler: application.AssetFileServerFS(assets),
		},
	})

	mainWin := app.Window.NewWithOptions(application.WebviewWindowOptions{
		Name:             "omnibench-launcher",
		Title:            "OmniBench",
		Width:            960,
		Height:           640,
		BackgroundColour: application.NewRGB(services.WindowBackgroundRGB(settingsStore)),
		URL:              "/?tool=launcher",
	})
	windowService.RegisterMain(mainWin)

	// Windows System Tray so the launcher hub can hide out of the taskbar while
	// independent tool windows (Deploy / Markdown / Translator) keep running.
	tray := app.SystemTray.New()
	tray.SetIcon(appIcon)
	tray.SetTooltip("OmniBench · All-in-One Productivity Workspace")
	trayMenu := app.NewMenu()
	trayMenu.Add("打开 OmniBench 主窗口").OnClick(func(_ *application.Context) {
		windowService.RestoreLauncherFromTray("tray")
	})
	trayMenu.AddSeparator()
	trayMenu.Add("容器与部署 (Deploy)").OnClick(func(_ *application.Context) {
		_ = windowService.OpenTool("deploy")
	})
	trayMenu.Add("Markdown 文档工作台").OnClick(func(_ *application.Context) {
		_ = windowService.OpenTool("markdown")
	})
	trayMenu.Add("技术翻译器").OnClick(func(_ *application.Context) {
		_ = windowService.OpenTool("translator")
	})
	trayMenu.Add("Git 仓库总控台").OnClick(func(_ *application.Context) {
		_ = windowService.OpenTool("git")
	})
	trayMenu.AddSeparator()
	trayMenu.Add("彻底退出 OmniBench").OnClick(func(_ *application.Context) {
		windowService.QuitApp(false)
	})
	tray.SetMenu(trayMenu)
	tray.OnClick(func() {
		windowService.RestoreLauncherFromTray("tray")
	})
	tray.OnDoubleClick(func() {
		windowService.RestoreLauncherFromTray("tray")
	})

	if err := app.Run(); err != nil {
		log.Fatal(err)
	}
}
