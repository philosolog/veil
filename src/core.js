'use strict';

function escapeRegExp(value) {
  return value.replace(/[|\\{}()[\]^$+?.]/g, '\\$&');
}

function wildcardToRegExp(pattern, pathMode = false) {
  let source = '';

  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index];
    const next = pattern[index + 1];

    if (char === '*' && next === '*') {
      if (pathMode && pattern[index + 2] === '/') {
        source += '(?:.*/)?';
        index += 2;
      } else {
        source += '.*';
        index += 1;
      }
    } else if (char === '*') {
      source += pathMode ? '[^/]*' : '.*';
    } else if (char === '?') {
      source += pathMode ? '[^/]' : '.';
    } else {
      source += escapeRegExp(char);
    }
  }

  return new RegExp(`^${source}$`, 'i');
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
  const target = normalizedPattern.includes('/') ? normalizedPath : basename;
  return wildcardToRegExp(normalizedPattern, true).test(target);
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
    return wildcardToRegExp(pattern).test(key);
  });
}

function findInlineComment(value) {
  let quote = null;
  let escaped = false;

  for (let index = 0; index < value.length; index += 1) {
    const char = value[index];

    if (escaped) {
      escaped = false;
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
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === '#' && (index === 0 || /\s/.test(value[index - 1]))) {
      return index;
    }
    if (char === '/' && value[index + 1] === '/' && (index === 0 || /\s/.test(value[index - 1]))) {
      return index;
    }
  }

  return value.length;
}

function valueBounds(rawValue) {
  const commentIndex = findInlineComment(rawValue);
  const withoutComment = rawValue.slice(0, commentIndex).replace(/\s+$/, '');
  const leading = withoutComment.length - withoutComment.trimStart().length;
  let start = leading;
  let end = withoutComment.length;

  if (end <= start) {
    return null;
  }

  if (withoutComment[end - 1] === ',') {
    end -= 1;
    while (end > start && /\s/.test(withoutComment[end - 1])) {
      end -= 1;
    }
  }

  const first = withoutComment[start];
  const last = withoutComment[end - 1];
  if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
    start += 1;
    end -= 1;
  }

  if (end <= start || ['{', '['].includes(withoutComment[start])) {
    return null;
  }

  return { start, end };
}

function findSecretRanges(text, includeKeyPatterns, excludeKeyPatterns = []) {
  const ranges = [];
  let lineStart = 0;

  for (const line of text.split(/\n/)) {
    const assignment = /^(\s*(?:export\s+)?(?:"([^"]+)"|'([^']+)'|([A-Za-z_][\w.-]*))\s*(?:=|:)\s*)(.*)$/.exec(line);

    if (assignment) {
      const key = assignment[2] || assignment[3] || assignment[4];
      const prefix = assignment[1];
      const rawValue = assignment[5];
      const included = matchesKey(key, includeKeyPatterns);
      const excluded = matchesKey(key, excludeKeyPatterns);
      const bounds = valueBounds(rawValue);

      if (included && !excluded && bounds) {
        ranges.push({
          key,
          start: lineStart + prefix.length + bounds.start,
          end: lineStart + prefix.length + bounds.end
        });
      }
    }

    lineStart += line.length + 1;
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
  valueBounds,
  wildcardToRegExp
};
