# 最近状态

## 当前已验证
- `npm run check`（含 `scripts/pack-vsix.mjs`）通过。
- `npm test` 34/34 全部通过（涵盖增量索引、`lineSnippets` 去重、`fs.stat` 同步、Relation 分类筛选、2 级子过滤、卡片双击下钻、枚举/类/命名空间解析与 `preIndex` 热切换）。
- `npm run pack` 生成 `dist/source-insight-panels-1.1.0.vsix`（64,820 字节，18 项条目）及 `dist/SHA256SUMS.txt`，并已在本机安装校验 `alex-pang.source-insight-panels@1.1.0`。
- 注：本轮运行 `test/run-vscode-smoke.ps1` 时因本机 VS Code 后台正在执行 Inno Setup 更新（`vscode-updating` 互斥锁）未能启动新测试窗口，待现有 VS Code 窗口重启完成更新后可随时补跑复验。

## 下一步
- 持续迭代功能与维护。
