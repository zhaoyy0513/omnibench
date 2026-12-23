package dockerapi

import (
	"compress/gzip"
	"context"
	"fmt"
	"io"
	"strings"
	"sync/atomic"
	"time"

	"omnibench/internal/dockerrun"
	"omnibench/internal/target"
)

// TransferImage streams an image directly from src to dst (`docker save` ->
// gzip -> `docker load`) in memory without touching any intermediate registry
// or creating temporary archive files on disk.
func TransferImage(ctx context.Context, src, dst target.Target, image string, onLine func(string)) error {
	image = strings.TrimSpace(image)
	if image == "" {
		return fmt.Errorf("镜像名不能为空")
	}
	if src.ID == dst.ID {
		return fmt.Errorf("源服务器与目标服务器不能相同")
	}

	onLine(fmt.Sprintf("▶ 开始跨节点直传镜像: %s", image))
	onLine(fmt.Sprintf("  源节点: %s  →  目标节点: %s", src.Name, dst.Name))

	pr, pw := io.Pipe()

	var rawBytes atomic.Int64
	var gzBytes atomic.Int64
	saveErrCh := make(chan error, 1)
	stopProgress := make(chan struct{})

	start := time.Now()

	// Progress reporter ticks every 1.2s while data flows.
	go func() {
		ticker := time.NewTicker(1200 * time.Millisecond)
		defer ticker.Stop()
		var lastRaw int64
		for {
			select {
			case <-stopProgress:
				return
			case <-ctx.Done():
				return
			case <-ticker.C:
				r := rawBytes.Load()
				g := gzBytes.Load()
				if r > 0 && r != lastRaw {
					lastRaw = r
					elapsed := time.Since(start).Seconds()
					speed := float64(g) / (1024 * 1024) / maxFloat(elapsed, 0.1)
					onLine(fmt.Sprintf("  传输中: 原始 %.1f MiB → 压缩流 %.1f MiB (%.1f MiB/s)",
						float64(r)/(1024*1024),
						float64(g)/(1024*1024),
						speed,
					))
				}
			}
		}
	}()

	// Producer goroutine: `docker save <image>` -> count raw -> gzip(BestSpeed) -> count compressed -> pipe writer.
	go func() {
		cwComp := &countingWriter{w: pw, n: &gzBytes}
		gzw, _ := gzip.NewWriterLevel(cwComp, gzip.BestSpeed)
		cwRaw := &countingWriter{w: gzw, n: &rawBytes}

		err := dockerrun.ReadBinary(ctx, src, cwRaw, "save", image)
		if cerr := gzw.Close(); err == nil && cerr != nil {
			err = cerr
		}
		_ = pw.CloseWithError(err)
		saveErrCh <- err
	}()

	loadErr := dockerrun.WriteBinaryAndStream(ctx, dst, pr, onLine, "load")
	close(stopProgress)
	saveErr := <-saveErrCh

	if saveErr != nil {
		return fmt.Errorf("源节点导出镜像失败: %w", saveErr)
	}
	if loadErr != nil {
		return fmt.Errorf("目标节点导入镜像失败: %w", loadErr)
	}

	elapsed := time.Since(start).Round(100 * time.Millisecond)
	onLine(fmt.Sprintf("✔ 传输完成! 原始 %.1f MiB → 实际网络传输 %.1f MiB，耗时 %s",
		float64(rawBytes.Load())/(1024*1024),
		float64(gzBytes.Load())/(1024*1024),
		elapsed,
	))
	return nil
}

type countingWriter struct {
	w io.Writer
	n *atomic.Int64
}

func (c *countingWriter) Write(p []byte) (int, error) {
	n, err := c.w.Write(p)
	if n > 0 {
		c.n.Add(int64(n))
	}
	return n, err
}

func maxFloat(a, b float64) float64 {
	if a > b {
		return a
	}
	return b
}
