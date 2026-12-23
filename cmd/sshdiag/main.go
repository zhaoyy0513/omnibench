package main

import (
	"context"
	"fmt"
	"os"

	"omnibench/internal/dockerrun"
	"omnibench/internal/target"
)

func main() {
	store, err := target.NewStore()
	if err != nil {
		fmt.Println("store err:", err)
		os.Exit(1)
	}
	targets, err := store.List()
	if err != nil {
		fmt.Println("list err:", err)
		os.Exit(1)
	}
	for _, t := range targets {
		if t.IsLocal {
			continue
		}
		ctx := context.Background()
		out, err := dockerrun.Run(ctx, t, "version", "--format", "{{.Server.Version}}")
		if err != nil {
			fmt.Printf("%-12s FAIL: %v\n", t.Name, err)
		} else {
			fmt.Printf("%-12s OK   (Docker %s)\n", t.Name, out)
		}
	}
}
