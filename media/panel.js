'use strict';

const host = acquireVsCodeApi();
const panes = document.querySelector('.panes');
const splitter = document.getElementById('splitter');
const context = document.getElementById('context');
const relation = document.getElementById('relation');
const indexStatusButton = document.getElementById('index-status');
const backButton = document.getElementById('back');
const forwardButton = document.getElementById('forward');
const pinButton = document.getElementById('pin');
const depth1Button = document.getElementById('depth-1');
const depth2Button = document.getElementById('depth-2');
const fontDecButton = document.getElementById('font-dec');
const fontResetButton = document.getElementById('font-reset');
const fontIncButton = document.getElementById('font-inc');
const filterInput = document.getElementById('rel-filter');

const LOCALE = (() => {
  const l = String(document.documentElement?.dataset?.locale || '').toLowerCase();
  return l === 'zh' || l === 'ja' ? l : 'en';
})();

const I18N = {
  en: {
    groups: {
      incoming: 'Called By', outgoing: 'Calls', references: 'References',
      supertypes: 'Base Types', subtypes: 'Derived Types'
    },
    status: {
      unreported: 'Not returned', unavailable: 'Query failed',
      timeout: 'Timed out', busy: 'Busy',
      'not-applicable': 'N/A in C'
    },
    previewStates: {
      large: 'File is large; preview omitted.',
      blocked: 'Source outside current workspace is not read.',
      busy: 'Waiting for prior preview to finish; refreshing shortly.'
    },
    badges: { definition: 'Def', declaration: 'Decl' },
    outsideWorkspace: 'Source outside current workspace is not read',
    jumpTo: loc => 'Jump to ' + loc,
    pin: 'Pin',
    pinned: 'Pinned',
    pinTitle: 'Pin current symbol (keep Relation Window unchanged on jump)',
    unpinTitle: 'Unpin and resume cursor tracking',
    indexProgress: (i, t) => 'Index ' + i + '/' + t,
    indexProgressTitle: 'Building background workspace index (click to rebuild)',
    indexReady: i => 'Indexed ' + i,
    indexReadyTitle: i => 'Pre-indexed ' + i + ' C/C++ files (click to rebuild)',
    indexIdle: 'Index Ready',
    indexIdleTitle: 'Click to rebuild workspace symbol index',
    idleContext: 'Move the cursor onto a C/C++ function, variable, macro, or type.',
    searchingContext: sym => 'Looking up definitions and declarations for ' + sym + '…',
    noDefsFound: 'Neither the language server nor the pre-index returned definitions or declarations.',
    expandBefore: '↑ Before',
    expandBeforeTitle: 'Expand earlier lines of context',
    expandAfter: '↓ After',
    expandAfterTitle: 'Expand following lines of context',
    openSource: 'Open Source',
    jumpLineTitle: l => 'Jump to line ' + l,
    dblClickJumpLineTitle: l => 'Double-click to jump to line ' + l,
    dblClickJumpTitle: loc => 'Double-click to jump to ' + loc,
    previewClipped: 'Showing source snippet; expand context or open source to view more.',
    previewFallback: 'Source preview unavailable; location can still be opened.',
    limitedDefs: 'Showing a subset of definitions and declarations.',
    refLabel: 'Ref',
    staticRelations: 'Static Relations',
    levelBadge: d => d + '-Lvl',
    indexedBadge: 'Indexed',
    hybridBadge: 'Hybrid Index',
    multipleHierarchies: 'Multiple hierarchy roots returned; showing the first valid root.',
    noMatchingFilter: q => 'No relation nodes matching “' + q + '”.',
    noDrawableRelations: s => 'No drawable relations (' + s + ').',
    graphAria: n => n + ' · Relation Graph',
    filterAll: 'All',
    filterTypes: 'Types',
    drillHint: 'Double-click header to drill down',
    jumpSingleAria: (sub, title, p, ln) => sub + ': ' + title + ', ' + p + ':' + ln,
    jumpCardAria: t => t + ', click to jump, double-click to drill down',
    jumpCardLineAria: (t, l) => t + ' line ' + l,
    idleRelation: 'Waiting for symbol.',
    queryingRelation: sym => 'Querying relations for ' + sym + '…',
    relationFailed: 'Language server could not complete the query.'
  },
  zh: {
    groups: {
      incoming: '被谁调用', outgoing: '调用了谁', references: '引用',
      supertypes: '基类 / 父类型', subtypes: '派生类型'
    },
    status: {
      unreported: '未返回', unavailable: '查询失败',
      timeout: '查询超时', busy: '查询繁忙',
      'not-applicable': 'C 无继承'
    },
    previewStates: {
      large: '文件较大，省略预览。',
      blocked: '未读取当前环境之外的源码。',
      busy: '正在等待前序源码预览完成，稍后自动刷新。'
    },
    badges: { definition: '定义', declaration: '声明' },
    outsideWorkspace: '未读取当前环境之外的源码',
    jumpTo: loc => '跳转到 ' + loc,
    pin: '锁定',
    pinned: '已锁定',
    pinTitle: '锁定当前符号（跳转源码时不刷新面板）',
    unpinTitle: '取消锁定，恢复光标跟随',
    indexProgress: (i, t) => '索引 ' + i + '/' + t,
    indexProgressTitle: '正在后台构建工作区符号索引（点击强制重建）',
    indexReady: i => '索引 ' + i,
    indexReadyTitle: i => '已完成 ' + i + ' 个 C/C++ 文件预索引（点击重建）',
    indexIdle: '索引待命',
    indexIdleTitle: '点击重建项目预索引',
    idleContext: '将光标移到 C/C++ 的函数、变量、宏或类型上。',
    searchingContext: sym => '查找 ' + sym + ' 的定义和声明…',
    noDefsFound: '语言服务与预索引均未返回定义或声明。',
    expandBefore: '↑ 前文',
    expandBeforeTitle: '向上展开更多源码上下文',
    expandAfter: '↓ 后文',
    expandAfterTitle: '向下展开更多源码上下文',
    openSource: '打开源码',
    jumpLineTitle: l => '跳转到第 ' + l + ' 行',
    dblClickJumpLineTitle: l => '双击跳转到第 ' + l + ' 行',
    dblClickJumpTitle: loc => '双击跳转到 ' + loc,
    previewClipped: '仅显示源码片段；可展开后文或打开源码查看完整内容。',
    previewFallback: '源码不可预览，仍可打开位置。',
    limitedDefs: '显示部分定义和声明结果。',
    refLabel: '引用',
    staticRelations: '静态关系',
    levelBadge: d => d + '级',
    indexedBadge: '预索引',
    hybridBadge: '混合索引',
    multipleHierarchies: '语言服务返回多个层级起点，当前显示第一个有效起点。',
    noMatchingFilter: q => '无匹配“' + q + '”的关系节点。',
    noDrawableRelations: s => '没有可绘制的关系（' + s + '）。',
    graphAria: n => n + ' · 关系图',
    filterAll: '全部',
    filterTypes: '继承',
    drillHint: '双击标题下钻分析',
    jumpSingleAria: (sub, title, p, ln) => sub + '：' + title + '，' + p + ':' + ln,
    jumpCardAria: t => t + '，单击跳转，双击下钻',
    jumpCardLineAria: (t, l) => t + ' 第 ' + l + ' 行',
    idleRelation: '等待符号。',
    queryingRelation: sym => '正在查询 ' + sym + ' 的关系…',
    relationFailed: '语言服务未能完成查询。'
  },
  ja: {
    groups: {
      incoming: '呼び出し元', outgoing: '呼び出し先', references: '参照',
      supertypes: '基底型', subtypes: '派生型'
    },
    status: {
      unreported: '未取得', unavailable: 'クエリ失敗',
      timeout: 'タイムアウト', busy: '処理中',
      'not-applicable': 'C 継承なし'
    },
    previewStates: {
      large: 'ファイルが大きいためプレビューを省略しました。',
      blocked: '現在のワークスペース外のソースは読み込みません。',
      busy: '前のプレビューの完了を待っています。まもなく更新されます。'
    },
    badges: { definition: '定義', declaration: '宣言' },
    outsideWorkspace: '現在のワークスペース外のソースは読み込みません',
    jumpTo: loc => loc + ' へ移動',
    pin: '固定',
    pinned: '固定中',
    pinTitle: '現在のシンボルを固定（ジャンプ時にパネルを保持）',
    unpinTitle: '固定を解除してカーソル追従を再開',
    indexProgress: (i, t) => '索引 ' + i + '/' + t,
    indexProgressTitle: 'バックグラウンドでインデックスを構築中（クリックで再構築）',
    indexReady: i => '索引 ' + i,
    indexReadyTitle: i => i + ' 件の C/C++ ファイルをインデックス済み（クリックで再構築）',
    indexIdle: '索引待機',
    indexIdleTitle: 'クリックしてインデックスを再構築',
    idleContext: 'C/C++ の関数、変数、マクロ、または型にカーソルを合わせてください。',
    searchingContext: sym => sym + ' の定義と宣言を検索中…',
    noDefsFound: '言語サーバーとインデックスの双方から定義・宣言を取得できませんでした。',
    expandBefore: '↑ 前を表示',
    expandBeforeTitle: '前のコンテキスト行を展開',
    expandAfter: '↓ 後を表示',
    expandAfterTitle: '後のコンテキスト行を展開',
    openSource: 'ソースを開く',
    jumpLineTitle: l => l + ' 行目へ移動',
    dblClickJumpLineTitle: l => 'ダブルクリックで ' + l + ' 行目へ移動',
    dblClickJumpTitle: loc => 'ダブルクリックで ' + loc + ' へ移動',
    previewClipped: 'スニペットを表示中です。展開または「ソースを開く」で全文を確認できます。',
    previewFallback: 'プレビューを表示できませんが、位置を開くことはできます。',
    limitedDefs: '定義・宣言の一部のみを表示しています。',
    refLabel: '参照',
    staticRelations: '静的関係',
    levelBadge: d => d + '階層',
    indexedBadge: '事前索引',
    hybridBadge: 'ハイブリッド索引',
    multipleHierarchies: '複数のルートが見つかりました。最初の有効なルートを表示しています。',
    noMatchingFilter: q => '「' + q + '」に一致するノードはありません。',
    noDrawableRelations: s => '描画可能な関係がありません（' + s + '）。',
    graphAria: n => n + ' · リレーション図',
    filterAll: 'すべて',
    filterTypes: '継承',
    drillHint: '見出しダブルクリックで深掘り',
    jumpSingleAria: (sub, title, p, ln) => sub + '：' + title + '、' + p + ':' + ln,
    jumpCardAria: t => t + '（クリックで移動、ダブルクリックで深掘り）',
    jumpCardLineAria: (t, l) => t + ' ' + l + ' 行目',
    idleRelation: 'シンボル待機中。',
    queryingRelation: sym => sym + ' の関係を検索中…',
    relationFailed: '言語サーバーがクエリを完了できませんでした。'
  }
};

const T = I18N[LOCALE] || I18N.en;
const GROUPS = T.groups;
const GROUP_KIND_CLASS = {
  incoming: 'kind-call', outgoing: 'kind-call',
  supertypes: 'kind-type', subtypes: 'kind-type',
  references: 'kind-ref'
};
const STATUS = T.status;
const PREVIEW_STATES = T.previewStates;
const BADGES = T.badges;

const CTRL_KEYWORDS = new Set([
  'if', 'else', 'for', 'while', 'do', 'switch', 'case', 'default', 'break',
  'continue', 'return', 'goto', 'try', 'catch', 'throw', 'co_await', 'co_return', 'co_yield'
]);
const DECL_KEYWORDS = new Set([
  'alignas', 'alignof', 'and', 'and_eq', 'asm', 'auto', 'bitand', 'bitor', 'bool',
  'char', 'char8_t', 'char16_t', 'char32_t', 'class', 'compl', 'concept', 'const',
  'consteval', 'constexpr', 'constinit', 'const_cast', 'decltype', 'delete', 'double',
  'dynamic_cast', 'enum', 'explicit', 'export', 'extern', 'false', 'float', 'friend',
  'inline', 'int', 'long', 'mutable', 'namespace', 'new', 'noexcept', 'not', 'not_eq',
  'nullptr', 'operator', 'or', 'or_eq', 'private', 'protected', 'public', 'register',
  'reinterpret_cast', 'requires', 'restrict', 'short', 'signed', 'sizeof', 'static',
  'static_assert', 'static_cast', 'struct', 'template', 'this', 'thread_local',
  'true', 'typedef', 'typeid', 'typename', 'union', 'unsigned', 'using', 'virtual',
  'void', 'volatile', 'wchar_t', 'xor', 'xor_eq', 'override', 'final'
]);
const STD_TYPES = new Set([
  'u8', 'u16', 'u32', 'u64', 's8', 's16', 's32', 's64',
  'uint8', 'uint16', 'uint32', 'uint64', 'sint8', 'sint16', 'sint32', 'sint64',
  'uint8_t', 'uint16_t', 'uint32_t', 'uint64_t', 'int8_t', 'int16_t', 'int32_t', 'int64_t',
  'size_t', 'ssize_t', 'ptrdiff_t', 'uintptr_t', 'intptr_t', 'boolean', 'BOOL', 'BYTE',
  'WORD', 'DWORD', 'Std_ReturnType', 'string', 'wstring', 'vector', 'map', 'set', 'span'
]);

const DEFAULT_FONT_SIZE = 14;
const MIN_FONT_SIZE = 10;
const MAX_FONT_SIZE = 26;
const GROUP_FILTER_KEYS = new Set(['all', 'incoming', 'outgoing', 'references', 'types']);

function clampFontSize(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_FONT_SIZE;
  return Math.max(MIN_FONT_SIZE, Math.min(MAX_FONT_SIZE, Math.round(value)));
}

function normalizeGroupFilter(value) {
  return typeof value === 'string' && GROUP_FILTER_KEYS.has(value) ? value : 'all';
}

const savedState = host.getState() || {};
let splitRatio = typeof savedState.splitRatio === 'number' ? savedState.splitRatio : null;
let depth = savedState.depth === 2 ? 2 : 1;
let fontSize = typeof savedState.fontSize === 'number' ? clampFontSize(savedState.fontSize) : DEFAULT_FONT_SIZE;
let snapshot = { revision: -1 };
let contextCache;
let relationCache;
let filterText = '';
let preferredGroupFilter = normalizeGroupFilter(savedState.groupFilter);
let selectedJumpId = '';

function metrics() {
  const lineSize = Math.max(10, fontSize - 1);
  return {
    headerH: Math.round(fontSize * 1.95),
    lineH: Math.round(lineSize * 1.62),
    singleH: Math.round(fontSize * 2.2),
    padBottom: Math.max(5, Math.round(fontSize * 0.4)),
    vGap: Math.max(10, Math.round(fontSize * 0.75)),
    iconSize: Math.max(7, Math.round(fontSize * 0.52)),
    titleCharW: fontSize * 0.58,
    lineCharW: lineSize * 0.6,
    lineSize
  };
}

function applyFontSize(next, notifyHost = false, redraw = true) {
  fontSize = clampFontSize(next);
  const lineSize = Math.max(10, fontSize - 1);
  const subSize = Math.max(10, fontSize - 3);
  const rootStyle = document.documentElement.style;
  rootStyle.setProperty('--si-font-size', fontSize + 'px');
  rootStyle.setProperty('--si-code-size', fontSize + 'px');
  rootStyle.setProperty('--si-graph-title', fontSize + 'px');
  rootStyle.setProperty('--si-graph-line', lineSize + 'px');
  rootStyle.setProperty('--si-graph-sub', subSize + 'px');
  if (fontResetButton) fontResetButton.textContent = String(fontSize);
  if (fontDecButton) fontDecButton.disabled = fontSize <= MIN_FONT_SIZE;
  if (fontIncButton) fontIncButton.disabled = fontSize >= MAX_FONT_SIZE;
  saveState({ fontSize });
  if (notifyHost) host.postMessage({ type: 'setFontSize', fontSize });
  if (redraw && snapshot.relations?.groups) drawRelation();
}

function saveState(patch) {
  const next = { ...(host.getState() || {}), ...patch };
  host.setState(next);
}

function applyGroupFilter(next, notifyHost = false, redraw = true) {
  const normalized = normalizeGroupFilter(next);
  const changed = normalized !== preferredGroupFilter;
  preferredGroupFilter = normalized;
  saveState({ groupFilter: preferredGroupFilter });
  if (notifyHost) host.postMessage({ type: 'setGroupFilter', groupFilter: preferredGroupFilter });
  if (redraw && snapshot.relations?.groups) drawRelation();
  return changed;
}

function applySplit(ratio) {
  if (!panes) return;
  if (ratio == null) {
    panes.style.gridTemplateColumns = '';
    return;
  }
  const clamped = Math.max(25, Math.min(75, Math.round(ratio * 10) / 10));
  splitRatio = clamped;
  panes.style.gridTemplateColumns = 'minmax(140px, ' + clamped + 'fr) 4px minmax(140px, ' + (100 - clamped) + 'fr)';
}

if (splitRatio !== null) applySplit(splitRatio);

if (splitter && panes) {
  splitter.addEventListener('pointerdown', event => {
    event.preventDefault();
    splitter.classList.add('dragging');
    splitter.setPointerCapture(event.pointerId);
    const onMove = e => {
      const rect = panes.getBoundingClientRect();
      if (rect.width <= 0) return;
      const pct = ((e.clientX - rect.left) / rect.width) * 100;
      applySplit(pct);
    };
    const onUp = () => {
      splitter.classList.remove('dragging');
      splitter.removeEventListener('pointermove', onMove);
      splitter.removeEventListener('pointerup', onUp);
      splitter.removeEventListener('pointercancel', onUp);
      if (splitRatio !== null) saveState({ splitRatio });
    };
    splitter.addEventListener('pointermove', onMove);
    splitter.addEventListener('pointerup', onUp);
    splitter.addEventListener('pointercancel', onUp);
  });
  splitter.addEventListener('dblclick', () => {
    splitRatio = null;
    applySplit(null);
    saveState({ splitRatio: null });
  });
  splitter.addEventListener('keydown', event => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const base = splitRatio ?? 54;
    applySplit(base + (event.key === 'ArrowLeft' ? -2 : 2));
    saveState({ splitRatio });
  });
}

function node(tag, text, className) {
  const el = document.createElement(tag);
  if (text != null) el.textContent = text;
  if (className) el.className = className;
  return el;
}
function message(target, text) {
  const el = node('p', text, 'status');
  target.append(el);
  return el;
}
function clearWebviewSelection() {
  try {
    window.getSelection?.()?.removeAllRanges?.();
  } catch {
    // Ignore environments without Selection API.
  }
}
function jump(id, revision) { host.postMessage({ type: 'open', id, revision }); }
function drillDown(id, revision) { host.postMessage({ type: 'drillDown', id, revision }); }
function jumpLine(id, revision, line) { host.postMessage({ type: 'openLine', id, revision, line }); }
function expandItem(id, revision, direction) { host.postMessage({ type: 'expandContext', id, revision, direction }); }

function jumpButton(item, className) {
  const location = item.path + ':' + item.line;
  const label = item.name || location;
  const button = node('button', null, className);
  button.type = 'button';
  button.disabled = item.navigable === false;
  button.title = button.disabled ? T.outsideWorkspace : T.jumpTo(location);
  button.append(node('span', label, 'label'));
  if (item.name) button.append(node('small', location, 'path'));
  const revision = snapshot.revision;
  button.addEventListener('click', () => jump(item.id, revision));
  return button;
}

function isTypeLike(word) {
  if (STD_TYPES.has(word)) return true;
  if (word.length > 2 && /_(t|T|Type|Cfg|St|Enum|Handle)$/.test(word)) return true;
  return false;
}

function isMacroLike(word) {
  if (word === 'TRUE' || word === 'FALSE' || word === 'NULL' || word === 'EOF') return true;
  return word.length >= 2 && /^[A-Z][A-Z0-9_]+$/.test(word) && /[A-Z]/.test(word);
}

// Tokenize a line into [{ text, cls }] while keeping multi-line /* ... */ comment state.
function tokenizeLine(text, state) {
  const tokens = [];
  const len = text.length;
  let i = 0;

  if (!state.inBlockComment) {
    const pre = /^(\s*#\s*[A-Za-z_][A-Za-z_0-9]*)(.*)$/.exec(text);
    if (pre) {
      tokens.push({ text: pre[1], cls: 'tok-preproc' });
      const rest = pre[2];
      if (rest) {
        if (/^\s*#\s*include\b/.test(pre[1])) {
          const inc = /^(\s*)(<[^>\r\n]+>|"[^"\r\n]+")(.*)$/.exec(rest);
          if (inc) {
            if (inc[1]) tokens.push({ text: inc[1] });
            tokens.push({ text: inc[2], cls: 'tok-string' });
            if (inc[3]) tokens.push(...tokenizeLine(inc[3], state));
            return tokens;
          }
        }
        tokens.push(...tokenizeLine(rest, state));
      }
      return tokens;
    }
  }

  while (i < len) {
    if (state.inBlockComment) {
      const close = text.indexOf('*/', i);
      if (close === -1) {
        tokens.push({ text: text.slice(i), cls: 'tok-comment' });
        break;
      }
      tokens.push({ text: text.slice(i, close + 2), cls: 'tok-comment' });
      state.inBlockComment = false;
      i = close + 2;
      continue;
    }
    const ch = text[i];
    const next = text[i + 1];
    if (ch === '/' && next === '/') {
      tokens.push({ text: text.slice(i), cls: 'tok-comment' });
      break;
    }
    if (ch === '/' && next === '*') {
      state.inBlockComment = true;
      const close = text.indexOf('*/', i + 2);
      if (close === -1) {
        tokens.push({ text: text.slice(i), cls: 'tok-comment' });
        break;
      }
      tokens.push({ text: text.slice(i, close + 2), cls: 'tok-comment' });
      state.inBlockComment = false;
      i = close + 2;
      continue;
    }
    if (ch === '"' || ch === '\'') {
      const quote = ch;
      let j = i + 1;
      while (j < len) {
        if (text[j] === '\\' && j + 1 < len) { j += 2; continue; }
        if (text[j] === quote) { j += 1; break; }
        j += 1;
      }
      tokens.push({ text: text.slice(i, j), cls: 'tok-string' });
      i = j;
      continue;
    }
    if (/\d/.test(ch) || (ch === '.' && /\d/.test(next || ''))) {
      const m = /^(?:0[xXbB][0-9A-Fa-f_']+|(?:\d[\d']*(?:\.\d[\d']*)?|\.\d[\d']*)(?:[eE][+-]?\d+)?[uUlLfF]*)/.exec(text.slice(i));
      if (m) {
        tokens.push({ text: m[0], cls: 'tok-number' });
        i += m[0].length;
        continue;
      }
    }
    if (/[A-Za-z_]/.test(ch)) {
      const m = /^[A-Za-z_][A-Za-z_0-9]*/.exec(text.slice(i));
      const word = m[0];
      const end = i + word.length;
      let k = end;
      while (k < len && /\s/.test(text[k])) k += 1;
      let cls;
      if (CTRL_KEYWORDS.has(word)) cls = 'tok-ctrl';
      else if (DECL_KEYWORDS.has(word)) cls = 'tok-kw';
      else if (text[k] === '(') cls = isMacroLike(word) ? 'tok-macro' : 'tok-fn';
      else if (isMacroLike(word)) cls = 'tok-macro';
      else if (isTypeLike(word)) cls = 'tok-type';
      else cls = 'tok-var';
      tokens.push({ text: word, cls });
      i = end;
      continue;
    }
    let j = i + 1;
    while (j < len && !/[A-Za-z_0-9"'/]/.test(text[j]) && !(text[j] === '.' && /\d/.test(text[j + 1] || ''))) {
      j += 1;
    }
    tokens.push({ text: text.slice(i, j) });
    i = j;
  }
  return tokens;
}

function renderCodeLine(sourceEl, text, highlight, state) {
  if (!text) {
    sourceEl.textContent = ' ';
    return;
  }
  const tokens = tokenizeLine(text, state);
  if (!highlight) {
    for (const tok of tokens) {
      sourceEl.append(tok.cls ? node('span', tok.text, tok.cls) : document.createTextNode(tok.text));
    }
    return;
  }
  const [hStart, hEnd] = highlight;
  const markEl = node('mark', null, 'identifier');
  let markMounted = false;
  let offset = 0;
  for (const tok of tokens) {
    const tStart = offset;
    const tEnd = offset + tok.text.length;
    offset = tEnd;
    if (tEnd <= hStart || tStart >= hEnd) {
      sourceEl.append(tok.cls ? node('span', tok.text, tok.cls) : document.createTextNode(tok.text));
      continue;
    }
    if (tStart < hStart) {
      const part = tok.text.slice(0, hStart - tStart);
      sourceEl.append(tok.cls ? node('span', part, tok.cls) : document.createTextNode(part));
    }
    if (!markMounted) {
      sourceEl.append(markEl);
      markMounted = true;
    }
    const overlap = tok.text.slice(Math.max(0, hStart - tStart), Math.min(tok.text.length, hEnd - tStart));
    markEl.append(tok.cls ? node('span', overlap, tok.cls) : document.createTextNode(overlap));
    if (tEnd > hEnd) {
      const tail = tok.text.slice(hEnd - tStart);
      sourceEl.append(tok.cls ? node('span', tail, tok.cls) : document.createTextNode(tail));
    }
  }
}

function updateToolbar() {
  if (pinButton) {
    const pinned = Boolean(snapshot.pinned);
    pinButton.setAttribute('aria-pressed', String(pinned));
    pinButton.textContent = pinned ? T.pinned : T.pin;
    pinButton.title = pinned ? T.unpinTitle : T.pinTitle;
  }
  if (backButton) backButton.disabled = !snapshot.canBack;
  if (forwardButton) forwardButton.disabled = !snapshot.canForward;
  const activeDepth = snapshot.depth === 2 ? 2 : snapshot.depth === 1 ? 1 : depth;
  if (depth1Button) depth1Button.setAttribute('aria-pressed', String(activeDepth === 1));
  if (depth2Button) depth2Button.setAttribute('aria-pressed', String(activeDepth === 2));
}

function updateIndexStatus(st) {
  if (!indexStatusButton || !st) return;
  indexStatusButton.classList.toggle('indexing', st.state === 'indexing');
  if (st.state === 'indexing') {
    indexStatusButton.textContent = T.indexProgress(st.indexed, st.total);
    indexStatusButton.title = T.indexProgressTitle;
  } else if (st.state === 'ready') {
    indexStatusButton.textContent = T.indexReady(st.indexed);
    indexStatusButton.title = T.indexReadyTitle(st.indexed);
  } else {
    indexStatusButton.textContent = T.indexIdle;
    indexStatusButton.title = T.indexIdleTitle;
  }
}

function drawContext() {
  const result = snapshot.context;
  context.replaceChildren();
  if (snapshot.status === 'idle') return message(context, T.idleContext);
  if (!result) return message(context, T.searchingContext(snapshot.symbol));
  if (!result.items?.length) {
    const providerIssue = Object.values(result.providers || {}).find(state => state !== 'ok');
    return message(context, STATUS[providerIssue] || T.noDefsFound);
  }
  const revision = snapshot.revision;
  result.items.forEach((item, index) => {
    const isNavigable = item.navigable !== false;
    const details = node('details', null, 'preview');
    details.open = index === 0 || (index < 2 && item.kinds.includes('declaration') &&
      !result.items[0].kinds.includes('declaration'));
    if (isNavigable) {
      details.addEventListener('dblclick', event => {
        if (event.button != null && event.button !== 0) return;
        if (event.target?.closest?.('button, summary, .line-no, .code-row')) return;
        event.stopPropagation();
        clearWebviewSelection();
        jump(item.id, revision);
      });
    }
    const summary = node('summary');
    for (const kind of item.kinds) summary.append(node('span', BADGES[kind], 'badge'));
    summary.append(node('span', item.path + ':' + item.line, 'summary-path'));
    details.append(summary);

    const actions = node('div', null, 'preview-actions');
    const expandWrap = node('div', null, 'preview-expand');
    if (item.canExpandBefore) {
      const up = node('button', T.expandBefore, 'expand-btn');
      up.type = 'button';
      up.title = T.expandBeforeTitle;
      up.addEventListener('click', () => expandItem(item.id, revision, 'before'));
      expandWrap.append(up);
    }
    if (item.canExpandAfter) {
      const down = node('button', T.expandAfter, 'expand-btn');
      down.type = 'button';
      down.title = T.expandAfterTitle;
      down.addEventListener('click', () => expandItem(item.id, revision, 'after'));
      expandWrap.append(down);
    }
    const go = jumpButton({ ...item, name: T.openSource }, 'jump');
    actions.append(expandWrap, go);
    details.append(actions);

    if (item.lines) {
      const pre = node('pre', null, 'code');
      if (isNavigable) pre.title = T.dblClickJumpTitle(item.path + ':' + item.line);
      const lexState = { inBlockComment: Boolean(item.startsInBlockComment) };
      for (const line of item.lines) {
        const row = node('span', null, 'code-row' + (line.selected ? ' hit' : '') + (isNavigable ? ' navigable' : ''));
        const lineNo = node('span', line.line, 'line-no' + (isNavigable ? ' clickable' : ''));
        if (isNavigable) {
          lineNo.title = T.jumpLineTitle(line.line);
          lineNo.addEventListener('click', () => jumpLine(item.id, revision, line.line));
          row.title = T.dblClickJumpLineTitle(line.line);
          row.addEventListener('dblclick', event => {
            if (event.button != null && event.button !== 0) return;
            if (event.target?.closest?.('.line-no')) return;
            event.stopPropagation();
            clearWebviewSelection();
            if (line.selected) jump(item.id, revision);
            else jumpLine(item.id, revision, line.line);
          });
        }
        const source = node('span', null, 'source');
        renderCodeLine(source, line.text, line.highlight, lexState);
        row.append(lineNo, source);
        pre.append(row);
      }
      details.append(pre);
      if (item.clipped) details.append(node('p', T.previewClipped, 'status hint'));
    } else {
      const fallback = message(details, PREVIEW_STATES[item.previewState] || STATUS[item.previewState] || T.previewFallback);
      if (isNavigable) fallback.title = T.dblClickJumpTitle(item.path + ':' + item.line);
    }
    context.append(details);
  });
  if (result.limited) message(context, T.limitedDefs);
}

function matchesFilter(item, query) {
  if (!query) return true;
  if ([item.name, item.path, item.scope, item.snippet]
    .some(val => typeof val === 'string' && val.toLowerCase().includes(query))) return true;
  if (Array.isArray(item.occurrences)) {
    return item.occurrences.some(o => ('line ' + o.line).includes(query) ||
      (typeof o.snippet === 'string' && o.snippet.toLowerCase().includes(query)));
  }
  return false;
}

const NS = 'http://www.w3.org/2000/svg';
function svgNode(tag, properties) {
  const element = document.createElementNS(NS, tag);
  for (const [key, value] of Object.entries(properties)) element.setAttribute(key, value);
  return element;
}
function shortLabel(value, limit) { return value.length > limit ? value.slice(0, limit - 1) + '…' : value; }

function cardHeight(card, m = metrics()) {
  const lines = card.lines || [];
  if (lines.length < 2) return m.singleH;
  return m.headerH + 2 + lines.length * m.lineH + m.padBottom;
}

function baseFnName(name) {
  return typeof name === 'string' ? name.split('(')[0].trim() : '';
}

function toCardFromCallOrType(key, item, isChild = false) {
  const locFile = item.path.split(/[\\/]/).pop() + ':' + item.line;
  const title = item.name || locFile;
  const occs = Array.isArray(item.occurrences) && item.occurrences.length >= 2
    ? item.occurrences
    : null;
  const jumpTargetId = !occs && item.occurrences?.length === 1 ? item.occurrences[0].id : item.id;
  const jumpLineNum = !occs && item.occurrences?.length === 1 ? item.occurrences[0].line : item.line;
  const children = !isChild && Array.isArray(item.children)
    ? item.children.map(ch => toCardFromCallOrType(key, ch, true))
    : [];
  return {
    id: item.id,
    jumpId: jumpTargetId,
    key,
    kindClass: GROUP_KIND_CLASS[key] || '',
    title,
    subtitle: GROUPS[key],
    path: item.path,
    line: jumpLineNum,
    navigable: item.navigable !== false,
    lines: occs,
    snippet: item.occurrences?.[0]?.snippet || '',
    children
  };
}

function filterHierarchyItems(items, query, childField) {
  if (!query) return items;
  const matched = [];
  for (const item of items) {
    if (matchesFilter(item, query)) {
      matched.push(item);
    } else if (Array.isArray(item[childField]) && item[childField].length) {
      const subMatches = item[childField].filter(ch => matchesFilter(ch, query));
      if (subMatches.length) matched.push({ ...item, [childField]: subMatches });
    }
  }
  return matched;
}

function buildCardsForGroup(key, items, query) {
  if (key === 'references') {
    const filtered = filterHierarchyItems(items, query, 'scopeChildren');
    const byScope = new Map();
    const result = [];
    for (const item of filtered) {
      if (!item.scopeKey) {
        const locFile = item.path.split(/[\\/]/).pop() + ':' + item.line;
        result.push({
          id: item.id,
          jumpId: item.id,
          key,
          kindClass: 'kind-ref',
          title: locFile,
          subtitle: item.snippet || T.refLabel,
          path: item.path,
          line: item.line,
          navigable: item.navigable !== false,
          lines: null,
          snippet: item.snippet || '',
          children: []
        });
        continue;
      }
      if (!byScope.has(item.scopeKey)) {
        const entry = {
          id: item.id,
          jumpId: item.id,
          key,
          kindClass: 'kind-ref',
          title: item.scope,
          subtitle: T.refLabel,
          path: item.path,
          line: item.line,
          navigable: item.navigable !== false,
          lines: [{ id: item.id, line: item.line, snippet: item.snippet || '' }],
          snippet: item.snippet || '',
          children: Array.isArray(item.scopeChildren)
            ? item.scopeChildren.map(ch => toCardFromCallOrType('incoming', ch, true))
            : []
        };
        byScope.set(item.scopeKey, entry);
        result.push(entry);
      } else {
        const entry = byScope.get(item.scopeKey);
        entry.lines.push({ id: item.id, line: item.line, snippet: item.snippet || '' });
        if (Array.isArray(item.scopeChildren) && !entry.children.length) {
          entry.children = item.scopeChildren.map(ch => toCardFromCallOrType('incoming', ch, true));
        }
      }
    }
    for (const card of result) {
      if (card.lines && card.lines.length === 1) {
        card.lines = null;
      } else if (card.lines) {
        card.lines.sort((a, b) => a.line - b.line);
      }
    }
    return result;
  }

  const filtered = filterHierarchyItems(items, query, 'children');
  return filtered.map(item => toCardFromCallOrType(key, item, false));
}

function drawGraph(result) {
  const head = node('div', null, 'graph-head');
  const titleEl = node('p', result.name + ' · ' + T.staticRelations, 'symbol');
  const currentDepth = result.depth === 2 ? 2 : depth;
  titleEl.append(node('span', T.levelBadge(currentDepth), 'symbol-source'));
  if (result.source === 'index') titleEl.append(node('span', T.indexedBadge, 'symbol-source'));
  else if (result.source === 'hybrid') titleEl.append(node('span', T.hybridBadge, 'symbol-source'));
  head.append(titleEl);
  relation.append(head);
  if (result.multiple) message(relation, T.multipleHierarchies);

  const groups = Object.keys(GROUPS);
  const q = filterText.trim().toLowerCase();

  const cardsByGroup = Object.fromEntries(groups.map(key => [
    key,
    buildCardsForGroup(key, result.groups[key]?.items || [], q)
  ]));

  // Deduplicate references whose enclosing function (in the same file) already appears in incoming calls.
  if (cardsByGroup.incoming.length && cardsByGroup.references.length) {
    const incomingByBase = new Map();
    for (const card of cardsByGroup.incoming) {
      const base = baseFnName(card.title);
      const key = (card.path || '') + '::' + base;
      if (base && !incomingByBase.has(key)) incomingByBase.set(key, card);
    }
    cardsByGroup.references = cardsByGroup.references.filter(refCard => {
      const base = baseFnName(refCard.title);
      const match = base && incomingByBase.get((refCard.path || '') + '::' + base);
      if (!match) return true;
      if ((!match.lines || match.lines.length < 2) && refCard.lines && refCard.lines.length >= 2) {
        match.lines = refCard.lines;
      }
      if (!match.children.length && refCard.children.length) {
        match.children = refCard.children;
      }
      return false;
    });
  }

  const categoryCounts = [
    { key: 'incoming', label: GROUPS.incoming, count: cardsByGroup.incoming.length },
    { key: 'outgoing', label: GROUPS.outgoing, count: cardsByGroup.outgoing.length },
    { key: 'references', label: GROUPS.references, count: cardsByGroup.references.length },
    { key: 'types', label: T.filterTypes, count: cardsByGroup.supertypes.length + cardsByGroup.subtypes.length }
  ];
  const nonEmptyCategories = categoryCounts.filter(c => c.count > 0);
  const hasPreferredCategory = preferredGroupFilter === 'all' ||
    nonEmptyCategories.some(c => c.key === preferredGroupFilter);
  const effectiveGroupFilter = hasPreferredCategory ? preferredGroupFilter : 'all';
  if (nonEmptyCategories.length >= 2) {
    const bar = node('div', null, 'group-filters');
    const totalCount = nonEmptyCategories.reduce((sum, c) => sum + c.count, 0);
    const chipItems = [{ key: 'all', label: T.filterAll, count: totalCount }, ...nonEmptyCategories];
    for (const chip of chipItems) {
      const btn = node('button', chip.label + ' ' + chip.count, 'group-chip');
      btn.type = 'button';
      btn.setAttribute('aria-pressed', String(effectiveGroupFilter === chip.key));
      btn.addEventListener('click', () => {
        applyGroupFilter(chip.key, true, true);
      });
      bar.append(btn);
    }
    head.append(bar);
  }

  const effectiveKeys = effectiveGroupFilter === 'incoming'
    ? ['incoming']
    : effectiveGroupFilter === 'outgoing'
      ? ['outgoing']
      : effectiveGroupFilter === 'references'
        ? ['references']
        : effectiveGroupFilter === 'types'
          ? ['supertypes', 'subtypes']
          : ['incoming', 'outgoing', 'references', 'supertypes', 'subtypes'];
  const allCards = effectiveKeys.flatMap(k => cardsByGroup[k]);

  if (!allCards.length) {
    const emptyMsg = q
      ? T.noMatchingFilter(filterText.trim())
      : T.noDrawableRelations(groups.map(k => GROUPS[k] + ':' + (STATUS[result.groups[k]?.state] || '0')).join(' / '));
    return message(relation, emptyMsg);
  }

  const m = metrics();
  const hasL2 = currentDepth === 2 && allCards.some(c => c.children.length > 0);
  const availWidth = Math.max(260, relation.clientWidth - 16);
  const gap = Math.max(26, Math.round(fontSize * 2));
  const margin = 10;

  const groupPad = Math.max(8, Math.round(m.vGap * 0.9));
  let totalSideH = 0;
  allCards.forEach((c, idx) => {
    const chH = currentDepth === 2 && c.children.length
      ? c.children.reduce((acc, ch, i) => acc + cardHeight(ch, m) + (i ? m.vGap : 0), 0)
      : 0;
    const cardH = cardHeight(c, m);
    const l2Taller = chH > cardH;
    const boxH = l2Taller ? (chH + groupPad * 2) : cardH;
    c._height = cardH;
    c._childrenH = chH;
    c._l2Taller = l2Taller;
    c._subtreeH = boxH;
    totalSideH += boxH + (idx ? m.vGap : 0);
  });

  const svgHeight = Math.max(110, totalSideH + 24);
  const cols = hasL2 ? 3 : 2;
  const minColW = Math.round(fontSize * 12.5);
  const maxColW = Math.round(fontSize * 23);
  const colW = Math.max(minColW, Math.min(maxColW, Math.floor((availWidth - margin * 2 - gap * (cols - 1)) / cols)));
  const rootW = Math.min(Math.round(fontSize * 17), colW);
  const rootX = margin;
  const l1X = rootX + rootW + gap;
  const l1W = colW;
  const l2X = hasL2 ? l1X + l1W + gap : undefined;
  const l2W = colW;
  const totalWidth = Math.max(availWidth, (hasL2 ? l2X + l2W : l1X + l1W) + margin);

  const svg = svgNode('svg', {
    viewBox: '0 0 ' + totalWidth + ' ' + svgHeight,
    width: totalWidth,
    height: svgHeight,
    class: 'graph',
    role: 'group',
    'aria-label': T.graphAria(result.name)
  });
  const defs = svgNode('defs', {});
  const arrow = svgNode('marker', {
    id: 'arrowhead', viewBox: '0 0 10 10', refX: 9, refY: 5,
    markerWidth: 6, markerHeight: 6, orient: 'auto'
  });
  arrow.append(svgNode('path', { d: 'M 0 0 L 10 5 L 0 10 z', class: 'arrowhead' }));
  defs.append(arrow);
  svg.append(defs);

  function drawOrthEdge(ax, ay, bx, by, kindClass, withArrow, isRef) {
    const midX = Math.round((ax + bx) / 2);
    const d = 'M ' + ax + ' ' + ay + ' H ' + midX + ' V ' + by + ' H ' + bx;
    const cls = (isRef ? 'edge reference-edge ' : 'edge ') + (kindClass || '');
    const path = svgNode('path', { d, class: cls.trim() });
    if (withArrow) path.setAttribute('marker-end', 'url(#arrowhead)');
    svg.append(path);
  }

  function renderIcon(x, y, kindClass, isRoot) {
    const cls = isRoot ? 'icon-root' : (kindClass === 'kind-call' ? 'icon-call' : kindClass === 'kind-type' ? 'icon-type' : 'icon-ref');
    return svgNode('rect', { x, y, width: m.iconSize, height: m.iconSize, rx: isRoot ? m.iconSize / 2 : 1.5, class: cls });
  }

  function selectJumpNode(nextId) {
    selectedJumpId = nextId;
    for (const activeEl of relation.querySelectorAll('.graph-card.active, .card-line.active')) {
      activeEl.classList.remove('active');
      if (activeEl.classList.contains('card-line')) {
        const lt = activeEl.querySelector('.line-label');
        if (lt && lt.textContent.startsWith('» ')) {
          lt.textContent = '  ' + lt.textContent.slice(2);
        }
      }
    }
    for (const candidate of relation.querySelectorAll('[data-jump-id]')) {
      if (candidate.getAttribute('data-jump-id') !== nextId) continue;
      if (candidate.classList.contains('card-line')) {
        candidate.classList.add('active');
        const lt = candidate.querySelector('.line-label');
        if (lt && lt.textContent.startsWith('  ')) {
          lt.textContent = '» ' + lt.textContent.slice(2);
        }
      } else if (candidate.classList.contains('card-header') && !candidate.classList.contains('graph-card')) {
        candidate.parentElement?.classList.add('active');
      } else {
        candidate.classList.add('active');
      }
    }
  }

  function attachDrillHandler(el, id, revision) {
    el.addEventListener('dblclick', event => {
      if (event.button != null && event.button !== 0) return;
      event.stopPropagation();
      clearWebviewSelection();
      drillDown(id, revision);
    });
  }

  function renderCard(x, topY, width, card, isRoot = false) {
    const h = isRoot ? m.singleH : cardHeight(card, m);
    const gClass = (isRoot ? 'graph-root' : 'graph-card ' + card.kindClass + (selectedJumpId === card.jumpId ? ' active' : '')).trim();
    const g = svgNode('g', { class: gClass });
    g.append(svgNode('rect', { x, y: topY, width, height: h, rx: 3, class: 'card-bg' }));
    const textOffsetX = 12 + m.iconSize;
    const maxChars = Math.max(10, Math.floor((width - textOffsetX - 6) / m.titleCharW));
    const revision = snapshot.revision;
    const canDrill = !isRoot && card.key !== 'references';

    if (isRoot || !card.lines || card.lines.length < 2) {
      const iconY = topY + Math.round((h - m.iconSize) / 2);
      const textY = topY + Math.round(h / 2 + fontSize * 0.34);
      g.append(renderIcon(x + 8, iconY, card.kindClass, isRoot));
      const t = svgNode('text', { x: x + textOffsetX, y: textY, class: 'title' });
      t.textContent = shortLabel(card.title, maxChars);
      g.append(t);
      const tip = svgNode('title', {});
      tip.textContent = card.title + (card.path ? '\n' + card.path + ':' + card.line : '') +
        (card.snippet ? '\n' + card.snippet : '') + (canDrill ? '\n' + T.drillHint : '');
      g.append(tip);
      if (!isRoot && card.navigable) {
        g.classList.add('card-header');
        g.setAttribute('data-jump-id', card.jumpId);
        g.setAttribute('tabindex', '0');
        g.setAttribute('role', 'button');
        g.setAttribute('aria-label', T.jumpSingleAria(card.subtitle, card.title, card.path, card.line));
        const activate = () => {
          selectJumpNode(card.jumpId);
          jump(card.jumpId, revision);
        };
        g.addEventListener('click', activate);
        if (canDrill) attachDrillHandler(g, card.id, revision);
        g.addEventListener('keydown', e => {
          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); activate(); }
        });
      }
      return g;
    }

    // Multi-line Source Insight function card
    const hdr = svgNode('g', { class: 'card-header' });
    hdr.append(svgNode('rect', { x: x + 1, y: topY + 1, width: width - 2, height: m.headerH - 1, rx: 2, class: 'card-header-bg' }));
    hdr.append(renderIcon(x + 8, topY + Math.round((m.headerH - m.iconSize) / 2), card.kindClass, false));
    const t = svgNode('text', { x: x + textOffsetX, y: topY + Math.round(m.headerH / 2 + fontSize * 0.34), class: 'title' });
    t.textContent = shortLabel(card.title, maxChars);
    hdr.append(t);
    const hdrTip = svgNode('title', {});
    hdrTip.textContent = card.title + '\n' + card.path + ':' + card.line + (canDrill ? '\n' + T.drillHint : '');
    hdr.append(hdrTip);
    if (card.navigable) {
      hdr.setAttribute('data-jump-id', card.id);
      hdr.setAttribute('tabindex', '0');
      hdr.setAttribute('role', 'button');
      hdr.setAttribute('aria-label', T.jumpCardAria(card.title));
      const activateHdr = () => {
        selectJumpNode(card.id);
        jump(card.id, revision);
      };
      hdr.addEventListener('click', activateHdr);
      if (canDrill) attachDrillHandler(hdr, card.id, revision);
      hdr.addEventListener('keydown', e => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); activateHdr(); }
      });
    }
    g.append(hdr);
    g.append(svgNode('line', { x1: x + 2, y1: topY + m.headerH, x2: x + width - 2, y2: topY + m.headerH, class: 'card-divider' }));

    const lineMaxChars = Math.max(10, Math.floor((width - 20) / m.lineCharW));
    const lineTextBaseline = Math.round(m.lineH / 2 + m.lineSize * 0.34);
    card.lines.forEach((entry, idx) => {
      const ly = topY + m.headerH + 2 + idx * m.lineH;
      const isActive = selectedJumpId === entry.id;
      const rowG = svgNode('g', { class: 'card-line' + (isActive ? ' active' : '') });
      rowG.append(svgNode('rect', { x: x + 2, y: ly, width: width - 4, height: m.lineH - 1, rx: 2, class: 'card-line-bg' }));
      const prefix = isActive ? '» ' : '  ';
      const labelTxt = prefix + (idx + 1) + '. line ' + entry.line;
      const lt = svgNode('text', { x: x + 10, y: ly + lineTextBaseline, class: 'line-label' });
      lt.textContent = shortLabel(labelTxt, lineMaxChars);
      rowG.append(lt);
      const tip = svgNode('title', {});
      tip.textContent = card.title + ' · line ' + entry.line + (entry.snippet ? '\n' + entry.snippet : '');
      rowG.append(tip);
      if (card.navigable) {
        rowG.setAttribute('data-jump-id', entry.id);
        rowG.setAttribute('tabindex', '0');
        rowG.setAttribute('role', 'button');
        rowG.setAttribute('aria-label', T.jumpCardLineAria(card.title, entry.line));
        const activateLine = () => {
          selectJumpNode(entry.id);
          jump(entry.id, revision);
        };
        rowG.addEventListener('click', activateLine);
        rowG.addEventListener('keydown', e => {
          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); activateLine(); }
        });
      }
      g.append(rowG);
    });
    return g;
  }

  // Keep root visible near the upper viewport when tree is tall, or vertically centered when short.
  const viewH = Math.max(180, relation.clientHeight - 40);
  const rootTopY = totalSideH > viewH
    ? Math.min(svgHeight - m.singleH - 12, Math.max(16, Math.round(viewH * 0.42 - m.singleH / 2)))
    : Math.round((svgHeight - m.singleH) / 2);
  const rootAnchorY = rootTopY + Math.round(m.singleH / 2);

  let cursorY = Math.round((svgHeight - totalSideH) / 2);
  for (const card of allCards) {
    const subH = card._subtreeH;
    const cardH = card._height;
    const cardTopY = card._l2Taller ? (cursorY + Math.round((subH - cardH) / 2)) : cursorY;
    const cardAnchorY = card._l2Taller
      ? (cardTopY + Math.round(cardH / 2))
      : (cardTopY + Math.round((card.lines?.length >= 2 ? m.headerH : cardH) / 2));

    const isRef = card.key === 'references';
    const pointsToRoot = card.key === 'incoming' || card.key === 'subtypes';
    if (pointsToRoot) {
      drawOrthEdge(l1X, cardAnchorY, rootX + rootW, rootAnchorY, card.kindClass, true, false);
    } else {
      drawOrthEdge(rootX + rootW, rootAnchorY, l1X, cardAnchorY, card.kindClass, !isRef, isRef);
    }

    svg.append(renderCard(l1X, cardTopY, l1W, card, false));

    if (currentDepth === 2 && card.children.length > 0 && l2X !== undefined) {
      let childY = card._l2Taller ? (cursorY + Math.round((subH - card._childrenH) / 2)) : cardTopY;
      for (const child of card.children) {
        const chH = cardHeight(child, m);
        const chAnchorY = (card.children.length === 1 && card._l2Taller)
          ? (childY + Math.round(chH / 2))
          : (childY + Math.round((child.lines?.length >= 2 ? m.headerH : chH) / 2));
        const chIsRef = child.key === 'references';
        if (pointsToRoot || isRef) {
          drawOrthEdge(l2X, chAnchorY, l1X + l1W, cardAnchorY, child.kindClass, !chIsRef, chIsRef);
        } else {
          drawOrthEdge(l1X + l1W, cardAnchorY, l2X, chAnchorY, child.kindClass, !chIsRef, chIsRef);
        }
        svg.append(renderCard(l2X, childY, l2W, child, false));
        childY += chH + m.vGap;
      }
    }
    cursorY += subH + m.vGap;
  }

  svg.append(renderCard(rootX, rootTopY, rootW, { id: 'root', jumpId: 'root', key: 'root', kindClass: '', title: result.name }, true));

  const wrap = node('div', null, 'graph-wrap');
  wrap.append(svg);
  relation.append(wrap);

  const footer = node('div', null, 'graph-footer');
  const summaryParts = groups.map(key => {
    const g = result.groups[key];
    const count = g?.items?.length || 0;
    return GROUPS[key] + ' ' + (count ? (count + (g.limited ? '+' : '')) : (STATUS[g?.state] || '0'));
  });
  footer.append(node('p', summaryParts.join(' · '), 'graph-summary'));
  relation.append(footer);
}

function drawRelation() {
  const prevTop = relation.scrollTop;
  const prevLeft = relation.scrollLeft;
  relation.replaceChildren();
  if (snapshot.status === 'idle') return message(relation, T.idleRelation);
  const result = snapshot.relations;
  if (!result) return message(relation, T.queryingRelation(snapshot.symbol));
  if (!result.groups) return message(relation, T.relationFailed);
  drawGraph(result);
  relation.scrollTop = prevTop;
  relation.scrollLeft = prevLeft;
}

function setDepth(next) {
  const normalized = next === 2 ? 2 : 1;
  depth = normalized;
  saveState({ depth });
  updateToolbar();
  host.postMessage({ type: 'setDepth', depth });
}

if (depth1Button) depth1Button.addEventListener('click', () => setDepth(1));
if (depth2Button) depth2Button.addEventListener('click', () => setDepth(2));
if (fontDecButton) fontDecButton.addEventListener('click', () => applyFontSize(fontSize - 1, true));
if (fontResetButton) fontResetButton.addEventListener('click', () => applyFontSize(DEFAULT_FONT_SIZE, true));
if (fontIncButton) fontIncButton.addEventListener('click', () => applyFontSize(fontSize + 1, true));
window.addEventListener('wheel', event => {
  if (!event.ctrlKey) return;
  event.preventDefault();
  applyFontSize(fontSize + (event.deltaY < 0 ? 1 : -1), true);
}, { passive: false });
if (filterInput) {
  filterInput.addEventListener('input', () => {
    filterText = filterInput.value;
    drawRelation();
  });
}
document.getElementById('refresh').addEventListener('click', () => host.postMessage({ type: 'refresh' }));
if (indexStatusButton) indexStatusButton.addEventListener('click', () => host.postMessage({ type: 'rebuildIndex' }));
if (pinButton) pinButton.addEventListener('click', () => host.postMessage({ type: 'togglePin' }));
if (context) {
  context.addEventListener('dblclick', event => {
    if (event.button != null && event.button !== 0) return;
    if (event.target !== context) return;
    const firstNavigable = snapshot.context?.items?.find(item => item.navigable !== false);
    if (!firstNavigable) return;
    clearWebviewSelection();
    jump(firstNavigable.id, snapshot.revision);
  });
}
if (backButton) backButton.addEventListener('click', () => host.postMessage({ type: 'history', direction: 'back' }));
if (forwardButton) forwardButton.addEventListener('click', () => host.postMessage({ type: 'history', direction: 'forward' }));

window.addEventListener('message', event => {
  const incoming = event.data;
  if (!incoming) return;
  if (incoming.type === 'fontSize') {
    if (typeof incoming.fontSize === 'number') applyFontSize(incoming.fontSize, false);
    return;
  }
  if (incoming.type === 'groupFilter') {
    if (typeof incoming.groupFilter === 'string' && GROUP_FILTER_KEYS.has(incoming.groupFilter)) {
      const changed = applyGroupFilter(incoming.groupFilter, false, false);
      if (changed && snapshot.relations?.groups) drawRelation();
    }
    return;
  }
  if (incoming.type === 'indexStatus') {
    updateIndexStatus(incoming);
    return;
  }
  if (incoming.type !== 'snapshot' || incoming.revision < snapshot.revision) return;
  const newRevision = incoming.revision !== snapshot.revision;
  const hasSymbolId = typeof incoming.symbolId === 'string' && typeof snapshot.symbolId === 'string';
  const newSymbol = hasSymbolId
    ? incoming.symbolId !== snapshot.symbolId
    : (newRevision && incoming.symbol !== snapshot.symbol);
  if (newSymbol) {
    filterText = '';
    selectedJumpId = '';
    if (filterInput) filterInput.value = '';
  }
  if (incoming.depth === 1 || incoming.depth === 2) {
    depth = incoming.depth;
    saveState({ depth });
  }
  let fontChanged = false;
  if (typeof incoming.fontSize === 'number' && clampFontSize(incoming.fontSize) !== fontSize) {
    applyFontSize(incoming.fontSize, false, false);
    fontChanged = true;
  }
  const nextContext = incoming.context ? JSON.stringify(incoming.context) : '';
  const nextRelations = incoming.relations ? JSON.stringify(incoming.relations) : '';
  snapshot = incoming;
  updateToolbar();
  if (newSymbol || nextContext !== contextCache) {
    contextCache = nextContext;
    drawContext();
    if (newSymbol) context.scrollTop = 0;
  }
  if (newSymbol || fontChanged || nextRelations !== relationCache) {
    relationCache = nextRelations;
    drawRelation();
    if (newSymbol) relation.scrollTop = 0;
  }
});

let resizeFrame;
function scheduleGraphRedraw() {
  if (resizeFrame) return;
  resizeFrame = requestAnimationFrame(() => {
    resizeFrame = undefined;
    if (snapshot.relations?.groups) drawRelation();
  });
}
if (typeof ResizeObserver === 'function' && relation) {
  new ResizeObserver(scheduleGraphRedraw).observe(relation);
} else {
  window.addEventListener('resize', scheduleGraphRedraw);
}

applyFontSize(fontSize, false);
updateToolbar();
host.postMessage({ type: 'ready', depth, groupFilter: preferredGroupFilter });
