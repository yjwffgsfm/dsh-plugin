# ADR：拼接句定稿必须被机器校验

- 状态：已采纳（supersedes：无）
- 适用位置：`lib/review.js`、`data/rules.json` 的 `concatenated`
- 守卫用例：`test/review.mjs`、`test/demo-concat-fail.mjs`

## 背景

界面上的整句常由「prefix + 运行时插入 + suffix」拼成，`data/rules.json` 的
`concatenated[]` 为每组登记了 `rendered`（定稿措辞）与 `style`。

在全量汉化的一次实践中，`rendered` 已登记为 `点击连接加入 <tailnet 名称>`、
`style` 也写明「整句不带句末标点」，但实际译文被写成
「再次连接以与 XXX 中的其他设备通信。」。当时 `check` 报告 0 错误。

原因有两个，都在工具侧：

1. `rendered` / `style` 只被当作注释写入 JSON，没有任何代码读取；
2. `shape: ""` 的语义被理解为「不许以句末标点结尾」，该判定（`forbidTrailing`）
   只在 `parts[]` 显式声明时才生效，组级 `style` 从未被解析。

因此工具绿灯只证明了「空格形态正确」，被误读为「文案正确」。

## 决策

把 `rendered` 从说明文字提升为**可执行断言**：

- `reviewConcatenated()` 用 `parts` 拼出当前译文，与 `rendered` 逐字比对；
- 三类偏差（`concat-rendered` / `concat-punct` / `concat-join`）在 `check` 中计为
  **error**，令 `status` 变为 `invalid`，而非仅作提示；
- 比较前双方把占位符（`%s`、`%1$s`、`<名称>`）折叠为同一记号，空格**不**折叠——
  多一个空格就是界面上多一个空档。

## 后果

- 拼接句的措辞变更必须同时改 `rendered` 与译文，两侧脱节会被立即拦下；
- 代价是 `rendered` 成为需要维护的第二处事实来源。该重复被接受，因为它正是
  被校验的一方——它不是注释，而是断言目标；
- `shape` 与 `style` 不再是两套并行口径：`shape` 只约束空格形态，
  措辞归 `rendered` 管，避免同一条规则在两处各自维护。
