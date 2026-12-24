// SSH-target builds: the build context is tarred locally and streamed to a
// remote `docker build -` reading from stdin, over the ssh session -- the
// same trick `docker build < context.tar` uses locally, with the tar
// travelling through the ssh pipe instead of a local pipe. No Engine API
// port and no local docker involvement on the remote side: the remote host
// just needs a working `docker` CLI, same as every other ssh operation.
package dockerrun

import (
	"archive/tar"
	"context"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"strings"

	"omnibench/internal/sshx"
	"omnibench/internal/target"
)

// StreamBuildSSH builds imageTag on the ssh-connected target t. contextDir
// is the local build context; dockerfileRel is the Dockerfile's path
// relative to the context root (a stdin-tar context can only reference
// files inside the tarball, so absolute local paths are meaningless on the
// remote side); buildArgs is Project.BuildArgs()'s flat `--build-arg
// KEY=VALUE` list. Output lines go to onLine as they arrive.
func StreamBuildSSH(ctx context.Context, t target.Target, contextDir, dockerfileRel, imageTag string, buildArgs []string, onLine func(string)) error {
	pr, pw := io.Pipe()
	var tarErr error
	go func() {
		tarErr = writeContextTar(pw, contextDir)
		_ = pw.CloseWithError(tarErr)
	}()

	// No --progress flag: the remote CLI may be legacy-only (see
	// build_service.go). Non-TTY output is plain text anyway.
	args := []string{"build"}
	args = append(args, buildArgs...)
	args = append(args, "-f", dockerfileRel, "-t", imageTag, "-")

	client, err := sshx.GetContext(ctx, t)
	if err != nil {
		return err
	}

	err = sshx.StreamCommandWithStdin(ctx, client, FormatSSHDockerCommand(ctx, client, t, args, true), pr, onLine)
	if err == nil {
		err = tarErr // surface a mid-stream tar failure even if docker exited 0
	}
	return err
}

// writeContextTar writes contextDir as a tar archive to w, skipping paths
// matched by the context's .dockerignore (approximate matching: plain
// names match file/dir base names, slashful patterns match the relative
// path exactly, as a glob, or as a directory prefix).
func writeContextTar(w io.Writer, contextDir string) error {
	patterns := loadIgnorePatterns(contextDir)
	tw := tar.NewWriter(w)
	defer tw.Close()

	return filepath.WalkDir(contextDir, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(contextDir, p)
		if err != nil {
			return err
		}
		if rel == "." {
			return nil
		}
		rel = filepath.ToSlash(rel)
		if isIgnored(rel, patterns) {
			if d.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}

		info, err := d.Info()
		if err != nil {
			return err
		}
		hdr, err := tar.FileInfoHeader(info, "")
		if err != nil {
			return err
		}
		hdr.Name = rel

		if info.Mode()&os.ModeSymlink != 0 {
			link, err := os.Readlink(p)
			if err != nil {
				return err
			}
			hdr.Typeflag = tar.TypeSymlink
			hdr.Linkname = link
			if err := tw.WriteHeader(hdr); err != nil {
				return err
			}
			return nil
		}

		if err := tw.WriteHeader(hdr); err != nil {
			return err
		}
		if info.Mode().IsRegular() {
			f, err := os.Open(p)
			if err != nil {
				return err
			}
			defer f.Close()
			if _, err := io.Copy(tw, f); err != nil {
				return err
			}
		}
		return nil
	})
}

func loadIgnorePatterns(contextDir string) []string {
	data, err := os.ReadFile(filepath.Join(contextDir, ".dockerignore"))
	if err != nil {
		return nil
	}
	var out []string
	for _, line := range strings.Split(string(data), "\n") {
		line = strings.TrimSpace(strings.TrimSuffix(line, "\r"))
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		out = append(out, line)
	}
	return out
}

// isIgnored is an approximate .dockerignore matcher -- enough to keep
// .git/node_modules-style junk out of the streamed tarball, not a full
// gitignore implementation (** patterns, negations and character classes
// are not supported).
func isIgnored(rel string, patterns []string) bool {
	base := path.Base(rel)
	for _, p := range patterns {
		p = strings.TrimSpace(strings.TrimPrefix(p, "/"))
		if p == "" {
			continue
		}
		if !strings.Contains(p, "/") {
			if ok, _ := filepath.Match(p, base); ok {
				return true
			}
			continue
		}
		p = strings.TrimSuffix(p, "/")
		if ok, _ := filepath.Match(p, rel); ok {
			return true
		}
		if strings.HasPrefix(rel, p+"/") {
			return true
		}
	}
	return false
}
