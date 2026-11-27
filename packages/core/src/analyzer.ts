import {
  FlagDiagnostic,
  FlagHealthItem,
  FlagHealthReport,
  FlagReference,
  NormalizedFeature,
  ProjectSnapshot,
} from './types';

export function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => Array(n + 1).fill(0));

  for (let i = 0; i <= m; i += 1) dp[i][0] = i;
  for (let j = 0; j <= n; j += 1) dp[0][j] = j;

  for (let i = 1; i <= m; i += 1) {
    for (let j = 1; j <= n; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + cost
      );
    }
  }
  return dp[m][n];
}

export function findClosestFlag(input: string, validNames: string[]): string | undefined {
  let bestName: string | undefined;
  let bestDist = Infinity;
  const maxAllowed = Math.max(3, Math.floor(input.length / 2));

  for (const candidate of validNames) {
    const dist = levenshtein(input.toLowerCase(), candidate.toLowerCase());
    if (dist < bestDist && dist <= maxAllowed) {
      bestDist = dist;
      bestName = candidate;
    }
  }
  return bestName;
}

export function isUniformlyEnabled(feature: NormalizedFeature): boolean {
  const envStates = Object.values(feature.environments);
  return envStates.length > 0 && envStates.every((e) => e.enabled);
}

export function isUniformlyDisabled(feature: NormalizedFeature): boolean {
  const envStates = Object.values(feature.environments);
  return envStates.length > 0 && envStates.every((e) => !e.enabled);
}

export function daysSince(isoDate: string, nowMs = Date.now()): number {
  const parsed = Date.parse(isoDate);
  if (Number.isNaN(parsed)) return 0;
  return Math.max(0, Math.floor((nowMs - parsed) / 86_400_000));
}

export function analyzeFlagHealth(
  snapshot: ProjectSnapshot,
  references: FlagReference[],
  staleAfterDays = 14,
  nowMs = Date.now()
): FlagHealthReport {
  const validNames = new Set(snapshot.features.map((f) => f.name));
  const unknownReferencesCount = references.filter((r) => !validNames.has(r.flagName)).length;

  let activeCount = 0;
  let staleCount = 0;
  let orphanedCount = 0;

  const items: FlagHealthItem[] = snapshot.features.map((feature) => {
    const refCount = references.filter((r) => r.flagName === feature.name).length;
    const ageDays = daysSince(feature.lastModified, nowMs);
    const allEnabled = isUniformlyEnabled(feature);
    const allDisabled = isUniformlyDisabled(feature);

    if (refCount === 0) {
      orphanedCount += 1;
      return {
        feature,
        status: 'orphaned',
        daysSinceLastChange: ageDays,
        referenceCount: 0,
        reason: 'Flag exists in Flagsmith but has 0 references in scanned code',
      };
    }

    if (allEnabled && ageDays >= staleAfterDays) {
      staleCount += 1;
      return {
        feature,
        status: 'stale_enabled',
        daysSinceLastChange: ageDays,
        referenceCount: refCount,
        reason: `Enabled across all environments for ${ageDays} days (threshold: ${staleAfterDays}d)`,
      };
    }

    if (allDisabled && ageDays >= staleAfterDays) {
      staleCount += 1;
      return {
        feature,
        status: 'stale_disabled',
        daysSinceLastChange: ageDays,
        referenceCount: refCount,
        reason: `Disabled across all environments for ${ageDays} days (threshold: ${staleAfterDays}d)`,
      };
    }

    activeCount += 1;
    return {
      feature,
      status: 'active',
      daysSinceLastChange: ageDays,
      referenceCount: refCount,
      reason: allEnabled
        ? `Enabled across all environments (${ageDays}d old — eligible for cleanup after ${staleAfterDays}d)`
        : 'Actively varies across environments or recently modified',
    };
  });

  const penalty = staleCount * 15 + orphanedCount * 10 + unknownReferencesCount * 20;
  const healthScore = Math.max(0, Math.min(100, 100 - penalty));

  return {
    totalFlags: snapshot.features.length,
    activeCount,
    staleCount,
    orphanedCount,
    unknownReferencesCount,
    healthScore,
    items,
  };
}

export function buildDiagnostics(
  snapshot: ProjectSnapshot,
  references: FlagReference[],
  staleAfterDays = 14,
  nowMs = Date.now()
): FlagDiagnostic[] {
  const validNames = snapshot.features.map((f) => f.name);
  const featureByName = new Map(snapshot.features.map((f) => [f.name, f]));
  const diagnostics: FlagDiagnostic[] = [];

  for (const ref of references) {
    const feature = featureByName.get(ref.flagName);
    if (!feature) {
      const suggestion = findClosestFlag(ref.flagName, validNames);
      diagnostics.push({
        reference: ref,
        type: 'unknown_flag',
        message: suggestion
          ? `Unknown Flagsmith flag "${ref.flagName}". Did you mean "${suggestion}"?`
          : `Unknown Flagsmith flag "${ref.flagName}" (not found in project ${snapshot.projectId}).`,
        suggestion,
      });
      continue;
    }

    const ageDays = daysSince(feature.lastModified, nowMs);
    if ((isUniformlyEnabled(feature) || isUniformlyDisabled(feature)) && ageDays >= staleAfterDays) {
      const stateLabel = isUniformlyEnabled(feature) ? '100% enabled' : '100% disabled';
      diagnostics.push({
        reference: ref,
        type: 'stale_flag',
        message: `Stale flag "${ref.flagName}" has been ${stateLabel} across all environments for ${ageDays} days. Run "flaglens reap --flag ${ref.flagName}" to prune.`,
      });
    }
  }

  return diagnostics;
}

