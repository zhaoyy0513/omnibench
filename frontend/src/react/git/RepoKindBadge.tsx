import type { RepoNode } from "../../../bindings/omnibench/internal/gitops/models";

export function RepoKindBadge({ repo }: { repo: RepoNode }) {
    return (
        <>
            {repo.kind === "submodule" && (
                <span className="git-kind-badge git-kind-submodule" title="Git 子模块">子模块</span>
            )}
            {repo.kind === "nested" && (
                <span className="git-kind-badge git-kind-nested" title="目录内的独立 Git 仓库">嵌套</span>
            )}
            {repo.kind === "worktree" && (
                <span className="git-kind-badge git-kind-worktree" title="Git Worktree 工作目录">WT</span>
            )}
            {repo.submoduleCount > 0 && (
                <span className="git-kind-badge git-kind-parent" title={`包含 ${repo.submoduleCount} 个 Git 子模块`}>
                    父仓 · {repo.submoduleCount}
                </span>
            )}
        </>
    );
}
