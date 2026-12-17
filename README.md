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

本仓库只保存索引、元数据和生成脚本，不复制插件源码。每个版本都指向插件自己的公开仓库，并钉到该版本的完整 Git 提交号；发现页安装时直接取该提交的仓库根目录。图标内嵌为不超过 32 KiB 的 base64 data URL。

## 更新索引

需要 Node.js、Git 和可访问 GitHub 的网络。修改 `scripts/sources.json` 中的说明或源仓库后运行：

```sh
node scripts/build-index.mjs
```

脚本会把配置中的每个仓库分支浅克隆到临时目录，读取该提交的 `package.json`、图标和提交时间，重新生成仓库根目录的 `index.json`，最后删除临时目录。提交并推送新的 `index.json` 后，GitHub Pages 会更新。
