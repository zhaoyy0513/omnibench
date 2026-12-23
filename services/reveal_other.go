//go:build !windows

package services

import (
	"path/filepath"

	"github.com/wailsapp/wails/v3/pkg/application"
)

func revealInExplorerOS(absPath string) error {
	return application.Get().Browser.OpenFile(filepath.Dir(absPath))
}
