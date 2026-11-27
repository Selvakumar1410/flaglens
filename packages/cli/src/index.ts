#!/usr/bin/env node
import { Command } from 'commander';
import { FlagsmithClient, loadConfig } from '@flaglens/core';
import { runStatusCommand } from './commands/status';
import { runGenerateCommand } from './commands/generate';
import { runReapCommand } from './commands/reap';
import { startControlTowerServer } from './server';

const program = new Command();

program
  .name('flaglens')
  .description('FlagLens: Type-safe Codegen, Health Analyzer & Automated AST Flag Reaper for Flagsmith')
  .version('1.0.0');

program
  .command('status')
  .description('Show Flagsmith environment states, codebase references, and health score')
  .option('--stale-days <days>', 'Override stale threshold in days', (v) => Number(v))
  .action(async (opts: { staleDays?: number }) => {
    await runStatusCommand({ staleDays: opts.staleDays });
  });

program
  .command('generate')
  .description('Generate strongly-typed TypeScript definitions and React hooks from Flagsmith')
  .option('-o, --out <path>', 'Output TypeScript file path', 'src/flaglens.generated.ts')
  .action(async (opts: { out: string }) => {
    await runGenerateCommand({ out: opts.out });
  });

program
  .command('reap')
  .description('Safely remove dead feature flag branches using AST transformations')
  .option('-f, --flag <name>', 'Target a specific flag by name')
  .option('--stale-days <days>', 'Override stale threshold in days', (v) => Number(v))
  .option('--dry-run', 'Preview diffs without modifying files', false)
  .option('--pr', 'Commit changes to a new branch and open a GitHub PR', false)
  .action(async (opts: { flag?: string; staleDays?: number; dryRun?: boolean; pr?: boolean }) => {
    await runReapCommand(opts);
  });

program
  .command('toggle <flagName>')
  .description('Toggle a Flagsmith flag in an environment (e.g. Development or Production)')
  .requiredOption('-e, --env <environment>', 'Environment name (e.g. Development, Production)')
  .option('--on', 'Enable the flag')
  .option('--off', 'Disable the flag')
  .action(async (flagName: string, opts: { env: string; on?: boolean; off?: boolean }) => {
    const config = loadConfig(process.cwd());
    const client = new FlagsmithClient({
      baseUrl: config.baseUrl,
      apiKey: config.apiKey,
      projectId: config.projectId,
    });
    const snapshot = await client.getProjectSnapshot(true);
    const feature = snapshot.features.find((f) => f.name === flagName);
    if (!feature) {
      throw new Error(`Flag "${flagName}" not found in project ${snapshot.projectId}`);
    }
    const envState = Object.values(feature.environments).find(
      (e) => e.envName.toLowerCase() === opts.env.toLowerCase()
    );
    if (!envState) {
      throw new Error(`Environment "${opts.env}" not found for flag "${flagName}"`);
    }
    const nextEnabled = opts.on ? true : opts.off ? false : !envState.enabled;
    await client.toggleFlag({
      envKey: envState.envKey,
      featureId: feature.id,
      featureStateId: envState.featureStateId,
      enabled: nextEnabled,
      useV2Versioning: envState.useV2Versioning,
    });
    console.log(`\n\x1b[32m✔ Toggled "${flagName}" in ${envState.envName} -> ${nextEnabled ? 'ON' : 'OFF'}\x1b[0m\n`);
  });

program
  .command('ui')
  .description('Launch the FlagLens Control Tower standalone web dashboard and Watchdog server')
  .option('-p, --port <port>', 'Port for Control Tower', (v) => Number(v), 4173)
  .action(async (opts: { port: number }) => {
    await startControlTowerServer({ port: opts.port });
  });

program.parseAsync(process.argv).catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`\x1b[31mError:\x1b[0m ${message}`);
  process.exit(1);
});

