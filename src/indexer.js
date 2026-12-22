'use strict';

const zlib = require('node:zlib');
const { promisify } = require('node:util');
const { readableFrom, normalizeUriKey, safeUri } = require('./model');
const HEADER_EXT_RE = /\.(h|hpp|hh|hxx|inc|cuh)$/i;

const gzipAsync = promisify(zlib.gzip);
const gunzipAsync = promisify(zlib.gunzip);

const MAX_INDEX_FILES = 6000;
const MAX_INDEX_FILE_BYTES = 1024 * 1024;
const MAX_CACHE_BYTES = 50 * 1024 * 1024;
const BATCH_SIZE = 16;
const MAX_CONTEXT = 8;
const MAX_GROUP = 60;
const MAX_OCCURRENCES = 30;
const MAX_DEPTH2_PARENTS = 8;
const MAX_DEPTH2_CHILDREN = 4;
const INCLUDE_GLOB = '**/*.{c,h,cpp,hpp,cc,hh,cxx,hxx,inc,cu,cuh}';
const EXCLUDE_GLOB = '**/{.git,.svn,.hg,node_modules,dist,out,build,obj,hex,lst,err,Debug,Release}/**';
const CACHE_FILE = 'symbol-index-v3.json.gz';
const LEGACY_CACHE_FILE = 'symbol-index-v2.json';
const CACHE_SCHEMA_VERSION = 3;
const LEGACY_CACHE_SCHEMA_VERSION = 2;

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
    if (ch === 'R' && next === '"') {
      const beforeR = text.slice(Math.max(0, i - 2), i);
      const prefixMatch = /(?:^|[^A-Za-z_0-9])(?:u8|[LuU])?$/.exec(beforeR);
      const openParen = prefixMatch ? text.indexOf('(', i + 2) : -1;
      const delim = openParen >= 0 && openParen - (i + 2) <= 16 ? text.slice(i + 2, openParen) : null;
      if (delim !== null && !/[\s\\()"]/.test(delim)) {
        const endMarker = ')' + delim + '"';
        const closeIdx = text.indexOf(endMarker, openParen + 1);
        const stop = closeIdx >= 0 ? closeIdx + endMarker.length : len;
        while (i < stop) {
          out[i] = (text[i] === '\n' || text[i] === '\r') ? text[i] : ' ';
          i += 1;
        }
        continue;
      }
    }
    if (ch === '"' || ch === '\'') {
      const quote = ch;
      out[i++] = ' ';
      while (i < len) {
        const c = text[i];
        if (c === '\\' && i + 1 < len) {
          out[i++] = ' ';
          if (text[i] === '\r' && text[i + 1] === '\n') {
            out[i++] = '\r';
            out[i++] = '\n';
          } else {
            out[i] = (text[i] === '\n' || text[i] === '\r') ? text[i] : ' ';
            i += 1;
          }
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
  const handledVarSemis = new Set();
  let initFlags = null;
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

  function scanTopLevelVarDefs(lhs, baseOffset, inheritedFlags = {}) {
    let paren = 0;
    let bracket = 0;
    let brace = 0;
    let angle = 0;
    let inInit = false;
    let chunkStart = 0;
    const isExtern = Boolean(inheritedFlags.isExtern || /\bextern\b/.test(lhs));
    const isStatic = Boolean(inheritedFlags.isStatic || /\bstatic\b/.test(lhs));
    const flush = chunkEnd => {
      const seg = lhs.slice(chunkStart, chunkEnd);
      const eqIdx = seg.indexOf('=');
      const namePart = (eqIdx >= 0 ? seg.slice(0, eqIdx) : seg).trim();
      if (/[()]/.test(namePart)) return;
      const vm = /([A-Za-z_][A-Za-z_0-9]*)\s*(?:\[[^\]]*\])*\s*$/.exec(namePart);
      if (vm && !SKIP_WORDS.has(vm[1])) {
        const idx = baseOffset + chunkStart + seg.indexOf(namePart) + vm.index;
        const pos = lineColAt(lineStarts, idx);
        addDef({
          name: vm[1],
          kind: (isExtern && eqIdx < 0) ? 'declaration' : 'definition',
          line: pos.line,
          col: pos.col,
          endLine: pos.line,
          isFunction: false,
          isStatic
        });
      }
    };
    for (let k = 0; k < lhs.length; k += 1) {
      const c = lhs[k];
      if (c === '(') paren += 1;
      else if (c === ')' && paren > 0) paren -= 1;
      else if (c === '[') bracket += 1;
      else if (c === ']' && bracket > 0) bracket -= 1;
      else if (c === '{') brace += 1;
      else if (c === '}' && brace > 0) brace -= 1;
      else if (!inInit && c === '<') angle += 1;
      else if (!inInit && c === '>' && angle > 0) angle -= 1;
      else if (c === '=' && paren === 0 && bracket === 0 && brace === 0 && angle === 0) {
        inInit = true;
      } else if (c === ',' && paren === 0 && bracket === 0 && brace === 0 && angle === 0) {
        flush(k);
        chunkStart = k + 1;
        inInit = false;
      }
    }
    flush(lhs.length);
  }

  function advanceFnSuffix(startIdx) {
    let k = startIdx;
    const skipWs = () => { while (k < len && /\s/.test(clean[k])) k += 1; };
    const skipBalanced = (openCh, closeCh) => {
      if (clean[k] !== openCh) return false;
      let depth = 0;
      while (k < len) {
        if (clean[k] === openCh) depth += 1;
        else if (clean[k] === closeCh) {
          depth -= 1;
          if (depth === 0) { k += 1; return true; }
        }
        k += 1;
      }
      return false;
    };
    while (k < len) {
      skipWs();
      const c = clean[k];
      if (c === '{' || c === ';') return k;
      if (c === '=') {
        const spec = /^=\s*(?:0|default|delete)\s*;/.exec(clean.slice(k, k + 32));
        if (spec) return k + spec[0].length - 1;
        return -1;
      }
      if (c === '&') {
        k += clean[k + 1] === '&' ? 2 : 1;
        continue;
      }
      if (c === '-' && clean[k + 1] === '>') {
        k += 2;
        let paren = 0;
        let bracket = 0;
        let angle = 0;
        while (k < len) {
          const ch2 = clean[k];
          if (ch2 === '-' && clean[k + 1] === '>') { k += 2; continue; }
          if (ch2 === '(') paren += 1;
          else if (ch2 === ')' && paren > 0) paren -= 1;
          else if (ch2 === '[') bracket += 1;
          else if (ch2 === ']' && bracket > 0) bracket -= 1;
          else if (ch2 === '<') angle += 1;
          else if (ch2 === '>' && angle > 0) angle -= 1;
          else if (paren === 0 && bracket === 0 && angle === 0 && (ch2 === '{' || ch2 === ';')) return k;
          k += 1;
        }
        return -1;
      }
      if (c === ':' && clean[k + 1] !== ':') {
        // C++ constructor member initializer list: : m1(v), m2{0} { ... }
        k += 1;
        let depth = 0;
        while (k < len) {
          const ch2 = clean[k];
          if (ch2 === '(') { if (!skipBalanced('(', ')')) return -1; continue; }
          if (ch2 === '{') {
            if (depth === 0) {
              // If followed by ',' or another '{', it's a brace-init member; otherwise it's the function body.
              const save = k;
              if (!skipBalanced('{', '}')) return -1;
              skipWs();
              if (clean[k] === ',') { k += 1; continue; }
              if (clean[k] === '{') return k;
              return save;
            }
            return k;
          }
          if (ch2 === ';') return -1;
          if (ch2 === '<') depth += 1;
          else if (ch2 === '>' && depth > 0) depth -= 1;
          k += 1;
        }
        return -1;
      }
      const kwMatch = /^(const|volatile|override|final|noexcept|__attribute__|__declspec)\b/.exec(clean.slice(k, k + 24));
      if (kwMatch) {
        k += kwMatch[1].length;
        skipWs();
        if ((kwMatch[1] === 'noexcept' || kwMatch[1] === '__attribute__' || kwMatch[1] === '__declspec') && clean[k] === '(') {
          if (!skipBalanced('(', ')')) return -1;
        }
        continue;
      }
      if (c === '[') {
        if (clean[k + 1] === '[' && skipBalanced('[', ']')) continue;
      }
      return -1;
    }
    return -1;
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
        } else if (/\bnamespace(?:\s+[A-Za-z_][A-Za-z_0-9]*(?:::[A-Za-z_][A-Za-z_0-9]*)*)?\s*$/.test(trimmedHeader) ||
            (trimmedHeader === 'extern' && /\bextern\s*"C(?:\+\+)?"(?:\s|\/\*[\s\S]*?\*\/)*$/.test(text.slice(stmtStart, i)))) {
          pendingFn = null;
          braceStack.push({ kind: 'namespace' });
          stmtStart = i + 1;
        } else {
          pendingFn = null;
          const recordFlags = {
            isTypedef: /\btypedef\b/.test(header),
            isStatic: /\bstatic\b/.test(header),
            isExtern: /\bextern\b/.test(header)
          };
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
              pendingRecord: recordFlags
            });
          } else {
            const rec = /\b(struct|union|class)\s+([A-Za-z_][A-Za-z_0-9]*)\s*(?::[^{]*)?$/.exec(trimmedHeader);
            if (rec && !SKIP_WORDS.has(rec[2]) && !/=/.test(trimmedHeader)) {
              const idx = stmtStart + header.lastIndexOf(rec[2]);
              const pos = lineColAt(lineStarts, idx);
              addDef({ name: rec[2], kind: 'definition', line: pos.line, col: pos.col, endLine: pos.line, isFunction: false, isStatic: false });
              braceStack.push({ kind: 'type', name: rec[2], pendingRecord: recordFlags });
              stmtStart = i + 1;
            } else if (/^(?:typedef\s+)?(?:struct|union|class)\b/.test(trimmedHeader) && !/=/.test(trimmedHeader)) {
              braceStack.push({ kind: 'type', pendingRecord: recordFlags });
              stmtStart = i + 1;
            } else {
              if (inGlobalScope() && /=/.test(trimmedHeader) && !/\btypedef\b/.test(trimmedHeader)) {
                const trimStart = header.indexOf(trimmedHeader);
                scanTopLevelVarDefs(trimmedHeader, stmtStart + (trimStart >= 0 ? trimStart : 0));
                if (!initFlags) {
                  initFlags = { isStatic: /\bstatic\b/.test(trimmedHeader), isExtern: /\bextern\b/.test(trimmedHeader) };
                }
              }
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
          // Allow trailing typedef name or variable list before ';'
          const semiIdx = clean.indexOf(';', i + 1);
          const after = clean.slice(i + 1, semiIdx === -1 ? i + 1 : semiIdx);
          const trimmedAfter = after.trim();
          if (trimmedAfter) {
            if (frame.pendingRecord.isTypedef) {
              const m = /([A-Za-z_][A-Za-z_0-9]*)\s*$/.exec(trimmedAfter);
              if (m && !SKIP_WORDS.has(m[1])) {
                const nameIdx = i + 1 + after.lastIndexOf(m[1]);
                const pos = lineColAt(lineStarts, nameIdx);
                addDef({ name: m[1], kind: 'definition', line: pos.line, col: pos.col, endLine: pos.line, isFunction: false, isStatic: false });
              }
            } else if (inGlobalScope()) {
              if (trimmedAfter) {
                scanTopLevelVarDefs(trimmedAfter, i + 1 + after.indexOf(trimmedAfter), frame.pendingRecord);
                if (semiIdx !== -1) handledVarSemis.add(semiIdx);
              }
            }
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
          } else if (!handledVarSemis.has(i) && (!/[()]/.test(trimmed) || /=/.test(trimmed))) {
            const fwdType = /^(?:struct|union|class|enum(?:\s+(?:class|struct))?)\s+([A-Za-z_][A-Za-z_0-9]*)$/.exec(trimmed);
            if (fwdType && !SKIP_WORDS.has(fwdType[1])) {
              const idx = stmtStart + stmt.lastIndexOf(fwdType[1]);
              const pos = lineColAt(lineStarts, idx);
              addDef({ name: fwdType[1], kind: 'declaration', line: pos.line, col: pos.col, endLine: pos.line, isFunction: false, isStatic: false });
            } else {
              // Top-level variable definition(s) or extern declaration(s).
              scanTopLevelVarDefs(trimmed, stmtStart + stmt.indexOf(trimmed), initFlags || undefined);
            }
          }
        }
        handledVarSemis.delete(i);
        if (inGlobalScope()) initFlags = null;
        stmtStart = i + 1;
      }
      i += 1;
      continue;
    }

    if (inDeclContainer() && ch === '(') {
      // Check if an identifier immediately precedes '('
      const beforeRaw = clean.slice(stmtStart, i).trimEnd();
      const before = beforeRaw.replace(/^\s*(?:public|private|protected)\s*:\s*/, '');
      const accessOffset = beforeRaw.length - before.length;
      const fnMatch = /([A-Za-z_][A-Za-z_0-9]*)\s*$/.exec(before);
      const isCompilerAttr = fnMatch && /^(?:__attribute__|__declspec|__asm__|alignas|decltype)$/.test(fnMatch[1]);
      if (fnMatch && !SKIP_WORDS.has(fnMatch[1]) && !CONTROL_WORDS.has(fnMatch[1]) && !isCompilerAttr) {
        const prefix = before.slice(0, fnMatch.index).trim();
        const topFrame = braceStack.length > 0 ? braceStack[braceStack.length - 1] : null;
        const allowNoPrefix = Boolean(topFrame && topFrame.kind === 'type' && topFrame.name &&
          fnMatch[1] === topFrame.name && !/[=;{}]/.test(before));
        // Require a return type / qualifier before the function name (except constructors in class/struct bodies).
        if ((prefix || allowNoPrefix) && !/[=;{}]/.test(prefix)) {
          const parenEnd = findMatchingParenEnd(clean, i);
          if (parenEnd !== -1) {
            const termIdx = advanceFnSuffix(parenEnd + 1);
            if (termIdx !== -1 && (clean[termIdx] === '{' || clean[termIdx] === ';')) {
              const nameIdx = stmtStart + accessOffset + before.lastIndexOf(fnMatch[1]);
              const pos = lineColAt(lineStarts, nameIdx);
              const isStatic = /\bstatic\b/.test(prefix);
              pendingFn = { name: fnMatch[1], line: pos.line, col: pos.col, isStatic, headerEnd: termIdx };
              i = termIdx;
              continue;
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

function packParsed(parsed) {
  if (!parsed || typeof parsed !== 'object') return null;
  return {
    f: typeof parsed.filePath === 'string' ? parsed.filePath : '',
    d: Array.isArray(parsed.defs)
      ? parsed.defs.map(x => [x.name, x.kind === 'declaration' ? 1 : 0, x.line, x.col, x.endLine, x.isFunction ? 1 : 0, x.isStatic ? 1 : 0])
      : [],
    s: Array.isArray(parsed.scopes)
      ? parsed.scopes.map(x => [x.name, x.line, x.col, x.endLine, x.openBraceLine ?? x.line, x.openBraceCol ?? x.col, x.isStatic ? 1 : 0])
      : [],
    r: Array.isArray(parsed.refs)
      ? parsed.refs.map(x => [x.name, x.line, x.col, x.scopeIdx, x.isCall ? 1 : 0])
      : [],
    c: Array.isArray(parsed.calls)
      ? parsed.calls.map(x => [x.callerIdx, x.callee, x.line, x.col])
      : [],
    l: parsed.lineSnippets && typeof parsed.lineSnippets === 'object' ? parsed.lineSnippets : {}
  };
}

function unpackParsed(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (Array.isArray(raw.defs)) {
    return {
      filePath: typeof raw.filePath === 'string' ? raw.filePath : '',
      defs: raw.defs,
      scopes: Array.isArray(raw.scopes) ? raw.scopes : [],
      refs: Array.isArray(raw.refs) ? raw.refs : [],
      calls: Array.isArray(raw.calls) ? raw.calls : [],
      lineSnippets: raw.lineSnippets && typeof raw.lineSnippets === 'object' ? raw.lineSnippets : Object.create(null)
    };
  }
  if (!Array.isArray(raw.d)) return null;
  return {
    filePath: typeof raw.f === 'string' ? raw.f : '',
    defs: raw.d.map(x => ({
      name: x[0],
      kind: x[1] ? 'declaration' : 'definition',
      line: x[2],
      col: x[3],
      endLine: x[4],
      isFunction: Boolean(x[5]),
      isStatic: Boolean(x[6])
    })),
    scopes: Array.isArray(raw.s) ? raw.s.map(x => ({
      name: x[0],
      line: x[1],
      col: x[2],
      endLine: x[3],
      openBraceLine: x[4],
      openBraceCol: x[5],
      isStatic: Boolean(x[6])
    })) : [],
    refs: Array.isArray(raw.r) ? raw.r.map(x => ({
      name: x[0],
      line: x[1],
      col: x[2],
      scopeIdx: x[3],
      isCall: Boolean(x[4])
    })) : [],
    calls: Array.isArray(raw.c) ? raw.c.map(x => ({
      callerIdx: x[0],
      callee: x[1],
      line: x[2],
      col: x[3]
    })) : [],
    lineSnippets: raw.l && typeof raw.l === 'object' ? raw.l : Object.create(null)
  };
}

function restoreCachedUri(vscode, uriStr, meta) {
  if (typeof uriStr !== 'string' || !uriStr) return null;
  if (typeof vscode.Uri?.parse === 'function') {
    try {
      const parsed = vscode.Uri.parse(uriStr, false);
      if (safeUri(parsed)) return parsed;
    } catch {
      // Fallback below for custom or mocked URI formats.
    }
  }
  const m = /^([a-zA-Z][a-zA-Z0-9+.-]*):(.*)$/.exec(uriStr);
  const scheme = typeof meta?.sc === 'string' ? meta.sc : (m ? m[1] : '');
  const path = typeof meta?.p === 'string' ? meta.p : (m ? m[2] : '');
  const authority = typeof meta?.au === 'string' ? meta.au : '';
  const fallback = {
    scheme,
    path,
    ...(authority ? { authority } : {}),
    toString: () => uriStr
  };
  return safeUri(fallback) ? fallback : null;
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
  let pendingRebuild = false;
  let saveTimer;
  let savePending = false;
  let persistChain = Promise.resolve();
  let migratedFromLegacy = false;
  let mutatedDuringRun = null;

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

  function enqueuePersist(allowDisposed = false) {
    if (!storageUri || (disposed && !allowDisposed) || typeof vscode.workspace.fs?.writeFile !== 'function') {
      return persistChain;
    }
    persistChain = persistChain.then(() => persistCache(allowDisposed)).catch(() => {});
    return persistChain;
  }

  function scheduleSave() {
    if (!storageUri || disposed || typeof vscode.workspace.fs?.writeFile !== 'function') return;
    clearTimeout(saveTimer);
    savePending = true;
    saveTimer = setTimeout(() => {
      saveTimer = undefined;
      savePending = false;
      void enqueuePersist(false);
    }, 1500);
  }

  function flushSave(allowDisposed = false) {
    clearTimeout(saveTimer);
    saveTimer = undefined;
    savePending = false;
    return enqueuePersist(allowDisposed);
  }

  async function persistCache(allowDisposed = false) {
    if (!storageUri || (disposed && !allowDisposed) || typeof vscode.workspace.fs?.writeFile !== 'function') return;
    try {
      if (typeof vscode.workspace.fs.createDirectory === 'function') {
        await vscode.workspace.fs.createDirectory(storageUri);
      }
      const serialized = {};
      for (const [uriStr, entry] of files.entries()) {
        const packed = packParsed(entry.parsed);
        if (!packed) continue;
        const record = {
          mtime: entry.mtime,
          size: entry.size,
          parsed: packed
        };
        if (typeof entry.uri?.path === 'string') record.p = entry.uri.path;
        if (typeof entry.uri?.scheme === 'string' && entry.uri.scheme !== 'file') record.sc = entry.uri.scheme;
        if (typeof entry.uri?.authority === 'string' && entry.uri.authority) record.au = entry.uri.authority;
        serialized[uriStr] = record;
      }
      const payload = JSON.stringify({ version: CACHE_SCHEMA_VERSION, files: serialized });
      const compressed = await gzipAsync(Buffer.from(payload, 'utf8'), { level: 6 });
      if (compressed.length > MAX_CACHE_BYTES) return;
      const cacheUri = vscode.Uri.joinPath(storageUri, CACHE_FILE);
      await vscode.workspace.fs.writeFile(cacheUri, compressed);
      if (migratedFromLegacy) {
        migratedFromLegacy = false;
        if (typeof vscode.workspace.fs.delete === 'function') {
          const legacyUri = vscode.Uri.joinPath(storageUri, LEGACY_CACHE_FILE);
          await vscode.workspace.fs.delete(legacyUri, { useTrash: false }).catch(() => {});
        }
      }
    } catch {
      // Ignore cache write errors.
    }
  }

  async function decodeCacheBuffer(raw) {
    const buf = Buffer.from(raw);
    const isGzip = buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b;
    const text = isGzip ? (await gunzipAsync(buf)).toString('utf8') : buf.toString('utf8');
    return JSON.parse(text);
  }

  async function loadCache() {
    if (!storageUri || typeof vscode.workspace.fs?.readFile !== 'function') {
      return { files: {}, fromLegacy: false };
    }
    const candidates = [
      { file: CACHE_FILE, schema: CACHE_SCHEMA_VERSION, fromLegacy: false },
      { file: LEGACY_CACHE_FILE, schema: LEGACY_CACHE_SCHEMA_VERSION, fromLegacy: true }
    ];
    for (const cand of candidates) {
      try {
        const cacheUri = vscode.Uri.joinPath(storageUri, cand.file);
        const raw = await vscode.workspace.fs.readFile(cacheUri);
        const data = await decodeCacheBuffer(raw);
        if (!data || data.version !== cand.schema || !data.files || typeof data.files !== 'object') continue;
        const normalized = Object.create(null);
        for (const [uriStr, item] of Object.entries(data.files)) {
          if (!item || typeof item !== 'object') continue;
          const parsed = unpackParsed(item.parsed);
          if (!parsed) continue;
          const restoredUri = restoreCachedUri(vscode, uriStr, item);
          if (!restoredUri) continue;
          normalized[uriStr] = {
            uri: restoredUri,
            mtime: item.mtime,
            size: item.size,
            parsed
          };
        }
        return { files: normalized, fromLegacy: cand.fromLegacy };
      } catch {
        // Try next cache format or start fresh.
      }
    }
    return { files: {}, fromLegacy: false };
  }

  async function parseOneUri(uri, cachedMap, trackMutation = null) {
    const uriStr = uri.toString();
    try {
      const stat = await vscode.workspace.fs.stat(uri);
      if (trackMutation?.has(uriStr)) return;
      if (!stat || stat.size > MAX_INDEX_FILE_BYTES) {
        files.delete(uriStr);
        return;
      }
      const cached = cachedMap?.[uriStr];
      if (cached && cached.mtime === stat.mtime && cached.size === stat.size && cached.parsed) {
        files.set(uriStr, { uri, mtime: stat.mtime, size: stat.size, parsed: cached.parsed });
        return;
      }
      const openDoc = vscode.workspace.textDocuments?.find(d => d.uri.toString() === uriStr);
      const text = openDoc ? openDoc.getText() : Buffer.from(await vscode.workspace.fs.readFile(uri)).toString('utf8');
      if (trackMutation?.has(uriStr)) return;
      const parsed = parseSource(text, safeRelPath(uri));
      files.set(uriStr, { uri, mtime: stat.mtime, size: stat.size, parsed });
    } catch {
      if (!trackMutation?.has(uriStr)) files.delete(uriStr);
    }
  }

  async function syncOneCachedUri(uri, trackMutation) {
    const uriStr = uri.toString();
    if (trackMutation.has(uriStr)) return false;
    try {
      const stat = await vscode.workspace.fs.stat(uri);
      if (disposed || trackMutation.has(uriStr)) return false;
      if (!stat || stat.size > MAX_INDEX_FILE_BYTES) {
        if (files.delete(uriStr)) {
          removeFileFromMaps(uriStr);
          return true;
        }
        return false;
      }
      const existing = files.get(uriStr);
      if (existing && existing.mtime === stat.mtime && existing.size === stat.size) {
        existing.uri = uri;
        return false;
      }
      const openDoc = vscode.workspace.textDocuments?.find(d => d.uri.toString() === uriStr);
      const text = openDoc ? openDoc.getText() : Buffer.from(await vscode.workspace.fs.readFile(uri)).toString('utf8');
      if (disposed || trackMutation.has(uriStr)) return false;
      const parsed = parseSource(text, safeRelPath(uri));
      const entry = { uri, mtime: stat.mtime, size: stat.size, parsed };
      removeFileFromMaps(uriStr);
      files.set(uriStr, entry);
      indexFileIntoMaps(uriStr, entry);
      return true;
    } catch {
      if (!trackMutation.has(uriStr) && files.delete(uriStr)) {
        removeFileFromMaps(uriStr);
        return true;
      }
      return false;
    }
  }

  async function runIndex(forceRebuild = false) {
    if (disposed) return;
    if (running) {
      if (forceRebuild) pendingRebuild = true;
      return;
    }
    running = true;
    const trackMutation = new Set();
    mutatedDuringRun = trackMutation;
    try {
      // Warm-start directly from persisted cache when not forcing a full rebuild.
      if (!forceRebuild) {
        const loaded = await loadCache();
        if (disposed) return;
        const cachedEntries = Object.entries(loaded.files);
        if (cachedEntries.length > 0) {
          if (loaded.fromLegacy) migratedFromLegacy = true;
          for (const [uriStr, entry] of cachedEntries) {
            if (!trackMutation.has(uriStr) && !files.has(uriStr)) {
              files.set(uriStr, entry);
            }
          }
          rebuildInvertedMaps();
          emitStatus({ state: 'ready', indexed: files.size, total: files.size });
          onDidUpdate();

          // Silent background incremental verification: zero UI flicker, zero rewrite when unchanged.
          const uris = await vscode.workspace.findFiles(INCLUDE_GLOB, EXCLUDE_GLOB, MAX_INDEX_FILES);
          if (disposed) return;
          let dirty = false;
          const activeSet = new Set(uris.map(u => u.toString()));
          for (const existing of [...files.keys()]) {
            if (!activeSet.has(existing) && !trackMutation.has(existing)) {
              files.delete(existing);
              removeFileFromMaps(existing);
              dirty = true;
            }
          }
          for (let i = 0; i < uris.length && !disposed; i += BATCH_SIZE) {
            const batch = uris.slice(i, i + BATCH_SIZE);
            const changedList = await Promise.all(batch.map(uri => syncOneCachedUri(uri, trackMutation)));
            if (changedList.some(Boolean)) dirty = true;
            await new Promise(resolve => setTimeout(resolve, 0));
          }
          if (disposed) return;
          if (dirty) {
            version += 1;
            emitStatus({ state: 'ready', indexed: files.size, total: files.size });
            onDidUpdate();
            void flushSave(false);
          } else if (loaded.fromLegacy) {
            void flushSave(false);
          }
          return;
        }
      }

      const uris = await vscode.workspace.findFiles(INCLUDE_GLOB, EXCLUDE_GLOB, MAX_INDEX_FILES);
      if (disposed) return;
      const total = uris.length;
      emitStatus({ state: 'indexing', indexed: 0, total });
      if (forceRebuild) files.clear();
      const activeSet = new Set(uris.map(u => u.toString()));
      for (const existing of [...files.keys()]) {
        if (!activeSet.has(existing) && !trackMutation.has(existing)) files.delete(existing);
      }
      for (let i = 0; i < uris.length && !disposed; i += BATCH_SIZE) {
        const batch = uris.slice(i, i + BATCH_SIZE);
        await Promise.all(batch.map(uri => parseOneUri(uri, null, trackMutation)));
        emitStatus({ state: 'indexing', indexed: Math.min(total, i + batch.length), total });
        // Yield to UI/LSP between batches.
        await new Promise(resolve => setTimeout(resolve, 0));
      }
      if (disposed) return;
      rebuildInvertedMaps();
      emitStatus({ state: 'ready', indexed: files.size, total: files.size });
      onDidUpdate();
      if (files.size > 0 || forceRebuild) void flushSave(false);
    } catch {
      emitStatus({ state: 'ready', indexed: files.size, total: files.size });
    } finally {
      if (mutatedDuringRun === trackMutation) mutatedDuringRun = null;
      running = false;
      if (!disposed && pendingRebuild) {
        pendingRebuild = false;
        void runIndex(true);
      }
    }
  }

  function start() { void runIndex(false); }
  function rebuild() { return runIndex(true); }

  function updateDocument(document) {
    if (disposed || !document || !document.uri) return;
    const uriStr = document.uri.toString();
    if (mutatedDuringRun) mutatedDuringRun.add(uriStr);
    const text = document.getText();
    const byteSize = Buffer.byteLength(text, 'utf8');
    if (byteSize > MAX_INDEX_FILE_BYTES) {
      if (files.delete(uriStr)) {
        removeFileFromMaps(uriStr);
        version += 1;
        emitStatus({ state: status.state === 'indexing' ? 'indexing' : 'ready', indexed: files.size, total: Math.max(0, files.size) });
        onDidUpdate();
        scheduleSave();
      }
      return;
    }
    const parsed = parseSource(text, safeRelPath(document.uri));
    const prev = files.get(uriStr);
    const entry = { uri: document.uri, mtime: Date.now(), size: byteSize, parsed };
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
    if (mutatedDuringRun) mutatedDuringRun.add(uriStr);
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
    if (mutatedDuringRun) mutatedDuringRun.add(uriStr);
    if (files.delete(uriStr)) {
      removeFileFromMaps(uriStr);
      version += 1;
      emitStatus({ state: status.state === 'indexing' ? 'indexing' : 'ready', indexed: files.size, total: Math.max(0, files.size) });
      onDidUpdate();
      scheduleSave();
    }
  }

  function pickDefinitionsForRequest(request, options = {}) {
    const entries = defsByName.get(request.symbol) || [];
    if (!entries.length) return [];
    const originKey = normalizeUriKey(request.uri);
    const sameFileStatic = entries.filter(d => normalizeUriKey(d.uriStr) === originKey && d.isStatic);
    let pool = sameFileStatic.length ? sameFileStatic : entries;
    if (options.onlyDefinitions) {
      pool = pool.filter(d => d.kind === 'definition');
    }
    if (options.excludeForeignStatic && !sameFileStatic.length) {
      pool = pool.filter(d => !d.isStatic || normalizeUriKey(d.uriStr) === originKey || HEADER_EXT_RE.test(d.uri?.path || d.path || d.uriStr));
    }
    if (!pool.length) return [];
    // Order: same-file definitions -> non-static definitions -> other definitions -> same-file declarations -> other declarations.
    return [...pool].sort((a, b) => {
      const score = x => {
        const same = normalizeUriKey(x.uriStr) === originKey;
        if (x.kind === 'definition') return same ? 0 : (x.isStatic ? 2 : 1);
        return same ? 3 : 4;
      };
      return score(a) - score(b) || a.line - b.line;
    });
  }

  function classifyLocation(symbol, uri, line) {
    const entries = defsByName.get(symbol);
    if (!entries || !entries.length) return null;
    const targetKey = normalizeUriKey(uri);
    let foundDecl = false;
    for (const d of entries) {
      if (d.line === line && normalizeUriKey(d.uriStr) === targetKey) {
        if (d.kind === 'definition') return 'definition';
        if (d.kind === 'declaration') foundDecl = true;
      }
    }
    return foundDecl ? 'declaration' : null;
  }

  async function lookupContext(request, previewFn, current = () => true, options = {}) {
    const raw = pickDefinitionsForRequest(request, options);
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
      if (!current()) break;
      const navigable = readableFrom(row.location.uri, request.uri) && previewResult?.previewState !== 'blocked';
      items.push({
        ...row,
        navigable,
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

  function buildIncomingNodes(calleeName, limit, excludeNames, originUriStr, sameFileStaticOnly, requestUri) {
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
        navigable: readableFrom(c.uri, requestUri),
        path: c.path,
        ...(c.count > 1 ? { callCount: c.count } : {}),
        ...(occurrences ? { occurrences } : {})
      });
    }
    return out;
  }

  function buildOutgoingNodes(fnDef, limit, excludeNames, requestUri) {
    if (!fnDef) return [];
    const scopeKey = JSON.stringify([fnDef.uriStr, fnDef.line, fnDef.col]);
    const outMap = outgoingByScope.get(scopeKey);
    if (!outMap) return [];
    const out = [];
    for (const info of outMap.values()) {
      if (excludeNames && excludeNames.has(info.callee)) continue;
      const calleeDefs = defsByName.get(info.callee) || [];
      const calleeFn = calleeDefs.find(d => d.isFunction && d.uriStr === fnDef.uriStr && d.isStatic) ||
        calleeDefs.find(d => d.isFunction && d.uriStr === fnDef.uriStr && d.kind === 'definition') ||
        calleeDefs.find(d => d.isFunction && !d.isStatic && d.kind === 'definition') ||
        calleeDefs.find(d => d.isFunction && !d.isStatic) ||
        calleeDefs.find(d => d.isFunction && d.kind === 'definition') ||
        calleeDefs.find(d => d.isFunction);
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
        navigable: readableFrom(calleeFn.uri, requestUri),
        path: calleeFn.path,
        ...(info.count > 1 ? { callCount: info.count } : {}),
        ...(occurrences ? { occurrences } : {})
      });
    }
    return out;
  }

  function hasSameFileStaticFn(name, uriStr) {
    return (defsByName.get(name) || []).some(d => d.isFunction && d.isStatic && d.uriStr === uriStr);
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
      navigable: readableFrom(r.uri, request.uri),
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
        const itemUriStr = item.location.uri.toString();
        const children = buildIncomingNodes(item.scope, MAX_DEPTH2_CHILDREN, exclude, itemUriStr, hasSameFileStaticFn(item.scope, itemUriStr), request.uri);
        if (children.length) item.scopeChildren = children;
      }
    }

    // 2. Incoming & Outgoing calls (strictly gated on confirmed functions!)
    let incomingItems = [];
    let outgoingItems = [];
    if (isKnownFunction) {
      incomingItems = buildIncomingNodes(symbol, MAX_GROUP, null, originStr, sameFileStatic, request.uri);
      const targetDef = fnDefs.find(d => d.kind === 'definition') || fnDefs[0];
      outgoingItems = buildOutgoingNodes(targetDef, MAX_GROUP, null, request.uri);

      if (targetDepth === 2) {
        for (const item of incomingItems.slice(0, MAX_DEPTH2_PARENTS)) {
          const exclude = new Set([symbol, item.name]);
          const itemUriStr = item.location.uri.toString();
          const children = buildIncomingNodes(item.name, MAX_DEPTH2_CHILDREN, exclude, itemUriStr, hasSameFileStaticFn(item.name, itemUriStr), request.uri);
          if (children.length) item.children = children;
        }
        for (const item of outgoingItems.slice(0, MAX_DEPTH2_PARENTS)) {
          const exclude = new Set([symbol, item.name]);
          const itemUriStr = item.location.uri.toString();
          const itemPos = item.location.range.start;
          const childDefs = defsByName.get(item.name) || [];
          const childFn = childDefs.find(d => d.isFunction && d.uriStr === itemUriStr && d.line === itemPos.line && d.col === itemPos.character) ||
            childDefs.find(d => d.isFunction && d.uriStr === itemUriStr && d.isStatic) ||
            childDefs.find(d => d.isFunction && d.uriStr === itemUriStr && d.kind === 'definition') ||
            childDefs.find(d => d.isFunction && !d.isStatic && d.kind === 'definition') ||
            childDefs.find(d => d.isFunction && d.kind === 'definition') ||
            childDefs.find(d => d.isFunction);
          const children = buildOutgoingNodes(childFn, MAX_DEPTH2_CHILDREN, exclude, request.uri);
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
    classifyLocation,
    lookupRelations,
    getStatus() { return status; },
    getVersion() { return version; },
    dispose() {
      disposed = true;
      clearTimeout(saveTimer);
      saveTimer = undefined;
      if (savePending) {
        savePending = false;
        return enqueuePersist(true);
      }
      return persistChain;
    }
  };
}

module.exports = { createWorkspaceIndexer, parseSource, sanitizeSource, packParsed, unpackParsed };
