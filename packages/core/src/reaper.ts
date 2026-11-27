import { parse } from '@babel/parser';
import traverse from '@babel/traverse';
import * as t from '@babel/types';

export interface ReapResult {
  changed: boolean;
  code: string;
  removals: number;
}

interface TextPatch {
  start: number;
  end: number;
  replacement: string;
}

const BOOLEAN_FLAG_METHODS = new Set([
  'hasFeature',
  'useFlag',
  'useTypedFlag',
]);

function isMatchingBooleanFlagCall(node: t.Node, flagName: string): boolean {
  if (!t.isCallExpression(node)) return false;
  let methodName: string | null = null;

  if (t.isIdentifier(node.callee)) {
    methodName = node.callee.name;
  } else if (t.isMemberExpression(node.callee) && t.isIdentifier(node.callee.property)) {
    methodName = node.callee.property.name;
  }

  if (!methodName || !BOOLEAN_FLAG_METHODS.has(methodName)) return false;
  const firstArg = node.arguments[0];
  return t.isStringLiteral(firstArg) && firstArg.value === flagName;
}

function evaluateCondition(
  node: t.Node,
  flagName: string,
  keepEnabled: boolean
): { matched: true; truthy: boolean } | { matched: false } {
  if (isMatchingBooleanFlagCall(node, flagName)) {
    return { matched: true, truthy: keepEnabled };
  }
  if (
    t.isUnaryExpression(node) &&
    node.operator === '!' &&
    isMatchingBooleanFlagCall(node.argument, flagName)
  ) {
    return { matched: true, truthy: !keepEnabled };
  }
  return { matched: false };
}

function unwrapBlock(code: string, block: t.BlockStatement): string {
  if (block.body.length === 0) return '';
  const first = block.body[0];
  const last = block.body[block.body.length - 1];
  if (first.start == null || last.end == null) {
    return code.slice((block.start ?? 0) + 1, (block.end ?? 1) - 1);
  }
  return code.slice(first.start, last.end);
}

function applySinglePass(
  code: string,
  flagName: string,
  keepEnabled: boolean
): { code: string; removals: number } {
  const ast = parse(code, {
    sourceType: 'unambiguous',
    plugins: ['typescript', 'jsx'],
  });

  const patches: TextPatch[] = [];

  traverse(ast, {
    IfStatement(nodePath) {
      const res = evaluateCondition(nodePath.node.test, flagName, keepEnabled);
      if (!res.matched || nodePath.node.start == null || nodePath.node.end == null) return;

      const survivor = res.truthy ? nodePath.node.consequent : nodePath.node.alternate;
      if (!survivor) {
        patches.push({ start: nodePath.node.start, end: nodePath.node.end, replacement: '' });
      } else if (t.isBlockStatement(survivor)) {
        patches.push({
          start: nodePath.node.start,
          end: nodePath.node.end,
          replacement: unwrapBlock(code, survivor),
        });
      } else if (survivor.start != null && survivor.end != null) {
        patches.push({
          start: nodePath.node.start,
          end: nodePath.node.end,
          replacement: code.slice(survivor.start, survivor.end),
        });
      }
      nodePath.skip();
    },

    ConditionalExpression(nodePath) {
      const res = evaluateCondition(nodePath.node.test, flagName, keepEnabled);
      if (!res.matched || nodePath.node.start == null || nodePath.node.end == null) return;

      const survivor = res.truthy ? nodePath.node.consequent : nodePath.node.alternate;
      if (survivor.start == null || survivor.end == null) return;

      const parent = nodePath.parent;
      if (
        t.isJSXExpressionContainer(parent) &&
        parent.start != null &&
        parent.end != null &&
        (t.isJSXElement(survivor) || t.isJSXFragment(survivor))
      ) {
        patches.push({
          start: parent.start,
          end: parent.end,
          replacement: code.slice(survivor.start, survivor.end),
        });
      } else {
        patches.push({
          start: nodePath.node.start,
          end: nodePath.node.end,
          replacement: code.slice(survivor.start, survivor.end),
        });
      }
      nodePath.skip();
    },

    LogicalExpression(nodePath) {
      const { node } = nodePath;
      const res = evaluateCondition(node.left, flagName, keepEnabled);
      if (!res.matched || node.start == null || node.end == null) return;
      if (node.right.start == null || node.right.end == null) return;

      const parent = nodePath.parent;
      const inJsx = t.isJSXExpressionContainer(parent) && parent.start != null && parent.end != null;

      if (node.operator === '&&') {
        if (res.truthy) {
          const targetStart =
            inJsx && (t.isJSXElement(node.right) || t.isJSXFragment(node.right))
              ? parent.start!
              : node.start;
          const targetEnd =
            inJsx && (t.isJSXElement(node.right) || t.isJSXFragment(node.right))
              ? parent.end!
              : node.end;
          patches.push({
            start: targetStart,
            end: targetEnd,
            replacement: code.slice(node.right.start, node.right.end),
          });
        } else if (inJsx) {
          patches.push({ start: parent.start!, end: parent.end!, replacement: '' });
        } else {
          patches.push({ start: node.start, end: node.end, replacement: 'false' });
        }
      } else if (node.operator === '||') {
        patches.push({
          start: node.start,
          end: node.end,
          replacement: res.truthy ? 'true' : code.slice(node.right.start, node.right.end),
        });
      }
      nodePath.skip();
    },
  });

  if (patches.length === 0) {
    return { code, removals: 0 };
  }

  // Sort back-to-front and drop any overlapping nested spans (next pass handles them cleanly).
  patches.sort((a, b) => b.start - a.start);
  let nextCode = code;
  let lastAppliedStart = Infinity;
  let applied = 0;

  for (const patch of patches) {
    if (patch.end > lastAppliedStart) continue;
    nextCode = nextCode.slice(0, patch.start) + patch.replacement + nextCode.slice(patch.end);
    lastAppliedStart = patch.start;
    applied += 1;
  }

  return { code: nextCode, removals: applied };
}

/**
 * Safely prune boolean feature-flag branches for `flagName` using surgical AST span replacement,
 * leaving all unrelated code formatting untouched.
 */
export function reapFlagInSource(
  code: string,
  flagName: string,
  keepEnabled: boolean
): ReapResult {
  let current = code;
  let totalRemovals = 0;

  for (let pass = 0; pass < 10; pass += 1) {
    const result = applySinglePass(current, flagName, keepEnabled);
    if (result.removals === 0) break;
    current = result.code;
    totalRemovals += result.removals;
  }

  return {
    changed: totalRemovals > 0,
    code: current,
    removals: totalRemovals,
  };
}

export interface FileReapPreview {
  filePath: string;
  before: string;
  after: string;
  removals: number;
}

/**
 * Preview AST flag pruning across a list of source files without writing to disk.
 */
export function previewReapAcrossFiles(
  files: string[],
  flagName: string,
  keepEnabled: boolean,
  readFileFn: (file: string) => string
): FileReapPreview[] {
  const previews: FileReapPreview[] = [];
  for (const file of files) {
    if (file.endsWith('.py')) continue;
    const before = readFileFn(file);
    const res = reapFlagInSource(before, flagName, keepEnabled);
    if (res.changed) {
      previews.push({
        filePath: file,
        before,
        after: res.code,
        removals: res.removals,
      });
    }
  }
  return previews;
}

