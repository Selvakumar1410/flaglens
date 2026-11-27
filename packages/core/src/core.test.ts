import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeFlagHealth,
  buildDiagnostics,
  findClosestFlag,
  parseEnvFile,
  reapFlagInSource,
  scanSourceForFlags,
} from './index';
import { ProjectSnapshot } from './types';

test('parseEnvFile parses quotes, comments, and export statements', () => {
  const env = parseEnvFile(`
    # comment
    FLAGSMITH_API_KEY="abc.123"
    export FLAGSMITH_PROJECT_ID='56239'
    FLAGSMITH_BASE_URL=https://api.flagsmith.com/api/v1
  `);
  assert.equal(env.FLAGSMITH_API_KEY, 'abc.123');
  assert.equal(env.FLAGSMITH_PROJECT_ID, '56239');
  assert.equal(env.FLAGSMITH_BASE_URL, 'https://api.flagsmith.com/api/v1');
});

test('scanSourceForFlags detects SDK calls, React hooks, and Python SDK calls', () => {
  const code = `
    const a = flagsmith.hasFeature("new_checkout_flow");
    const b = useTypedFlag('dark_mode_beta');
    const c = useTypedRemoteConfig("holiday_promo_banner");
    const flags = useFlags(["pricing_layout_test"]);
  `;
  const refs = scanSourceForFlags(code, 'App.tsx');
  assert.deepEqual(
    refs.map((r) => r.flagName),
    ['new_checkout_flow', 'dark_mode_beta', 'holiday_promo_banner', 'pricing_layout_test']
  );
  assert.equal(code.slice(refs[0].argStartOffset, refs[0].argEndOffset), 'new_checkout_flow');

  const pyCode = `
if flags.has_feature("new_checkout_flow"):
    promo = flags.get_feature_value("holiday_promo_banner")
`;
  const pyRefs = scanSourceForFlags(pyCode, 'billing.py');
  assert.deepEqual(
    pyRefs.map((r) => ({ flag: r.flagName, method: r.methodName, line: r.line })),
    [
      { flag: 'new_checkout_flow', method: 'has_feature', line: 2 },
      { flag: 'holiday_promo_banner', method: 'get_feature_value', line: 3 },
    ]
  );
});

test('reapFlagInSource safely prunes if/else, ternary, and JSX && branches', () => {
  const input = `
export function Checkout() {
  if (flagsmith.hasFeature('new_checkout_flow')) {
    track('v2');
  } else {
    track('v1');
  }
  return (
    <div>
      {useTypedFlag('new_checkout_flow') ? <NewButton /> : <OldButton />}
      {useFlag('new_checkout_flow') && <Badge />}
    </div>
  );
}
`;
  const enabledResult = reapFlagInSource(input, 'new_checkout_flow', true);
  assert.equal(enabledResult.changed, true);
  assert.equal(enabledResult.removals, 3);
  assert.match(enabledResult.code, /track\('v2'\)/);
  assert.doesNotMatch(enabledResult.code, /track\('v1'\)/);
  assert.match(enabledResult.code, /<NewButton \/>/);
  assert.doesNotMatch(enabledResult.code, /<OldButton \/>/);
  assert.match(enabledResult.code, /<Badge \/>/);

  const disabledResult = reapFlagInSource(input, 'new_checkout_flow', false);
  assert.equal(disabledResult.changed, true);
  assert.match(disabledResult.code, /track\('v1'\)/);
  assert.doesNotMatch(disabledResult.code, /track\('v2'\)/);
  assert.match(disabledResult.code, /<OldButton \/>/);
  assert.doesNotMatch(disabledResult.code, /<Badge \/>/);
});

test('findClosestFlag and buildDiagnostics detect typos and stale flags', () => {
  const oldDate = new Date(Date.now() - 20 * 86_400_000).toISOString();
  const snapshot: ProjectSnapshot = {
    projectId: 56239,
    baseUrl: 'https://api.flagsmith.com/api/v1',
    fetchedAt: new Date().toISOString(),
    environments: [],
    features: [
      {
        id: 1,
        name: 'new_checkout_flow',
        type: 'STANDARD',
        description: null,
        createdDate: oldDate,
        lastModified: oldDate,
        isArchived: false,
        environments: {
          Development: {
            envId: 1,
            envName: 'Development',
            envKey: 'dev',
            featureStateId: 10,
            enabled: true,
            rawValue: null,
            parsedJsonValue: null,
            isJsonValue: false,
            variations: [],
            updatedAt: oldDate,
            useV2Versioning: true,
          },
          Production: {
            envId: 2,
            envName: 'Production',
            envKey: 'prod',
            featureStateId: 11,
            enabled: true,
            rawValue: null,
            parsedJsonValue: null,
            isJsonValue: false,
            variations: [],
            updatedAt: oldDate,
            useV2Versioning: true,
          },
        },
      },
    ],
  };

  assert.equal(findClosestFlag('nwe_checkout_flow', ['new_checkout_flow']), 'new_checkout_flow');
  const refs = scanSourceForFlags(
    `hasFeature('nwe_checkout_flow'); hasFeature('new_checkout_flow');`,
    'demo.ts'
  );
  const diags = buildDiagnostics(snapshot, refs, 14);
  assert.equal(diags.length, 2);
  assert.equal(diags[0].type, 'unknown_flag');
  assert.equal(diags[0].suggestion, 'new_checkout_flow');
  assert.equal(diags[1].type, 'stale_flag');

  const health = analyzeFlagHealth(snapshot, refs, 14);
  assert.equal(health.staleCount, 1);
  assert.equal(health.unknownReferencesCount, 1);
});

