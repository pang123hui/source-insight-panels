# 最近状态

## 当前已验证
- `npm run check`（含 `scripts/pack-vsix.mjs`）通过。
- `npm test` 28/28 全部通过（含 Context Window 左键双击跳转单元测试）。
- `test/run-vscode-smoke.ps1` 在隔离 VS Code 1.150.0 扩展宿主通过 7/7 项冒烟检查。
- `npm run pack` 生成 `dist/source-insight-panels-1.0.0.vsix`（60,985 字节，18 项条目）及 `dist/SHA256SUMS.txt`，并已覆盖安装本机 `alex-pang.source-insight-panels@1.0.0`。

## 下一步
- 按需发布下一版本（如 `v1.0.1`）或继续迭代功能。
