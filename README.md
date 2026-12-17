# 大肥鱼 DSH 插件源

DSH **插件 → 发现 → 索引源 → 添加索引源** 可直接使用的 format 1 插件索引。

索引地址：

```text
https://yjwffgsfm.github.io/dsh-plugin/index.json
```

## 已收录

| 插件 | 版本 | 分类 |
| --- | --- | --- |
| `@dsh-config-sync/dsh-plugin`（DSH 配置同步） | 1.0.0 | 配置同步 |
| `dsh-model-benchmark`（DSH 模型基准测试） | 0.1.0 | 模型评测 |
| `lx-source-builder`（LX Music 音源构建器） | 1.0.0 | 音乐工具 |
| `tailscale-android-zh-cn`（Tailscale Android 简体中文汉化） | 2.0.0 | 汉化工具 |
| `headplane-zh-cn`（Headplane 简体中文汉化） | 1.0.0 | 汉化工具 |

## 工作方式

本仓库只保存索引、元数据、图标和生成脚本。五个插件都发布在 npm 的 `@yjwffgsfm` 作用域下，索引版本来源是 npm；发现页安装时直接按 `@yjwffgsfm/<插件名>@<版本>` 从 npm 仓库（或其镜像）读取。插件源码、构建脚本和问题跟踪统一放在 [yjwffgsfm/dsh-plugins](https://github.com/yjwffgsfm/dsh-plugins)。图标内嵌为不超过 32 KiB 的 base64 data URL。

## 更新索引

需要 Node.js、Git（旧 Git 来源仍可用）和可访问 npm 官方仓库的网络。修改 `scripts/sources.json` 中的说明或插件配置后运行：

```sh
node scripts/build-index.mjs
```

脚本对 npm 来源读取官方仓库的 `dist-tags.latest`、版本发布时间、包清单和引擎约束，结合本仓库内的图标重新生成根目录的 `index.json`。配置也兼容原有的 Git 仓库来源。提交并推送新的 `index.json` 后，GitHub Pages 会更新。
