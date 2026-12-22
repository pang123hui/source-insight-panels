# 最近状态

## 当前已验证
- `npm run check`（含 `src/`、`media/`、`scripts/`、`test/`、`test/acceptance/`）全部通过。
- `npm test` 42/42 全部通过（新增覆盖预索引 gzip 紧凑缓存 `v3`、暖启动秒开不闪 `indexing`、0 改动不重写缓存、后台静默增量同步外部增删改、旧版 `v2` 缓存平滑迁移，以及 Relation Window 分类筛选经 `globalState` 跨重启全局持久化与无该分类符号临时回退不丢偏好）。
- `npm run pack` 生成 `dist/source-insight-panels-1.1.3.vsix`（75,171 字节，18 项条目，SHA256 `277a829d6b3dcca878a618fb5f00652eca68ddbb19ff2766bdb8ea3c03f4a298`）及 `dist/SHA256SUMS.txt`。
- 已完成本地 VS Code VSIX 覆盖安装（`source-insight-panels-1.1.3.vsix`）。
- 注：本轮未启动隔离 VS Code Extension Development Host 重跑 `test/run-vscode-smoke.ps1` 与 `test/acceptance/run.ps1 -Ui`。

## 下一步
- 重载本地 VS Code 窗口复测重启秒开缓存与“被谁调用”筛选跨重启记忆效果；确认 GitHub Actions `Release VSIX`（`v1.1.3`）发布产物。
