import * as fs from 'fs';
import * as path from 'path';
import { FlagsmithClient, loadConfig } from '@flaglens/core';
import { generateTypedSdk } from '../codegen';

export async function runGenerateCommand(options: { out: string; cwd?: string }): Promise<void> {
  const cwd = options.cwd || process.cwd();
  const config = loadConfig(cwd);
  const client = new FlagsmithClient({
    baseUrl: config.baseUrl,
    apiKey: config.apiKey,
    projectId: config.projectId,
  });

  const snapshot = await client.getProjectSnapshot(true);
  const outputCode = generateTypedSdk(snapshot);
  const outPath = path.resolve(cwd, options.out);

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, outputCode, 'utf8');

  console.log(`\n\x1b[32m✔ Generated FlagLens typed SDK:\x1b[0m ${outPath}`);
  console.log(`  Flags typed (${snapshot.features.length}): ${snapshot.features.map((f) => f.name).join(', ')}\n`);
}

