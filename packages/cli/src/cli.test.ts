import test from 'node:test';
import assert from 'node:assert/strict';
import { ProjectSnapshot } from '@flaglens/core';
import { generateTypedSdk } from './codegen';

test('generateTypedSdk infers JSON remote config interfaces and multivariate literal unions', () => {
  const now = new Date().toISOString();
  const snapshot: ProjectSnapshot = {
    projectId: 56239,
    baseUrl: 'https://api.flagsmith.com/api/v1',
    fetchedAt: now,
    environments: [
      { id: 1, uuid: 'u1', name: 'Development', api_key: 'dev', project: 56239 },
      { id: 2, uuid: 'u2', name: 'Production', api_key: 'prod', project: 56239 },
    ],
    features: [
      {
        id: 1,
        name: 'holiday_promo_banner',
        type: 'STANDARD',
        description: null,
        createdDate: now,
        lastModified: now,
        isArchived: false,
        environments: {
          Development: {
            envId: 1,
            envName: 'Development',
            envKey: 'dev',
            featureStateId: 10,
            enabled: true,
            rawValue: '{"headline":"Save 25% Today","discountPct":25,"showTimer":true}',
            parsedJsonValue: { headline: 'Save 25% Today', discountPct: 25, showTimer: true },
            isJsonValue: true,
            variations: [],
            updatedAt: now,
            useV2Versioning: true,
          },
        },
      },
      {
        id: 2,
        name: 'pricing_layout_test',
        type: 'MULTIVARIATE',
        description: null,
        createdDate: now,
        lastModified: now,
        isArchived: false,
        environments: {
          Development: {
            envId: 1,
            envName: 'Development',
            envKey: 'dev',
            featureStateId: 11,
            enabled: true,
            rawValue: 'classic',
            parsedJsonValue: null,
            isJsonValue: false,
            variations: [
              { label: 'Control', value: 'classic', percentage: 50, isControl: true },
              { label: 'Variant_1', value: 'cards_v2', percentage: 50, isControl: false },
            ],
            updatedAt: now,
            useV2Versioning: true,
          },
        },
      },
    ],
  };

  const output = generateTypedSdk(snapshot);
  assert.match(output, /export type FlagName = "holiday_promo_banner" \| "pricing_layout_test";/);
  assert.match(output, /headline: string;/);
  assert.match(output, /discountPct: number;/);
  assert.match(output, /showTimer: boolean;/);
  assert.match(output, /"pricing_layout_test": "classic" \| "cards_v2";/);
});

