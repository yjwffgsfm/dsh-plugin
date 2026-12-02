# ADR：文档与注释的组织约定

- 状态：已采纳
- 适用位置：`docs/playbook.md`、`README.md`、`lib/*.js` 注释、`data/*.json`
- 守卫用例：`test/ssot.mjs`、`test/audit-exports.mjs`

## 背景

插件经过多轮修补后出现三类工程痕迹，按「工程整理与文档归一术语手册」的分类：

| 现象 | 术语 | 本仓库的具体表现 |
|---|---|---|
| 文档复述了 `data/rules.json` 的内容，两边各自演化 | **SSOT 破坏** | playbook 的 `plain` 清单写着 5 个 key，`rules.json` 实际只剩 1 个；playbook 说「当前 8 条」，实际是 3 条 |
| 注释里记「当初为什么这样改」 | **narrative comment（叙述性注释）** | `resources.js` 写「早期这里是无条件缓存……排查一次要花很久」 |
| 术语表在两处维护 | **SSOT 破坏** | `glossary.json` 与 playbook 表格各有一份，禁用译法清单已不一致 |

这些都属于 **accidental complexity（偶然复杂度）**：不是问题本身难，而是组织方式造成的。

## 决策

### 1. 事实只放在一处

| 事实 | 唯一来源 | 文档里允许怎么写 |
|---|---|---|
| 术语译法、禁用译法 | `data/glossary.json` | playbook 只放**示例**，并注明「完整表用 `action=terms` 查看」 |
| 空白敏感 key、`plain`/`nbsp` 分类 | `data/rules.json` 的 `whitespaceSensitive` / `whitespaceKinds` | 不列举具体 key，只说明「依据是英文原文」与判断方法 |
| 拼接定稿措辞 | `data/rules.json` 的 `concatenated[].rendered` | 用占位符形态举例，不逐字复制全部定稿 |
| 必需 key 清单 | `data/rules.json` 的 `requiredKeys.keys` | 不列举，说明「清单在 rules.json」 |
| 发布链路红线 | `data/rules.json` 的 `release` + `templates/release.yml` | 只讲判定规则与后果 |

**理由**：文档里的清单无法被测试保护，一旦 `rules.json` 变了就会静默过期。凡是有机器校验的清单，文档不应复述其内容。

### 2. 注释只写 prescriptive（规定性）与 rationale（依据性）

- 留下：「必须写 `android/gradlew`，因为 make 先 `cd android`」
- 留下：「英文原文是 `&#160;`，故中文同用，防止折行拆开链接」
- 迁出：「早期这里无条件缓存，结果排查了一下午」

判别口诀：「所以现在是……」→ 留；「当初我以为……结果……」→ 迁到 ADR。

### 3. 叙述性内容迁到 ADR，不删除

每个决策一个文件，固定三段式（背景 / 决策 / 后果），**只增不改**；决策被取代时新增一条并在旧条目标注 supersedes 关系。

## 后果

- 文档不再提供「完整清单」，读者需要跑 `action=terms` 或看 `rules.json`。这是有意的：可执行的事实优于会腐烂的文档；
- 新增 `test/ssot.mjs` 把「文档不得复述 rules.json 清单」编码为回归护栏，违反即红；
- 叙述迁出后代码注释变短，但「为什么」仍可追溯（ADR 链接保留在注释里）。
