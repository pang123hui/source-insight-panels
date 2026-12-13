# Source Insight Panels 协作指南

## 范围
- 在 VS Code 原生底部 Panel 内维护 Context Window（左）和 Relation Window（右）。保留用户的面板位置、主题、项目配置与 C/C++ 扩展。
- 以 README.md 的已确认行为为准。源码预览只读；关系来自 VS Code 已启用的语言服务。不得用文本搜索冒充引用、调用或继承。C 的结构体成员可有引用，C 的结构体组合不是 C++ 继承。
- 保持启动轻、默认不扫描工作区、不自动联网、不收集代码或遥测。不得安装全局依赖、发布 Marketplace 或 push，除非用户另行要求。

- 用户已授权为理解和验收本扩展操作 Source Insight / VS Code。默认使用独立测试窗口、配置和合成夹具；确需临时编辑正在使用的文件或项目设置时，先记录原状态，结束只撤回自己的临时变更并比对，若用户同时编辑则保留其改动。新插件项目的交付文件正常保留。

## 开发与验证
- 使用公开 VS Code API；支持 Location、LocationLink、空返回和提供者错误。层级查询用原样的 prepare 返回项，不长期缓存。
- 光标、文档版本或面板可见性变更即时作废旧请求；预览与关系分别交付，限制并发、查询结果和源码预览。未返回不能说没有关系。
- Webview 只加载扩展自身资源，严格 CSP。源码、路径和符号一律作为文本。跳转只用当前快照中来自语言服务的可信位置 ID，不接收 Webview 发来的路径。
- 运行 npm run check 和 npm test；影响 UI 或 provider 时，优先跑隔离 Extension Development Host。验证 A→B 快速切换、跨文件声明/定义、宏与结构体成员引用、调用两个方向、C++ 继承和列表/图形切换。区分模拟 provider、VS Code 原生宿主及实际 C/C++ provider。
- 合成夹具放在 test/fixture；不得把公司真实项目、日志、IDE 状态、生成 VSIX 或用户路径放入 Git。README.md 记录用法和边界；CHANGELOG.md 以 YYYY-MM-DD 和「新增/修复/优化」整理用户可感知变化。RECENT.md 仅保留当前验证和下一步。
