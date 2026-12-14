# headplane-zh-cn

DSH 插件：**Headplane 简体中文汉化助手**。
把「扫描界面英文 → 查术语 → 逐条精确替换 → 复查残留与测试断言」这套流程变成两个模型工具，
并在宿主有 skills 服务时注册同名技能 `headplane-zh-cn`。

## 能力

| 工具 | 作用 |
| --- | --- |
| `headplane_zh_cn`（只读） | `probe` 确认检出/版本（`git describe` 优先）/是否已引入 i18n 框架；`scan` 扫描并按模块分组列出待翻文案与危险串；`suggest` 按术语表生成可直接提交的条目；`verify` 检查残留英文、中文标点文风、术语禁用译法、危险串、测试断言与截图选择器；`diff` 比较两个版本的 `app/`；`terms` 查术语；`handbook` 读手册章节 |
| `headplane_zh_cn_apply`（写入） | 按条目做**字面**替换，默认 dry-run 只出 diff；受保护路径拒写；显示层的危险串自动放行、比较上下文需显式放行；写前备份 + journal，可 `restore` 按 sha256 回滚，`sync-tests` 把同一批替换同步进 `tests/` |

## 安装

在 DSH 里用 **Plugins → 添加插件** 选择本目录，或让 agent 用 `plugin_manager` 的 `install_bundle`
指向本目录的绝对路径。安装后新开会话即可看到两个工具与 `headplane-zh-cn` 技能。

> 本目录是 `link:` 安装（junction）。改了 `lib/` 里的代码后，需要**新开会话**才会载入新模块；
> 同一会话里已经加载的插件仍跑旧代码。

## 自测

不依赖宿主也能跑（用 `test/stubs/dsh-tools` 复刻 `defineTool` 的 schema 校验）：

```
ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" test/selftest.mjs
ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" test/integration.mjs
```

加 `HP_USE_REAL_DSH_TOOLS=1` 时，集成测试改用宿主真实的 `@deepseek-ai/dsh-tools`
校验工具定义（Desktop 的包在 `app.asar` 内，测试会生成一个薄壳转发到真实模块）。

## 典型用法

```
headplane_zh_cn(action="probe", root="D:\\项目\\headplane")
headplane_zh_cn(action="scan", root="D:\\项目\\headplane", mode="hotspots")
headplane_zh_cn(action="terms", term="Auth key", context="app/routes/settings")
headplane_zh_cn(action="suggest", root="D:\\项目\\headplane", mode="hotspots")
headplane_zh_cn_apply(root="D:\\项目\\headplane", entries=[
  { file: "app/routes/machines/overview.tsx", find: "Last seen", replace: "最后在线" }
])
headplane_zh_cn(action="verify", root="D:\\项目\\headplane")
```

`apply` 不带 `write` 时只返回 diff；确认后传 `write: true` 落盘。结果里给出 `journalPath`，
需要撤销时：

```
headplane_zh_cn_apply(action="restore", journal="<journalPath>", write=true)
```

测试与截图选择器引用同一批文案时，不必逐条手改 `tests/`：

```
headplane_zh_cn_apply(action="sync-tests", journal="<journalPath>", write=true)
```

它只替换 journal 里记录过的 `find`，范围限定在 `tests/`，仍然走备份与 journal。

## 配置

在 profile 的 `cordis.patch.yml` 里覆盖本插件行：

```yaml
- id: headplane-zh-cn
  name: headplane-zh-cn
  config:
    reportDir: D:\项目\headplane-i18n-reports
    maxFindings: 500
    glossaryPath: ''
    userRulesPath: ''
    registerSkill: true
```

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `reportDir` | `%USERPROFILE%\.dsh\headplane-zh-cn` | 报告与备份的落盘目录；也可用环境变量 `HEADPLANE_ZH_CN_REPORT_DIR` 覆盖。绝不写进被汉化的仓库 |
| `maxFindings` | `500` | 工具输出里最多返回多少条明细（报告文件始终全量） |
| `glossaryPath` | 空 | 追加术语表的 JSON，覆盖/扩展内置 `data/glossary.json` |
| `userRulesPath` | 空 | 追加规则的 JSON，扩展 `data/rules.json` 的白名单、保护路径、危险串 |
| `registerSkill` | `true` | 是否注册 `headplane-zh-cn` 技能 |

## 安全边界

- 只写 `root/app/` 下的文件；`docs/`、`cmd/`、`internal/`、`.github/`、`scripts/`、`tests/harness/`、
  `app/server/config/`、`app/server/hp-agent.ts`、`app/server/oidc/provider.ts` 一律拒写。
- `find` 必须字面命中且次数等于 `count`（默认 1）；0 次给最接近的一行，多次要求显式声明。
- 多行 `find` 可直接写 `\n`：命中前按文件实际换行风格（CRLF/LF）归一，写入后保持原风格。
- 危险串只在**比较上下文**（`value:` 字面量、`===`、`.includes(` 等）拒绝；`label` / `title` / `text` / JSX 文本这类显示层自动放行并在结果里标注。其余情况用 `allowHazard` 显式放行。
- 替换破坏括号平衡需 `allowStructuralChange`，避免改坏 `{" "}`、`<Link>`、`${...}`。
- 保留 BOM 与原换行风格；写入前比对 mtime/size，文件被外部改动则拒。
- 备份与 journal 落在报告目录，`restore` 校验 sha256 后才回填。
- 扫描跳过日志调用、比较调用、HTTP 头、命令行、成员表达式、样式工具名，以及术语表登记为保留英文的专名；`scan.skipFiles` 用来排除生成文件。

## 数据

- `data/glossary.json`：术语 150 余条、保留英文专名、禁用译法、语境覆盖、文风规范。
- `data/rules.json`：白名单与示例值、保护路径、危险串（`sentinel` / `asserted`）、
  被断言文案与截图选择器清单、模块归属、人工点检清单、外链锚文本。
- `docs/handbook.zh-CN.md`：结构化汉化手册，工具按节返回。
- `docs/playbook.md`：注册为技能正文的精简执行手册。

## 许可

MIT。
