// Package sftpclient wraps pkg/sftp on top of OmniBench's pooled SSH
// connections to browse, transfer, and edit remote files on SSH targets.
package sftpclient

import (
	"context"
	"fmt"
	"io"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"

	"github.com/pkg/sftp"

	"omnibench/internal/sshx"
	"omnibench/internal/target"
)

// FileEntry describes one entry in a remote directory listing.
type FileEntry struct {
	Name    string `json:"name"`
	Path    string `json:"path"`
	IsDir   bool   `json:"isDir"`
	Size    int64  `json:"size"`
	Mode    string `json:"mode"`
	ModTime string `json:"modTime"`
	Link    string `json:"link,omitempty"` // symlink target
}

// Client is a stateless facade over the pooled SSH client's SFTP subsystem.
// Each operation opens a fresh SFTP session (cheap: reuses the pooled TCP +
// auth) so concurrent panels never contend on one request channel.
type Client struct {
	targets func() ([]target.Target, error)
}

// New returns a Client resolving targets through the provided lookup.
func New(lookup func() ([]target.Target, error)) *Client {
	return &Client{targets: lookup}
}

func (c *Client) resolve(targetID string) (target.Target, error) {
	list, err := c.targets()
	if err != nil {
		return target.Target{}, err
	}
	for _, t := range list {
		if t.ID == targetID {
			return t, nil
		}
	}
	return target.Target{}, fmt.Errorf("未找到目标: %s", targetID)
}

func withSFTP(ctx context.Context, t target.Target, fn func(*sftp.Client) error) error {
	// TCP targets have no SSH session for SFTP.
	if t.IsLocal || t.ConnMethod == "tcp" {
		return fmt.Errorf("文件管理仅支持 SSH 协议的远程服务器（本机请使用「打开文件夹」，TCP 节点暂不支持）")
	}
	client, err := sshx.GetContext(ctx, t)
	if err != nil {
		return err
	}
	sftpClient, err := sftp.NewClient(client)
	if err != nil {
		return fmt.Errorf("建立 SFTP 通道失败（服务器需开启 sftp 子系统）: %w", err)
	}
	defer sftpClient.Close()
	return fn(sftpClient)
}

// JoinRemotePath joins a remote dir + child name without Windows filepath
// semantics (SFTP paths are always POSIX).
func JoinRemotePath(base, name string) string {
	if name == "" {
		return path.Clean(base)
	}
	if path.IsAbs(name) {
		return path.Clean(name)
	}
	return path.Clean(path.Join(base, name))
}

// classifyLSLine maps one `ls -la` style line to its entry kind. Kept for
// future fallback; the current implementation uses the SFTP protocol directly.
func classifyLSLine(line string) string {
	line = strings.TrimSpace(line)
	if line == "" {
		return ""
	}
	switch line[0] {
	case 'd':
		return "dir"
	case 'l':
		return "link"
	case '-':
		return "file"
	}
	return ""
}

// List returns the entries of a remote directory, dirs first, names sorted.
func (c *Client) List(ctx context.Context, targetID, dir string) ([]FileEntry, error) {
	t, err := c.resolve(targetID)
	if err != nil {
		return nil, err
	}
	if dir == "" {
		dir = "/"
	}
	var out []FileEntry
	err = withSFTP(ctx, t, func(sc *sftp.Client) error {
		infos, err := sc.ReadDir(dir)
		if err != nil {
			return err
		}
		for _, fi := range infos {
			entry := FileEntry{
				Name:    fi.Name(),
				Path:    JoinRemotePath(dir, fi.Name()),
				IsDir:   fi.IsDir(),
				Size:    fi.Size(),
				Mode:    fi.Mode().String(),
				ModTime: fi.ModTime().Format("2006-01-02 15:04"),
			}
			if fi.Mode()&os.ModeSymlink != 0 {
				if link, lerr := sc.ReadLink(JoinRemotePath(dir, fi.Name())); lerr == nil {
					entry.Link = link
					// Follow directory symlinks for navigation friendliness.
					if st, serr := sc.Stat(JoinRemotePath(dir, fi.Name())); serr == nil && st.IsDir() {
						entry.IsDir = true
					}
				}
			}
			out = append(out, entry)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].IsDir != out[j].IsDir {
			return out[i].IsDir
		}
		return strings.ToLower(out[i].Name) < strings.ToLower(out[j].Name)
	})
	return out, nil
}

// ReadFile downloads a small remote file and returns its text content.
func (c *Client) ReadFile(ctx context.Context, targetID, remotePath string) (string, int64, error) {
	t, err := c.resolve(targetID)
	if err != nil {
		return "", 0, err
	}
	var content string
	var size int64
	err = withSFTP(ctx, t, func(sc *sftp.Client) error {
		fi, err := sc.Stat(remotePath)
		if err != nil {
			return err
		}
		if fi.IsDir() {
			return fmt.Errorf("%s 是目录，不能直接读取", remotePath)
		}
		const maxEdit = 2 << 20 // 2 MiB cap for in-app text editing
		if fi.Size() > maxEdit {
			return fmt.Errorf("文件超过 2 MiB（%d 字节），请在终端中编辑", fi.Size())
		}
		f, err := sc.Open(remotePath)
		if err != nil {
			return err
		}
		defer f.Close()
		raw, err := io.ReadAll(f)
		if err != nil {
			return err
		}
		size = fi.Size()
		content = string(raw)
		return nil
	})
	return content, size, err
}

// WriteFile uploads text content to a remote file (creating or truncating).
func (c *Client) WriteFile(ctx context.Context, targetID, remotePath, content string) error {
	t, err := c.resolve(targetID)
	if err != nil {
		return err
	}
	return withSFTP(ctx, t, func(sc *sftp.Client) error {
		f, err := sc.Create(remotePath)
		if err != nil {
			return err
		}
		defer f.Close()
		_, err = f.Write([]byte(content))
		return err
	})
}

// Download streams a remote file to the local path. progress receives byte
// counts every chunk.
func (c *Client) Download(ctx context.Context, targetID, remotePath, localPath string, progress func(int64)) error {
	t, err := c.resolve(targetID)
	if err != nil {
		return err
	}
	return withSFTP(ctx, t, func(sc *sftp.Client) error {
		src, err := sc.Open(remotePath)
		if err != nil {
			return err
		}
		defer src.Close()
		if err := os.MkdirAll(filepath.Dir(localPath), 0o755); err != nil {
			return err
		}
		dst, err := os.Create(localPath)
		if err != nil {
			return err
		}
		defer dst.Close()
		buf := make([]byte, 256*1024)
		var total int64
		for {
			if err := ctx.Err(); err != nil {
				return err
			}
			n, rerr := src.Read(buf)
			if n > 0 {
				if _, werr := dst.Write(buf[:n]); werr != nil {
					return werr
				}
				total += int64(n)
				if progress != nil {
					progress(total)
				}
			}
			if rerr != nil {
				if rerr == io.EOF {
					return nil
				}
				return rerr
			}
		}
	})
}

// Upload streams a local file to the remote path.
func (c *Client) Upload(ctx context.Context, targetID, localPath, remotePath string, progress func(int64)) error {
	t, err := c.resolve(targetID)
	if err != nil {
		return err
	}
	return withSFTP(ctx, t, func(sc *sftp.Client) error {
		src, err := os.Open(localPath)
		if err != nil {
			return err
		}
		defer src.Close()
		if err := sc.MkdirAll(path.Dir(remotePath)); err != nil {
			return err
		}
		dst, err := sc.Create(remotePath)
		if err != nil {
			return err
		}
		defer dst.Close()
		buf := make([]byte, 256*1024)
		var total int64
		for {
			if err := ctx.Err(); err != nil {
				return err
			}
			n, rerr := src.Read(buf)
			if n > 0 {
				if _, werr := dst.Write(buf[:n]); werr != nil {
					return werr
				}
				total += int64(n)
				if progress != nil {
					progress(total)
				}
			}
			if rerr != nil {
				if rerr == io.EOF {
					return nil
				}
				return rerr
			}
		}
	})
}

// MkdirAll creates a remote directory chain.
func (c *Client) MkdirAll(ctx context.Context, targetID, remotePath string) error {
	t, err := c.resolve(targetID)
	if err != nil {
		return err
	}
	return withSFTP(ctx, t, func(sc *sftp.Client) error {
		return sc.MkdirAll(remotePath)
	})
}

// Remove deletes a remote file or directory tree (with confirmation upstream).
func (c *Client) Remove(ctx context.Context, targetID, remotePath string, isDir bool) error {
	clean := path.Clean(strings.TrimSpace(remotePath))
	if clean == "" || clean == "/" || clean == "." || clean == ".." {
		return fmt.Errorf("禁止删除根目录或非法路径: %q", remotePath)
	}
	t, err := c.resolve(targetID)
	if err != nil {
		return err
	}
	return withSFTP(ctx, t, func(sc *sftp.Client) error {
		if isDir {
			return removeDirRecursive(sc, clean)
		}
		return sc.Remove(clean)
	})
}

func removeDirRecursive(sc *sftp.Client, dir string) error {
	infos, err := sc.ReadDir(dir)
	if err != nil {
		// Not listable: try plain remove (may be symlink/file).
		return sc.Remove(dir)
	}
	for _, fi := range infos {
		p := JoinRemotePath(dir, fi.Name())
		if fi.IsDir() {
			if err := removeDirRecursive(sc, p); err != nil {
				return err
			}
		} else if err := sc.Remove(p); err != nil {
			return err
		}
	}
	return sc.RemoveDirectory(dir)
}

// Rename moves/renames a remote entry.
func (c *Client) Rename(ctx context.Context, targetID, oldPath, newPath string) error {
	t, err := c.resolve(targetID)
	if err != nil {
		return err
	}
	return withSFTP(ctx, t, func(sc *sftp.Client) error {
		return sc.Rename(oldPath, newPath)
	})
}

// LocalTempTransferPath gives a per-user temp dir for SFTP transfer staging.
func LocalTempTransferPath(name string) string {
	dir := filepath.Join(os.TempDir(), "omnibench-sftp")
	_ = os.MkdirAll(dir, 0o755)
	base := filepath.Base(strings.ReplaceAll(strings.TrimSpace(name), "\\", "/"))
	if base == "" || base == "." || base == ".." {
		base = "download"
	}
	return filepath.Join(dir, base)
}
