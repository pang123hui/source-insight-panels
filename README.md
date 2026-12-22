<div align="center">

# Source Insight Panels

**Bring classic Source Insight 4.0 Context Window & 1–2 Level Relation Graph to VS Code for C/C++**

[English](README.md) · [简体中文](README.zh-CN.md) · [日本語](README.ja.md)

[![CI](https://github.com/pang123hui/source-insight-panels/actions/workflows/ci.yml/badge.svg)](https://github.com/pang123hui/source-insight-panels/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/pang123hui/source-insight-panels)](https://github.com/pang123hui/source-insight-panels/releases)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![VS Code Engine](https://img.shields.io/badge/VS%20Code-%5E1.90.0-007ACC.svg)](https://code.visualstudio.com/)

</div>

Cursor-following **Context Window** (left) and **Relation Window** (right) inside the VS Code bottom panel—zero telemetry, zero runtime npm dependencies, zero network access, and pure-Node hybrid C/C++ pre-indexing paired with Microsoft C/C++ or `clangd`.

---

## Screenshots

### Dark+ Overview — Syntax-Colored Context + Relation Graph
![Overview Dark](docs/images/overview-dark.png)

### 2-Level Orthogonal Relation Tree & Clickable Multi-Line Cards
![Relation Depth 2 Dark](docs/images/relation-depth2-dark.png)

### Light+ Theme Adaptation
![Overview Light](docs/images/overview-light.png)

---

## Key Features

- **Context Window (Left Pane)**
  - Instant definition and declaration snippet previews as your cursor moves onto C/C++ functions, variables, macros, structs, or types.
  - Full **Dark+ / Light+ C/C++ syntax highlighting** including multi-line `/* ... */` block comments across preview boundaries.
  - Inline **Before / After** expansion (up to 120 lines), exact clickable line numbers, **double-click** on source lines or preview areas to jump directly in the main editor, **Pin** toggle to freeze context during exploration, and back/forward symbol history (`←` / `→`).
- **Relation Window (Right Pane)**
  - Faithful **Source Insight 4.0 left-to-right orthogonal tree graph** showing callers (`incoming`), callees (`outgoing`), references, and C++ inheritance (`supertypes` / `subtypes`).
  - **Multi-line occurrence cards**: multiple call or reference sites inside the same function stack as `1. line XXX`, `2. line YYY`, each independently clickable with an active `»` marker.
  - **Stable navigation & double-click drill-down**: clicking any card header or line jumps the main editor straight to that source location **without wiping or resetting the Relation Window**; double-clicking a call or type card header drills down into that node as the new root (pushed onto `←` / `→` history).
  - **1-Lvl / 2-Lvl depth toggle**, sticky graph header with category filter pills (`All`, `Called By`, `Calls`, `References`, `Types`), live 2-level node/file filtering, and path-safe deduplication of callers vs. references.
- **Instant Hybrid Pre-Indexer + LRU Cache**
  - Pure JavaScript background workspace scanner (`sourceInsightPanels.preIndex`) with persisted cache + 64-entry memory LRU + 40 ms two-phase refresh—delivers instant responses even on large C/C++ codebases while `clangd` or Microsoft C/C++ refines results asynchronously.
- **Ergonomic Bottom Panel Controls**
  - Resizable splitter (`54% / 46%` default, double-click to reset).
  - Live font-size adjustment (`A-` / `14` / `A+` buttons, `Ctrl+Wheel`, or `sourceInsightPanels.fontSize`).
  - Built-in trilingual UI (`English`, `简体中文`, `日本語`) aligned automatically with VS Code's display language.

---

## Installation

### Option 1: Install Pre-Built VSIX (Recommended)
1. Download `source-insight-panels-1.1.3.vsix` (and optionally verify `SHA256SUMS.txt`) from the [GitHub Releases](https://github.com/pang123hui/source-insight-panels/releases) page.
2. In VS Code, open the Extensions view → `...` menu → **Install from VSIX...** (or run in terminal):
   ```bash
   code --install-extension source-insight-panels-1.1.3.vsix
   ```
3. Open any C/C++ workspace. The **Source Insight** panel opens automatically at the bottom once per window while preserving editor focus.

### Option 2: Build from Source
Requires Node.js 18+ (zero external npm dependencies):
```bash
git clone https://github.com/pang123hui/source-insight-panels.git
cd source-insight-panels
npm run check
npm test
npm run pack
code --install-extension dist/source-insight-panels-1.1.3.vsix --force
```

---

## Commands & Settings

### Commands
| Command | Description |
| --- | --- |
| `Source Insight: Focus Panels` | Open or focus the bottom Source Insight panel |
| `Source Insight: Rebuild Symbol Index` | Force rebuild of the background C/C++ workspace symbol index |
| `Source Insight: Toggle Full-Width Bottom Panel` | Toggle `workbench.panel.alignment` between `justify` (full width) and `center` |

### Settings
| Setting | Default | Description |
| --- | --- | --- |
| `sourceInsightPanels.autoOpen` | `true` | Automatically open the Source Insight bottom panel once when opening a C/C++ file |
| `sourceInsightPanels.preIndex` | `true` | Enable background workspace symbol pre-indexing for instant lookup response |
| `sourceInsightPanels.fontSize` | `14` | Base font size (`10`–`26` px) inside Context Window and Relation Window |

---

## Architecture & Security Boundaries

- **Strict Read-Only Preview**: Source snippets are rendered strictly as text; jump navigation resolves exclusively via extension-side opaque IDs registered from trusted provider locations (never arbitrary paths from Webview messages).
- **Strict CSP**: The Webview enforces `default-src 'none'` and only loads local assets bundled inside the extension (`media/panel.css`, `media/panel.js`).
- **Workspace & Host Isolation**: Remote hosts outside the current environment and UNC paths are never read automatically; no telemetry or network requests are ever made.
- **Language Provider Accuracy**: Call/type hierarchies come from VS Code's enabled C/C++ language server (`vscode-clangd` or `ms-vscode.cpptools`), augmented cleanly by local syntax indexing when the provider omits results. Pure C `struct` composition is never mislabeled as C++ inheritance.

---

## Verification

- `npm run check` — Syntax verification across all source, media, and packaging scripts
- `npm test` — 42 unit & integration tests using mocked VS Code hosts (`node --test test/model.test.js`)
- `test/run-vscode-smoke.ps1` — Launches an isolated VS Code Extension Development Host with synthetic fixtures
- `test/acceptance/run.ps1` — Runs end-to-end verification against `clangd` in an isolated VS Code profile

## License

[MIT](LICENSE) © 2026 pang123hui
