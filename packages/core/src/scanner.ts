import * as fs from 'fs';
import * as path from 'path';
import { parse } from '@babel/parser';
import traverse from '@babel/traverse';
import * as t from '@babel/types';
import { FlagReference } from './types';

const DEFAULT_IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  'out',
  '.next',
  'coverage',
  '.turbo',
  '__pycache__',
  '.venv',
  'venv',
]);

const DEFAULT_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.py']);

const FLAG_METHODS = new Set([
  'hasFeature',
  'getValue',
  'useFlag',
  'useTypedFlag',
  'useRemoteConfig',
  'useTypedRemoteConfig',
  'useMultivariate',
]);

function getCalleeMethodName(callee: t.Expression | t.V8IntrinsicIdentifier): string | null {
  if (t.isIdentifier(callee)) {
    return callee.name;
  }
  if (t.isMemberExpression(callee) && t.isIdentifier(callee.property)) {
    return callee.property.name;
  }
  return null;
}

function recordLiteralRef(
  refs: FlagReference[],
  filePath: string,
  methodName: string,
  literal: t.StringLiteral,
  callNode: t.Node
): void {
  if (!literal.loc || literal.start == null || literal.end == null) return;
  if (!callNode.loc || callNode.start == null || callNode.end == null) return;

  refs.push({
    filePath,
    flagName: literal.value,
    methodName,
    line: literal.loc.start.line,
    column: literal.loc.start.column + 1,
    endLine: literal.loc.end.line,
    endColumn: literal.loc.end.column - 1,
    startOffset: callNode.start,
    endOffset: callNode.end,
    argStartOffset: literal.start + 1,
    argEndOffset: literal.end - 1,
  });
}

/**
 * Scan Python source for Flagsmith Python SDK calls (`has_feature`, `get_feature_value`, `is_feature_enabled`).
 */
export function scanPythonForFlags(code: string, filePath: string): FlagReference[] {
  const refs: FlagReference[] = [];
  const pattern = /\b(has_feature|get_feature_value|is_feature_enabled)\s*\(\s*(['"])([a-zA-Z0-9_.-]+)\2/g;
  const lineStarts: number[] = [0];
  for (let i = 0; i < code.length; i += 1) {
    if (code[i] === '\n') lineStarts.push(i + 1);
  }

  const getPos = (offset: number) => {
    let low = 0;
    let high = lineStarts.length - 1;
    while (low <= high) {
      const mid = (low + high) >> 1;
      if (lineStarts[mid] <= offset) low = mid + 1;
      else high = mid - 1;
    }
    const lineIdx = Math.max(0, high);
    return { line: lineIdx + 1, column: offset - lineStarts[lineIdx] + 1 };
  };

  let match: RegExpExecArray | null;
  while ((match = pattern.exec(code)) !== null) {
    const methodName = match[1];
    const flagName = match[3];
    const fullStart = match.index;
    const fullEnd = match.index + match[0].length;
    const argStartOffset = match.index + match[0].lastIndexOf(flagName);
    const argEndOffset = argStartOffset + flagName.length;
    const startPos = getPos(argStartOffset);
    const endPos = getPos(argEndOffset);

    refs.push({
      filePath,
      flagName,
      methodName,
      line: startPos.line,
      column: startPos.column,
      endLine: endPos.line,
      endColumn: endPos.column,
      startOffset: fullStart,
      endOffset: fullEnd,
      argStartOffset,
      argEndOffset,
    });
  }

  return refs;
}

/**
 * Scan a TypeScript/JavaScript or Python source string for Flagsmith/FlagLens flag references.
 */
export function scanSourceForFlags(code: string, filePath: string): FlagReference[] {
  if (filePath.endsWith('.py')) {
    return scanPythonForFlags(code, filePath);
  }

  const refs: FlagReference[] = [];
  let ast: t.File;

  try {
    ast = parse(code, {
      sourceType: 'unambiguous',
      plugins: ['typescript', 'jsx'],
      errorRecovery: true,
    });
  } catch {
    return refs;
  }

  traverse(ast, {
    CallExpression(nodePath) {
      const { node } = nodePath;
      const methodName = getCalleeMethodName(node.callee);
      if (!methodName) return;

      if (FLAG_METHODS.has(methodName)) {
        const firstArg = node.arguments[0];
        if (t.isStringLiteral(firstArg)) {
          recordLiteralRef(refs, filePath, methodName, firstArg, node);
        }
        return;
      }

      if (methodName === 'useFlags' && t.isArrayExpression(node.arguments[0])) {
        for (const el of node.arguments[0].elements) {
          if (t.isStringLiteral(el)) {
            recordLiteralRef(refs, filePath, methodName, el, node);
          }
        }
      }
    },
  });

  return refs;
}

/**
 * Recursively walk a directory for TS/JS/Python source files, skipping generated/vendor folders.
 */
export function walkSourceFiles(
  rootDir: string,
  extensions: Set<string> = DEFAULT_EXTENSIONS
): string[] {
  const results: string[] = [];
  if (!fs.existsSync(rootDir)) return results;

  const walk = (dir: string) => {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (!DEFAULT_IGNORED_DIRS.has(entry.name)) {
          walk(path.join(dir, entry.name));
        }
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name);
        if (extensions.has(ext) && !entry.name.endsWith('.generated.ts')) {
          results.push(path.join(dir, entry.name));
        }
      }
    }
  };

  walk(rootDir);
  return results;
}

/**
 * Scan multiple files in a directory for flag usages.
 */
export function scanDirectoryForFlags(rootDir: string): FlagReference[] {
  const files = walkSourceFiles(rootDir);
  const refs: FlagReference[] = [];
  for (const file of files) {
    const code = fs.readFileSync(file, 'utf8');
    refs.push(...scanSourceForFlags(code, file));
  }
  return refs;
}
