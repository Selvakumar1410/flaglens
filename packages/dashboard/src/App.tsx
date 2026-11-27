import { useCallback, useEffect, useMemo, useState } from 'react';

interface FlagVariation {
  label: string;
  value: string | number | boolean | null;
  percentage: number;
  isControl: boolean;
}

interface FlagEnvState {
  envId: number;
  envName: string;
  envKey: string;
  enabled: boolean;
  rawValue: string | number | boolean | null;
  isJsonValue: boolean;
  variations: FlagVariation[];
  updatedAt: string;
}

interface NormalizedFeature {
  id: number;
  name: string;
  type: string;
  lastModified: string;
  environments: Record<string, FlagEnvState>;
}

interface FlagReference {
  filePath: string;
  flagName: string;
  methodName: string;
  line: number;
}

interface FlagDiagnostic {
  reference: FlagReference;
  type: 'unknown_flag' | 'stale_flag';
  message: string;
  suggestion?: string;
}

interface FlagHealthItem {
  feature: NormalizedFeature;
  status: 'active' | 'stale_enabled' | 'stale_disabled' | 'orphaned';
  daysSinceLastChange: number;
  referenceCount: number;
  reason: string;
}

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

interface OverviewPayload {
  snapshot: {
    projectId: number;
    baseUrl: string;
    fetchedAt: string;
    environments: Array<{ id: number; name: string; api_key: string }>;
    features: NormalizedFeature[];
  };
  report: {
    totalFlags: number;
    activeCount: number;
    staleCount: number;
    orphanedCount: number;
    unknownReferencesCount: number;
    healthScore: number;
    items: FlagHealthItem[];
  };
  diagnostics: FlagDiagnostic[];
  references: FlagReference[];
  files: string[];
  watchdog: {
    enabled: boolean;
    errorThresholdPct: number;
    minSamples: number;
    events: TelemetryEvent[];
    incidents: WatchdogIncident[];
  };
}

interface ReapPreview {
  filePath: string;
  before: string;
  after: string;
  removals: number;
}

type TabKey = 'matrix' | 'codebase' | 'reaper' | 'watchdog';

const TAB_TITLES: Record<TabKey, { title: string; subtitle: string }> = {
  matrix: {
    title: 'Multi-Environment Flag Matrix',
    subtitle: 'Manage live Flagsmith feature states, remote config JSON, and multivariate traffic splits.',
  },
  codebase: {
    title: 'Codebase Dependency Map',
    subtitle: 'AST-scanned TypeScript, React, and Python references mapped directly to Flagsmith.',
  },
  reaper: {
    title: 'AST Reaper Studio',
    subtitle: 'Preview surgical dead-code branch removal and commit cleanups without altering formatting.',
  },
  watchdog: {
    title: 'Canary Watchdog & Auto-Rollback',
    subtitle: 'Real-time runtime error monitoring that auto-disables crashing flags in Flagsmith.',
  },
};

function computeLineDiff(before: string, after: string): Array<{
  type: 'same' | 'remove' | 'add';
  line: string;
  num: number;
}> {
  const bLines = before.split(/\r?\n/);
  const aLines = after.split(/\r?\n/);
  const aSet = new Set(aLines);
  const bSet = new Set(bLines);
  const rows: Array<{ type: 'same' | 'remove' | 'add'; line: string; num: number }> = [];

  const maxLen = Math.max(bLines.length, aLines.length);
  for (let i = 0; i < maxLen; i += 1) {
    const b = bLines[i];
    const a = aLines[i];
    if (b === a && b !== undefined) {
      rows.push({ type: 'same', line: b, num: i + 1 });
      continue;
    }
    if (b !== undefined && !aSet.has(b)) {
      rows.push({ type: 'remove', line: b, num: i + 1 });
    }
    if (a !== undefined && !bSet.has(a)) {
      rows.push({ type: 'add', line: a, num: i + 1 });
    }
    if (b !== undefined && a !== undefined && aSet.has(b) && bSet.has(a)) {
      rows.push({ type: 'same', line: a, num: i + 1 });
    }
  }
  return rows;
}

export default function App() {
  const [tab, setTab] = useState<TabKey>('matrix');
  const [data, setData] = useState<OverviewPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [lastSyncedAt, setLastSyncedAt] = useState<string>('—');
  const [selectedReapFlag, setSelectedReapFlag] = useState<string>('new_checkout_flow');
  const [reapPreviews, setReapPreviews] = useState<ReapPreview[] | null>(null);
  const [generatedPreview, setGeneratedPreview] = useState<string | null>(null);
  const [watchdogFlag, setWatchdogFlag] = useState<string>('dark_mode_beta');

  const notify = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(null), 4000);
  };

  const fetchOverview = useCallback(async (forceRefresh = false) => {
    const res = await fetch(`/api/overview${forceRefresh ? '?refresh=1' : ''}`);
    if (!res.ok) throw new Error('Failed to load FlagLens overview');
    const json = (await res.json()) as OverviewPayload;
    setData(json);
    setLastSyncedAt(new Date().toLocaleTimeString());
    setLoading(false);
    return json;
  }, []);

  useEffect(() => {
    void fetchOverview(false);
    const timer = window.setInterval(() => void fetchOverview(false), 3000);
    return () => window.clearInterval(timer);
  }, [fetchOverview]);

  const handleSync = async () => {
    setBusyKey('refresh');
    try {
      const json = await fetchOverview(true);
      notify(`Synced ${json.report.totalFlags} flags from Flagsmith (#${json.snapshot.projectId})`);
    } catch (err) {
      notify(`Sync failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusyKey(null);
    }
  };

  const handleToggle = async (flagName: string, envName: string, enabled: boolean) => {
    const key = `${flagName}:${envName}`;
    setBusyKey(key);
    try {
      const res = await fetch('/api/toggle', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ flagName, envName, enabled }),
      });
      const payload = (await res.json()) as OverviewPayload & { error?: string };
      if (!res.ok) throw new Error(payload.error || 'Toggle failed');
      setData(payload);
      setLastSyncedAt(new Date().toLocaleTimeString());
      notify(`${flagName} in ${envName} → ${enabled ? 'ON' : 'OFF'}`);
    } catch (err) {
      notify(`Error: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusyKey(null);
    }
  };

  const handleGenerate = async () => {
    setBusyKey('generate');
    try {
      const res = await fetch('/api/generate', { method: 'POST' });
      const payload = (await res.json()) as { outPath: string; code: string; error?: string };
      if (!res.ok) throw new Error(payload.error || 'Generate failed');
      setGeneratedPreview(payload.code);
      notify(`Generated typed SDK at ${payload.outPath}`);
    } catch (err) {
      notify(`Error: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusyKey(null);
    }
  };

  const handlePreviewReap = async () => {
    setBusyKey('preview-reap');
    try {
      const res = await fetch('/api/reap/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ flagName: selectedReapFlag }),
      });
      const payload = (await res.json()) as { previews: ReapPreview[]; error?: string };
      if (!res.ok) throw new Error(payload.error || 'Preview failed');
      setReapPreviews(payload.previews);
    } catch (err) {
      notify(`Error: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusyKey(null);
    }
  };

  const handleApplyReap = async (createBranch: boolean) => {
    setBusyKey('apply-reap');
    try {
      const res = await fetch('/api/reap/apply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ flagName: selectedReapFlag, createBranch }),
      });
      const payload = (await res.json()) as {
        removals: number;
        modified: string[];
        branchName?: string;
        overview: OverviewPayload;
        error?: string;
      };
      if (!res.ok) throw new Error(payload.error || 'Apply failed');
      setData(payload.overview);
      setReapPreviews([]);
      notify(
        payload.branchName
          ? `Pruned ${payload.removals} checks & committed branch ${payload.branchName}`
          : `Pruned ${payload.removals} dead check(s) across ${payload.modified.length} file(s)`
      );
    } catch (err) {
      notify(`Error: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusyKey(null);
    }
  };

  const simulateCrashBurst = async () => {
    setBusyKey('crash');
    try {
      for (let i = 1; i <= 3; i += 1) {
        const res = await fetch('/api/telemetry', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            flagName: watchdogFlag,
            envName: 'Development',
            ok: false,
            latencyMs: 920 + i * 40,
            errorMessage: `HTTP 500 CheckoutException in "${watchdogFlag}" handler (#${i})`,
          }),
        });
        const result = (await res.json()) as { rolledBack?: boolean; incident?: WatchdogIncident };
        if (result.rolledBack && result.incident) {
          notify(`Watchdog Auto-Rollback: ${result.incident.action}`);
        }
      }
      await fetchOverview(true);
    } finally {
      setBusyKey(null);
    }
  };

  const sendHealthyPing = async () => {
    await fetch('/api/telemetry', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        flagName: watchdogFlag,
        envName: 'Development',
        ok: true,
        latencyMs: 42,
      }),
    });
    await fetchOverview(false);
  };

  const resetWatchdog = async () => {
    await fetch('/api/watchdog/reset', { method: 'POST' });
    await fetchOverview(false);
    notify('Watchdog telemetry reset');
  };

  const filteredItems = useMemo(() => {
    if (!data) return [];
    const q = searchQuery.trim().toLowerCase();
    if (!q) return data.report.items;
    return data.report.items.filter(
      (item) =>
        item.feature.name.toLowerCase().includes(q) ||
        item.feature.type.toLowerCase().includes(q)
    );
  }, [data, searchQuery]);

  const refsByFile = useMemo(() => {
    if (!data) return new Map<string, FlagReference[]>();
    const q = searchQuery.trim().toLowerCase();
    const map = new Map<string, FlagReference[]>();
    for (const ref of data.references) {
      if (q && !ref.filePath.toLowerCase().includes(q) && !ref.flagName.toLowerCase().includes(q)) {
        continue;
      }
      const list = map.get(ref.filePath) || [];
      list.push(ref);
      map.set(ref.filePath, list);
    }
    return map;
  }, [data, searchQuery]);

  if (loading || !data) {
    return (
      <div className="loading-screen">
        <div className="spinner" />
        <p>Connecting FlagLens Control Tower to Flagsmith...</p>
      </div>
    );
  }

  const currentHeader = TAB_TITLES[tab];

  return (
    <div className="exec-layout">
      {toast && <div className="toast">{toast}</div>}

      <aside className="sidebar">
        <div className="sidebar-brand">
          <div className="brand-mark">FL</div>
          <div>
            <div className="brand-name">FlagLens</div>
            <div className="brand-sub">Flagsmith Control Tower</div>
          </div>
        </div>

        <div className="nav-section-label">Workspace</div>
        <nav className="side-nav">
          <button
            className={tab === 'matrix' ? 'side-link active' : 'side-link'}
            onClick={() => setTab('matrix')}
          >
            <span>Flag Matrix</span>
            <span className="nav-count">{data.report.totalFlags}</span>
          </button>
          <button
            className={tab === 'codebase' ? 'side-link active' : 'side-link'}
            onClick={() => setTab('codebase')}
          >
            <span>Codebase Map</span>
            <span className="nav-count">{data.references.length}</span>
          </button>
          <button
            className={tab === 'reaper' ? 'side-link active' : 'side-link'}
            onClick={() => setTab('reaper')}
          >
            <span>AST Reaper Studio</span>
            <span className="nav-count">{data.report.staleCount}</span>
          </button>
          <button
            className={tab === 'watchdog' ? 'side-link active' : 'side-link'}
            onClick={() => setTab('watchdog')}
          >
            <span>Canary Watchdog</span>
            <span className={`nav-count ${data.watchdog.incidents.length > 0 ? 'count-alert' : ''}`}>
              {data.watchdog.incidents.length}
            </span>
          </button>
        </nav>

        <div className="sidebar-footer">
          <div className="conn-card">
            <div className="conn-row">
              <span className="live-dot" />
              <strong>Connected</strong>
            </div>
            <div className="conn-meta">Project #{data.snapshot.projectId}</div>
            <div className="conn-url">{data.snapshot.baseUrl}</div>
            <div className="health-meter">
              <div className="health-meter-top">
                <span>Health Score</span>
                <strong>{data.report.healthScore}%</strong>
              </div>
              <div className="health-track">
                <div
                  className="health-fill"
                  style={{ width: `${data.report.healthScore}%` }}
                />
              </div>
            </div>
          </div>
        </div>
      </aside>

      <div className="main-area">
        <header className="topbar">
          <div>
            <h1>{currentHeader.title}</h1>
            <p className="topbar-sub">{currentHeader.subtitle}</p>
          </div>

          <div className="topbar-actions">
            <input
              type="search"
              className="search-input"
              placeholder="Search flags or files..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
            <span className="sync-time">Synced {lastSyncedAt}</span>
            <button
              className="btn btn-secondary"
              onClick={() => void handleSync()}
              disabled={busyKey === 'refresh'}
            >
              {busyKey === 'refresh' ? 'Syncing...' : 'Sync Flagsmith'}
            </button>
            <button
              className="btn btn-primary"
              onClick={() => void handleGenerate()}
              disabled={busyKey === 'generate'}
            >
              {busyKey === 'generate' ? 'Generating...' : 'Generate Typed SDK'}
            </button>
          </div>
        </header>

        <section className="kpi-row">
          <div className="kpi-card">
            <span className="kpi-label">Flag Health Score</span>
            <strong className={`kpi-val ${data.report.healthScore >= 80 ? 'good' : 'warn'}`}>
              {data.report.healthScore}/100
            </strong>
            <span className="kpi-sub">Stale, orphaned & typo checks</span>
          </div>
          <div className="kpi-card">
            <span className="kpi-label">Active Flags</span>
            <strong className="kpi-val">{data.report.totalFlags}</strong>
            <span className="kpi-sub">{data.snapshot.environments.length} environments synced</span>
          </div>
          <div className="kpi-card">
            <span className="kpi-label">Code References</span>
            <strong className="kpi-val">{data.references.length}</strong>
            <span className="kpi-sub">TypeScript / React & Python</span>
          </div>
          <div className="kpi-card">
            <span className="kpi-label">Watchdog Rollbacks</span>
            <strong className={`kpi-val ${data.watchdog.incidents.length > 0 ? 'danger' : 'good'}`}>
              {data.watchdog.incidents.length}
            </strong>
            <span className="kpi-sub">
              {data.watchdog.enabled ? 'ARMED' : 'PAUSED'} (&ge;{data.watchdog.errorThresholdPct}% err)
            </span>
          </div>
        </section>

        {tab === 'matrix' && (
          <section className="surface-card">
            <div className="card-header">
              <h2>Feature Flags ({filteredItems.length})</h2>
              <span className="badge-soft">Live sync with Storefront & VS Code</span>
            </div>

            <div className="flag-list">
              {filteredItems.map((item) => {
                const f = item.feature;
                return (
                  <div className="flag-row-card" key={f.id}>
                    <div className="flag-info">
                      <div className="flag-title-line">
                        <span className="flag-name">{f.name}</span>
                        <span className="pill-type">{f.type}</span>
                        <span className={`pill-status status-${item.status}`}>
                          {item.status.toUpperCase()}
                        </span>
                        <span className="ref-count">{item.referenceCount} ref(s)</span>
                      </div>
                      <p className="flag-desc">{item.reason}</p>

                      {Object.values(f.environments)
                        .filter((e) => e.variations.length > 0)
                        .map((env) => {
                          const activeVars = env.variations.filter((v) => v.percentage > 0);
                          return (
                            <div key={env.envName} className="mv-block">
                              <div className="mv-bar" title={`${env.envName} traffic split`}>
                                {activeVars.map((v) => (
                                  <div
                                    key={v.label}
                                    className={`mv-seg ${v.isControl ? 'mv-ctrl' : 'mv-var'}`}
                                    style={{ width: `${v.percentage}%` }}
                                  >
                                    {v.value !== null ? String(v.value) : v.label} ({v.percentage}%)
                                  </div>
                                ))}
                              </div>
                              <div className="mv-legend">
                                <span className="mv-env-label">{env.envName}:</span>
                                {env.variations.map((v) => (
                                  <span key={v.label} className="mv-pill">
                                    {v.value !== null ? String(v.value) : v.label}: {v.percentage}%
                                  </span>
                                ))}
                              </div>
                            </div>
                          );
                        })}

                      {Object.values(f.environments).some((e) => e.isJsonValue) && (
                        <pre className="json-box">
                          {String(Object.values(f.environments).find((e) => e.isJsonValue)?.rawValue)}
                        </pre>
                      )}
                    </div>

                    <div className="env-toggle-group">
                      {Object.values(f.environments).map((env) => {
                        const loadingSwitch = busyKey === `${f.name}:${env.envName}`;
                        return (
                          <button
                            key={env.envName}
                            className={`switch-card ${env.enabled ? 'is-on' : 'is-off'}`}
                            disabled={loadingSwitch}
                            onClick={() => void handleToggle(f.name, env.envName, !env.enabled)}
                          >
                            <span className="switch-env">{env.envName}</span>
                            <span className="switch-track">
                              <span className="switch-thumb" />
                            </span>
                            <span className="switch-state">
                              {loadingSwitch ? '...' : env.enabled ? 'ON' : 'OFF'}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>

            {generatedPreview && (
              <div className="generated-panel">
                <div className="card-header">
                  <h3>Generated TypeScript SDK (flaglens.generated.ts)</h3>
                  <button className="btn btn-secondary" onClick={() => setGeneratedPreview(null)}>
                    Close
                  </button>
                </div>
                <pre className="code-preview">{generatedPreview}</pre>
              </div>
            )}
          </section>
        )}

        {tab === 'codebase' && (
          <section className="surface-card">
            <div className="card-header">
              <h2>Scanned Files ({refsByFile.size})</h2>
              <span className="badge-soft">Babel TS/React AST + Python SDK Scanner</span>
            </div>

            {data.diagnostics.length > 0 && (
              <div className="diag-alert">
                <h3>Diagnostics ({data.diagnostics.length})</h3>
                {data.diagnostics.map((d, idx) => (
                  <div className="diag-line" key={idx}>
                    <span className="diag-badge">
                      {d.type === 'unknown_flag' ? 'ERROR' : 'WARN'}
                    </span>
                    <span>
                      <code>{d.reference.filePath}:{d.reference.line}</code> — {d.message}
                    </span>
                  </div>
                ))}
              </div>
            )}

            <div className="file-grid">
              {Array.from(refsByFile.entries()).map(([filePath, refs]) => (
                <div className="file-card" key={filePath}>
                  <div className="file-card-top">
                    <code className="file-path">{filePath}</code>
                    <span className={`lang-pill ${filePath.endsWith('.py') ? 'lang-py' : 'lang-ts'}`}>
                      {filePath.endsWith('.py') ? 'PYTHON' : 'TS / REACT'}
                    </span>
                  </div>
                  <ul className="ref-list">
                    {refs.map((r, i) => (
                      <li key={i}>
                        <span className="line-chip">L{r.line}</span>
                        <code className="method-name">{r.methodName}()</code>
                        <span className="arrow">&rarr;</span>
                        <strong className="flag-token">{r.flagName}</strong>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </section>
        )}

        {tab === 'reaper' && (
          <section className="surface-card">
            <div className="card-header">
              <h2>AST Dead-Flag Reaper Studio</h2>
              <span className="badge-soft">Zero-reformat AST span replacement</span>
            </div>

            <div className="toolbar-row">
              <select
                className="select-control"
                value={selectedReapFlag}
                onChange={(e) => {
                  setSelectedReapFlag(e.target.value);
                  setReapPreviews(null);
                }}
              >
                {data.snapshot.features.map((f) => (
                  <option key={f.id} value={f.name}>
                    {f.name}
                  </option>
                ))}
              </select>
              <button
                className="btn btn-primary"
                onClick={() => void handlePreviewReap()}
                disabled={busyKey === 'preview-reap'}
              >
                {busyKey === 'preview-reap' ? 'Scanning AST...' : 'Preview AST Cleanup Diff'}
              </button>
              {reapPreviews && reapPreviews.length > 0 && (
                <>
                  <button
                    className="btn btn-danger"
                    onClick={() => void handleApplyReap(false)}
                    disabled={busyKey === 'apply-reap'}
                  >
                    Apply Cleanup to Disk
                  </button>
                  <button
                    className="btn btn-secondary"
                    onClick={() => void handleApplyReap(true)}
                    disabled={busyKey === 'apply-reap'}
                  >
                    Apply + Commit Git Branch
                  </button>
                </>
              )}
            </div>

            {reapPreviews && reapPreviews.length === 0 && (
              <p className="empty-state">
                No prunable JS/TS boolean branches found for <code>{selectedReapFlag}</code>.
              </p>
            )}

            {reapPreviews &&
              reapPreviews.map((p) => {
                const diffRows = computeLineDiff(p.before, p.after).filter(
                  (row) => row.type !== 'same'
                );
                return (
                  <div className="diff-card" key={p.filePath}>
                    <div className="diff-head">
                      <code>{p.filePath}</code>
                      <span className="badge-soft">{p.removals} branch(es) pruned</span>
                    </div>
                    <div className="diff-body">
                      {diffRows.map((row, idx) => (
                        <div key={idx} className={`diff-row diff-${row.type}`}>
                          <span className="diff-num">{row.num}</span>
                          <span className="diff-sign">
                            {row.type === 'remove' ? '-' : '+'}
                          </span>
                          <code>{row.line}</code>
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })}
          </section>
        )}

        {tab === 'watchdog' && (
          <section className="surface-card">
            <div className="card-header">
              <h2>Canary Watchdog & Auto-Rollback</h2>
              <span className="badge-soft">
                Threshold: {data.watchdog.errorThresholdPct}% error rate (min {data.watchdog.minSamples} samples)
              </span>
            </div>

            <div className="toolbar-row">
              <select
                className="select-control"
                value={watchdogFlag}
                onChange={(e) => setWatchdogFlag(e.target.value)}
              >
                {data.snapshot.features.map((f) => (
                  <option key={f.id} value={f.name}>
                    Monitor: {f.name}
                  </option>
                ))}
              </select>
              <button className="btn btn-secondary" onClick={() => void sendHealthyPing()}>
                Send Healthy Ping (200 OK)
              </button>
              <button
                className="btn btn-danger"
                onClick={() => void simulateCrashBurst()}
                disabled={busyKey === 'crash'}
              >
                {busyKey === 'crash' ? 'Triggering...' : 'Simulate 3x Crash Burst'}
              </button>
              <button className="btn btn-secondary" onClick={() => void resetWatchdog()}>
                Reset Telemetry
              </button>
            </div>

            <div className="watchdog-grid">
              <div className="subcard">
                <h3>Auto-Rollback Incidents ({data.watchdog.incidents.length})</h3>
                {data.watchdog.incidents.length === 0 ? (
                  <p className="empty-state">
                    No rollbacks triggered yet. Enable <code>{watchdogFlag}</code> in Development and
                    click <strong>Simulate 3x Crash Burst</strong> to trigger automatic Flagsmith rollback.
                  </p>
                ) : (
                  <ul className="incident-list">
                    {data.watchdog.incidents.map((inc) => (
                      <li key={inc.id} className="incident-card">
                        <div className="incident-meta">
                          <span className="pill-status status-stale_enabled">AUTO-ROLLBACK</span>
                          <span>{new Date(inc.timestamp).toLocaleTimeString()}</span>
                        </div>
                        <strong>{inc.action}</strong>
                        <p>{inc.reason}</p>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="subcard">
                <h3>Telemetry Stream ({data.watchdog.events.length})</h3>
                {data.watchdog.events.length === 0 ? (
                  <p className="empty-state">Waiting for incoming telemetry events...</p>
                ) : (
                  <ul className="telemetry-list">
                    {data.watchdog.events.slice(0, 12).map((ev) => (
                      <li key={ev.id} className={`tel-item ${ev.ok ? 'tel-ok' : 'tel-err'}`}>
                        <span className="tel-code">{ev.ok ? '200 OK' : '500 ERR'}</span>
                        <code>{ev.flagName}</code>
                        <span>{ev.latencyMs}ms</span>
                        <span className="tel-time">
                          {new Date(ev.timestamp).toLocaleTimeString()}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
