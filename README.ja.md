<div align="center">

# Source Insight Panels

**C/C++ 向け Source Insight 4.0 風 Context Window と 1〜2 階層 Relation Graph を VS Code 下部パネルに統合**

[English](README.md) · [简体中文](README.zh-CN.md) · [日本語](README.ja.md)

[![CI](https://github.com/pang123hui/source-insight-panels/actions/workflows/ci.yml/badge.svg)](https://github.com/pang123hui/source-insight-panels/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/pang123hui/source-insight-panels)](https://github.com/pang123hui/source-insight-panels/releases)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![VS Code Engine](https://img.shields.io/badge/VS%20Code-%5E1.90.0-007ACC.svg)](https://code.visualstudio.com/)

</div>

VS Code の下部パネルでカーソルに追従する **Context Window（左）** と **Relation Window（右）** を提供します。ランタイム依存パッケージなし・テレメトリなし・ネットワーク通信なし。純粋な Node.js バックグラウンド事前インデックスと Microsoft C/C++ / `clangd` のハイブリッド動作により、大規模な C/C++ プロジェクトでも即座に応答します。

---

## スクリーンショット

### Dark+ 全体ビュー — Context シンタックスハイライト + Relation グラフ
![Overview Dark](docs/images/overview-dark.png)

### 2 階層直交ツリーとクリック可能な複数行カード
![Relation Depth 2 Dark](docs/images/relation-depth2-dark.png)

### Light+ テーマ対応
![Overview Light](docs/images/overview-light.png)

---

## 主な機能

- **Context Window（左ペイン）**
  - C/C++ の関数、変数、マクロ、構造体、型にカーソルを置くと、定義と宣言のスニペットを即座に表示。
  - 複数行 `/* ... */` コメントの状態引き継ぎを含む **Dark+ / Light+ シンタックスハイライト**。
  - `↑ 前を表示` / `↓ 後を表示`（最大 120 行）、行番号クリックでの精密ジャンプ、ソース行またはプレビュー領域の**左ダブルクリック**でメインエディターへ直接ジャンプ、**固定（Pin）**、閲覧履歴（`←` / `→`）をサポート。
- **Relation Window（右ペイン）**
  - **Source Insight 4.0 スタイルの左→右直交ツリー**で呼び出し元・呼び出し先・参照・C++ 継承関係を表示。
  - **複数行参照カード**：同一関数内の複数箇所の呼び出し／参照を `1. line XXX`、`2. line YYY` として縦に並べ、各行から直接ジャンプ（選択行に `»` マーク表示）。
  - **状態保持ジャンプ＆ダブルクリック深掘り**：カードや行をクリックしてエディター側へジャンプしても Relation Window とスクロール位置は維持され、呼び出し／継承カード見出しのダブルクリックでそのシンボルを新しいルートとして再展開できます（`←` / `→` 履歴に記録）。
  - **1階層 / 2階層 切り替え＆カテゴリ絞り込み**：固定ヘッダーのカテゴリフィルター（すべて / 呼び出し元 / 呼び出し先 / 参照 / 継承）および 2 階層目を含むテキスト絞り込みに対応。
- **ハイブリッド事前インデックス & LRU キャッシュ**
  - バックグラウンドでワークスペースの C/C++ ファイルをインデックス化し（`sourceInsightPanels.preIndex`）、64 件のメモリ LRU キャッシュと組み合わせて 40 ms で初期応答を返します。
- **3 言語対応 & カスタマイズ**
  - VS Code の表示言語に応じて **English / 简体中文 / 日本語** を自動切り替え。
  - ドラッグ可能なスプリッター、`A-` / `14` / `A+`・`Ctrl+ホイール` によるフォントサイズ調整に対応。

---

## インストール

### 方法 1: VSIX からインストール（推奨）
1. [GitHub Releases](https://github.com/pang123hui/source-insight-panels/releases) から `source-insight-panels-1.1.2.vsix` をダウンロードします。
2. VS Code の拡張機能ビュー右上 `...` → **VSIX からのインストール…**、または以下のコマンドを実行します：
   ```bash
   code --install-extension source-insight-panels-1.1.2.vsix
   ```

### 方法 2: ソースからビルド
Node.js 18 以上が必要です（外部 npm 依存なし）：
```bash
git clone https://github.com/pang123hui/source-insight-panels.git
cd source-insight-panels
npm run check
npm test
npm run pack
code --install-extension dist/source-insight-panels-1.1.2.vsix --force
```

---

## コマンドと設定

| コマンド | 説明 |
| --- | --- |
| `Source Insight: パネルを開く / フォーカス` | 下部の Source Insight パネルを開く／フォーカス |
| `Source Insight: シンボルインデックスを再構築` | バックグラウンドの C/C++ シンボルインデックスを再構築 |
| `Source Insight: 下部パネルの全幅表示を切り替え` | `workbench.panel.alignment` を `justify`（全幅）と `center` で切り替え |

| 設定項目 | 既定値 | 説明 |
| --- | --- | --- |
| `sourceInsightPanels.autoOpen` | `true` | C/C++ ファイルを開いた際、ウィンドウごとに 1 度自動で下部パネルを開く |
| `sourceInsightPanels.preIndex` | `true` | バックグラウンド事前インデックスを有効化する |
| `sourceInsightPanels.fontSize` | `14` | パネル内の基準フォントサイズ（`10`〜`26` px） |

---

## ライセンス

[MIT](LICENSE) © 2026 pang123hui
