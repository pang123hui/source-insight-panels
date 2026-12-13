# 最近状态

## 当前已验证
- `npm run check`（含 `scripts/pack-vsix.mjs`）通过。
- `npm test` 27/27 全部通过（含 `detectLocale` 三语 Webview 适配测试）。
- `test/run-vscode-smoke.ps1` 在隔离 VS Code 1.150.0 扩展宿主通过 7/7 项冒烟检查。
- `npm run pack` 生成 `dist/source-insight-panels-1.0.0.vsix`（60,062 字节，18 项条目）及 `dist/SHA256SUMS.txt`，并已安装验证本机 `alex-pang.source-insight-panels@1.0.0`。

## 下一步
- 完成 GitHub 首个公开发布（`main` 分支与 `v1.0.0` Release）。
