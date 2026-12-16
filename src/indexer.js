'use strict';

const MAX_INDEX_FILES = 6000;
const MAX_INDEX_FILE_BYTES = 1024 * 1024;
const MAX_CACHE_BYTES = 15 * 1024 * 1024;
const BATCH_SIZE = 16;
const MAX_CONTEXT = 8;
const MAX_GROUP = 60;
const MAX_OCCURRENCES = 30;
const MAX_DEPTH2_PARENTS = 8;
const MAX_DEPTH2_CHILDREN = 4;
const INCLUDE_GLOB = '**/*.{c,h,cpp,hpp,cc,hh,cxx,hxx,inc}';
const EXCLUDE_GLOB = '**/{.git,.svn,.hg,node_modules,dist,out,build,obj,hex,lst,err,Debug,Release}/**';
const CACHE_FILE = 'symbol-index-v2.json';
const CACHE_SCHEMA_VERSION = 2;

const SKIP_WORDS = new Set([
  'alignas', 'alignof', 'and', 'and_eq', 'asm', 'auto', 'bitand', 'bitor', 'bool', 'break',
  'case', 'catch', 'char', 'char8_t', 'char16_t', 'char32_t', 'class', 'compl', 'concept',
  'const', 'consteval', 'constexpr', 'constinit', 'const_cast', 'continue', 'co_await',
  'co_return', 'co_yield', 'decltype', 'default', 'delete', 'do', 'double', 'dynamic_cast',
  'else', 'enum', 'explicit', 'export', 'extern', 'false', 'float', 'for', 'friend', 'goto',
  'if', 'inline', 'int', 'long', 'mutable', 'namespace', 'new', 'noexcept', 'not', 'not_eq',
  'nullptr', 'operator', 'or', 'or_eq', 'private', 'protected', 'public', 'register',
  'reinterpret_cast', 'requires', 'restrict', 'return', 'short', 'signed', 'sizeof', 'static',
  'static_assert', 'static_cast', 'struct', 'switch', 'template', 'this', 'thread_local',
  'throw', 'true', 'try', 'typedef', 'typeid', 'typename', 'union', 'unsigned', 'using',
  'virtual', 'void', 'volatile', 'wchar_t', 'while', 'xor', 'xor_eq',
  'define', 'defined', 'elif', 'elifdef', 'elifndef', 'endif', 'error', 'ifdef', 'ifndef',
  'include', 'pragma', 'undef', 'warning', 'override', 'final', 'NULL'
]);

const CONTROL_WORDS = new Set(['if', 'for', 'while', 'switch', 'catch', 'sizeof', 'typeof', 'alignof', 'return', 'else']);

function bounded(text, limit = 120) {
  return typeof text === 'string' ? (text.length > limit ? text.slice(0, limit - 1) + '…' : text) : '';
}

// Replace comments and string/char literals with spaces while preserving newlines & column offsets.
function sanitizeSource(text) {
  const len = text.length;
  const out = new Array(len);
  let i = 0;
  while (i < len) {
    const ch = text[i];
    const next = text[i + 1];
    if (ch === '/' && next === '/') {
      out[i++] = ' ';
      out[i++] = ' ';
      while (i < len && text[i] !== '\n' && text[i] !== '\r') { out[i++] = ' '; }
      continue;
    }
    if (ch === '/' && next === '*') {
      out[i++] = ' ';
      out[i++] = ' ';
      while (i < len) {
        if (text[i] === '*' && text[i + 1] === '/') {
          out[i++] = ' ';
          out[i++] = ' ';
          break;
        }
        out[i] = (text[i] === '\n' || text[i] === '\r') ? text[i] : ' ';
        i += 1;
      }
      continue;
    }
    if (ch === '"' || ch === '\'') {
      const quote = ch;
      out[i++] = ' ';
      while (i < len) {
        const c = text[i];
        if (c === '\\' && i + 1 < len) {
          out[i] = (c === '\n' || c === '\r') ? c : ' ';
          out[i + 1] = (text[i + 1] === '\n' || text[i + 1] === '\r') ? text[i + 1] : ' ';
          i += 2;
          continue;
        }
        if (c === quote) { out[i++] = ' '; break; }
        if (c === '\n' || c === '\r') { out[i++] = c; break; }
        out[i++] = ' ';
      }
      continue;
    }
    out[i++] = ch;
  }
  return out.join('');
}

function findMatchingParenEnd(text, openIndex) {
  let depth = 0;
  for (let i = openIndex; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '(') depth += 1;
    else if (ch === ')') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function nextNonSpace(text, start) {
  let i = start;
  while (i < text.length && /\s/.test(text[i])) i += 1;
  return i;
}

function lineColAt(lineStarts, index) {
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lineStarts[mid] <= index) lo = mid + 1;
    else hi = mid - 1;
  }
  return { line: hi, col: index - lineStarts[hi] };
}

function parseSource(text, filePath = '') {
  const clean = sanitizeSource(text);
  const rawLines = text.split(/\r?\n/);
  const lineStarts = [0];
  for (let i = 0; i < clean.length; i += 1) {
    if (clean[i] === '\n') lineStarts.push(i + 1);
  }

  const defs = []; // { name, kind: 'definition'|'declaration', line, col, endLine, isFunction, isStatic }
  const scopes = []; // { name, line, col, endLine, isStatic }
  const seenDefs = new Set();
  const headerLines = new Set();

  function addDef(entry) {
    const k = entry.kind + ':' + entry.line + ':' + entry.col + ':' + entry.name;
    if (seenDefs.has(k)) return;
    seenDefs.add(k);
    defs.push(entry);
  }

  // 1. Extract #define macros from sanitized lines (ignoring comments/strings).
  const cleanLines = clean.split(/\r?\n/);
  for (let ln = 0; ln < cleanLines.length; ln += 1) {
    const lineText = cleanLines[ln];
    const m = /^\s*#\s*define\s+([A-Za-z_][A-Za-z_0-9]*)/.exec(lineText);
    if (m) {
      const col = lineText.indexOf(m[1], m[0].indexOf('define') + 6);
      addDef({ name: m[1], kind: 'definition', line: ln, col, endLine: ln, isFunction: false, isStatic: false });
      headerLines.add(ln);
    }
  }

  // 2. Track braces to find functions, enums/enumerators, structs/classes, namespaces, typedefs, and globals.
  const len = clean.length;
  const braceStack = []; // { kind: 'namespace'|'type'|'enum'|'fn'|'other', activeFn?, pendingRecord?, bodyStart? }
  let stmtStart = 0;
  let pendingFn = null;

  const inDeclContainer = () => braceStack.every(f => f.kind === 'namespace' || f.kind === 'type');
  const inGlobalScope = () => braceStack.every(f => f.kind === 'namespace');

  function extractEnumConstants(bodyStart, bodyEnd) {
    let paren = 0;
    let angleOrBrace = 0;
    let chunkStart = bodyStart;
    const flushChunk = chunkEnd => {
      const seg = clean.slice(chunkStart, chunkEnd);
      const eqIdx = seg.indexOf('=');
      const lhs = (eqIdx >= 0 ? seg.slice(0, eqIdx) : seg).trim();
      const m = /^([A-Za-z_][A-Za-z_0-9]*)$/.exec(lhs);
      if (m && !SKIP_WORDS.has(m[1])) {
        const idx = chunkStart + seg.indexOf(m[1]);
        const pos = lineColAt(lineStarts, idx);
        addDef({ name: m[1], kind: 'definition', line: pos.line, col: pos.col, endLine: pos.line, isFunction: false, isStatic: false });
      }
    };
    for (let k = bodyStart; k < bodyEnd; k += 1) {
      const c = clean[k];
      if (c === '(' || c === '[') paren += 1;
      else if ((c === ')' || c === ']') && paren > 0) paren -= 1;
      else if (c === '{') angleOrBrace += 1;
      else if (c === '}' && angleOrBrace > 0) angleOrBrace -= 1;
      else if (c === ',' && paren === 0 && angleOrBrace === 0) {
        flushChunk(k);
        chunkStart = k + 1;
      }
    }
    flushChunk(bodyEnd);
  }

  let i = 0;
  while (i < len) {
    const ch = clean[i];
    if (ch === '#' && (i === 0 || clean[i - 1] === '\n')) {
      while (i < len && clean[i] !== '\n') {
        if (clean[i] === '\\' && clean[i + 1] === '\n') i += 2;
        else if (clean[i] === '\\' && clean[i + 1] === '\r' && clean[i + 2] === '\n') i += 3;
        else i += 1;
      }
      stmtStart = i + 1;
      continue;
    }

    if (ch === '{') {
      if (inDeclContainer()) {
        const header = clean.slice(stmtStart, i);
        const trimmedHeader = header.trim().replace(/^(?:public|private|protected)\s*:\s*/, '');
        if (pendingFn && pendingFn.headerEnd <= i) {
          const bracePos = lineColAt(lineStarts, i);
          const scope = {
            name: pendingFn.name,
            line: pendingFn.line,
            col: pendingFn.col,
            endLine: pendingFn.line,
            openBraceLine: bracePos.line,
            openBraceCol: bracePos.col,
            isStatic: pendingFn.isStatic
          };
          scopes.push(scope);
          addDef({
            name: pendingFn.name,
            kind: 'definition',
            line: pendingFn.line,
            col: pendingFn.col,
            endLine: pendingFn.line,
            isFunction: true,
            isStatic: pendingFn.isStatic
          });
          if (pendingFn.line !== bracePos.line) headerLines.add(pendingFn.line);
          pendingFn = null;
          braceStack.push({ kind: 'fn', activeFn: scope });
        } else if (/\bnamespace(?:\s+[A-Za-z_][A-Za-z_0-9]*(?:::[A-Za-z_][A-Za-z_0-9]*)*)?\s*$/.test(trimmedHeader)) {
          braceStack.push({ kind: 'namespace' });
          stmtStart = i + 1;
        } else {
          const enumRec = /\benum(?:\s+(?:class|struct))?(?:\s+([A-Za-z_][A-Za-z_0-9]*))?(?:\s*:[^{]*)?$/.exec(trimmedHeader);
          if (enumRec && !/=/.test(trimmedHeader)) {
            if (enumRec[1] && !SKIP_WORDS.has(enumRec[1])) {
              const idx = stmtStart + header.lastIndexOf(enumRec[1]);
              const pos = lineColAt(lineStarts, idx);
              addDef({ name: enumRec[1], kind: 'definition', line: pos.line, col: pos.col, endLine: pos.line, isFunction: false, isStatic: false });
            }
            braceStack.push({
              kind: 'enum',
              bodyStart: i + 1,
              pendingRecord: { isTypedef: /\btypedef\b/.test(header) }
            });
          } else {
            const rec = /\b(struct|union|class)\s+([A-Za-z_][A-Za-z_0-9]*)\s*(?::[^{]*)?$/.exec(trimmedHeader);
            if (rec && !SKIP_WORDS.has(rec[2]) && !/=/.test(trimmedHeader)) {
              const idx = stmtStart + header.lastIndexOf(rec[2]);
              const pos = lineColAt(lineStarts, idx);
              addDef({ name: rec[2], kind: 'definition', line: pos.line, col: pos.col, endLine: pos.line, isFunction: false, isStatic: false });
              braceStack.push({ kind: 'type', pendingRecord: { isTypedef: /\btypedef\b/.test(header) } });
              stmtStart = i + 1;
            } else if (/^(?:typedef\s+)?(?:struct|union|class)\b/.test(trimmedHeader)) {
              braceStack.push({ kind: 'type', pendingRecord: { isTypedef: /\btypedef\b/.test(header) } });
              stmtStart = i + 1;
            } else {
              braceStack.push({ kind: 'other' });
            }
          }
        }
      } else {
        braceStack.push({ kind: 'other' });
      }
      i += 1;
      continue;
    }

    if (ch === '}') {
      const frame = braceStack.pop();
      if (frame) {
        const endPos = lineColAt(lineStarts, i);
        if (frame.kind === 'fn' && frame.activeFn) {
          frame.activeFn.endLine = endPos.line;
          const def = defs.find(d => d.isFunction && d.kind === 'definition' && d.line === frame.activeFn.line && d.col === frame.activeFn.col);
          if (def) def.endLine = endPos.line;
        } else if (frame.kind === 'enum') {
          extractEnumConstants(frame.bodyStart, i);
        }
        if (frame.pendingRecord) {
          // Allow trailing typedef name before ';'
          const semiIdx = clean.indexOf(';', i + 1);
          const after = clean.slice(i + 1, semiIdx === -1 ? i + 1 : semiIdx);
          const m = /([A-Za-z_][A-Za-z_0-9]*)\s*$/.exec(after.trim());
          if (m && !SKIP_WORDS.has(m[1])) {
            const nameIdx = i + 1 + after.lastIndexOf(m[1]);
            const pos = lineColAt(lineStarts, nameIdx);
            addDef({ name: m[1], kind: 'definition', line: pos.line, col: pos.col, endLine: pos.line, isFunction: false, isStatic: false });
          }
        }
        if (inDeclContainer()) {
          stmtStart = i + 1;
        }
      }
      i += 1;
      continue;
    }

    if (ch === ';') {
      if (inDeclContainer()) {
        const stmt = clean.slice(stmtStart, i);
        const trimmed = stmt.trim().replace(/^(?:public|private|protected)\s*:\s*/, '');
        if (pendingFn && pendingFn.headerEnd <= i) {
          addDef({
            name: pendingFn.name,
            kind: 'declaration',
            line: pendingFn.line,
            col: pendingFn.col,
            endLine: pendingFn.line,
            isFunction: true,
            isStatic: pendingFn.isStatic
          });
          headerLines.add(pendingFn.line);
          pendingFn = null;
        } else if (trimmed && inGlobalScope()) {
          if (/\btypedef\b/.test(trimmed)) {
            const tm = /([A-Za-z_][A-Za-z_0-9]*)\s*(?:\[[^\]]*\])*\s*$/.exec(trimmed);
            if (tm && !SKIP_WORDS.has(tm[1])) {
              const idx = stmtStart + stmt.lastIndexOf(tm[1]);
              const pos = lineColAt(lineStarts, idx);
              addDef({ name: tm[1], kind: 'definition', line: pos.line, col: pos.col, endLine: pos.line, isFunction: false, isStatic: false });
            }
          } else if (!/[()]/.test(trimmed) || /=/.test(trimmed)) {
            // Top-level variable definition or extern declaration.
            const lhs = trimmed.split('=')[0].trim();
            const vm = /([A-Za-z_][A-Za-z_0-9]*)\s*(?:\[[^\]]*\])*\s*$/.exec(lhs);
            if (vm && !SKIP_WORDS.has(vm[1])) {
              const idx = stmtStart + stmt.indexOf(lhs) + lhs.lastIndexOf(vm[1]);
              const pos = lineColAt(lineStarts, idx);
              const isExtern = /\bextern\b/.test(lhs);
              const isStatic = /\bstatic\b/.test(lhs);
              addDef({
                name: vm[1],
                kind: isExtern ? 'declaration' : 'definition',
                line: pos.line,
                col: pos.col,
                endLine: pos.line,
                isFunction: false,
                isStatic
              });
            }
          }
        }
        stmtStart = i + 1;
      }
      i += 1;
      continue;
    }

    if (inDeclContainer() && ch === '(') {
      // Check if an identifier immediately precedes '('
      const beforeRaw = clean.slice(stmtStart, i).trimEnd();
      const before = beforeRaw.replace(/^(?:public|private|protected)\s*:\s*/, '');
      const accessOffset = beforeRaw.length - before.length;
      const fnMatch = /([A-Za-z_][A-Za-z_0-9]*)\s*$/.exec(before);
      if (fnMatch && !SKIP_WORDS.has(fnMatch[1]) && !CONTROL_WORDS.has(fnMatch[1])) {
        const prefix = before.slice(0, fnMatch.index).trim();
        // Require a return type / qualifier before the function name and avoid assignments / macro invocations without types.
        if (prefix && !/[=;{}]/.test(prefix)) {
          const parenEnd = findMatchingParenEnd(clean, i);
          if (parenEnd !== -1) {
            const afterParen = nextNonSpace(clean, parenEnd + 1);
            const trailing = clean[afterParen];
            // Support optional trailing const / override / noexcept / attributes before { or ;
            const rest = clean.slice(parenEnd + 1, Math.min(len, parenEnd + 80));
            const restMatch = /^\s*(?:const\b|volatile\b|override\b|final\b|noexcept(?:\([^)]*\))?\s*)*([;{])/.exec(rest);
            if (trailing === '{' || trailing === ';' || restMatch) {
              const nameIdx = stmtStart + accessOffset + before.lastIndexOf(fnMatch[1]);
              const pos = lineColAt(lineStarts, nameIdx);
              const isStatic = /\bstatic\b/.test(prefix);
              pendingFn = { name: fnMatch[1], line: pos.line, col: pos.col, isStatic, headerEnd: parenEnd + 1 };
            }
            i = parenEnd + 1;
            continue;
          }
        }
      }
    }

    i += 1;
  }

  // 3. Extract identifier occurrences, enclosing scopes, and calls.
  scopes.sort((a, b) => a.line - b.line || (a.endLine - a.line) - (b.endLine - b.line));
  const maxEnd = new Array(scopes.length);
  for (let s = 0; s < scopes.length; s += 1) {
    maxEnd[s] = s === 0 ? scopes[0].endLine : Math.max(maxEnd[s - 1], scopes[s].endLine);
  }
  const refs = []; // { name, line, col, scopeIdx, isCall }
  const calls = []; // { callerIdx, callee, line, col }
  const lineSnippets = Object.create(null);
  function recordSnippet(line) {
    if (lineSnippets[line] === undefined) {
      lineSnippets[line] = bounded((rawLines[line] || '').trim(), 120);
    }
  }
  const scopeByLine = (line) => {
    if (!scopes.length) return -1;
    let lo = 0;
    let hi = scopes.length - 1;
    let upper = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (scopes[mid].line <= line) {
        upper = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    let best = -1;
    let bestSpan = Infinity;
    for (let s = upper; s >= 0 && line <= maxEnd[s]; s -= 1) {
      const sc = scopes[s];
      if (line >= sc.line && line <= sc.endLine) {
        const span = sc.endLine - sc.line;
        if (span < bestSpan) {
          bestSpan = span;
          best = s;
        }
      }
    }
    return best;
  };

  const ID_RE = /[A-Za-z_][A-Za-z_0-9]*/g;
  let match;
  while ((match = ID_RE.exec(clean)) !== null) {
    const name = match[0];
    if (SKIP_WORDS.has(name)) continue;
    const pos = lineColAt(lineStarts, match.index);
    const scopeIdx = scopeByLine(pos.line);
    const sc = scopeIdx !== -1 ? scopes[scopeIdx] : null;
    const inHeader = headerLines.has(pos.line) ||
      Boolean(sc && pos.line <= sc.openBraceLine && (pos.line < sc.openBraceLine || pos.col <= sc.openBraceCol));
    const after = nextNonSpace(clean, match.index + name.length);
    const isCall = clean[after] === '(' && sc !== null && !inHeader;
    recordSnippet(pos.line);
    refs.push({ name, line: pos.line, col: pos.col, scopeIdx, isCall });
    if (isCall) {
      calls.push({ callerIdx: scopeIdx, callee: name, line: pos.line, col: pos.col });
    }
  }

  return { filePath, defs, scopes, refs, calls, lineSnippets };
}

function createWorkspaceIndexer(vscode, options = {}) {
  const storageUri = options.storageUri;
  const onStatus = typeof options.onStatus === 'function' ? options.onStatus : () => {};
  const onDidUpdate = typeof options.onDidUpdate === 'function' ? options.onDidUpdate : () => {};

  const files = new Map(); // uriStr -> { uri, mtime, size, parsed }
  const defsByName = new Map(); // name -> [{ uri, uriStr, path, line, col, endLine, kind, isFunction, isStatic }]
  const refsByName = new Map(); // name -> [{ uri, uriStr, path, line, col, scopeName, scopeLine, scopeCol, scopeKey, snippet }]
  const outgoingByScope = new Map(); // scopeKey -> Map(calleeName -> { callee, count, line, col, sites })
  const incomingByCallee = new Map(); // calleeName -> [{ uri, uriStr, path, callerName, line, col, count, isStatic, sites }]
  const fileContrib = new Map(); // uriStr -> { defNames: Set, refNames: Set, scopeKeys: Set, calleeNames: Set }

  let version = 0;
  let status = { state: 'idle', indexed: 0, total: 0 };
  let disposed = false;
  let running = false;
  let saveTimer;
  let savePending = false;

  function emitStatus(next) {
    status = next;
    onStatus(status);
  }

  function safeRelPath(uri) {
    try {
      return bounded(vscode.workspace.asRelativePath(uri, true), 320);
    } catch {
      return bounded(uri.path || String(uri), 320);
    }
  }

  function filterOutUri(map, keys, uriStr) {
    for (const k of keys) {
      const list = map.get(k);
      if (!list) continue;
      const kept = list.filter(item => item.uriStr !== uriStr);
      if (kept.length) map.set(k, kept);
      else map.delete(k);
    }
  }

  function removeFileFromMaps(uriStr) {
    const contrib = fileContrib.get(uriStr);
    if (!contrib) return;
    filterOutUri(defsByName, contrib.defNames, uriStr);
    filterOutUri(refsByName, contrib.refNames, uriStr);
    for (const sk of contrib.scopeKeys) outgoingByScope.delete(sk);
    filterOutUri(incomingByCallee, contrib.calleeNames, uriStr);
    fileContrib.delete(uriStr);
  }

  function indexFileIntoMaps(uriStr, entry) {
    const { uri, parsed } = entry;
    const rel = safeRelPath(uri);
    const contrib = {
      defNames: new Set(),
      refNames: new Set(),
      scopeKeys: new Set(),
      calleeNames: new Set()
    };
    const snippetAt = (line, legacy) =>
      (parsed.lineSnippets && parsed.lineSnippets[line] !== undefined ? parsed.lineSnippets[line] : legacy) || '';

    for (const d of parsed.defs) {
      if (!defsByName.has(d.name)) defsByName.set(d.name, []);
      defsByName.get(d.name).push({
        uri, uriStr, path: rel, line: d.line, col: d.col, endLine: d.endLine,
        kind: d.kind, isFunction: d.isFunction, isStatic: d.isStatic
      });
      contrib.defNames.add(d.name);
    }
    for (const r of parsed.refs) {
      if (!refsByName.has(r.name)) refsByName.set(r.name, []);
      const sc = r.scopeIdx >= 0 ? parsed.scopes[r.scopeIdx] : null;
      const scopeKey = sc ? JSON.stringify([uriStr, sc.line, sc.col]) : undefined;
      refsByName.get(r.name).push({
        uri, uriStr, path: rel, line: r.line, col: r.col,
        scopeName: sc?.name, scopeLine: sc?.line, scopeCol: sc?.col, scopeKey,
        snippet: snippetAt(r.line, r.snippet)
      });
      contrib.refNames.add(r.name);
    }
    const perScopeCall = new Map();
    for (const c of parsed.calls) {
      const sc = parsed.scopes[c.callerIdx];
      if (!sc) continue;
      const scopeKey = JSON.stringify([uriStr, sc.line, sc.col]);
      if (!perScopeCall.has(scopeKey)) perScopeCall.set(scopeKey, { sc, map: new Map() });
      const targetMap = perScopeCall.get(scopeKey).map;
      const existing = targetMap.get(c.callee);
      const site = { line: c.line, col: c.col, snippet: snippetAt(c.line, c.snippet) };
      if (existing) {
        existing.count += 1;
        if (existing.sites.length < MAX_OCCURRENCES && !existing.sites.some(s => s.line === site.line && s.col === site.col)) {
          existing.sites.push(site);
        }
      } else {
        targetMap.set(c.callee, { callee: c.callee, count: 1, line: c.line, col: c.col, sites: [site] });
      }
    }
    for (const [scopeKey, { sc, map }] of perScopeCall.entries()) {
      for (const callInfo of map.values()) {
        callInfo.sites.sort((a, b) => a.line - b.line || a.col - b.col);
      }
      outgoingByScope.set(scopeKey, map);
      contrib.scopeKeys.add(scopeKey);
      for (const callInfo of map.values()) {
        if (!incomingByCallee.has(callInfo.callee)) incomingByCallee.set(callInfo.callee, []);
        incomingByCallee.get(callInfo.callee).push({
          uri, uriStr, path: rel, callerName: sc.name,
          line: sc.line, col: sc.col, count: callInfo.count, isStatic: sc.isStatic,
          sites: callInfo.sites
        });
        contrib.calleeNames.add(callInfo.callee);
      }
    }
    fileContrib.set(uriStr, contrib);
  }

  function rebuildInvertedMaps() {
    defsByName.clear();
    refsByName.clear();
    outgoingByScope.clear();
    incomingByCallee.clear();
    fileContrib.clear();

    for (const [uriStr, entry] of files.entries()) {
      indexFileIntoMaps(uriStr, entry);
    }
    version += 1;
  }

  function scheduleSave() {
    if (!storageUri || disposed || typeof vscode.workspace.fs?.writeFile !== 'function') return;
    clearTimeout(saveTimer);
    savePending = true;
    saveTimer = setTimeout(() => {
      saveTimer = undefined;
      savePending = false;
      void persistCache(false);
    }, 3000);
  }

  async function persistCache(allowDisposed = false) {
    if (!storageUri || (disposed && !allowDisposed) || typeof vscode.workspace.fs?.writeFile !== 'function') return;
    try {
      if (typeof vscode.workspace.fs.createDirectory === 'function') {
        await vscode.workspace.fs.createDirectory(storageUri);
      }
      const serialized = {};
      for (const [uriStr, entry] of files.entries()) {
        serialized[uriStr] = {
          mtime: entry.mtime,
          size: entry.size,
          parsed: entry.parsed
        };
      }
      const payload = JSON.stringify({ version: CACHE_SCHEMA_VERSION, files: serialized });
      if (Buffer.byteLength(payload, 'utf8') > MAX_CACHE_BYTES) return;
      const cacheUri = vscode.Uri.joinPath(storageUri, CACHE_FILE);
      await vscode.workspace.fs.writeFile(cacheUri, Buffer.from(payload, 'utf8'));
    } catch {
      // Ignore cache write errors.
    }
  }

  async function loadCache() {
    if (!storageUri || typeof vscode.workspace.fs?.readFile !== 'function') return {};
    try {
      const cacheUri = vscode.Uri.joinPath(storageUri, CACHE_FILE);
      const raw = await vscode.workspace.fs.readFile(cacheUri);
      const data = JSON.parse(Buffer.from(raw).toString('utf8'));
      return data && data.version === CACHE_SCHEMA_VERSION && data.files && typeof data.files === 'object' ? data.files : {};
    } catch {
      return {};
    }
  }

  async function parseOneUri(uri, cachedMap) {
    try {
      const stat = await vscode.workspace.fs.stat(uri);
      if (!stat || stat.size > MAX_INDEX_FILE_BYTES) return;
      const uriStr = uri.toString();
      const cached = cachedMap?.[uriStr];
      if (cached && cached.mtime === stat.mtime && cached.size === stat.size && cached.parsed) {
        files.set(uriStr, { uri, mtime: stat.mtime, size: stat.size, parsed: cached.parsed });
        return;
      }
      const openDoc = vscode.workspace.textDocuments?.find(d => d.uri.toString() === uriStr);
      const text = openDoc ? openDoc.getText() : Buffer.from(await vscode.workspace.fs.readFile(uri)).toString('utf8');
      const parsed = parseSource(text, safeRelPath(uri));
      files.set(uriStr, { uri, mtime: stat.mtime, size: stat.size, parsed });
    } catch {
      // Skip unreadable file.
    }
  }

  async function runIndex(forceRebuild = false) {
    if (disposed || running) return;
    running = true;
    try {
      const uris = await vscode.workspace.findFiles(INCLUDE_GLOB, EXCLUDE_GLOB, MAX_INDEX_FILES);
      if (disposed) return;
      const total = uris.length;
      emitStatus({ state: 'indexing', indexed: 0, total });
      const cachedMap = forceRebuild ? {} : await loadCache();
      if (forceRebuild) files.clear();
      const activeSet = new Set(uris.map(u => u.toString()));
      for (const existing of [...files.keys()]) {
        if (!activeSet.has(existing)) files.delete(existing);
      }
      for (let i = 0; i < uris.length && !disposed; i += BATCH_SIZE) {
        const batch = uris.slice(i, i + BATCH_SIZE);
        await Promise.all(batch.map(uri => parseOneUri(uri, cachedMap)));
        emitStatus({ state: 'indexing', indexed: Math.min(total, i + batch.length), total });
        // Yield to UI/LSP between batches.
        await new Promise(resolve => setTimeout(resolve, 0));
      }
      if (disposed) return;
      rebuildInvertedMaps();
      emitStatus({ state: 'ready', indexed: files.size, total: files.size });
      onDidUpdate();
      scheduleSave();
    } catch {
      emitStatus({ state: 'ready', indexed: files.size, total: files.size });
    } finally {
      running = false;
    }
  }

  function start() { void runIndex(false); }
  function rebuild() { return runIndex(true); }

  function updateDocument(document) {
    if (disposed || !document || !document.uri) return;
    const uriStr = document.uri.toString();
    const text = document.getText();
    const parsed = parseSource(text, safeRelPath(document.uri));
    const prev = files.get(uriStr);
    const entry = { uri: document.uri, mtime: Date.now(), size: Buffer.byteLength(text, 'utf8'), parsed };
    removeFileFromMaps(uriStr);
    files.set(uriStr, entry);
    indexFileIntoMaps(uriStr, entry);
    version += 1;
    if (!prev || prev.parsed.defs.length !== parsed.defs.length || prev.parsed.calls.length !== parsed.calls.length) {
      emitStatus({ state: status.state === 'indexing' ? 'indexing' : 'ready', indexed: files.size, total: Math.max(status.total, files.size) });
    }
    onDidUpdate();
    scheduleSave();
    if (typeof vscode.workspace.fs?.stat === 'function') {
      Promise.resolve(vscode.workspace.fs.stat(document.uri)).then(stat => {
        if (disposed || !stat || files.get(uriStr) !== entry) return;
        entry.mtime = stat.mtime;
        entry.size = stat.size;
        scheduleSave();
      }).catch(() => {});
    }
  }

  async function updateUri(uri) {
    if (disposed || !uri) return;
    const uriStr = uri.toString();
    removeFileFromMaps(uriStr);
    await parseOneUri(uri, null);
    if (disposed) return;
    const entry = files.get(uriStr);
    if (entry) indexFileIntoMaps(uriStr, entry);
    version += 1;
    emitStatus({ state: status.state === 'indexing' ? 'indexing' : 'ready', indexed: files.size, total: Math.max(status.total, files.size) });
    onDidUpdate();
    scheduleSave();
  }

  function removeUri(uri) {
    if (disposed || !uri) return;
    const uriStr = uri.toString();
    if (files.delete(uriStr)) {
      removeFileFromMaps(uriStr);
      version += 1;
      emitStatus({ state: status.state === 'indexing' ? 'indexing' : 'ready', indexed: files.size, total: Math.max(0, files.size) });
      onDidUpdate();
      scheduleSave();
    }
  }

  function pickDefinitionsForRequest(request) {
    const entries = defsByName.get(request.symbol) || [];
    if (!entries.length) return [];
    const originStr = request.uri.toString();
    const sameFileStatic = entries.filter(d => d.uriStr === originStr && d.isStatic);
    const pool = sameFileStatic.length ? sameFileStatic : entries;
    // Order: definitions in same file -> other definitions -> declarations in same file -> other declarations.
    return [...pool].sort((a, b) => {
      const score = x => (x.kind === 'definition' ? 0 : 2) + (x.uriStr === originStr ? 0 : 1);
      return score(a) - score(b) || a.line - b.line;
    });
  }

  async function lookupContext(request, previewFn, current = () => true) {
    const raw = pickDefinitionsForRequest(request);
    if (!raw.length) return null;
    const merged = new Map();
    let limited = false;
    for (const d of raw) {
      const key = JSON.stringify([d.uriStr, d.line, d.col]);
      if (merged.has(key)) {
        const prev = merged.get(key);
        if (!prev.kinds.includes(d.kind)) prev.kinds.push(d.kind);
        continue;
      }
      if (merged.size >= MAX_CONTEXT) { limited = true; break; }
      const location = {
        uri: d.uri,
        range: { start: { line: d.line, character: d.col }, end: { line: d.line, character: d.col + request.symbol.length } },
        whole: { start: { line: d.line, character: 0 }, end: { line: d.endLine, character: 0 } }
      };
      merged.set(key, { location, kinds: [d.kind] });
    }
    const items = [];
    for (const row of merged.values()) {
      if (!current()) break;
      const previewResult = await previewFn(row.location, request, current);
      items.push({
        ...row,
        navigable: true,
        path: safeRelPath(row.location.uri),
        ...previewResult
      });
    }
    return {
      items,
      limited,
      source: 'index',
      providers: { definition: 'ok', declaration: 'ok' }
    };
  }

  function buildOccurrences(uri, sites, nameLen) {
    if (!Array.isArray(sites) || !sites.length) return undefined;
    return sites.slice(0, MAX_OCCURRENCES).map(s => ({
      location: {
        uri,
        range: { start: { line: s.line, character: s.col }, end: { line: s.line, character: s.col + nameLen } },
        whole: { start: { line: s.line, character: s.col }, end: { line: s.line, character: s.col + nameLen } }
      },
      line: s.line + 1,
      snippet: s.snippet || ''
    }));
  }

  function buildIncomingNodes(calleeName, limit, excludeNames, originUriStr, sameFileStaticOnly) {
    const callers = incomingByCallee.get(calleeName) || [];
    const seen = new Set();
    const out = [];
    for (const c of callers) {
      if (sameFileStaticOnly && c.uriStr !== originUriStr) continue;
      if (excludeNames && excludeNames.has(c.callerName)) continue;
      const k = c.uriStr + ':' + c.line + ':' + c.col;
      if (seen.has(k)) continue;
      seen.add(k);
      if (out.length >= limit) break;
      const occurrences = buildOccurrences(c.uri, c.sites, calleeName.length);
      out.push({
        location: {
          uri: c.uri,
          range: { start: { line: c.line, character: c.col }, end: { line: c.line, character: c.col + c.callerName.length } },
          whole: { start: { line: c.line, character: c.col }, end: { line: c.line, character: c.col + c.callerName.length } }
        },
        name: c.callerName,
        navigable: true,
        path: c.path,
        ...(c.count > 1 ? { callCount: c.count } : {}),
        ...(occurrences ? { occurrences } : {})
      });
    }
    return out;
  }

  function buildOutgoingNodes(fnDef, limit, excludeNames) {
    if (!fnDef) return [];
    const scopeKey = JSON.stringify([fnDef.uriStr, fnDef.line, fnDef.col]);
    const outMap = outgoingByScope.get(scopeKey);
    if (!outMap) return [];
    const out = [];
    for (const info of outMap.values()) {
      if (excludeNames && excludeNames.has(info.callee)) continue;
      const calleeDefs = defsByName.get(info.callee) || [];
      const calleeFn = calleeDefs.find(d => d.isFunction && d.kind === 'definition') || calleeDefs.find(d => d.isFunction);
      if (!calleeFn) continue;
      if (out.length >= limit) break;
      const occurrences = buildOccurrences(fnDef.uri, info.sites, info.callee.length);
      out.push({
        location: {
          uri: calleeFn.uri,
          range: { start: { line: calleeFn.line, character: calleeFn.col }, end: { line: calleeFn.line, character: calleeFn.col + info.callee.length } },
          whole: { start: { line: calleeFn.line, character: calleeFn.col }, end: { line: calleeFn.line, character: calleeFn.col + info.callee.length } }
        },
        name: info.callee,
        navigable: true,
        path: calleeFn.path,
        ...(info.count > 1 ? { callCount: info.count } : {}),
        ...(occurrences ? { occurrences } : {})
      });
    }
    return out;
  }

  function lookupRelations(request, depth = 1) {
    const symbol = request.symbol;
    const targetDepth = depth === 2 ? 2 : 1;
    const originStr = request.uri.toString();
    const defs = pickDefinitionsForRequest(request);
    const fnDefs = defs.filter(d => d.isFunction);
    const isKnownFunction = fnDefs.length > 0;

    // 1. References
    const rawRefs = refsByName.get(symbol) || [];
    const sameFileStatic = defs.some(d => d.uriStr === originStr && d.isStatic);
    const filteredRefs = sameFileStatic ? rawRefs.filter(r => r.uriStr === originStr) : rawRefs;
    const refItems = filteredRefs.slice(0, MAX_GROUP).map(r => ({
      location: {
        uri: r.uri,
        range: { start: { line: r.line, character: r.col }, end: { line: r.line, character: r.col + symbol.length } },
        whole: { start: { line: r.line, character: r.col }, end: { line: r.line, character: r.col + symbol.length } }
      },
      name: '',
      navigable: true,
      path: r.path,
      snippet: r.snippet,
      ...(r.scopeKey ? { scope: r.scopeName, scopeKey: r.scopeKey } : {})
    }));

    if (targetDepth === 2 && refItems.length > 0) {
      const seenScopes = new Set();
      for (const item of refItems) {
        if (!item.scopeKey || !item.scope || seenScopes.has(item.scopeKey)) continue;
        if (seenScopes.size >= MAX_DEPTH2_PARENTS) break;
        seenScopes.add(item.scopeKey);
        const exclude = new Set([symbol, item.scope]);
        const children = buildIncomingNodes(item.scope, MAX_DEPTH2_CHILDREN, exclude, originStr, false);
        if (children.length) item.scopeChildren = children;
      }
    }

    // 2. Incoming & Outgoing calls (strictly gated on confirmed functions!)
    let incomingItems = [];
    let outgoingItems = [];
    if (isKnownFunction) {
      incomingItems = buildIncomingNodes(symbol, MAX_GROUP, null, originStr, sameFileStatic);
      const targetDef = fnDefs.find(d => d.kind === 'definition') || fnDefs[0];
      outgoingItems = buildOutgoingNodes(targetDef, MAX_GROUP, null);

      if (targetDepth === 2) {
        for (const item of incomingItems.slice(0, MAX_DEPTH2_PARENTS)) {
          const exclude = new Set([symbol, item.name]);
          const children = buildIncomingNodes(item.name, MAX_DEPTH2_CHILDREN, exclude, originStr, false);
          if (children.length) item.children = children;
        }
        for (const item of outgoingItems.slice(0, MAX_DEPTH2_PARENTS)) {
          const exclude = new Set([symbol, item.name]);
          const childDefs = defsByName.get(item.name) || [];
          const childFn = childDefs.find(d => d.isFunction && d.kind === 'definition') || childDefs.find(d => d.isFunction);
          const children = buildOutgoingNodes(childFn, MAX_DEPTH2_CHILDREN, exclude);
          if (children.length) item.children = children;
        }
      }
    }

    if (!refItems.length && !incomingItems.length && !outgoingItems.length) return null;
    return {
      name: symbol,
      multiple: false,
      source: 'index',
      groups: {
        incoming: { state: isKnownFunction ? 'ok' : 'unreported', limited: false, items: incomingItems },
        outgoing: { state: isKnownFunction ? 'ok' : 'unreported', limited: false, items: outgoingItems },
        references: { state: 'ok', limited: filteredRefs.length > MAX_GROUP, items: refItems },
        supertypes: { state: request.languageId === 'c' ? 'not-applicable' : 'unreported', limited: false, items: [] },
        subtypes: { state: request.languageId === 'c' ? 'not-applicable' : 'unreported', limited: false, items: [] }
      }
    };
  }

  return {
    start,
    rebuild,
    updateDocument,
    updateUri,
    removeUri,
    lookupContext,
    lookupRelations,
    getStatus() { return status; },
    getVersion() { return version; },
    dispose() {
      disposed = true;
      clearTimeout(saveTimer);
      saveTimer = undefined;
      if (savePending) {
        savePending = false;
        void persistCache(true);
      }
    }
  };
}

module.exports = { createWorkspaceIndexer, parseSource, sanitizeSource };
