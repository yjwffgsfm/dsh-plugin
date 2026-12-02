# ADR：构建脚本可执行位以 workflow 兜底为准（已废弃）

> **状态：已废弃**，由 `0003-release-variant-only.md` 取代。
>
> 本决策针对 `make` 链路（`make go-test` / `fmt-check` 需要 `./tool/go` 可执行）。
> v2 起发布链路改走 `gradlew assembleRelease`，不再经过这些步骤，
> `fix-exec-bit` 与 `fix-chmod-guard` 已删除，`lib/ci.js` 里的可执行位检查也已移除。
> 以下内容仅作历史记录。

- 状态：已废弃（supersedes：无；被 `0003` 取代）
- 适用位置：`.github/workflows/android.yml`、`lib/ci.js` 的 `EXECUTABLE_SCRIPTS` / `addChmodGuard`
- 守卫用例：~~`test/fix-chmod-guard.mjs`、`test/exec-bit.mjs`~~（已随代码删除）

## 背景

CI 在 `make fmt-check` 阶段失败：

```
bash: line 1: ./tool/go: Permission denied
make: *** [Makefile:215: tailscale.version] Error 126
```

失败链：`make clean` 每次都删除 `tailscale.version` → 每次构建都要重新生成它 →
`MKVERSION := ./tool/go run tailscale.com/cmd/mkversion` → `tool/go` 在 git 索引里
是 `100644`（缺可执行位）→ Linux runner 无法执行 → Error 126 → make exit 2。

直接成因是 Windows 检出默认 `core.fileMode=false`，可执行位不进入索引；
用这类环境提交一次，模式就从 `100755` 掉回 `100644`。

## 决策

采用双保险，且以 workflow 侧为主：

1. **workflow 兜底（稳定解）**：在 `Check out code` 之后插入一步
   `chmod +x <全部构建脚本>`。runner 侧 chmod 与仓库历史无关，因此
   无论谁用什么系统提交都始终生效。由 `fix-chmod-guard` 生成。
2. **修索引（辅助）**：`fix-exec-bit` 把 `.git/index` 里的 `100644` 就地改写为
   `100755`。它修不完根因——下一次 Windows 提交会再丢，故不能单独依赖。

`chmod` 的脚本清单必须是**全量**：
`tool/go`、`android/gradlew`、`build-tags.sh`、`version-ldflags.sh`、`scripts/*.sh`。
其中 `android/gradlew` 带 `android/` 前缀，因为 `Makefile` 是先 `cd android`
再执行 `./gradlew`；漏掉它会在 `Makefile:400` 的 `ktfmtCheck` 再挂一次，
等于把一次失败拆成两次往返。

插入位置必须在 checkout **之后**：在 checkout 之前工作区是空的，
chmod 会对不存在的路径执行失败，把一个错误换成另一个错误。

## 后果

- 允许仓库里保留没有可执行位的索引，构建仍能通过；
- 上游新增构建脚本时需要把它加进 `EXECUTABLE_SCRIPTS`，否则不在 chmod 清单内
  （`check` 报告的 `missing-exec-bit` / `no-chmod-guard` 用于提示这一缺口）；
- `fix-exec-bit` 保留，因为非 Windows 维护者的仓库仍然以索引为准更干净。
