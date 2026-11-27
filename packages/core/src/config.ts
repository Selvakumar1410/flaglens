import * as fs from 'fs';
import * as path from 'path';
import { FlagLensConfig } from './types';

export const DEFAULT_BASE_URL = 'https://api.flagsmith.com/api/v1';

/**
 * Parse a .env file into a key-value record without requiring external dependencies.
 */
export function parseEnvFile(content: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const normalized = line.startsWith('export ') ? line.slice(7).trim() : line;
    const eqIdx = normalized.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = normalized.slice(0, eqIdx).trim();
    let value = normalized.slice(eqIdx + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    result[key] = value;
  }
  return result;
}

/**
 * Find workspace root by walking upward for flaglens.config.json or .env.
 */
export function findProjectRoot(startDir: string): string {
  let current = path.resolve(startDir);
  while (true) {
    if (
      fs.existsSync(path.join(current, 'flaglens.config.json')) ||
      fs.existsSync(path.join(current, '.env'))
    ) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return path.resolve(startDir);
    }
    current = parent;
  }
}

/**
 * Load FlagLens configuration from process.env, .env, and flaglens.config.json.
 */
export function loadConfig(startDir: string = process.cwd()): FlagLensConfig {
  const root = findProjectRoot(startDir);
  const envPath = path.join(root, '.env');
  const fileEnv = fs.existsSync(envPath)
    ? parseEnvFile(fs.readFileSync(envPath, 'utf8'))
    : {};

  const getEnv = (key: string): string | undefined =>
    process.env[key] ?? fileEnv[key];

  const configPath = path.join(root, 'flaglens.config.json');
  let fileConfig: Partial<FlagLensConfig> = {};
  if (fs.existsSync(configPath)) {
    try {
      fileConfig = JSON.parse(fs.readFileSync(configPath, 'utf8')) as Partial<FlagLensConfig>;
    } catch {
      fileConfig = {};
    }
  }

  const baseUrl = (getEnv('FLAGSMITH_BASE_URL') || fileConfig.baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '');
  const apiKey = getEnv('FLAGSMITH_API_KEY') || fileConfig.apiKey || '';
  const projectIdRaw = getEnv('FLAGSMITH_PROJECT_ID') ?? fileConfig.projectId;
  const projectId = Number(projectIdRaw || 0);

  return {
    baseUrl,
    apiKey,
    projectId,
    staleAfterDays: typeof fileConfig.staleAfterDays === 'number' ? fileConfig.staleAfterDays : 14,
    include: Array.isArray(fileConfig.include) ? fileConfig.include : ['examples/**/*.{ts,tsx,js,jsx}'],
    devEnvKey: getEnv('FLAGSMITH_DEV_ENV_KEY'),
    prodEnvKey: getEnv('FLAGSMITH_PROD_ENV_KEY'),
  };
}

