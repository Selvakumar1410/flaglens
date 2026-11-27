import * as fs from 'fs';
import * as path from 'path';
import { execFileSync } from 'child_process';
import {
  analyzeFlagHealth,
  FlagsmithClient,
  isUniformlyDisabled,
  isUniformlyEnabled,
  loadConfig,
  reapFlagInSource,
  scanDirectoryForFlags,
  walkSourceFiles,
} from '@flaglens/core';

export interface ReapCommandOptions {
  flag?: string;
  dryRun?: boolean;
  staleDays?: number;
  pr?: boolean;
  cwd?: string;
}

function printSimpleDiff(filePath: string, before: string, after: string): void {
  const oldLines = before.split(/\r?\n/);
  const newLines = after.split(/\r?\n/);
  const newSet = new Set(newLines);
  const oldSet = new Set(oldLines);

  console.log(`\n\x1b[1m--- ${filePath}\x1b[0m`);
  console.log(`\x1b[1m+++ ${filePath} (pruned)\x1b[0m`);
  for (const line of oldLines) {
    if (!newSet.has(line) && line.trim()) {
      console.log(`\x1b[31m- ${line}\x1b[0m`);
    }
  }
  for (const line of newLines) {
    if (!oldSet.has(line) && line.trim()) {
      console.log(`\x1b[32m+ ${line}\x1b[0m`);
    }
  }
}

export async function runReapCommand(options: ReapCommandOptions): Promise<void> {
  const cwd = options.cwd || process.cwd();
  const config = loadConfig(cwd);
  const client = new FlagsmithClient({
    baseUrl: config.baseUrl,
    apiKey: config.apiKey,
    projectId: config.projectId,
  });

  const snapshot = await client.getProjectSnapshot(true);
  const refs = scanDirectoryForFlags(cwd);
  const staleDays = options.staleDays ?? config.staleAfterDays;
  const report = analyzeFlagHealth(snapshot, refs, staleDays);

  let targets: Array<{ name: string; keepEnabled: boolean }> = [];

  if (options.flag) {
    const feature = snapshot.features.find((f) => f.name === options.flag);
    if (!feature) {
      throw new Error(`Flag "${options.flag}" was not found in Flagsmith project ${snapshot.projectId}`);
    }
    const keepEnabled = !isUniformlyDisabled(feature);
    targets = [{ name: feature.name, keepEnabled }];
  } else {
    targets = report.items
      .filter((item) => item.status === 'stale_enabled' || item.status === 'stale_disabled')
      .map((item) => ({
        name: item.feature.name,
        keepEnabled: item.status === 'stale_enabled' || isUniformlyEnabled(item.feature),
      }));
  }

  if (targets.length === 0) {
    console.log(`\n\x1b[32m✔ No stale flags eligible for reaping (threshold: ${staleDays} days).\x1b[0m`);
    console.log('  Tip: Pass --flag <name> or --stale-days 0 to target a specific flag.\n');
    return;
  }

  const files = walkSourceFiles(cwd);
  const modifiedFiles: string[] = [];
  let totalRemovals = 0;

  for (const file of files) {
    if (file.endsWith('.py')) continue;
    const original = fs.readFileSync(file, 'utf8');
    let current = original;
    let fileRemovals = 0;

    for (const target of targets) {
      const result = reapFlagInSource(current, target.name, target.keepEnabled);
      if (result.changed) {
        current = result.code;
        fileRemovals += result.removals;
      }
    }

    if (fileRemovals > 0) {
      totalRemovals += fileRemovals;
      const rel = path.relative(cwd, file);
      modifiedFiles.push(rel);
      printSimpleDiff(rel, original, current);

      if (!options.dryRun) {
        fs.writeFileSync(file, current, 'utf8');
      }
    }
  }

  console.log(
    `\n${options.dryRun ? '\x1b[33m[DRY RUN]\x1b[0m ' : '\x1b[32m✔ Reaped\x1b[0m '}${totalRemovals} flag check(s) across ${modifiedFiles.length} file(s) for: ${targets.map((t) => t.name).join(', ')}\n`
  );

  if (!options.dryRun && options.pr && modifiedFiles.length > 0) {
    const flagSlug = targets.map((t) => t.name).join('-');
    const branch = `chore/flaglens-reap-${flagSlug}`;
    const commitMsg = `chore(flagsmith): prune stale flag ${targets.map((t) => t.name).join(', ')}`;

    execFileSync('git', ['checkout', '-b', branch], { cwd, stdio: 'inherit' });
    execFileSync('git', ['add', ...modifiedFiles], { cwd, stdio: 'inherit' });
    execFileSync('git', ['commit', '-m', commitMsg], { cwd, stdio: 'inherit' });

    try {
      execFileSync(
        'gh',
        [
          'pr',
          'create',
          '--title',
          commitMsg,
          '--body',
          `Automated dead-flag cleanup by **FlagLens Reaper**.\n\nPruned ${totalRemovals} check(s) for: ${targets.map((t) => `\`${t.name}\``).join(', ')}.`,
        ],
        { cwd, stdio: 'inherit' }
      );
    } catch {
      console.log(
        `\x1b[33mBranch "${branch}" committed locally. Push and run \`gh pr create\` once GitHub remote/CLI is configured.\x1b[0m\n`
      );
    }
  }
}

