export interface RawEnvironment {
  id: number;
  uuid: string;
  name: string;
  api_key: string;
  project: number;
  use_v2_feature_versioning?: boolean;
}

export interface RawMultivariateOption {
  id: number;
  uuid: string;
  type: string;
  integer_value: number | null;
  string_value: string | null;
  boolean_value: boolean | null;
  default_percentage_allocation: number;
  key?: string;
}

export interface RawFeature {
  id: number;
  name: string;
  type: 'STANDARD' | 'MULTIVARIATE' | string;
  default_enabled: boolean;
  initial_value: string | null;
  created_date: string;
  description: string | null;
  tags: number[];
  multivariate_options: RawMultivariateOption[];
  is_archived: boolean;
  last_modified_in_any_environment?: string | null;
}

export interface RawMultivariateStateValue {
  id: number;
  multivariate_feature_option: number;
  percentage_allocation: number;
}

export interface RawFeatureState {
  id: number;
  feature: number;
  environment: number;
  enabled: boolean;
  feature_state_value: string | number | boolean | null;
  multivariate_feature_state_values?: RawMultivariateStateValue[];
  updated_at: string;
  created_at: string;
}

export interface FlagVariation {
  label: string;
  value: string | number | boolean | null;
  percentage: number;
  isControl: boolean;
}

export interface FlagEnvironmentState {
  envId: number;
  envName: string;
  envKey: string;
  featureStateId: number;
  enabled: boolean;
  rawValue: string | number | boolean | null;
  parsedJsonValue: Record<string, unknown> | unknown[] | null;
  isJsonValue: boolean;
  variations: FlagVariation[];
  updatedAt: string;
  useV2Versioning: boolean;
}

export interface NormalizedFeature {
  id: number;
  name: string;
  type: 'STANDARD' | 'MULTIVARIATE' | string;
  description: string | null;
  createdDate: string;
  lastModified: string;
  isArchived: boolean;
  environments: Record<string, FlagEnvironmentState>;
}

export interface ProjectSnapshot {
  projectId: number;
  baseUrl: string;
  fetchedAt: string;
  environments: RawEnvironment[];
  features: NormalizedFeature[];
}

export interface FlagLensConfig {
  baseUrl: string;
  apiKey: string;
  projectId: number;
  staleAfterDays: number;
  include: string[];
  devEnvKey?: string;
  prodEnvKey?: string;
}

export interface FlagReference {
  filePath: string;
  flagName: string;
  methodName: string;
  line: number;
  column: number;
  endLine: number;
  endColumn: number;
  startOffset: number;
  endOffset: number;
  argStartOffset: number;
  argEndOffset: number;
}

export interface FlagHealthItem {
  feature: NormalizedFeature;
  status: 'active' | 'stale_enabled' | 'stale_disabled' | 'orphaned';
  daysSinceLastChange: number;
  referenceCount: number;
  reason: string;
}

export interface FlagHealthReport {
  totalFlags: number;
  activeCount: number;
  staleCount: number;
  orphanedCount: number;
  unknownReferencesCount: number;
  healthScore: number;
  items: FlagHealthItem[];
}

export interface FlagDiagnostic {
  reference: FlagReference;
  type: 'unknown_flag' | 'stale_flag';
  message: string;
  suggestion?: string;
}

