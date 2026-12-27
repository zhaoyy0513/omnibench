package services

import (
	"context"
	"path"
	"time"

	"omnibench/internal/sftpclient"
	"omnibench/internal/target"
)

// SftpService exposes remote file management over the pooled SSH connections
// to the frontend (browse / read / write / upload / download / mkdir / rm).
type SftpService struct {
	targets *target.Store
}

func NewSftpService(targets *target.Store) *SftpService {
	return &SftpService{targets: targets}
}

func (s *SftpService) client() *sftpclient.Client {
	return sftpclient.New(func() ([]target.Target, error) {
		return s.targets.List()
	})
}

// withSftpCtx runs op under a fresh timeout context, always cancelling the
// context timer when the operation returns (avoids leaking timers).
func withSftpCtx(seconds int, op func(ctx context.Context) error) error {
	ctx, cancel := context.WithTimeout(context.Background(), time.Duration(seconds)*time.Second)
	defer cancel()
	return op(ctx)
}

// withSftpCtxVal is the value-returning variant of withSftpCtx.
func withSftpCtxVal[T any](seconds int, op func(ctx context.Context) (T, error)) (T, error) {
	ctx, cancel := context.WithTimeout(context.Background(), time.Duration(seconds)*time.Second)
	defer cancel()
	return op(ctx)
}

// SftpFileContent is a downloaded remote text file.
type SftpFileContent struct {
	Path    string `json:"path"`
	Content string `json:"content"`
	Size    int64  `json:"size"`
}

// SftpList lists a remote directory (dir empty or "/" = root).
func (s *SftpService) SftpList(targetID, dir string) ([]sftpclient.FileEntry, error) {
	return withSftpCtxVal(20, func(ctx context.Context) ([]sftpclient.FileEntry, error) {
		return s.client().List(ctx, targetID, dir)
	})
}

// SftpRead reads a small remote text file for in-app editing.
func (s *SftpService) SftpRead(targetID, remotePath string) (SftpFileContent, error) {
	var out SftpFileContent
	err := withSftpCtx(20, func(ctx context.Context) error {
		content, size, rerr := s.client().ReadFile(ctx, targetID, remotePath)
		out = SftpFileContent{Path: remotePath, Content: content, Size: size}
		return rerr
	})
	return out, err
}

// SftpWrite writes text content back to the remote file.
func (s *SftpService) SftpWrite(targetID, remotePath, content string) error {
	return withSftpCtx(30, func(ctx context.Context) error {
		return s.client().WriteFile(ctx, targetID, remotePath, content)
	})
}

// SftpMkdirAll creates remote directories recursively.
func (s *SftpService) SftpMkdirAll(targetID, remotePath string) error {
	return withSftpCtx(30, func(ctx context.Context) error {
		return s.client().MkdirAll(ctx, targetID, remotePath)
	})
}

// SftpRemove deletes a remote file or directory tree.
func (s *SftpService) SftpRemove(targetID, remotePath string, isDir bool) error {
	return withSftpCtx(60, func(ctx context.Context) error {
		return s.client().Remove(ctx, targetID, remotePath, isDir)
	})
}

// SftpRename renames/moves a remote entry.
func (s *SftpService) SftpRename(targetID, oldPath, newPath string) error {
	return withSftpCtx(30, func(ctx context.Context) error {
		return s.client().Rename(ctx, targetID, oldPath, newPath)
	})
}

// SftpUpload uploads a local file to the remote path.
func (s *SftpService) SftpUpload(targetID, localPath, remotePath string) error {
	return withSftpCtx(600, func(ctx context.Context) error {
		return s.client().Upload(ctx, targetID, localPath, remotePath, nil)
	})
}

// SftpDownload downloads a remote file into the OS temp dir and returns the
// local path (the frontend then offers reveal-in-explorer).
func (s *SftpService) SftpDownload(targetID, remotePath string) (string, error) {
	local := sftpclient.LocalTempTransferPath(path.Base(remotePath))
	err := withSftpCtx(600, func(ctx context.Context) error {
		return s.client().Download(ctx, targetID, remotePath, local, nil)
	})
	if err != nil {
		return "", err
	}
	return local, nil
}
