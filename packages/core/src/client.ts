import {
  FlagEnvironmentState,
  FlagVariation,
  NormalizedFeature,
  ProjectSnapshot,
  RawEnvironment,
  RawFeature,
  RawFeatureState,
} from './types';

export class FlagsmithApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly body?: string
  ) {
    super(message);
    this.name = 'FlagsmithApiError';
  }
}

export interface FlagsmithClientOptions {
  baseUrl?: string;
  apiKey: string;
  projectId: number;
  cacheTtlMs?: number;
  maxRetries?: number;
}

function safeParseJson(raw: string | number | boolean | null): {
  parsed: Record<string, unknown> | unknown[] | null;
  isJson: boolean;
} {
  if (typeof raw !== 'string') {
    return { parsed: null, isJson: false };
  }
  const trimmed = raw.trim();
  if (!(trimmed.startsWith('{') || trimmed.startsWith('['))) {
    return { parsed: null, isJson: false };
  }
  try {
    const parsed = JSON.parse(trimmed);
    if (parsed !== null && typeof parsed === 'object') {
      return { parsed, isJson: true };
    }
    return { parsed: null, isJson: false };
  } catch {
    return { parsed: null, isJson: false };
  }
}

function extractOptionValue(opt: RawFeature['multivariate_options'][number]): string | number | boolean | null {
  if (opt.string_value !== null && opt.string_value !== undefined) return opt.string_value;
  if (opt.integer_value !== null && opt.integer_value !== undefined) return opt.integer_value;
  if (opt.boolean_value !== null && opt.boolean_value !== undefined) return opt.boolean_value;
  return null;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class FlagsmithClient {
  private readonly baseUrl: string;
  private readonly origin: string;
  private readonly apiKey: string;
  private readonly projectId: number;
  private readonly cacheTtlMs: number;
  private readonly maxRetries: number;

  private cachedSnapshot: ProjectSnapshot | null = null;
  private cacheExpiresAt = 0;

  constructor(options: FlagsmithClientOptions) {
    this.baseUrl = (options.baseUrl || 'https://api.flagsmith.com/api/v1').replace(/\/+$/, '');
    this.origin = new URL(this.baseUrl).origin;
    this.apiKey = options.apiKey;
    this.projectId = options.projectId;
    this.cacheTtlMs = options.cacheTtlMs ?? 30_000;
    this.maxRetries = options.maxRetries ?? 3;
  }

  public invalidateCache(): void {
    this.cachedSnapshot = null;
    this.cacheExpiresAt = 0;
  }

  private async requestJson<T>(url: string, init: RequestInit = {}): Promise<T> {
    if (!this.apiKey) {
      throw new FlagsmithApiError('Missing FLAGSMITH_API_KEY in configuration or .env', 401);
    }

    let attempt = 0;
    while (true) {
      const response = await fetch(url, {
        ...init,
        headers: {
          Authorization: `Api-Key ${this.apiKey}`,
          'Content-Type': 'application/json',
          ...(init.headers || {}),
        },
      });

      if (response.status === 429 && attempt < this.maxRetries) {
        const retryAfterSec = Number(response.headers.get('Retry-After') || '0');
        const waitMs = retryAfterSec > 0 ? retryAfterSec * 1000 : 500 * Math.pow(2, attempt);
        attempt += 1;
        await sleep(waitMs);
        continue;
      }

      const contentType = response.headers.get('content-type') || '';
      const rawText = await response.text();

      if (!response.ok) {
        throw new FlagsmithApiError(
          `Flagsmith API request failed (${response.status} ${response.statusText}) at ${url}`,
          response.status,
          rawText.slice(0, 400)
        );
      }

      if (!rawText.trim()) {
        return {} as T;
      }

      if (!contentType.includes('application/json') && !rawText.trim().startsWith('{') && !rawText.trim().startsWith('[')) {
        throw new FlagsmithApiError(
          `Expected JSON from Flagsmith API at ${url} but received "${contentType}"`,
          response.status,
          rawText.slice(0, 200)
        );
      }

      try {
        return JSON.parse(rawText) as T;
      } catch {
        throw new FlagsmithApiError(
          `Invalid JSON returned from Flagsmith API at ${url}`,
          response.status,
          rawText.slice(0, 200)
        );
      }
    }
  }

  /**
   * Fetch all records across Flagsmith paginated ({ results, next }) or array responses.
   */
  private async fetchAllPages<T>(initialUrl: string): Promise<T[]> {
    const items: T[] = [];
    let nextUrl: string | null = initialUrl;

    while (nextUrl) {
      const data: T[] | { results?: T[]; next?: string | null } = await this.requestJson(nextUrl);
      if (Array.isArray(data)) {
        items.push(...data);
        nextUrl = null;
      } else {
        if (Array.isArray(data.results)) {
          items.push(...data.results);
        }
        nextUrl = data.next || null;
      }
    }

    return items;
  }

  public async getProjectSnapshot(forceRefresh = false): Promise<ProjectSnapshot> {
    if (!forceRefresh && this.cachedSnapshot && Date.now() < this.cacheExpiresAt) {
      return this.cachedSnapshot;
    }

    if (!this.projectId) {
      throw new FlagsmithApiError('Missing FLAGSMITH_PROJECT_ID in configuration or .env', 400);
    }

    const [environments, rawFeatures] = await Promise.all([
      this.fetchAllPages<RawEnvironment>(`${this.baseUrl}/projects/${this.projectId}/environments/`),
      this.fetchAllPages<RawFeature>(`${this.baseUrl}/projects/${this.projectId}/features/`),
    ]);

    const statesByEnv = await Promise.all(
      environments.map(async (env) => ({
        env,
        states: await this.fetchAllPages<RawFeatureState>(
          `${this.baseUrl}/environments/${env.api_key}/featurestates/`
        ),
      }))
    );

    const features: NormalizedFeature[] = rawFeatures
      .filter((f) => !f.is_archived)
      .map((feature) => {
        const envMap: Record<string, FlagEnvironmentState> = {};
        let latestUpdated = feature.last_modified_in_any_environment || feature.created_date;

        for (const { env, states } of statesByEnv) {
          const state = states.find((s) => s.feature === feature.id);
          if (!state) continue;

          if (state.updated_at && new Date(state.updated_at).getTime() > new Date(latestUpdated).getTime()) {
            latestUpdated = state.updated_at;
          }

          const { parsed, isJson } = safeParseJson(state.feature_state_value);
          const variations: FlagVariation[] = [];

          if (feature.type === 'MULTIVARIATE') {
            const mvStates = state.multivariate_feature_state_values || [];
            let allocatedPct = 0;
            for (const mvState of mvStates) {
              allocatedPct += mvState.percentage_allocation;
              const opt = feature.multivariate_options.find(
                (o) => o.id === mvState.multivariate_feature_option
              );
              if (opt) {
                variations.push({
                  label: opt.key || `Option_${opt.id}`,
                  value: extractOptionValue(opt),
                  percentage: mvState.percentage_allocation,
                  isControl: false,
                });
              }
            }
            variations.unshift({
              label: 'Control',
              value: state.feature_state_value,
              percentage: Math.max(0, 100 - allocatedPct),
              isControl: true,
            });
          }

          envMap[env.name] = {
            envId: env.id,
            envName: env.name,
            envKey: env.api_key,
            featureStateId: state.id,
            enabled: state.enabled,
            rawValue: state.feature_state_value,
            parsedJsonValue: parsed,
            isJsonValue: isJson,
            variations,
            updatedAt: state.updated_at,
            useV2Versioning: Boolean(env.use_v2_feature_versioning),
          };
        }

        return {
          id: feature.id,
          name: feature.name,
          type: feature.type,
          description: feature.description,
          createdDate: feature.created_date,
          lastModified: latestUpdated,
          isArchived: feature.is_archived,
          environments: envMap,
        };
      });

    const snapshot: ProjectSnapshot = {
      projectId: this.projectId,
      baseUrl: this.baseUrl,
      fetchedAt: new Date().toISOString(),
      environments,
      features,
    };

    this.cachedSnapshot = snapshot;
    this.cacheExpiresAt = Date.now() + this.cacheTtlMs;
    return snapshot;
  }

  /**
   * Toggle a flag in a given environment, supporting both Feature Versioning v2 and legacy v1.
   */
  public async toggleFlag(options: {
    envKey: string;
    featureId: number;
    enabled: boolean;
    featureStateId?: number;
    useV2Versioning?: boolean;
  }): Promise<void> {
    const useV2 = options.useV2Versioning ?? true;

    if (useV2) {
      const url = `${this.origin}/api/__future__/environments/${options.envKey}/features/${options.featureId}/`;
      // Fetch existing environment feature payload first so toggling enabled never wipes value, variants, or segment overrides.
      const existing = await this.requestJson<{
        environment_default?: Record<string, unknown>;
        segment_overrides?: unknown[];
      }>(url);

      const envDefault: Record<string, unknown> = {
        ...(existing.environment_default || {}),
        enabled: options.enabled,
      };
      // Flagsmith rejects `variants: []` on non-multivariate features with HTTP 400.
      if (Array.isArray(envDefault.variants) && envDefault.variants.length === 0) {
        delete envDefault.variants;
      }
      if (envDefault.value === null) {
        delete envDefault.value;
      }

      const updatedPayload = {
        ...existing,
        environment_default: envDefault,
      };

      await this.requestJson(url, {
        method: 'PATCH',
        body: JSON.stringify(updatedPayload),
      });
    } else {
      if (!options.featureStateId) {
        throw new FlagsmithApiError('featureStateId is required when Feature Versioning v2 is disabled', 400);
      }
      const url = `${this.baseUrl}/environments/${options.envKey}/featurestates/${options.featureStateId}/`;
      await this.requestJson(url, {
        method: 'PATCH',
        body: JSON.stringify({
          enabled: options.enabled,
        }),
      });
    }

    this.invalidateCache();
  }
}
