<div align="center">

# Source Insight Panels

**将经典 Source Insight 4.0 上下文窗口（Context Window）与 1~2 级静态关系图（Relation Window）带入 VS Code**

[English](README.md) · [简体中文](README.zh-CN.md) · [日本語](README.ja.md)

[![CI](https://github.com/pang123hui/source-insight-panels/actions/workflows/ci.yml/badge.svg)](https://github.com/pang123hui/source-insight-panels/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/pang123hui/source-insight-panels)](https://github.com/pang123hui/source-insight-panels/releases)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![VS Code Engine](https://img.shields.io/badge/VS%20Code-%5E1.90.0-007ACC.svg)](https://code.visualstudio.com/)

</div>

面向 C/C++ 开发者的 VS Code 底部双栏面板插件：光标移动到函数、变量、宏、结构体或成员上，无需离开当前编辑器即可即时查看定义/声明源码片段与多层调用关系图。**零运行时依赖、零遥测、不联网**，通过纯 Node 后台预索引与 Microsoft C/C++ / `clangd` 协同提供秒级响应。

---

## 界面截图

### 暗色主题总览 — Context 语法着色 + Relation 静态关系图
![Overview Dark](docs/images/overview-dark.png)

### 2 级正交关系树与函数多行可点击卡片
![Relation Depth 2 Dark](docs/images/relation-depth2-dark.png)

### 亮色主题自适应（Light+）
![Overview Light](docs/images/overview-light.png)

---

## 核心特性

- **左侧 Context Window（上下文窗口）**
  - 光标跟随实时预览当前符号的定义与声明（支持跨文件高亮与 `定义` / `声明` 标签区分）。
  - 完整 **Dark+ / Light+ C/C++ 语法着色**，支持跨预览窗口起点的 `/* ... */` 多行块注释状态计算。
  - 支持 `↑ 前文` / `↓ 后文` 展开（最多 120 行）、点击左侧行号精确跳转、在源码行或预览区**鼠标左键双击**直接跳转主编辑器对应位置、符号**锁定（Pin）**以及历史回溯（`←` / `→`）。
- **右侧 Relation Window（关系窗口）**
  - 复刻 **Source Insight 4.0 从左到右单向正交树形图**：清晰呈现被谁调用、调用了谁、引用以及 C++ 基类/派生继承。
  - **同函数多行引用合并卡片**：同一函数内的多处调用或引用显示为 `1. line XXX`、`2. line YYY`，每行均可独立点击跳转并高亮 `»` 标记。
  - **点查不刷图与双击下钻**：在 Relation Window 单击函数或具体行跳转后，主编辑器跳到对应位置而**右侧关系图与滚动条保持稳定不变**；左键双击调用或继承卡片标题可直接以该节点为新根下钻展开（自动压入 `←` / `→` 历史）。
  - **1 级 / 2 级与快捷过滤**：支持吸顶标题栏分类切换（全部 / 被谁调用 / 调用了谁 / 引用 / 继承）、支持命中 2 级子节点的实时文本过滤，并按文件路径隔离合并去重重复卡片。
- **后台预索引 + LRU 内存缓存**
  - 纯 JavaScript 实现轻量级 C/C++ 工作区后台预索引（`sourceInsightPanels.preIndex`）+ 持久化磁盘缓存 + 64 条 LRU 缓存，实现 40 ms 两阶段极速刷新。
- **高效底部交互体验**
  - 支持命令 `Source Insight: 切换底部面板全宽铺满`，一键切换 `workbench.panel.alignment` 铺满窗口底边。
  - 左右面板默认 `54% / 46%` 分配，支持中间分隔条拖拽与双击复位。
  - 面板字号实时可调（`A-` / `14` / `A+` 按钮、`Ctrl+滚轮` 及 `sourceInsightPanels.fontSize`）。
  - 原生三语界面（简体中文 / English / 日本語），自动跟随 VS Code 显示语言。

---

## 安装方式

### 方式一：下载 VSIX 安装（推荐）
1. 前往 [GitHub Releases](https://github.com/pang123hui/source-insight-panels/releases) 下载 `source-insight-panels-1.1.3.vsix`（可选核对 `SHA256SUMS.txt`）。
2. 在 VS Code 扩展面板点击右上角 `...` → **从 VSIX 安装…**，或执行：
   ```bash
   code --install-extension source-insight-panels-1.1.3.vsix
   ```
3. 打开任意 C/C++ 工作区文件，底部将自动打开 **Source Insight** 面板并保持当前代码编辑焦点。

### 方式二：源码构建与打包
仅需 Node.js 18+（无需任何第三方 npm 依赖）：
```bash
git clone https://github.com/pang123hui/source-insight-panels.git
cd source-insight-panels
npm run check
npm test
npm run pack
code --install-extension dist/source-insight-panels-1.1.3.vsix --force
```

---

## 命令与设置

### 命令列表
| 命令 | 说明 |
| --- | --- |
| `Source Insight: 打开/聚焦面板` | 打开或聚焦底部 Source Insight 面板 |
| `Source Insight: 重建符号索引` | 强制重新扫描工作区 C/C++ 文件构建预索引 |
| `Source Insight: 切换底部面板全宽铺满` | 在 `justify`（全宽）与 `center` 之间切换 `workbench.panel.alignment` |

### 配置项
| 设置项 | 默认值 | 说明 |
| --- | --- | --- |
| `sourceInsightPanels.autoOpen` | `true` | 打开 C/C++ 源码时每个窗口首次自动展开底部 Source Insight 面板 |
| `sourceInsightPanels.preIndex` | `true` | 开启后台 C/C++ 工作区符号预索引以消除点击等待感 |
| `sourceInsightPanels.fontSize` | `14` | Context / Relation 面板基础字号（范围 `10`–`26` px） |

---

## 架构与安全边界

- **严格只读与不透明跳转**：所有源码片段均作为纯文本渲染；点击跳转仅使用扩展侧注册的可信不透明 ID，不接收来自 Webview 的文件路径。
- **严格 CSP**：Webview 启用 `default-src 'none'`，仅允许加载扩展包内置脚本与样式。
- **零联网与跨主机隔离**：绝不读取工作区/同源之外的 UNC 或异地远程路径，无遥测、不自动联网。
- **语言服务与C/C++语义边界**：调用链与 C++ 继承关系由已启用的 `clangd` 或 Microsoft C/C++ 提供，预索引负责瞬时响应与调用/引用补齐；纯 C 结构体组合不会误判为继承。

---

## 验证

- `npm run check`：源码、前端脚本与打包工具语法检查
- `npm test`：运行 42 项单元测试与集成测试（`node --test test/model.test.js`）
- `test/run-vscode-smoke.ps1`：在隔离配置中启动实际 VS Code 扩展宿主进行冒烟验收
- `test/acceptance/run.ps1`：使用真实 `clangd` 验证端到端语言服务与 UI 行为

## 开源协议

[MIT](LICENSE) © 2026 pang123hui
