import * as fs from 'fs';
import * as http from 'http';
import * as path from 'path';
import { execFileSync } from 'child_process';
import {
  analyzeFlagHealth,
  buildDiagnostics,
  FlagsmithClient,
  isUniformlyDisabled,
  loadConfig,
  previewReapAcrossFiles,
  reapFlagInSource,
  scanDirectoryForFlags,
  walkSourceFiles,
} from '@flaglens/core';
import { generateTypedSdk } from './codegen';

interface TelemetryEvent {
  id: string;
  timestamp: string;
  flagName: string;
  envName: string;
  ok: boolean;
  latencyMs: number;
  errorMessage?: string;
}

interface WatchdogIncident {
  id: string;
  timestamp: string;
  flagName: string;
  envName: string;
  reason: string;
  action: string;
  errorRatePct: number;
  latencyMs: number;
}

interface WatchdogState {
  enabled: boolean;
  errorThresholdPct: number;
  minSamples: number;
  events: TelemetryEvent[];
  incidents: WatchdogIncident[];
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

function readBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += String(chunk);
    });
    req.on('end', () => {
      if (!raw.trim()) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw) as Record<string, unknown>);
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  });
  res.end(JSON.stringify(payload));
}

function resolveDashboardDist(): string | null {
  const candidates = [
    path.resolve(__dirname, '../../dashboard/dist'),
    path.resolve(__dirname, '../../../packages/dashboard/dist'),
    path.resolve(process.cwd(), 'packages/dashboard/dist'),
  ];
  return candidates.find((p) => fs.existsSync(path.join(p, 'index.html'))) || null;
}

export async function startControlTowerServer(options: {
  port?: number;
  cwd?: string;
}): Promise<http.Server> {
  const cwd = options.cwd || process.cwd();
  const port = options.port || 4173;
  const config = loadConfig(cwd);
  const client = new FlagsmithClient({
    baseUrl: config.baseUrl,
    apiKey: config.apiKey,
    projectId: config.projectId,
    cacheTtlMs: 5_000,
  });

  const watchdog: WatchdogState = {
    enabled: true,
    errorThresholdPct: 30,
    minSamples: 3,
    events: [],
    incidents: [],
  };

  async function buildOverview(forceRefresh = false) {
    const snapshot = await client.getProjectSnapshot(forceRefresh);
    const rawRefs = scanDirectoryForFlags(cwd);
    const references = rawRefs.map((r) => ({
      ...r,
      filePath: path.relative(cwd, r.filePath).replace(/\\/g, '/'),
    }));
    const report = analyzeFlagHealth(snapshot, references, config.staleAfterDays);
    const diagnostics = buildDiagnostics(snapshot, references, config.staleAfterDays);
    const files = walkSourceFiles(cwd).map((f) => path.relative(cwd, f).replace(/\\/g, '/'));

    return {
      snapshot,
      report,
      diagnostics,
      references,
      files,
      staleAfterDays: config.staleAfterDays,
      watchdog,
    };
  }

  const distDir = resolveDashboardDist();

  const server = http.createServer(async (req, res) => {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
      });
      res.end();
      return;
    }

    const reqUrl = new URL(req.url || '/', `http://localhost:${port}`);

    try {
      if (reqUrl.pathname === '/api/overview' && req.method === 'GET') {
        const force = reqUrl.searchParams.get('refresh') === '1';
        sendJson(res, 200, await buildOverview(force));
        return;
      }

      if (reqUrl.pathname === '/api/toggle' && req.method === 'POST') {
        const body = await readBody(req);
        const flagName = String(body.flagName || '');
        const envName = String(body.envName || 'Development');
        const snap = await client.getProjectSnapshot(false);
        const feature = snap.features.find((f) => f.name === flagName);
        if (!feature) {
          sendJson(res, 404, { error: `Flag "${flagName}" not found` });
          return;
        }
        const envState = Object.values(feature.environments).find(
          (e) => e.envName.toLowerCase() === envName.toLowerCase()
        );
        if (!envState) {
          sendJson(res, 404, { error: `Environment "${envName}" not found` });
          return;
        }
        const nextEnabled =
          typeof body.enabled === 'boolean' ? body.enabled : !envState.enabled;

        await client.toggleFlag({
          envKey: envState.envKey,
          featureId: feature.id,
          featureStateId: envState.featureStateId,
          enabled: nextEnabled,
          useV2Versioning: envState.useV2Versioning,
        });

        sendJson(res, 200, await buildOverview(true));
        return;
      }

      if (reqUrl.pathname === '/api/generate' && req.method === 'POST') {
        const snap = await client.getProjectSnapshot(true);
        const generatedCode = generateTypedSdk(snap);
        const outPath = path.resolve(cwd, 'examples/demo-app/src/flaglens.generated.ts');
        fs.mkdirSync(path.dirname(outPath), { recursive: true });
        fs.writeFileSync(outPath, generatedCode, 'utf8');
        sendJson(res, 200, {
          outPath: path.relative(cwd, outPath).replace(/\\/g, '/'),
          code: generatedCode,
        });
        return;
      }

      if (reqUrl.pathname === '/api/reap/preview' && req.method === 'POST') {
        const body = await readBody(req);
        const flagName = String(body.flagName || '');
        const snap = await client.getProjectSnapshot(false);
        const feature = snap.features.find((f) => f.name === flagName);
        if (!feature) {
          sendJson(res, 404, { error: `Flag "${flagName}" not found` });
          return;
        }
        const keepEnabled =
          typeof body.keepEnabled === 'boolean'
            ? body.keepEnabled
            : !isUniformlyDisabled(feature);
        const files = walkSourceFiles(cwd);
        const previews = previewReapAcrossFiles(files, flagName, keepEnabled, (f) =>
          fs.readFileSync(f, 'utf8')
        ).map((p) => ({
          ...p,
          filePath: path.relative(cwd, p.filePath).replace(/\\/g, '/'),
        }));

        sendJson(res, 200, { flagName, keepEnabled, previews });
        return;
      }

      if (reqUrl.pathname === '/api/reap/apply' && req.method === 'POST') {
        const body = await readBody(req);
        const flagName = String(body.flagName || '');
        const createBranch = Boolean(body.createBranch);
        const snap = await client.getProjectSnapshot(false);
        const feature = snap.features.find((f) => f.name === flagName);
        if (!feature) {
          sendJson(res, 404, { error: `Flag "${flagName}" not found` });
          return;
        }
        const keepEnabled =
          typeof body.keepEnabled === 'boolean'
            ? body.keepEnabled
            : !isUniformlyDisabled(feature);
        const files = walkSourceFiles(cwd);
        const modified: string[] = [];
        let removals = 0;

        for (const file of files) {
          if (file.endsWith('.py')) continue;
          const original = fs.readFileSync(file, 'utf8');
          const resReap = reapFlagInSource(original, flagName, keepEnabled);
          if (resReap.changed) {
            fs.writeFileSync(file, resReap.code, 'utf8');
            modified.push(path.relative(cwd, file).replace(/\\/g, '/'));
            removals += resReap.removals;
          }
        }

        let branchName: string | undefined;
        if (createBranch && modified.length > 0) {
          branchName = `chore/flaglens-reap-${flagName}-${Date.now().toString().slice(-4)}`;
          execFileSync('git', ['checkout', '-b', branchName], { cwd });
          execFileSync('git', ['add', ...modified], { cwd });
          execFileSync('git', ['commit', '-m', `chore(flagsmith): prune stale flag ${flagName}`], {
            cwd,
          });
        }

        sendJson(res, 200, {
          flagName,
          modified,
          removals,
          branchName,
          overview: await buildOverview(true),
        });
        return;
      }

      if (reqUrl.pathname === '/api/telemetry' && req.method === 'POST') {
        const body = await readBody(req);
        const flagName = String(body.flagName || 'new_checkout_flow');
        const envName = String(body.envName || 'Development');
        const ok = Boolean(body.ok);
        const latencyMs = Number(body.latencyMs || (ok ? 48 : 890));
        const errorMessage = body.errorMessage ? String(body.errorMessage) : undefined;

        const event: TelemetryEvent = {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          timestamp: new Date().toISOString(),
          flagName,
          envName,
          ok,
          latencyMs,
          errorMessage,
        };
        watchdog.events = [event, ...watchdog.events].slice(0, 40);

        const recentForFlag = watchdog.events
          .filter((e) => e.flagName === flagName && e.envName === envName)
          .slice(0, 10);
        const failCount = recentForFlag.filter((e) => !e.ok).length;
        const errorRatePct =
          recentForFlag.length > 0
            ? Math.round((failCount / recentForFlag.length) * 100)
            : 0;

        let rolledBack = false;
        let incident: WatchdogIncident | undefined;

        if (
          watchdog.enabled &&
          !ok &&
          recentForFlag.length >= watchdog.minSamples &&
          errorRatePct >= watchdog.errorThresholdPct
        ) {
          const snap = await client.getProjectSnapshot(false);
          const feature = snap.features.find((f) => f.name === flagName);
          const envState = feature
            ? Object.values(feature.environments).find(
                (e) => e.envName.toLowerCase() === envName.toLowerCase()
              )
            : undefined;

          if (feature && envState && envState.enabled) {
            await client.toggleFlag({
              envKey: envState.envKey,
              featureId: feature.id,
              featureStateId: envState.featureStateId,
              enabled: false,
              useV2Versioning: envState.useV2Versioning,
            });
            rolledBack = true;
            incident = {
              id: `inc-${Date.now()}`,
              timestamp: new Date().toISOString(),
              flagName,
              envName: envState.envName,
              reason: errorMessage || `Error rate reached ${errorRatePct}% (${failCount}/${recentForFlag.length} requests failed)`,
              action: `Auto-toggled "${flagName}" OFF in ${envState.envName}`,
              errorRatePct,
              latencyMs,
            };
            watchdog.incidents = [incident, ...watchdog.incidents].slice(0, 20);
          }
        }

        sendJson(res, 200, {
          recorded: event,
          errorRatePct,
          rolledBack,
          incident,
          watchdog,
        });
        return;
      }

      if (reqUrl.pathname === '/api/watchdog/config' && req.method === 'POST') {
        const body = await readBody(req);
        if (typeof body.enabled === 'boolean') watchdog.enabled = body.enabled;
        if (typeof body.errorThresholdPct === 'number') watchdog.errorThresholdPct = body.errorThresholdPct;
        if (typeof body.minSamples === 'number') watchdog.minSamples = body.minSamples;
        sendJson(res, 200, { watchdog });
        return;
      }

      if (reqUrl.pathname === '/api/watchdog/reset' && req.method === 'POST') {
        watchdog.events = [];
        watchdog.incidents = [];
        sendJson(res, 200, { watchdog });
        return;
      }

      // Serve static Control Tower dashboard bundle if built
      if (distDir) {
        const relPath = reqUrl.pathname === '/' ? 'index.html' : reqUrl.pathname.replace(/^\/+/, '');
        const candidate = path.resolve(distDir, relPath);
        if (candidate.startsWith(distDir) && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          const ext = path.extname(candidate);
          res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
          fs.createReadStream(candidate).pipe(res);
          return;
        }
        const indexHtml = path.join(distDir, 'index.html');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        fs.createReadStream(indexHtml).pipe(res);
        return;
      }

      sendJson(res, 200, {
        status: 'FlagLens API running',
        hint: 'Build packages/dashboard to serve the Control Tower UI at this port.',
      });
    } catch (err) {
      sendJson(res, 500, {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  await new Promise<void>((resolve) => {
    server.listen(port, () => resolve());
  });

  console.log(`\n\x1b[36m\x1b[1mFlagLens Control Tower\x1b[0m running at \x1b[4mhttp://localhost:${port}\x1b[0m`);
  console.log(`  Connected to Flagsmith Project ${config.projectId} (${config.baseUrl})\n`);
  return server;
}

