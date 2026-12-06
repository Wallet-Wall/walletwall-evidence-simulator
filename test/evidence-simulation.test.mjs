import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { domainToASCII, fileURLToPath } from 'node:url';

const sim = await import('../scripts/evidence-sim/simulate-evidence.mjs');

const SCRIPT = fileURLToPath(new URL('../scripts/evidence-sim/simulate-evidence.mjs', import.meta.url));
const ARTIFACT = fileURLToPath(new URL('../artifacts/walletwall-evidence-simulation.json', import.meta.url));
const DUNE_API_HOST = 'api.dune.com';

function freshInput() {
  return structuredClone(sim.loadDefaultFixture());
}

function isDuneApiReference(reference) {
  const absolute = URL.parse(reference.startsWith('//') ? `https:${reference}` : reference);
  let hostname = absolute?.hostname;
  // Bare hostnames in fixture prose have no scheme. Do not treat paths or email addresses as hosts.
  if (!hostname && !/^[\\/]/u.test(reference)) {
    const bare = URL.parse(`https://${reference}`);
    if (bare && !bare.username && !bare.password) hostname = bare.hostname;
  }
  const normalized = domainToASCII(hostname ?? '').replace(/\.$/u, '');
  return normalized === DUNE_API_HOST || normalized.endsWith(`.${DUNE_API_HOST}`);
}

function referencesDuneApi(value) {
  if (typeof value === 'string') {
    // Check the field itself and references surrounded by whitespace or prose punctuation.
    const words = value.match(/[^\s<>"`]+/gu) ?? [];
    return isDuneApiReference(value.trim()) || words.some(word => {
      const reference = word.replace(/^[([{']+|[)\]},;']+$/gu, '');
      return isDuneApiReference(reference);
    });
  }
  return value !== null && typeof value === 'object'
    && Object.entries(value).some(([key, entry]) => referencesDuneApi(key) || referencesDuneApi(entry));
}

// ── Fixture + happy path ────────────────────────────────────────────────────

test('default fixture loads, validates, and simulates cleanly', () => {
  const input = sim.loadDefaultFixture();
  const validation = sim.validateSimulationInput(input);
  assert.equal(validation.ok, true, validation.errors.join('; '));
  const result = sim.simulate(input);
  assert.equal(result.ok, true);
  assert.ok(result.payload);
});

test('payload carries simulation identity and fail-safe posture', () => {
  const { payload } = sim.simulate(sim.loadDefaultFixture());
  assert.equal(payload.$schema, sim.SIMULATION_PAYLOAD_SCHEMA);
  assert.equal(payload.simulated, true);
  assert.equal(payload.deterministic, true);
  assert.equal(payload.mode, 'simulation-non-production');
  const safety = payload.safety;
  assert.equal(safety.dryRun, true);
  for (const flag of [
    'writesAllowed', 'mainnetAllowed', 'signerRequired', 'walletConnectionRequired',
    'duneExecuteUsed', 'externalApiUsed', 'networkCallsMade', 'secretsRequired',
  ]) {
    assert.equal(safety[flag], false, `safety.${flag} must be false`);
  }
  assert.ok(Array.isArray(payload.limitations) && payload.limitations.length > 0);
  assert.ok(payload.limitations.every(l => typeof l === 'string' && l.length > 0));
  assert.ok(typeof payload.disclosure === 'string' && payload.disclosure.length > 0);
});

test('every signal source is declared as mock provenance', () => {
  const { payload } = sim.simulate(sim.loadDefaultFixture());
  const groups = payload.signals;
  for (const group of ['holderWall', 'stableSeer', 'coinstellation']) {
    assert.ok(Array.isArray(groups[group]) && groups[group].length > 0, `${group} present`);
    for (const entry of groups[group]) {
      assert.equal(entry.source.sourceType, 'mock', `${group} entry must be mock-sourced`);
    }
  }
});

test('dune query contracts are metadata only — never executed, never carrying IDs', () => {
  const { payload } = sim.simulate(sim.loadDefaultFixture());
  assert.ok(payload.duneQueryContracts.length > 0);
  for (const contract of payload.duneQueryContracts) {
    assert.equal(contract.executed, false);
    assert.ok(!('queryId' in contract), 'query IDs must not appear in the simulation payload');
    assert.match(contract.envName, /^DUNE_QUERY_[A-Z0-9_]+$/);
  }
  const serialized = JSON.stringify(payload);
  assert.ok(!referencesDuneApi(payload), 'payload must not reference the Dune API host');
  assert.ok(!serialized.includes('executeAndPoll'), 'payload must not reference execution paths');
});

test('the fixture guard identifies Dune API host references', () => {
  for (const reference of [
    'api.dune.com',
    'api.dune.com:443',
    'Source (https://api.dune.com/v1) was retired.',
    'https://API.DUNE.COM.:443/v1',
    '//archive.api.dune.com/v1',
    'wss://api.dune.com/socket',
    'example://API.DUNE.COM/v1',
    'https://user:password@api.dune.com/v1',
    'https://api%2edune.com/v1',
    'https://api。dune.com/v1',
  ]) {
    assert.equal(referencesDuneApi({ metadata: [{ source: reference }] }), true, reference);
  }
});

test('the fixture guard distinguishes other hosts and values without a Dune API hostname', () => {
  for (const reference of [
    'Static mock provenance',
    'https://example.invalid/',
    'https://not-api.dune.com/',
    'https://api.dune.com.example.invalid/',
    'https://example.invalid/api.dune.com',
    'https://api.dune.com@example.invalid/',
    'https://api.dune.com;@example.invalid/',
    'https://аpi.dune.com/',
    'https://api.dune.com:invalid/',
    'https://api%ZZ.dune.com/',
    'mailto:reader@api.dune.com',
    '/api.dune.com',
  ]) {
    assert.equal(referencesDuneApi({ metadata: [{ source: reference }] }), false, reference);
  }
});

test('all internal checks pass and are tallied', () => {
  const { payload } = sim.simulate(sim.loadDefaultFixture());
  assert.ok(Array.isArray(payload.checks) && payload.checks.length > 0);
  for (const check of payload.checks) {
    assert.equal(check.ok, true, `${check.id}: ${check.detail}`);
  }
  assert.equal(payload.summary.total, payload.checks.length);
  assert.equal(payload.summary.failed, 0);
  assert.equal(payload.summary.passed, payload.checks.length);
});

// ── Determinism + commitment ────────────────────────────────────────────────

test('simulation output is byte-for-byte deterministic', () => {
  const a = sim.simulate(sim.loadDefaultFixture());
  const b = sim.simulate(sim.loadDefaultFixture());
  assert.equal(JSON.stringify(a.payload, null, 2), JSON.stringify(b.payload, null, 2));
});

test('payload commitment matches sha256(stableStringify(payload)) convention', () => {
  const { payload } = sim.simulate(sim.loadDefaultFixture());
  assert.match(payload.payloadCommitment, /^0x[0-9a-f]{64}$/);
  assert.equal(payload.commitmentAlgorithm, 'sha256(stableStringify(payload))');
  assert.equal(sim.computePayloadCommitment(payload), payload.payloadCommitment);
});

test('stableStringify is key-order independent', () => {
  assert.equal(
    sim.stableStringify({ b: 1, a: { d: [2, { z: 3, y: 4 }], c: null } }),
    sim.stableStringify({ a: { c: null, d: [2, { y: 4, z: 3 }] }, b: 1 }),
  );
});

// ── Fail-closed validation ──────────────────────────────────────────────────

const REJECTIONS = [
  ['missing input $schema', input => { delete input.$schema; }, /\$schema/],
  ['wrong input $schema', input => { input.$schema = 'walletwall.something-else.v1'; }, /\$schema/],
  ['missing generatedAt', input => { delete input.generatedAt; }, /generatedAt/],
  ['missing subject symbol', input => { delete input.subject.symbol; }, /subject/],
  ['empty holder wall signals', input => { input.signals.holderWall = []; }, /holderWall/],
  ['missing signal group', input => { delete input.signals.coinstellation; }, /coinstellation/],
  ['holder entry without balanceUSD', input => { delete input.signals.holderWall[0].balanceUSD; }, /balanceUSD/],
  ['dune contract with embedded query ID', input => { input.duneQueryContracts[0].queryId = 1234567; }, /queryId/],
  ['dune contract with foreign env name', input => { input.duneQueryContracts[0].envName = 'SOME_OTHER_VAR'; }, /envName/],
  ['unknown coinstellation node type', input => { input.signals.coinstellation[0].type = 'planet'; }, /type/],
  ['non-numeric readiness score', input => { input.readinessInput.score = 'high'; }, /score/],
  ['non-positive stable seer price', input => { input.signals.stableSeer[0].priceUSD = -1; }, /priceUSD/],
];

for (const [name, mutate, pattern] of REJECTIONS) {
  test(`fails closed on ${name}`, () => {
    const input = freshInput();
    mutate(input);
    const result = sim.simulate(input);
    assert.equal(result.ok, false);
    assert.ok(result.errors.length > 0);
    assert.ok(
      result.errors.some(e => pattern.test(e)),
      `expected an error matching ${pattern}, got: ${result.errors.join('; ')}`,
    );
    assert.equal(result.payload, undefined);
  });
}

// ── Signal normalization (self-contained — no cross-repo drift guards here;
// the private WalletWall app repo separately pins these constants against its
// own canonical src/lib/stablecoin-vault-readiness-model.js and
// src/lib/holder-wall-controls.js) ─────────────────────────────────────────

test('holder type normalization', () => {
  const cases = {
    whale: 'whale', whale_wallet: 'whale', Whale: 'whale',
    institution: 'institution', institutional: 'institution',
    exchange: 'exchange', CEX: 'exchange',
    protocol: 'protocol', protocol_wallet: 'protocol',
    '': 'unknown', validator: 'unknown',
  };
  for (const [input, expected] of Object.entries(cases)) {
    assert.equal(sim.normalizeHolderType(input), expected, `holder type for ${JSON.stringify(input)}`);
  }
  assert.equal(sim.normalizeHolderType(null), 'unknown');
});

test('peg signal thresholds mirror the signal tape deviation bands', () => {
  assert.equal(sim.normalizePegSignal(1.0), 'stable');
  assert.equal(sim.normalizePegSignal(0.9986), 'stable');
  assert.equal(sim.normalizePegSignal(1.0016), 'watch');
  assert.equal(sim.normalizePegSignal(0.9955), 'watch');
  assert.equal(sim.normalizePegSignal(1.0051), 'stressed');
  assert.equal(sim.normalizePegSignal(0.994), 'stressed');
  assert.equal(sim.normalizePegSignal(null), 'unknown');
  assert.equal(sim.normalizePegSignal(0), 'unknown');
  assert.equal(sim.normalizePegSignal(-1), 'unknown');
  assert.equal(sim.normalizePegSignal(Number.NaN), 'unknown');
});

test('default fixture readiness matches the canonical 65/elevated/migrate reference', () => {
  const { payload } = sim.simulate(sim.loadDefaultFixture());
  assert.equal(payload.readiness.score, 65);
  assert.equal(payload.readiness.scoreBand, 'elevated');
  assert.equal(payload.readiness.recommendation, 'migrate');
});

// ── CLI behaviour ───────────────────────────────────────────────────────────

test('CLI --json runs are deterministic and machine-readable', () => {
  const first = spawnSync(process.execPath, [SCRIPT, '--json'], { encoding: 'utf8' });
  const second = spawnSync(process.execPath, [SCRIPT, '--json'], { encoding: 'utf8' });
  assert.equal(first.status, 0, first.stderr);
  assert.equal(second.status, 0, second.stderr);
  assert.equal(first.stdout, second.stdout, 'two runs must emit identical output');
  const payload = JSON.parse(first.stdout);
  assert.equal(payload.$schema, sim.SIMULATION_PAYLOAD_SCHEMA);
  assert.equal(payload.simulated, true);
});

test('CLI writes the artifact file and reports it in human mode', () => {
  const run = spawnSync(process.execPath, [SCRIPT], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.ok(run.stdout.includes(sim.ARTIFACT_RELATIVE_PATH), 'human output names the artifact path');
  assert.ok(existsSync(ARTIFACT), 'artifact file exists');
  const artifact = JSON.parse(readFileSync(ARTIFACT, 'utf8'));
  assert.equal(artifact.$schema, sim.SIMULATION_PAYLOAD_SCHEMA);
  const { payload } = sim.simulate(sim.loadDefaultFixture());
  assert.deepEqual(artifact, payload, 'artifact matches an in-process simulation');
});

test('CLI does not leak secret-shaped values', () => {
  const run = spawnSync(process.execPath, [SCRIPT, '--json'], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.ok(!/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(run.stdout));
  assert.ok(!/\b(?:OPENAI|DUNE|ALCHEMY|ETHERSCAN|UPSTASH)_[A-Z0-9_]*(?:KEY|TOKEN)\s*=/.test(run.stdout));
});
