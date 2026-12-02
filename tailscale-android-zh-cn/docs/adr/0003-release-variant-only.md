# ADR：交付物必须是 release 变体

- 状态：已采纳（supersedes：`0002-exec-bit-chmod-guard.md`）
- 适用位置：`templates/release.yml`、`lib/release.js`、`lib/ci.js`、`data/rules.json` 的 `release`
- 守卫用例：`test/release.mjs`、`test/ci.mjs`

## 背景

旧版插件用 `make tailscale-debug.apk` 出包，并把这个选择当成「体积权衡」：

> 做法二（体积最小）：切 release 变体，约 15–25 MB，但需要签名配置且 `make release` 产出的是 `.aab`，
> 工作量明显更大。
> 💡 debug 包本来就不能上架商店，体积对自用只是下载/传输不便。**先用做法一。**

「先用 debug」这个结论是错的。基于 debug 变体交付的 APK 有两个用户可见缺陷：

1. **设置页多出「MDM settings」菜单**，全英文、点进去也改不了。
   成因是 `SettingsView.kt` 中 `if (state.isDebugBuild) { … ListItemText(R.string.mdm_settings …) }`，
   而 `isDebugBuild = BuildConfig.DEBUG` 只在 debug 变体为真。

2. **能连上、能 ping，但访问不到同 tailnet 的其他设备**。
   成因是 `android/src/debug/DebugPolicies.kt` 会读取打进 APK 的 `debug_policies.json`，
   命中即**整体替换**真实 MDM 策略（源码注释：*A non-null result replaces the real restrictions
   entirely*）。示例策略里的 `HiddenNetworkDevices`、`ExitNodeAllowLANAccess` 等会直接改变组网行为。
   release 变体在 `android/src/release/DebugPolicies.kt` 是空桩，永远返回 `null`。

这两个缺陷都在「装上去能用」的层面才暴露，而 `check` 是纯文本校验，看不出变体差异。

## 决策

1. 发布链路改为**整份写入** `templates/release.yml`，构建走
   `make gradle-dependencies` → `gradlew assembleRelease`；
2. `release-setup` 不再向上游 `android.yml` 文本级插入步骤——那套做法服务于 debug 链路，
   连带产生的 `fix-exec-bit`（改 `.git/index`）与 `fix-chmod-guard`（插 `chmod +x`）一并删除；
3. 在 `lib/ci.js` 与 `lib/release.js` 中把 `tailscale-debug.apk` / `assembleDebug` 判为
   `debug-variant-build`（**error**，不是风格建议）；
4. `bundleRelease` 判为 `aab-not-installable`（`.aab` 不能直接安装）。

## 后果

- 交付包体积大于 debug 包，但功能正确——这是可接受的代价；
- 需要 `signingConfig`：上游原版 `release` 变体**没有** `signingConfig`，`assembleRelease`
  产出的是**未签名** APK，同样装不上。模板与文档都要求显式声明（未配置密钥时回落 debug 密钥）；
- 不再受 Windows 检出丢失可执行位影响（不走 `make go-test` / `fmt-check`），
  因此 `0002` 的 chmod 兜底失去意义，标记废弃。
