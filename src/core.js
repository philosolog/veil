'use strict';

// Glob patterns become tokens that are matched in one pass over the value. A regular expression
// would backtrack exponentially on patterns such as *a*a*a*b, which any workspace can supply.
const patternCache = new Map();

function patternTokens(pattern, pathMode) {
  const cacheKey = `${pathMode}:${pattern}`;
  let tokens = patternCache.get(cacheKey);
  if (tokens) {
    return tokens;
  }

  tokens = [];
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index];

    if (char === '*' && pattern[index + 1] === '*') {
      if (pathMode && pattern[index + 2] === '/') {
        tokens.push('directories');
        index += 2;
      } else {
        if (tokens[tokens.length - 1] !== 'anything') {
          tokens.push('anything');
        }
        index += 1;
      }
    } else if (char === '*') {
      if (tokens[tokens.length - 1] !== 'anything') {
        tokens.push(pathMode ? 'segment' : 'anything');
      }
    } else if (char === '?') {
      tokens.push(pathMode ? 'segmentChar' : 'anyChar');
    } else {
      tokens.push({ char: char.toLowerCase() });
    }
  }

  if (patternCache.size > 1000) {
    patternCache.clear();
  }
  patternCache.set(cacheKey, tokens);
  return tokens;
}

function matchesWildcard(value, pattern, pathMode = false) {
  const tokens = patternTokens(pattern, pathMode);
  let states = new Set();
  const enter = (set, state) => {
    set.add(state);
    while (['anything', 'segment', 'directories'].includes(tokens[state])) {
      state += 1;
      set.add(state);
    }
  };
  enter(states, 0);

  for (const char of value.split('')) {
    const next = new Set();
    for (const state of states) {
      const token = tokens[state];
      if (token === 'anything' || (token === 'segment' && char !== '/')) {
        enter(next, state);
      } else if (token === 'directories') {
        // Stay inside the directory part; only a slash may leave it.
        next.add(state);
        if (char === '/') {
          enter(next, state + 1);
        }
      } else if (token === 'anyChar' || (token === 'segmentChar' && char !== '/')
        || (token && token.char === char.toLowerCase())) {
        enter(next, state + 1);
      }
    }
    states = next;
    if (states.size === 0) {
      return false;
    }
  }

  return states.has(tokens.length);
}

function normalizePath(value) {
  return value.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\//, '');
}

function matchesFilePattern(relativePath, pattern) {
  if (typeof pattern !== 'string' || pattern.trim() === '') {
    return false;
  }

  const normalizedPath = normalizePath(relativePath);
  const normalizedPattern = normalizePath(pattern.trim());
  const basename = normalizedPath.split('/').pop() || normalizedPath;
  // Test the pattern as written: /.env and ./.env name one file, not every .env.
  const target = /[\\/]/.test(pattern.trim()) ? normalizedPath : basename;
  return matchesWildcard(target, normalizedPattern, true);
}

function isFileIncluded(relativePath, includePatterns, excludePatterns = []) {
  if (!Array.isArray(includePatterns) || includePatterns.length === 0) {
    return false;
  }

  if (excludePatterns.some((pattern) => matchesFilePattern(relativePath, pattern))) {
    return false;
  }

  return includePatterns.some((pattern) => matchesFilePattern(relativePath, pattern));
}

function matchesKey(key, patterns) {
  if (!Array.isArray(patterns) || patterns.length === 0) {
    return false;
  }

  return patterns.some((pattern) => {
    if (typeof pattern !== 'string' || pattern === '') {
      return false;
    }
    return matchesWildcard(key, pattern);
  });
}

function findInlineComment(value, format, afterSpace) {
  // In .properties files a # after the value belongs to the value.
  if (format === 'properties') {
    return value.length;
  }

  const slashComments = format === 'json' || format === 'unknown';
  let quote = null;
  let escaped = false;
  // Only a shell escapes a space outside quotes.
  const shellEscapes = ['env', 'unknown', 'shell'].includes(format);
  let escapedAt = -1;
  // A shell word or a YAML value may contain a non-breaking space.
  const space = ['shell', 'yaml', 'unknown'].includes(format) ? /[ \t]/ : /\s/;

  for (let index = 0; index < value.length; index += 1) {
    const char = value[index];

    if (escaped) {
      escaped = false;
      escapedAt = shellEscapes ? index : -1;
      continue;
    }
    if (char === '\\') {
      escaped = true;
      continue;
    }
    if (quote) {
      if (char === quote) {
        quote = null;
      }
      continue;
    }
    if (char === '"' || char === "'" || char === '`') {
      quote = char;
      continue;
    }
    const spaced = index === 0 ? afterSpace : space.test(value[index - 1]) && escapedAt !== index - 1;
    if (spaced && (char === '#' || (slashComments && index > 0 && char === '/' && value[index + 1] === '/'))) {
      return index;
    }
  }

  return value.length;
}

// afterSpace: whether whitespace separates the value from its key. KEY=#abc is a value, KEY= #abc a comment.
function valueBounds(rawValue, format = 'unknown', afterSpace = true,
  commentIndex = findInlineComment(rawValue, format, afterSpace)) {
  const withoutComment = rawValue.slice(0, commentIndex).trimEnd();
  let start = withoutComment.length - withoutComment.trimStart().length;
  let end = withoutComment.length;

  if (end <= start) {
    return null;
  }

  // A trailing comma is punctuation in JSON and TOML, but part of the value in the other formats.
  if (withoutComment[end - 1] === ',' && ['json', 'toml', 'unknown'].includes(format)) {
    end = withoutComment.slice(0, end - 1).trimEnd().length;
  }

  const first = withoutComment[start];
  if ((first === '"' || first === "'") && withoutComment[end - 1] === first && end - start > 1) {
    start += 1;
    end -= 1;
  }

  return end > start ? { start, end } : null;
}

const FORMATS = {
  json: 'json', jsonc: 'json', json5: 'json', webmanifest: 'json', tfstate: 'json',
  yaml: 'yaml', yml: 'yaml',
  toml: 'toml',
  env: 'env',
  sh: 'shell', bash: 'shell', zsh: 'shell', ksh: 'shell', envrc: 'shell',
  bashrc: 'shell', zshrc: 'shell', bash_profile: 'shell', profile: 'shell',
  properties: 'properties', ini: 'properties', cfg: 'properties', conf: 'properties'
};

function detectFormat(fileName, text) {
  const extensions = fileName.toLowerCase().split(/[\\/]/).pop().split('.').slice(1).reverse();
  const known = extensions.find((extension) => Object.hasOwn(FORMATS, extension));
  if (known) {
    return FORMATS[known];
  }
  // Not a shell group such as { KEY=x; } or a TOML table such as [[name]].
  return /^\s*(?:\{\s*(?:["'}/]|[\w$]+\s*:|$)|\[\s*(?:\{|"(?:\\.|[^"\\])*"\s*[,\]]|\[\s*[{["\d]))/.test(text) ? 'json' : 'unknown';
}

// One key and its separator. The first group is what may stand before a key, so that several
// assignments on a line, commented-out ones and `export KEY=` are all found.
const ASSIGNMENT = /(^|[\s{[(,;#"'`=]|\/\/|(?<=:)|--?|\.(?=["']))(?:"([^"\\]+)"|'([^'\\]+)'|\\"([^"\\]+)\\"|([\p{L}\p{N}_][\p{L}\p{N}_.\/@$-]*(?:\[["']?[\w.-]*["']?\])?))\s*(?:\+?=|:)/gu;
// A line that starts a new assignment. An unclosed quote never reaches past it.
const NEW_ASSIGNMENT = /^\s*(?:export\s+)?["']?[\p{L}_][\p{L}\p{N}_.-]*["']?\s*[=:]\s*[^=\s]/u;
const TABLE = /^\s*\[\[?([^[\]]+)\]\]?\s*(?:[#;].*)?$/;
// YAML tags, anchors and block scalar headers: the value itself is on the following lines.
const VALUE_BELOW = /^(?:[&!]\S*(?:\s+|$))*(?:#.*|[|>][-+\d]*\s*(?:#.*)?)?$/;
// A command substitution that likely has a here-document: on this line or the next.
const HEREDOC = /(?:(?<!(?:^|[^\\])\\)\$\(|`).*<<|\$\(\s*$/;
const BLOCK_SCALAR = /^(?:[&!]\S*\s+)*[|>]/;
const TAGS = /^(?:[&!]\S*[ \t]+)*/;
// A YAML key and its colon, which a space or the end of the line follows. In a:b and 'a: b' the colon is text.
const ENTRY = /^(?:[&!]\S*[ \t]+)*(?:"(?:\\.|[^"\\])*"[ \t]*|'(?:''|[^'])*'[ \t]*|[^"'\s#:&!?[{](?:(?![ \t]#).)*?):(?=[ \t]|$)\s*/;

function findSecretRanges(text, includeKeyPatterns, excludeKeyPatterns = [], fileName = '') {
  const format = detectFormat(fileName, text);
  // A shell may read these files.
  const sourced = ['env', 'unknown', 'shell'].includes(format);
  // Characters the shell reader may still read. After that it reports no end, which hides the text.
  let shellBudget = 1e7;
  const colonNests = format === 'yaml' || format === 'unknown';
  const spans = [];
  const keyCache = new Map();
  const missingQuotes = new Map();

  // true: mask, false: excluded, undefined: decided by the enclosing key, if any.
  function keyRule(key) {
    if (!keyCache.has(key)) {
      keyCache.set(key, matchesKey(key, excludeKeyPatterns)
        ? false
        : matchesKey(key, includeKeyPatterns) || undefined);
    }
    return keyCache.get(key);
  }

  // Rule for a TOML name: the closest of the name itself and the tables it is in.
  function dottedRule(name) {
    const parts = (name.match(/(?:"[^"]*"|'[^']*'|[^."'])+/g) || []).map((part) => part.replace(/["']/g, '').trim());
    for (let count = Math.min(parts.length, 50); count > 0; count -= 1) {
      const rule = keyRule(parts.slice(0, count).join('.')) ?? keyRule(parts[count - 1]);
      if (rule !== undefined) {
        return rule;
      }
    }
    return undefined;
  }

  function mask(start, end, key) {
    if (end > start) {
      spans.push({ key, start, end });
    }
  }

  // Index of the quote (one or three characters) that closes a value, or -1.
  function closingQuote(from, quote, escapes) {
    if (missingQuotes.get(quote) <= from) {
      return -1;
    }
    for (let index = from; index < text.length; index += 1) {
      if (escapes && text[index] === '\\') {
        index += 1;
      } else if ((format === 'yaml' || format === 'unknown') && quote === "'" && text.startsWith("''", index)) {
        // YAML writes a quote inside single quotes as two.
        index += 1;
      } else if (text.startsWith(quote, index)) {
        return index;
      }
    }
    missingQuotes.set(quote, from);
    return -1;
  }

  function scanComment(start, comment) {
    let offset = start;
    for (const line of comment.split(/\r\n|\r|\n/)) {
      scanAssignments(offset, line, false);
      offset += line.length + (text.startsWith('\r\n', offset + line.length) ? 2 : 1);
    }
  }

  // Reads one or more JSON values, or a YAML/TOML flow collection, masking the scalars of matching
  // keys. Returns the end of the collection, or -1 if it is never closed. If it is commented out, the
  // # that starts each line is skipped.
  function scanCollection(from, forced, forcedKey, commented = false) {
    const json = format === 'json';
    const token = json
      ? /\/\/[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)|"(?:\\(?:\r\n|[\s\S])|[^"\\\r\n])*"?|'(?:\\(?:\r\n|[\s\S])|[^'\\\r\n])*'?|[{}[\],:]|(?:[^\s{}[\],:"'/]|\/(?![/*]))+/g
      : format === 'toml'
        ? /#[^\r\n]*|"""|'''|["'{}[\],=]|:(?=[\s"'{[]|$)|(?:[^\s{}[\],:="']|:(?=[^\s"'{[]))(?:[^\s{}[\],:=]|:(?=[^\s"'{[]))*/g
        : /(?<=[ \t\r\n])#[^\r\n]*|"""|'''|["'{}[\],]|:(?=[\s"'{[]|$)|(?:[^\s{}[\],:"']|:(?=[^\s"'{[]))(?:[^\s{}[\],:]|:(?=[^\s"'{[]))*/g;
    const stack = [];
    let current = { rule: forced, key: forcedKey, value: forced, valueKey: forcedKey };
    // Up to here a plain value is masked already.
    let plainUntil = 0;
    token.lastIndex = from;

    for (let match = token.exec(text); match; match = token.exec(text)) {
      const word = match[0];
      const start = match.index;

      // In YAML a # right after other text is part of it.
      if (json ? /^\/[/*]/.test(word) : word[0] === '#' && (!colonNests || /[ \t\r\n]/.test(text[start - 1]))) {
        let before = start;
        while (commented && /[ \t]/.test(text[before - 1])) {
          before -= 1;
        }
        if (commented && /[\r\n]/.test(text[before - 1])) {
          token.lastIndex = start + /^#+/.exec(word)[0].length;
        } else {
          scanComment(start, word);
        }
      } else if (word === '{' || word === '[') {
        stack.push(current);
        current = { rule: current.value, key: current.valueKey, value: current.value, valueKey: current.valueKey };
      } else if (word === '}' || word === ']') {
        if (stack.length === 0) {
          if (!json) {
            return start;
          }
          continue;
        }
        current = stack.pop();
        if (stack.length === 0 && !json) {
          return token.lastIndex;
        }
      } else if (word === ',') {
        current.value = current.rule;
        current.valueKey = current.key;
      } else if (json && /^[^"']*=/.test(word)) {
        // Not JSON after all, such as a template: read the line as assignments.
        let lineStart = start;
        while (lineStart > 0 && !/[\r\n]/.test(text[lineStart - 1])) {
          lineStart -= 1;
        }
        const lineEnd = endOfLine(start);
        scanAssignments(lineStart, text.slice(lineStart, lineEnd), false);
        token.lastIndex = lineEnd;
      } else if (word !== ':' && word !== '=') {
        let innerStart = start;
        let innerEnd = start + word.length;
        const quote = /^["']/.test(word) ? word : '';
        if (quote && json) {
          innerStart += 1;
          innerEnd -= word.length > 1 && word.endsWith(word[0]) ? 1 : 0;
        } else if (quote) {
          innerStart = token.lastIndex;
          const close = closingQuote(innerStart, quote, quote[0] === '"');
          innerEnd = close === -1 ? endOfLine(innerStart) : close;
          token.lastIndex = close === -1 ? innerEnd : close + quote.length;
        }

        // A word followed by a separator is a key; any other word is a value.
        let separator = /\s*:(?=[\s"'{[]|$)/y;
        if (json) {
          separator = /\s*(?:\/\*(?:[^*]|\*(?!\/))*\*\/\s*|\/\/[^\r\n]*[\r\n]\s*)*:/y;
        } else if (format === 'toml') {
          separator = /\s*=/y;
        } else if (quote) {
          separator = /\s*:/y;
        }
        separator.lastIndex = token.lastIndex;
        const textColon = /[ \t]*:[^ \t\r\n[\]{},]/y;
        textColon.lastIndex = token.lastIndex;
        if (json && !quote && current.value && /:[ \t]?$/.test(text.slice(Math.max(from, start - 2), start))
          && text[token.lastIndex] === ':') {
          // Not JSON: a word right after a colon is a value, such as https://host in YAML.
          const rest = /[^\s,{}[\]]*/y;
          rest.lastIndex = start;
          mask(start, start + rest.exec(text)[0].length, current.valueKey);
          token.lastIndex = rest.lastIndex;
        } else if (colonNests && !quote && current.value && textColon.test(text)) {
          // YAML reads a:"b":c as one value.
          if (start >= plainUntil) {
            const rest = /(?:(?![ \t]#)[^,[\]{}\r\n])+/y;
            rest.lastIndex = start;
            plainUntil = start + rest.exec(text)[0].length;
            mask(start, plainUntil, current.valueKey);
          }
        } else if (separator.test(text)) {
          const key = text.slice(innerStart, innerEnd).replace(
            /\\(?:u([\da-f]{4})|x([\da-f]{2})|([\s\S]))/gi,
            (_escape, unicode, hex, char) => char ?? String.fromCharCode(parseInt(unicode || hex, 16))
          );
          const rule = keyRule(key);
          current.value = rule === undefined ? current.rule : rule;
          current.valueKey = rule === undefined ? current.key : key;
          if (json && separator.lastIndex - token.lastIndex > 2) {
            const between = text.slice(token.lastIndex, separator.lastIndex - 1);
            for (const comment of between.matchAll(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g)) {
              scanComment(token.lastIndex + comment.index, comment[0]);
            }
          }
          token.lastIndex = separator.lastIndex;
        } else if (current.value) {
          mask(innerStart, innerEnd, current.valueKey);
        } else if (!json && !quote && word.includes('=')) {
          // An item such as KEY=value or KEY="a value", up to its closing quote or the next item.
          const opening = /^[^=]*=(["'])/.exec(word);
          let close = opening ? closingQuote(start + opening[0].length, opening[1], opening[1] === '"') : -1;
          const nextKey = /(["'])[^"'\r\n]*\1\s*:/y;
          nextKey.lastIndex = Math.max(close, 0);
          if (close !== -1 && nextKey.test(text)) {
            // That quote opens the next key, so this one is plain text and the item ends at a comma.
            close = -1;
          }
          const item = /[^,{}[\]\r\n]*/y;
          item.lastIndex = start;
          const itemEnd = close === -1 ? start + item.exec(text)[0].length : close + 1;
          scanAssignments(start, text.slice(start, itemEnd), false);
          token.lastIndex = Math.max(token.lastIndex, itemEnd);
        }
      }
    }
    return stack.length === 0 ? text.length : -1;
  }

  function endOfLine(offset) {
    const lineBreak = /[\r\n]|$/g;
    lineBreak.lastIndex = offset;
    return lineBreak.exec(text).index;
  }

  // The rest of the line after a collection. Only a comma or a comment is not part of its value.
  function scanTail(from, rule, key) {
    const tail = text.slice(from, endOfLine(from));
    scanAssignments(from, tail, false);
    const end = findInlineComment(tail, format, format === 'toml');
    if (rule && !/^\s*,?\s*$/.test(tail.slice(0, end))) {
      mask(from, from + end, key);
    }
  }

  function excludedNext(rest) {
    const next = /^[\s,;]+(?:export\s+)?["']?([\p{L}_][\p{L}\p{N}_.-]*)["']?\s*[=:]/u.exec(rest);
    return next !== null && keyRule(next[1]) === false;
  }

  // Masks every matching assignment on one line. Returns the first assignment, for nesting, with
  // the matching ones that reach the end of the line, which may continue below, as `open`.
  function scanAssignments(lineStart, line, forced, forcedKey) {
    ASSIGNMENT.lastIndex = 0;
    let first;
    // Up to here the line is a value that is known to end on it.
    let endsHere = 0;

    for (let match = ASSIGNMENT.exec(line); match; match = ASSIGNMENT.exec(line)) {
      // A subscript is part of the key: tokens[], settings['api_key'].
      let key = match[2] || match[3] || match[4] || match[5];
      const separatorEnd = ASSIGNMENT.lastIndex;
      let keyStart = match.index + match[1].length;
      const isFirst = !first;
      let rule = keyRule(key) ?? keyRule(key.replace(/\[.*\]$/, ''));

      const colon = line[separatorEnd - 1] === ':';
      if (isFirst && format !== 'env' && format !== 'shell') {
        // YAML and TOML keys may contain spaces or quoted parts.
        const labelStart = /^[\s#;]*(?:-\s+)*/.exec(line)[0].length;
        const label = line.slice(labelStart, separatorEnd - 1).trim();
        rule = rule ?? keyRule(label) ?? (format === 'toml' ? dottedRule(label) : undefined);
        if (colon && colonNests) {
          keyStart = Math.min(keyStart, labelStart);
        }
      }
      if (isFirst && rule === undefined && forced) {
        rule = true;
        key = forcedKey;
      }

      const valueStart = separatorEnd + line.slice(separatorEnd).search(/\S|$/);
      const raw = line.slice(valueStart);
      const assignment = { key, rule, keyStart, valueStart, raw, colon, open: [] };
      first = first || assignment;

      if (rule) {
        if (colon && colonNests && VALUE_BELOW.test(raw)) {
          // Still look inside a comment on this line.
          ASSIGNMENT.lastIndex = separatorEnd;
          continue;
        }

        // An embedded quoted value ends with its word; anything else runs to the end of the line.
        const substituted = sourced && /\$[({]|`/.test(raw);
        const word = substituted
          ? scanShell(lineStart + valueStart, lineStart + line.length, true).end - lineStart - valueStart
          : /^(?:"(?:\\.|[^"\\])*"|'[^']*')+(?=["'`]?(?:[ \t,;)\]}]|$))/.exec(raw)?.[0].length ?? -1;
        const part = /^(?:"(?:\\.|[^"\\])*"|'[^']*')(?=[\s,;)\]}"'`]|$)/.exec(raw);
        const quoted = word > 0 && /^["']/.test(raw) && ((part && !isFirst) || excludedNext(raw.slice(word)));
        const value = quoted ? raw.slice(0, word) : raw;
        const afterSpace = valueStart > separatorEnd && (format !== 'shell' || /[ \t]/.test(line[valueStart - 1]));
        let comment;
        if (substituted) {
          // A # inside the word is not a comment.
          comment = word < 0
            ? raw.length
            : word + findInlineComment(value.slice(word), format, afterSpace && word === 0);
        }
        const bounds = valueBounds(value, format, afterSpace, comment);
        if (bounds) {
          mask(lineStart + valueStart + bounds.start, lineStart + valueStart + bounds.end, key);
          // Still look at what follows: another key whose value continues below, or a comment.
          if (quoted) {
            ASSIGNMENT.lastIndex = valueStart + (part ? part[0].length : word);
            endsHere = sourced ? Math.max(endsHere, valueStart + word) : 0;
          } else if (valueStart < endsHere) {
            ASSIGNMENT.lastIndex = Math.max(separatorEnd, endsHere);
          } else if (first.open.length < 20) {
            first.open.push(assignment);
            ASSIGNMENT.lastIndex = separatorEnd;
          } else {
            ASSIGNMENT.lastIndex = Math.max(separatorEnd, valueStart + bounds.end);
          }
          continue;
        }
      }
      // Restart on the separator so that it can stand before the next key.
      ASSIGNMENT.lastIndex = colon ? separatorEnd : separatorEnd - 1;
    }
    return first;
  }

  if (format === 'json') {
    scanCollection(0, undefined);
    return toLineRanges(text, spans);
  }

  const lines = [];
  for (const match of text.matchAll(/([^\r\n]*)(?:\r\n|\r|\n|$)/g)) {
    lines.push({ start: match.index, text: match[1] });
  }

  // Where a value on line `index` stops if its quote is never closed, for example while it is typed.
  let settingStops;
  function unclosedEnd(index) {
    if (!settingStops) {
      settingStops = [];
      for (let last = lines.length - 1, at = last; at >= 0; at -= 1) {
        settingStops[at] = lines[last].start + lines[last].text.length;
        last = NEW_ASSIGNMENT.test(lines[at].text) ? at - 1 : last;
      }
    }
    return settingStops[index];
  }

  function lineOf(offset) {
    let low = 0;
    for (let high = lines.length; high - low > 1;) {
      const middle = (low + high) >> 1;
      if (lines[middle].start <= offset) {
        low = middle;
      } else {
        high = middle;
      }
    }
    return low;
  }

  // Whether the (( at `at` is closed by )) on its line, so that << inside it shifts a number.
  function isArithmetic(at) {
    const inside = /(?:"[^"()\r\n]*"|'[^'()\r\n]*'|[^"'\r\n])*/y;
    inside.lastIndex = at + 2;
    const line = inside.exec(text.slice(0, at + 1000))[0];
    let depth = 2;
    for (let index = 0; index < line.length; index += 1) {
      depth += line[index] === '(' ? 1 : line[index] === ')' ? -1 : 0;
      if (depth === 1) {
        return line[index + 1] === ')';
      }
    }
    return false;
  }

  const unquoteMark = (mark) => mark.replace(/"((?:\\.|[^"\\])*\\?)"?|'([^']*)'?|\\(.)/g,
    (_part, double, single, escaped) => double?.replace(/\\([$`"\\])/g, '$1') ?? single ?? escaped);

  // Parentheses that a reading found open at the end of the file, without a here-document after them.
  // They need not be read again. The value tells whether a << in quotes counted from there on.
  const neverClosed = new Map();

  // Reads shell words up to a line break outside quotes and parentheses, or only the first word.
  // closed: whether that end was found (`end` is -1 for a word without one). note: where a comment
  // after the words starts, or -1. words: where the words after the first one start, which may be
  // other assignments. certain: up to where there are no others, which is the end or any comment.
  // heredocs: where the texts of here-documents are.
  function scanShell(from, limit, wordOnly = false) {
    if (shellBudget <= 0) {
      const rest = { start: from, end: text.length };
      return { end: wordOnly ? -1 : text.length, closed: false, note: -1, heredocs: [rest] };
    }
    // What is open, the innermost last: a quote, ( a subshell, $( a parenthesis that belongs to a
    // word, (( arithmetic, ${ an expansion and "${ one inside double quotes.
    // An extensionless file may take the V: in ${V:-a} for a key, so this may start inside one.
    const open = [];
    // How many of each are open, so that the whole list is never searched.
    const count = { '"': 0, "'": 0, '`': 0, '(': 0, '$(': 0, '((': 0, '${': 0, '"${': 0 };
    const opened = [];
    let quotedCommand = false;
    const push = (kind, at) => {
      open.push(kind);
      opened.push({ at, quotedCommand, inBackticks: count['`'] > 0 });
      count[kind] += 1;
    };
    const pop = () => {
      count[open.pop()] -= 1;
      opened.pop();
    };
    if (/\$\{\w+[:=]$/.test(text.slice(Math.max(0, from - 100), from))) {
      push('${');
    }
    let openedAt = from;
    // The first line breaks after it: any, and one that only an open ${ keeps from ending the value.
    let firstBreak = -1;
    let plainBreak = -1;
    // Whether nothing tells where the value ends if something stays open.
    let unclear = false;
    // What a # means here. 0: part of a word, 1: a comment, 2: a comment after a space.
    // A shell word may contain a non-breaking space, but the simple rules take it for a space.
    const separator = format === 'shell' ? /[ \t\r\n;&|]/ : /[\s;&|]/;
    let hash = /[ \t]/.test(text[from - 1]) ? 2 : Number(/\s/.test(text[from - 1]) && separator.test(text[from - 1]));
    let dollar = false;
    let note = -1;
    let certain = -1;
    const words = [];
    const heredocs = [];
    const pending = [];
    const done = (end, closed) => {
      shellBudget -= end === -1 ? limit - from : end - from;
      return { end, closed, note, words, heredocs, certain: certain === -1 ? end : certain };
    };

    let at = from;
    for (; at < limit; at += 1) {
      const char = text[at];
      const inner = open[open.length - 1];
      const expansion = inner === '${' || inner === '"${';
      const hashBefore = hash;
      const afterDollar = dollar;
      hash = 0;
      dollar = char === '$';
      if (open.length === 0) {
        openedAt = at;
        if (hashBefore && at > from) {
          words.push(at + /^-{0,2}/.exec(text.slice(at, at + 2))[0].length);
        }
        firstBreak = -1;
        plainBreak = -1;
      } else if (char === '\n' || char === '\r') {
        firstBreak = firstBreak === -1 ? at : firstBreak;
        if (plainBreak === -1 && count['${'] === open.length) {
          plainBreak = at;
        }
      }

      if (pending.length > 0 && (char === '\n' || char === '\r')) {
        // The text of a here-document is not shell syntax. It ends at a line with only its mark.
        const body = { start: at, end: text.length };
        heredocs.push(body);
        note = -1;
        certain = -1;
        for (const { tabs, mark } of pending.splice(0)) {
          const terminator = new RegExp(`[\\r\\n]${tabs ? '\\t*' : ''}${mark.replace(/[^\w]/g, '\\$&')}(?=[\\r\\n)]|$)`, 'g');
          terminator.lastIndex = at;
          if (!mark || !terminator.test(text)) {
            // No such line, for example while the mark is typed: nothing tells where the text ends.
            return done(text.length, false);
          }
          at = terminator.lastIndex;
        }
        body.end = at;
        at -= 1;
      } else if (char === '<' && text[at + 1] === '<' && text[at + 2] !== '<' && text[at - 1] !== '<' && !expansion
        && (['(', '$(', '`'].includes(inner) || (quotedCommand && inner !== '(('
          && (format === 'shell' || count['('] + count['$('] + count['`'] > 0)))) {
        const start = /<<(-?)[ \t]*((?:"(?:\\[^\r\n]|[^"\\\r\n])*\\?"?|'[^'\r\n]*'?|\\.|[^\s"'\\;&|<>()])*)/y;
        start.lastIndex = at;
        const [opening, tabs, mark] = start.exec(text);
        pending.push({ tabs, mark: unquoteMark(mark) });
        at += opening.length - 1;
      } else if (char === '\\' && inner !== "'") {
        // A line break after it is as if it was not there.
        hash = /[\r\n]/.test(text[at + 1]) ? hashBefore : 0;
        at += text.startsWith('\r\n', at + 1) ? 2 : 1;
      } else if ((char === inner && /["'`]/.test(char)) || (char === '}' && expansion)) {
        pop();
      } else if (inner === "'") {
        // Nothing else is special here.
      } else if (char === '`' || (char === '(' && (afterDollar || (inner !== '"' && !expansion)))) {
        quotedCommand = quotedCommand || inner === '"' || inner === '"${';
        if (char === '(' && text[at + 1] === '(' && isArithmetic(at)) {
          push('((');
          push('((');
          at += 1;
        } else if (char === '(' && inner === '((' && !afterDollar) {
          push('((');
        } else {
          if (!wordOnly && pending.length === 0 && count['`'] === 0
            && neverClosed.has(at) && (neverClosed.get(at) || !quotedCommand)) {
            shellBudget -= at - from;
            return { end: text.length, closed: false, note: -1, heredocs };
          }
          push(char === '`' || (hashBefore && at > from) ? char : '$(', at);
          hash = 1;
        }
      } else if (char === '{' && afterDollar) {
        push(inner === '"' || inner === '"${' ? '"${' : '${');
      } else if (inner === '"') {
        // Nothing else is special here.
      } else if (char === '"' || (char === "'" && inner !== '"${')) {
        push(char);
      } else if (expansion) {
        unclear = unclear || char === '(' || char === '<';
      } else if (char === ')' && ['(', '$(', '(('].includes(inner)) {
        pop();
        hash = inner === '(' ? 1 : 0;
      } else if (char === '#' && hashBefore && inner !== '((') {
        if (open.length === 0) {
          if (wordOnly) {
            return done(at, true);
          }
          note = hashBefore === 2 ? at : -1;
          certain = at;
        }
        const comment = text.slice(at, Math.min(endOfLine(at), limit));
        // A backtick closes even inside a comment.
        const backtick = count['`'] > 0 ? /^(?:\\.|[^\\`])*(?=`)/.exec(comment) : null;
        unclear = unclear || open.length > 0;
        at += (backtick ? backtick[0] : comment).length - 1;
      } else if (open.length === 0 && (char === '\n' || char === '\r' || (wordOnly && /[ \t;]/.test(char)))) {
        return pending.length > 0 ? done(-1, false) : done(at, true);
      } else if (separator.test(char)) {
        hash = char === ' ' || char === '\t' ? 2 : 1;
      }
    }

    // Past the limit: a line break after a \ joins the next line to the word.
    if (open.length === 0 && pending.length === 0 && (at === limit || !wordOnly)) {
      return done(limit, true);
    }
    if (wordOnly) {
      return done(-1, false);
    }
    // A lone open quote stops at the next assignment. With a parenthesis or substitution nothing
    // tells where the value ends, so it is masked to the end.
    unclear = unclear || quotedCommand || pending.length > 0
      || count['('] + count['$('] + count['(('] > 0
      || (count['`'] > 0 && (open.length > 1 || heredocs.length > 0));
    shellBudget -= limit - from;
    if (heredocs.length === 0 && pending.length === 0) {
      open.forEach((kind, depth) => {
        const start = opened[depth];
        if ((kind === '(' || kind === '$(') && !start.inBackticks) {
          neverClosed.set(start.at, start.quotedCommand || neverClosed.get(start.at) === true);
        }
      });
    }
    // Lines joined by a \ belong to it in any case.
    plainBreak = plainBreak === -1 && count['${'] === open.length ? limit : plainBreak;
    const lastSure = Math.max(openedAt, firstBreak === -1 ? limit : firstBreak, plainBreak);
    return { end: unclear ? text.length : unclosedEnd(lineOf(lastSure)), closed: false, note: -1, heredocs };
  }

  const wordStarts = new Set();
  function certainUntil(value) {
    value.words.forEach((word) => wordStarts.add(word));
    return value.certain;
  }

  // The last value that went on below its line. Settings on its later lines end where it ends.
  let read = { index: 0, last: 0, settled: 0 };

  // Where the value that starts at `from` on line `index` ends, which may be on a later line.
  // Values that start before `settled` end with it. After a guessed end, or on the last line of a
  // value with more behind it, another value may start and go on.
  function continuationEnd(index, from, raw) {
    // Private keys pasted with or without quotes.
    const pem = raw.slice(0, findInlineComment(raw, format, true)).indexOf('-----BEGIN ');
    if (pem !== -1 && !raw.includes('-----END ', pem)) {
      const footer = text.indexOf('-----END ', from);
      const end = footer === -1 ? text.length : endOfLine(footer);
      return { end, settled: end };
    }

    if (format === 'shell') {
      if (index > read.index && from < read.settled) {
        return read;
      }
      const value = scanShell(from, text.length);
      read = { index, last: index, end: value.end, note: value.note, settled: value.closed ? certainUntil(value) : 0 };
      return read;
    }

    const triple = /^(?:"""|''')/.exec(raw);
    const quote = triple ? triple[0] : /^["'`]/.exec(raw)?.[0];
    if (quote && format !== 'properties') {
      const escapes = quote[0] === '"' || (!triple && format !== 'yaml' && format !== 'toml');
      const close = closingQuote(from + quote.length, quote, escapes);
      if (close !== -1) {
        // Whatever follows the closing quote is masked too, except a comment.
        const lineEnd = endOfLine(close);
        const tailStart = close + quote.length;
        const tail = text.slice(tailStart, lineEnd);
        const visible = /^\s*(?:,\s*)?(?:#.*)?$/.test(tail);
        return visible ? { end: close, settled: close } : { end: lineEnd, settled: lines[lineOf(close)].start };
      }
      return { end: unclosedEnd(index), settled: 0 };
    }

    if (format !== 'yaml' && format !== 'toml') {
      if (index > read.index && from < read.settled) {
        return read;
      }
      let last = Math.max(index, read.last);
      while (last + 1 < lines.length && /(?:^|[^\\])(?:\\\\)*\\$/.test(lines[last].text)) {
        last += 1;
      }
      const end = lines[last].start + lines[last].text.length;
      // A shell knows which words on the joined lines are assignments.
      const value = sourced && last > index ? scanShell(from, text.length) : undefined;
      read = value?.closed
        ? {
          index,
          last,
          end: Math.max(end, value.end),
          note: value.note > end ? value.note : -1,
          settled: Math.min(end, certainUntil(value))
        }
        : { index, last, end, settled: lines[last].start };
      return read;
    }
    return { end: from, settled: 0 };
  }

  // Keys whose value is on the lines below. rule: true masks nested values, false excludes them.
  const scopes = [];
  let table;
  let skipUntil = 0;
  // Text up to here belongs to a value, so it holds no table header.
  let continuedUntil = 0;
  let settledUntil = 0;
  // A shell may source .env files and files without an extension. A here-document there is masked on
  // top of what the simpler rules mask. Its text is still read by those rules, but never as shell
  // code: for each line, up to where that is.
  const shellReadUntil = new Map();
  // Each unclosed collection is read to the end of the file, so only so many are followed.
  let unclosedCollections = 0;

  for (let index = 0; index < lines.length; index += 1) {
    const { start, text: line } = lines[index];
    if (line.trim() === '') {
      continue;
    }
    if (start < skipUntil) {
      // Inside a collection that is already masked. Look anyway: a stray quote may have hidden its end.
      scanAssignments(start, line, false);
      continue;
    }

    const commented = /^\s*[#;]/.test(line);
    const indent = (commented ? /^[\s#;]*/ : /^\s*/).exec(line)[0].length;
    const content = line.slice(indent);
    while (scopes.length > 0) {
      const scope = scopes[scopes.length - 1];
      if (commented && !scope.commented) {
        // A comment ends a multi-line value unless it is indented into it, but never a mapping.
        if (scope.scalar && /^\s*/.exec(line)[0].length <= scope.indent) {
          scopes.pop();
          continue;
        }
        break;
      }
      const inside = indent > scope.indent || (indent === scope.indent && !scope.scalar && /^-(?:\s|$)/.test(content));
      if (inside && commented === scope.commented) {
        break;
      }
      scopes.pop();
    }
    const scope = scopes[scopes.length - 1];

    if (scope?.scalar) {
      // Literal text: a # is part of it.
      if (scope.rule) {
        mask(start + (commented && scope.commented ? indent : 0), start + line.length, scope.key);
      }
      continue;
    }

    const header = !scope && start >= continuedUntil && TABLE.exec(line);
    if (header) {
      table = { rule: dottedRule(header[1]), key: header[1].trim() };
      continue;
    }

    const enclosing = scope || table;
    const itemStart = /^(?:-[ \t]+)*/.exec(content)[0].length + indent;
    const item = line.slice(itemStart);
    const nodeStart = itemStart + TAGS.exec(item)[0].length;
    if (scope?.rule && !commented && /[[{]/.test(line[nodeStart]) && unclosedCollections < 50) {
      const end = scanCollection(start + nodeStart, true, scope.key);
      if (end !== -1) {
        skipUntil = end;
        scanTail(end, true, scope.key);
        continue;
      }
      unclosedCollections += 1;
    }
    let spanCount = spans.length;
    const first = scanAssignments(start, line, enclosing?.rule, enclosing?.key);
    const note = commented && !scope?.commented && !/^-\s/.test(content);
    const entry = ENTRY.exec(item);
    let literal = false;
    if (scope?.rule && !note && !(entry && first?.valueStart === itemStart + entry[0].length)) {
      // Not a key that was read above, so all of it is the value.
      const bounds = valueBounds(item, format);
      if (bounds && !/^-?$/.test(content.trim())) {
        const value = entry ? item.slice(entry[0].length) : item;
        const from = line.length - value.length + TAGS.exec(value)[0].length;
        const { end } = continuationEnd(index, start + from, line.slice(from));
        mask(start + itemStart + bounds.start, start + itemStart + bounds.end, scope.key);
        if (end > start + line.length) {
          mask(start + itemStart + bounds.start, end, scope.key);
        }
        const block = BLOCK_SCALAR.test(value);
        literal = block || !VALUE_BELOW.test(value);
        if (literal) {
          // Deeper lines belong to it, and a block without a dash goes on as far as its parent does.
          const dash = line.lastIndexOf('-', itemStart - 1);
          const plainIndent = block ? scope.indent : indent;
          scopes.push({
            indent: entry ? itemStart : dash === -1 ? plainIndent : dash,
            commented,
            rule: true,
            key: scope.key,
            scalar: true
          });
        }
      }
      spanCount = spans.length;
    }
    if (!first) {
      continue;
    }

    const valueStart = start + first.valueStart;
    if (/^(?:[&!]\S*\s+)*[[{]/.test(first.raw)
      && unclosedCollections < 50
      && (format === 'toml' || (first.colon && colonNests))) {
      const lineEnd = start + line.length;
      const lineSpans = spans.splice(spanCount);
      const end = scanCollection(valueStart + first.raw.search(/[[{]/), first.rule, first.key, commented);
      unclosedCollections += end === -1 ? 1 : 0;
      if (commented && (end === -1 || /[\r\n][ \t]*[^\s#]/.test(text.slice(lineEnd, end)))) {
        // Not closed inside the comment, so its lines are read one by one.
        spans.length = spanCount;
        spans.push(...lineSpans);
      } else {
        skipUntil = Math.max(end, 0);
        if (end === -1 || (end > lineEnd && !first.rule)) {
          spans.push(...lineSpans);
        } else {
          scanTail(end, first.rule, first.key);
        }
        continue;
      }
    }

    if (first.colon && colonNests && !literal) {
      const below = VALUE_BELOW.test(first.raw);
      // A plain or quoted value continues on deeper lines, so those are masked like a block scalar.
      if (below || first.rule) {
        scopes.push({
          indent: first.keyStart,
          commented,
          rule: first.rule,
          key: first.key,
          scalar: BLOCK_SCALAR.test(first.raw) ? first.rule !== undefined : Boolean(first.rule) && !below
        });
      }
    }

    const lineEnd = start + line.length;
    // Set by the lines above. Values on the same line do not stop each other.
    const settledAbove = settledUntil;
    // A quote on a line joined by a \ may only look open, so it never stops later values.
    const joined = sourced && format !== 'shell' && index <= read.last;
    for (const open of first.open) {
      const openStart = start + open.valueStart;
      const isWord = wordStarts.has(start + open.keyStart);
      if (openStart < settledAbove && !isWord) {
        continue;
      }
      const { end: valueEnd, settled, note = -1 } = continuationEnd(index, openStart, open.raw);
      let end = valueEnd;
      if (end > lineEnd) {
        end = note === -1 ? end : note;
        mask(openStart, end, open.key);
        continuedUntil = Math.max(continuedUntil, valueEnd);
        settledUntil = joined ? settledUntil : Math.max(settledUntil, settled);
      }
      if (sourced && format !== 'shell' && (isWord || openStart >= (shellReadUntil.get(index) ?? 0)) && /\$\(|`/.test(open.raw)) {
        const value = scanShell(openStart, text.length);
        const shown = value.note === -1 ? value.end : value.note;
        const likely = HEREDOC.test(text.slice(openStart, Math.min(shown, lineEnd)));
        // Two values with a literal backtick look like one substitution, so those need a here-document.
        if (likely || (value.end > lineEnd
          && (value.heredocs.length > 0 || (value.closed && open.raw.includes('$('))))) {
          end = shown;
          mask(openStart, end, open.key);
          // Nothing in a substitution that has its here-document on the first line is read again.
          const whole = { start: openStart, end: likely && value.closed ? certainUntil(value) : 0 };
          for (const body of likely && value.closed ? [whole] : value.heredocs) {
            for (let inside = lineOf(body.start) + 1; lines[inside]?.start < body.end; inside += 1) {
              shellReadUntil.set(inside, Math.max(body.end, shellReadUntil.get(inside) ?? 0));
            }
          }
        }
      }
      if (end === text.length) {
        // Everything below is masked.
        return toLineRanges(text, spans);
      }
    }
  }

  return toLineRanges(text, spans);
}

// Merges overlapping spans and splits them per line: a decoration shows its mask once, and a click
// reveals one line.
function toLineRanges(text, spans) {
  const ranges = [];
  spans.sort((left, right) => left.start - right.start || right.end - left.end);

  let covered = 0;
  for (const { key, start, end } of spans) {
    let offset = Math.max(start, covered);
    while (offset < end) {
      const line = /^[^\r\n]*/.exec(text.slice(offset, end))[0];
      const lineEnd = offset + line.length;
      const content = line.trim();
      if (content) {
        const contentStart = offset + line.indexOf(content);
        const previous = ranges[ranges.length - 1];
        if (previous && previous.end === contentStart) {
          previous.end += content.length;
        } else {
          ranges.push({ key, start: contentStart, end: contentStart + content.length });
        }
      }
      offset = lineEnd + 1;
    }
    covered = Math.max(covered, end);
  }
  return ranges;
}

// A cursor placed inside a clickable secret reveals its line; a line stays revealed only while a cursor remains on it.
function nextRevealedLines(previous, cursors, clickableSecrets) {
  return new Set(cursors
    .filter((cursor) => previous.has(cursor.line)
      || clickableSecrets.some((secret) => cursor.offset >= secret.start && cursor.offset <= secret.end))
    .map((cursor) => cursor.line));
}

module.exports = {
  findSecretRanges,
  nextRevealedLines,
  isFileIncluded,
  matchesFilePattern,
  matchesKey,
  valueBounds
};
