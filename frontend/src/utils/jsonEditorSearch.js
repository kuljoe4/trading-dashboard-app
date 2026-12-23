/**
 * Pure utilities for searching, formatting, highlighting, and locating JSON
 * syntax/validation errors inside raw configuration JSON text.
 */

const COMMON_ERROR_PREFIXES = /^(?:Bad Request(?:\s+Exception)?|Validation(?:\s+failed)?|Invalid(?:\s+config(?:uration)?)?|Request\s+failed|Live\s+Patch\s+Failed|Failed\s+to\s+[^:]+):\s*/i;
const WRAPPER_SEGMENTS = new Set(['config', 'patch', 'payload', 'body', 'data', 'preset']);

function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Given a character offset in `text`, returns 1-indexed line & column plus
 * 0-indexed [lineStart, lineEnd] bounds for that line.
 */
export function getLineRangeAtOffset(text, rawOffset) {
  const src = String(text ?? '');
  const offset = Math.max(0, Math.min(src.length, Number.isFinite(rawOffset) ? rawOffset : 0));

  let line = 1;
  let lineStart = 0;
  for (let i = 0; i < offset; i += 1) {
    if (src.charCodeAt(i) === 10) {
      line += 1;
      lineStart = i + 1;
    }
  }

  let lineEnd = src.indexOf('\n', offset);
  if (lineEnd === -1) lineEnd = src.length;

  return {
    line,
    column: offset - lineStart + 1,
    lineStart,
    lineEnd,
  };
}

/**
 * Given a 1-indexed line number, returns 0-indexed [lineStart, lineEnd] bounds
 * clamped to the available lines in `text`.
 */
export function getLineRangeByNumber(text, rawLineNumber) {
  const src = String(text ?? '');
  const targetLine = Math.max(1, Math.floor(Number(rawLineNumber) || 1));

  let currentLine = 1;
  let lineStart = 0;
  for (let i = 0; i < src.length && currentLine < targetLine; i += 1) {
    if (src.charCodeAt(i) === 10) {
      currentLine += 1;
      lineStart = i + 1;
    }
  }

  let lineEnd = src.indexOf('\n', lineStart);
  if (lineEnd === -1) lineEnd = src.length;

  return {
    line: currentLine,
    lineStart,
    lineEnd,
  };
}

/**
 * Case-insensitive substring search returning up to `maxMatches` hits with
 * 0-indexed [start, end] offsets and 1-indexed line/column positions.
 */
export function findTextMatches(text, query, maxMatches = 500) {
  const src = String(text ?? '');
  const needle = String(query ?? '');
  if (!src || !needle) return [];

  const lowerSrc = src.toLowerCase();
  const lowerNeedle = needle.toLowerCase();
  const matches = [];

  let line = 1;
  let lineStart = 0;
  let scanCursor = 0;
  let searchFrom = 0;

  while (searchFrom <= lowerSrc.length - lowerNeedle.length && matches.length < maxMatches) {
    const idx = lowerSrc.indexOf(lowerNeedle, searchFrom);
    if (idx === -1) break;

    for (let i = scanCursor; i < idx; i += 1) {
      if (src.charCodeAt(i) === 10) {
        line += 1;
        lineStart = i + 1;
      }
    }
    scanCursor = idx;

    matches.push({
      start: idx,
      end: idx + needle.length,
      line,
      column: idx - lineStart + 1,
    });

    searchFrom = idx + Math.max(1, lowerNeedle.length);
  }

  return matches;
}

/**
 * Finds the start & end character bounds of a JSON value starting after a colon.
 * For single-line values (numbers, strings, booleans, compact arrays/objects),
 * selects the exact value token so the user can immediately type a replacement.
 * For multi-line containers, stops at the end of the opening line to keep
 * selection ergonomic.
 */
function findJsonValueBounds(text, afterColonIdx) {
  const src = String(text ?? '');
  let i = afterColonIdx;
  while (i < src.length && /\s/.test(src[i])) i += 1;
  if (i >= src.length) return { valueStart: afterColonIdx, valueEnd: afterColonIdx };

  const valueStart = i;
  const ch = src[i];

  if (ch === '"') {
    i += 1;
    while (i < src.length) {
      if (src[i] === '\\') {
        i += 2;
        continue;
      }
      if (src[i] === '"') {
        return { valueStart, valueEnd: i + 1 };
      }
      i += 1;
    }
    return { valueStart, valueEnd: src.length };
  }

  if (ch === '{' || ch === '[') {
    const open = ch;
    const close = ch === '{' ? '}' : ']';
    let depth = 0;
    let inString = false;
    const lineBreak = src.indexOf('\n', valueStart);
    while (i < src.length) {
      const c = src[i];
      if (inString) {
        if (c === '\\') {
          i += 2;
          continue;
        }
        if (c === '"') inString = false;
      } else {
        if (c === '"') inString = true;
        else if (c === open) depth += 1;
        else if (c === close) {
          depth -= 1;
          if (depth === 0) {
            const end = i + 1;
            if (lineBreak !== -1 && end > lineBreak) {
              return { valueStart, valueEnd: lineBreak };
            }
            return { valueStart, valueEnd: end };
          }
        }
      }
      i += 1;
    }
    return { valueStart, valueEnd: lineBreak !== -1 ? lineBreak : src.length };
  }

  while (i < src.length && !/[,}\]\s]/.test(src[i])) i += 1;
  return { valueStart, valueEnd: Math.max(valueStart, i) };
}

/**
 * Finds the start index of the Nth top-level element inside a JSON array
 * starting at `arrayOpenIdx` (pointing at `[`).
 */
function findArrayElementOffset(text, arrayOpenIdx, targetIndex) {
  const src = String(text ?? '');
  if (src[arrayOpenIdx] !== '[') return -1;
  const idxWanted = Math.max(0, Number(targetIndex) || 0);

  let depth = 0;
  let inString = false;
  let currentElem = 0;

  for (let i = arrayOpenIdx + 1; i < src.length; i += 1) {
    const c = src[i];
    if (inString) {
      if (c === '\\') {
        i += 1;
        continue;
      }
      if (c === '"') inString = false;
      continue;
    }

    if (depth === 0 && !/\s/.test(c) && c !== ',' && c !== ']') {
      if (currentElem === idxWanted) return i;
    }

    if (c === '"') inString = true;
    else if (c === '{' || c === '[') depth += 1;
    else if (c === '}' || c === ']') {
      if (depth === 0 && c === ']') return -1;
      depth = Math.max(0, depth - 1);
    } else if (c === ',' && depth === 0) {
      currentElem += 1;
    }
  }
  return -1;
}

function findPropertyMatchAfter(text, key, fromOffset = 0) {
  const src = String(text ?? '');
  const re = new RegExp(`"${escapeRegExp(key)}"\\s*:`, 'g');
  re.lastIndex = Math.max(0, fromOffset);
  const m = re.exec(src);
  if (!m) return null;
  return {
    keyStart: m.index + 1,
    keyEnd: m.index + 1 + key.length,
    afterColonIdx: m.index + m[0].length,
  };
}

/**
 * Locates a JSON property (supporting dotted paths like
 * `config.slippage_warning_threshold`, `signal_params.er_min_threshold`, or
 * `strategy_variants.0.sl_distance_pct`) inside raw JSON text.
 */
export function findJsonKeyValueRange(text, rawKeyPath) {
  const src = String(text ?? '');
  const cleanedPath = String(rawKeyPath ?? '').trim().replace(/^["'`]|["'`]$/g, '');
  if (!src || !cleanedPath) return null;

  const rawSegments = cleanedPath.split('.').filter(Boolean);
  if (rawSegments.length === 0) return null;

  // Build candidate segment chains: full path first, then stripped of API wrapper prefixes like `config.`
  const chains = [rawSegments];
  if (rawSegments.length > 1 && WRAPPER_SEGMENTS.has(rawSegments[0].toLowerCase())) {
    chains.push(rawSegments.slice(1));
  }

  for (const segments of chains) {
    let cursor = 0;
    let resolved = true;
    let lastMatch = null;

    for (let idx = 0; idx < segments.length; idx += 1) {
      const seg = segments[idx];
      const isLast = idx === segments.length - 1;

      if (/^\d+$/.test(seg) && lastMatch) {
        let arrIdx = lastMatch.afterColonIdx;
        while (arrIdx < src.length && /\s/.test(src[arrIdx])) arrIdx += 1;
        if (src[arrIdx] === '[') {
          const elemOffset = findArrayElementOffset(src, arrIdx, Number(seg));
          if (elemOffset !== -1) {
            cursor = elemOffset;
            continue;
          }
        }
        continue;
      }

      const found = findPropertyMatchAfter(src, seg, cursor);
      if (!found) {
        resolved = false;
        break;
      }
      lastMatch = found;
      cursor = found.afterColonIdx;

      if (isLast) {
        const { valueStart, valueEnd } = findJsonValueBounds(src, found.afterColonIdx);
        const lineInfo = getLineRangeAtOffset(src, found.keyStart);
        return {
          keyPath: cleanedPath,
          leafKey: seg,
          keyStart: found.keyStart,
          keyEnd: found.keyEnd,
          valueStart,
          valueEnd,
          line: lineInfo.line,
          column: lineInfo.column,
          lineStart: lineInfo.lineStart,
          lineEnd: lineInfo.lineEnd,
        };
      }
    }

    if (resolved && lastMatch) break;
  }

  // Fallback: match the leaf key anywhere in the JSON
  const leafKey = [...rawSegments].reverse().find((s) => !/^\d+$/.test(s));
  if (!leafKey) return null;
  const fallbackMatch = findPropertyMatchAfter(src, leafKey, 0);
  if (!fallbackMatch) return null;

  const { valueStart, valueEnd } = findJsonValueBounds(src, fallbackMatch.afterColonIdx);
  const lineInfo = getLineRangeAtOffset(src, fallbackMatch.keyStart);
  return {
    keyPath: cleanedPath,
    leafKey,
    keyStart: fallbackMatch.keyStart,
    keyEnd: fallbackMatch.keyEnd,
    valueStart,
    valueEnd,
    line: lineInfo.line,
    column: lineInfo.column,
    lineStart: lineInfo.lineStart,
    lineEnd: lineInfo.lineEnd,
  };
}

/**
 * Extracts one or more jumpable error locations from a JSON syntax error or
 * backend validation error string (e.g. `config.slippage_warning_threshold must not be greater than 1`).
 */
export function extractErrorLocations(text, errorMessage) {
  const src = String(text ?? '');
  const rawErr = String(errorMessage ?? '').trim();
  if (!src || !rawErr) return [];

  const locations = [];
  const seen = new Set();

  const pushUnique = (loc) => {
    const dedupeKey = `${loc.line}:${loc.start}:${loc.end}:${loc.label}`;
    if (seen.has(dedupeKey)) return;
    seen.add(dedupeKey);
    locations.push({ ...loc, id: `err-${locations.length}-${loc.line}` });
  };

  // 1. JSON.parse syntax errors with explicit `line X column Y`
  const lineColMatch = rawErr.match(/line\s+(\d+)\s+column\s+(\d+)/i);
  if (lineColMatch) {
    const lineNum = Number(lineColMatch[1]);
    const colNum = Number(lineColMatch[2]);
    const range = getLineRangeByNumber(src, lineNum);
    const offset = Math.max(range.lineStart, Math.min(src.length, range.lineStart + Math.max(0, colNum - 1)));
    const tokenStart = offset < src.length ? offset : Math.max(range.lineStart, offset - 1);
    const tokenEnd = Math.min(range.lineEnd, Math.max(tokenStart + 1, tokenStart));
    pushUnique({
      kind: 'syntax',
      message: rawErr,
      label: `Syntax error`,
      keyPath: null,
      line: range.line,
      column: colNum,
      start: tokenStart,
      end: Math.max(tokenStart, tokenEnd),
      lineStart: range.lineStart,
      lineEnd: range.lineEnd,
    });
    return locations;
  }

  // 2. JSON.parse syntax errors with `at position N`
  const posMatch = rawErr.match(/position\s+(\d+)/i);
  if (posMatch) {
    const pos = Math.max(0, Math.min(src.length, Number(posMatch[1])));
    const range = getLineRangeAtOffset(src, pos);
    const tokenStart = pos < src.length ? pos : Math.max(range.lineStart, pos - 1);
    const tokenEnd = Math.min(range.lineEnd, tokenStart + 1);
    pushUnique({
      kind: 'syntax',
      message: rawErr,
      label: `Syntax error`,
      keyPath: null,
      line: range.line,
      column: range.column,
      start: tokenStart,
      end: Math.max(tokenStart, tokenEnd),
      lineStart: range.lineStart,
      lineEnd: range.lineEnd,
    });
    return locations;
  }

  // 3. Truncated JSON (`Unexpected end of JSON input`) -> jump to last non-whitespace char
  if (/unexpected end of json/i.test(rawErr)) {
    let lastNonWs = src.length - 1;
    while (lastNonWs > 0 && /\s/.test(src[lastNonWs])) lastNonWs -= 1;
    const range = getLineRangeAtOffset(src, Math.max(0, lastNonWs));
    pushUnique({
      kind: 'syntax',
      message: rawErr,
      label: 'Unexpected end',
      keyPath: null,
      line: range.line,
      column: range.column,
      start: Math.max(range.lineStart, lastNonWs),
      end: Math.min(range.lineEnd, Math.max(range.lineStart, lastNonWs) + 1),
      lineStart: range.lineStart,
      lineEnd: range.lineEnd,
    });
    return locations;
  }

  // 4. Backend / NestJS class-validator errors (possibly multiple, `; ` or newline separated)
  const segments = rawErr
    .split(/[;\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  for (const segment of segments) {
    let cleaned = segment;
    // Strip stacked wrapper prefixes like `Bad Request Exception: Invalid config: ...`
    for (let pass = 0; pass < 3; pass += 1) {
      const next = cleaned.replace(COMMON_ERROR_PREFIXES, '').trim();
      if (next === cleaned) break;
      cleaned = next;
    }

    let matchedLoc = null;

    // 4a. Leading dotted property path (`config.slippage_warning_threshold must...` or `slippage_warning_threshold: ...`)
    const leadingProp = cleaned.match(/^([a-zA-Z_][a-zA-Z0-9_]*(?:\.[a-zA-Z0-9_]+)*)(?=\s*[:\s]|$)/);
    if (leadingProp) {
      matchedLoc = findJsonKeyValueRange(src, leadingProp[1]);
    }

    // 4b. Quoted / backticked keys anywhere in the segment
    if (!matchedLoc) {
      const quotedRegex = /["'`]([a-zA-Z_][a-zA-Z0-9_.]*)["'`]/g;
      let qm;
      while ((qm = quotedRegex.exec(cleaned)) !== null) {
        const candidate = findJsonKeyValueRange(src, qm[1]);
        if (candidate) {
          matchedLoc = candidate;
          break;
        }
      }
    }

    // 4c. Dotted or snake_case tokens anywhere in the segment
    if (!matchedLoc) {
      const tokenRegex = /\b([a-z][a-z0-9_]*(?:\.[a-z0-9_]+)+|[a-z][a-z0-9]*(?:_[a-z0-9]+)+)\b/g;
      let tm;
      while ((tm = tokenRegex.exec(cleaned)) !== null) {
        const candidate = findJsonKeyValueRange(src, tm[1]);
        if (candidate) {
          matchedLoc = candidate;
          break;
        }
      }
    }

    if (matchedLoc) {
      pushUnique({
        kind: 'validation',
        message: cleaned,
        label: matchedLoc.leafKey,
        keyPath: matchedLoc.keyPath,
        line: matchedLoc.line,
        column: matchedLoc.column,
        start: matchedLoc.valueStart,
        end: matchedLoc.valueEnd,
        lineStart: matchedLoc.lineStart,
        lineEnd: matchedLoc.lineEnd,
      });
    }
  }

  return locations;
}

/**
 * Pretty-prints valid JSON with 2-space indentation. Returns `{ ok, formatted, error }`.
 */
export function formatJsonText(text) {
  const src = String(text ?? '');
  if (!src.trim()) return { ok: false, formatted: src, error: null };
  try {
    const parsed = JSON.parse(src);
    return { ok: true, formatted: JSON.stringify(parsed, null, 2), error: null };
  } catch (err) {
    return { ok: false, formatted: src, error: err?.message || 'Invalid JSON' };
  }
}

/**
 * Builds non-overlapping highlight segments combining search hits and error
 * lines/tokens so the mirror backdrop can render accurate `<mark>` spans with
 * reliable scroll targets even when highlights overlap.
 */
export function buildHighlightSegments(
  text,
  { searchMatches = [], activeSearchIndex = -1, errorLocations = [], activeErrorIndex = 0 } = {}
) {
  const src = String(text ?? '');
  if (!src) return [];

  const boundaries = new Set([0, src.length]);
  const addRange = (start, end) => {
    const s = Math.max(0, Math.min(src.length, start));
    const e = Math.max(s, Math.min(src.length, end));
    if (e > s) {
      boundaries.add(s);
      boundaries.add(e);
    }
  };

  for (const m of searchMatches) addRange(m.start, m.end);
  for (const err of errorLocations) {
    addRange(err.lineStart, err.lineEnd);
    addRange(err.start, err.end);
  }

  const points = Array.from(boundaries).sort((a, b) => a - b);
  if (points.length <= 2) {
    return [{ text: src, kind: 'plain', isActiveSearch: false, isActiveError: false }];
  }

  const activeSearch = activeSearchIndex >= 0 ? searchMatches[activeSearchIndex] : null;
  const activeError = activeErrorIndex >= 0 ? errorLocations[activeErrorIndex] : null;
  const segments = [];

  for (let i = 0; i < points.length - 1; i += 1) {
    const segStart = points[i];
    const segEnd = points[i + 1];
    if (segEnd <= segStart) continue;

    const isActiveSearch = Boolean(activeSearch && segStart >= activeSearch.start && segEnd <= activeSearch.end);
    const isSearch = isActiveSearch || searchMatches.some((m) => segStart >= m.start && segEnd <= m.end);

    const isActiveErrorToken = Boolean(activeError && activeError.end > activeError.start && segStart >= activeError.start && segEnd <= activeError.end);
    const isActiveErrorLine = Boolean(activeError && segStart >= activeError.lineStart && segEnd <= activeError.lineEnd);
    const isErrorToken = isActiveErrorToken || errorLocations.some((e) => e.end > e.start && segStart >= e.start && segEnd <= e.end);
    const isErrorLine = isActiveErrorLine || errorLocations.some((e) => segStart >= e.lineStart && segEnd <= e.lineEnd);

    let kind = 'plain';
    if (isActiveSearch) kind = 'active-search';
    else if (isActiveErrorToken) kind = 'active-error-token';
    else if (isSearch) kind = 'search';
    else if (isErrorToken) kind = 'error-token';
    else if (isActiveErrorLine) kind = 'active-error-line';
    else if (isErrorLine) kind = 'error-line';

    const isActiveErrorTarget = isActiveErrorToken || (isActiveErrorLine && (!activeError || activeError.end <= activeError.start));

    segments.push({
      text: src.slice(segStart, segEnd),
      kind,
      isActiveSearch,
      isActiveError: isActiveErrorTarget,
    });
  }

  return segments;
}
