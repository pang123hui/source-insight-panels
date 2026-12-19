# 最近状态

## 当前已验证
- `npm run check`（含 `src/`、`media/`、`scripts/`、`test/`、`test/acceptance/`）全部通过。
- `npm test` 38/38 全部通过（新增覆盖 `extern "C"`、C++ 修饰符/纯虚/`default`/`delete`/尾置返回类型、构造函数初始化列表、CRLF/raw string、多变量与 `static`/`extern` 隔离、超大文件淘汰、`rebuild()` 排队、不透明 `symbolId` 与竞态保护、`onDidRenameFiles`、`autoOpener` 重试与并发守卫、`setFontSize` 作用域及同符号保留筛选）。
- `npm run pack` 生成 `dist/source-insight-panels-1.1.1.vsix`（68,171 字节，18 项条目，SHA256 `e199f50cc5d829d3364969f69f0259afb73122a087022e99d1d8057f89700cde`）及 `dist/SHA256SUMS.txt`。
- 已完成两轮独立只读代码审阅并闭环全部高/中危问题（含 `extern struct` 重复定义回归）。
- 注：本轮未启动隔离 VS Code Extension Development Host 重跑 `test/run-vscode-smoke.ps1` 与 `test/acceptance/run.ps1 -Ui`。

## 下一步
- 视需要补跑隔离 VS Code 冒烟与 `clangd` UI 验收（`webview-acceptance.cjs` 已对齐当前选择器）。
