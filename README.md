# yjwffgsfm DSH 插件源

DSH **插件 → 发现 → 索引源 → 添加索引源** 可直接使用的 format 1 插件索引。

索引地址：

```text
https://yjwffgsfm.github.io/dsh-plugin/index.json
```

## 已收录

| 插件 | 分类 |
| --- | --- |
| `@yjwffgsfm/dsh-config-sync`（DSH 配置同步） | 配置同步 |
| `@yjwffgsfm/dsh-model-benchmark`（DSH 模型基准测试） | 模型评测 |
| `@yjwffgsfm/lx-source-builder`（LX Music 音源构建器） | 音乐工具 |
| `@yjwffgsfm/tailscale-android-zh-cn`（Tailscale Android 简体中文汉化） | 汉化工具 |
| `@yjwffgsfm/headplane-zh-cn`（Headplane 简体中文汉化） | 汉化工具 |

这里不再维护版本号，具体版本以 `index.json` 为准。索引会列出每个插件在 npm 上发布过的全部 DSH bundle 历史版本（按 SemVer 降序），不带 bundle 标记的占位发布不会收录。

## 工作方式

本仓库只保存索引、元数据、图标和生成脚本。五个插件各自独立成库，源码仓库与 npm 包同名，均在 `yjwffgsfm` 账号和 `@yjwffgsfm` 作用域下。索引版本来源是 npm；发现页安装时直接按 `@yjwffgsfm/<插件名>@<版本>` 从 npm 仓库（或其镜像）读取。每个插件仓库推送 `v<版本>` 标签后由 GitHub Actions 自动发布同名 npm 包。图标内嵌为不超过 32 KiB 的 base64 data URL。

## 更新索引

需要 Node.js、Git（旧 Git 来源仍可用）和可访问 npm 官方仓库的网络。修改 `scripts/sources.json` 中的说明或插件配置后运行：

```sh
node scripts/build-index.mjs
```

脚本对 npm 来源读取官方仓库的完整版本清单，收录所有 DSH bundle 的历史版本及其发布时间、引擎约束，并以 `dist-tags.latest` 的包清单作为展示元数据，结合本仓库内的图标重新生成根目录的 `index.json`。配置也兼容原有的 Git 仓库来源（仍为单版本固定 commit）。提交并推送新的 `index.json` 后，GitHub Pages 会更新。
