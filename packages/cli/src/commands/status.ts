import {
  analyzeFlagHealth,
  buildDiagnostics,
  FlagsmithClient,
  loadConfig,
  scanDirectoryForFlags,
} from '@flaglens/core';

const C = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  green: '\x1b[32m',
  red: '\x1b[31m',
  yellow: '\x1b[33m',
  cyan: '\x1b[36m',
};

export async function runStatusCommand(options: { cwd?: string; staleDays?: number }): Promise<void> {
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
  const diagnostics = buildDiagnostics(snapshot, refs, staleDays);

  console.log(`\n${C.bold}${C.cyan}FlagLens Status${C.reset} ${C.dim}(Project ${snapshot.projectId} @ ${snapshot.baseUrl})${C.reset}`);
  console.log(`${C.bold}Health Score:${C.reset} ${report.healthScore >= 80 ? C.green : C.yellow}${report.healthScore}/100${C.reset}  |  Flags: ${report.totalFlags}  |  Code Refs: ${refs.length}  |  Stale: ${report.staleCount}\n`);

  for (const item of report.items) {
    const envs = Object.values(item.feature.environments)
      .map((e) => `${e.envName}:${e.enabled ? `${C.green}ON${C.reset}` : `${C.red}OFF${C.reset}`}`)
      .join('  ');

    const statusBadge =
      item.status === 'active'
        ? `${C.green}[ACTIVE]${C.reset}`
        : item.status === 'orphaned'
          ? `${C.yellow}[ORPHANED]${C.reset}`
          : `${C.red}[STALE]${C.reset}`;

    console.log(`  ${statusBadge} ${C.bold}${item.feature.name}${C.reset} ${C.dim}(${item.feature.type}, refs: ${item.referenceCount})${C.reset}`);
    console.log(`           ${envs}`);
  }

  const unknowns = diagnostics.filter((d) => d.type === 'unknown_flag');
  if (unknowns.length > 0) {
    console.log(`\n${C.red}${C.bold}Code Diagnostics (${unknowns.length} unknown flag references):${C.reset}`);
    for (const d of unknowns) {
      console.log(`  - ${d.reference.filePath}:${d.reference.line} -> ${d.message}`);
    }
  }
  console.log('');
}

