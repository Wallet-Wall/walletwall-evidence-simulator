// WalletWall evidence simulation runtime.
//
// Rehearses the evidence pipeline against static fixtures only:
//   fixture signals (Holder Wall / Stable Seer / Coinstellation)
//     → normalization with the app's canonical vocabulary
//     → deterministic, fail-closed evidence payload
//     → JSON artifact at artifacts/walletwall-evidence-simulation.json
//
// Guardrails (hard requirements, mirrored by test/evidence-simulation.test.mjs):
//   - No network calls, no secrets, no env-var reads for data.
//   - Dune queries are represented as metadata contracts only — never executed,
//     and query IDs never appear here (they live in runtime env only).
//   - Output is byte-for-byte deterministic: generatedAt comes from the fixture,
//     never from the wall clock.
//   - Missing or malformed required fields fail closed with exit code 1.
//
// This script is intentionally self-contained (no imports from src/ or api/) so
// the Docker image in Dockerfile.simulator can copy this directory alone and run
// without installing npm dependencies. The normalization tables below mirror the
// canonical app vocabulary; drift is caught by test/evidence-simulation.test.mjs.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const SIMULATION_INPUT_SCHEMA = 'walletwall.evidence-simulation-input.v1';
export const SIMULATION_PAYLOAD_SCHEMA = 'walletwall.evidence-simulation.v1';
export const ARTIFACT_RELATIVE_PATH = 'artifacts/walletwall-evidence-simulation.json';

// Mirrors VAULT_SCORE_BAND_THRESHOLDS in src/lib/stablecoin-vault-readiness-model.js.
const SCORE_BAND_THRESHOLDS = Object.freeze({ moderate: 25, elevated: 50, candidate: 75 });

// Mirrors PEG_STEADY_MAX_DEV / PEG_WATCH_MAX_DEV in src/components/StablecoinSignalTape.jsx,
// mapped onto the pegSignal enum from src/lib/stablecoin-vault-readiness-model.js.
const PEG_STEADY_MAX_DEV = 0.0015;
const PEG_WATCH_MAX_DEV = 0.005;

// Mirrors the node-type enum used by Coinstellation (src/constants.js NODE_COLORS keys).
export const COINSTELLATION_NODE_TYPES = Object.freeze([
  'wallet', 'token', 'defi', 'nft', 'counterparty', 'anomaly',
]);

const MARKET_TRENDS = Object.freeze(['rising', 'falling', 'stable', 'unknown']);
const DUNE_ENV_NAME_RE = /^DUNE_QUERY_[A-Z0-9_]+$/;
const ISO_8601_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;

// ── Canonical-vocabulary normalizers (drift-checked against the app) ────────

// Mirrors normalizeHolderType in src/lib/holder-wall-controls.js.
export function normalizeHolderType(value) {
  const t = String(value || '').trim().toLowerCase();
  if (t === 'whale' || t === 'whale_wallet') return 'whale';
  if (t === 'institution' || t === 'institutional') return 'institution';
  if (t === 'exchange' || t === 'cex') return 'exchange';
  if (t === 'protocol' || t === 'protocol_wallet') return 'protocol';
  return 'unknown';
}

// Maps a USD price onto the canonical pegSignal enum: stable | watch | stressed | unknown.
export function normalizePegSignal(priceUSD) {
  if (typeof priceUSD !== 'number' || !Number.isFinite(priceUSD) || priceUSD <= 0) return 'unknown';
  const deviation = Math.abs(priceUSD - 1);
  if (deviation <= PEG_STEADY_MAX_DEV) return 'stable';
  if (deviation <= PEG_WATCH_MAX_DEV) return 'watch';
  return 'stressed';
}

// Mirrors getVaultScoreBand in src/lib/stablecoin-vault-readiness-model.js.
export function getScoreBand(score) {
  if (typeof score !== 'number' || !Number.isFinite(score)) {
    return { key: 'unsupported', recommendation: 'unsupported' };
  }
  const clamped = Math.max(0, Math.min(100, score));
  if (clamped >= SCORE_BAND_THRESHOLDS.candidate) return { key: 'candidate', recommendation: 'vault_candidate' };
  if (clamped >= SCORE_BAND_THRESHOLDS.elevated) return { key: 'elevated', recommendation: 'migrate' };
  if (clamped >= SCORE_BAND_THRESHOLDS.moderate) return { key: 'moderate', recommendation: 'prepare' };
  return { key: 'low', recommendation: 'monitor' };
}

// ── Deterministic serialization + commitment ─────────────────────────────────

export function stableStringify(value) {
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(',')}]`;
  }
  if (value !== null && typeof value === 'object') {
    const keys = Object.keys(value).sort();
    return `{${keys.map(k => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export function computePayloadCommitment(payload) {
  const { payloadCommitment, ...rest } = payload;
  return `0x${createHash('sha256').update(stableStringify(rest)).digest('hex')}`;
}

// ── Fixture loading ──────────────────────────────────────────────────────────

export function loadDefaultFixture() {
  // Literal URL keeps the read path static (no user-controlled path segments).
  const raw = readFileSync(new URL('./fixtures/simulation-input.json', import.meta.url), 'utf8');
  return JSON.parse(raw);
}

// ── Fail-closed input validation ─────────────────────────────────────────────

export function validateSimulationInput(input) {
  const errors = [];
  const fail = message => errors.push(message);

  if (!input || typeof input !== 'object') {
    return { ok: false, errors: ['input must be an object'] };
  }
  if (input.$schema !== SIMULATION_INPUT_SCHEMA) {
    fail(`input $schema must be "${SIMULATION_INPUT_SCHEMA}"`);
  }
  if (typeof input.generatedAt !== 'string' || !ISO_8601_RE.test(input.generatedAt)) {
    fail('generatedAt must be a fixed ISO-8601 UTC string (determinism anchor)');
  }
  const subject = input.subject;
  if (!subject || typeof subject.type !== 'string' || typeof subject.chain !== 'string' || typeof subject.symbol !== 'string') {
    fail('subject must declare type, chain, and symbol');
  }

  if (!Array.isArray(input.duneQueryContracts) || input.duneQueryContracts.length === 0) {
    fail('duneQueryContracts must be a non-empty array');
  } else {
    input.duneQueryContracts.forEach((contract, i) => {
      if (!contract || typeof contract !== 'object') return fail(`duneQueryContracts[${i}] must be an object`);
      if ('queryId' in contract) fail(`duneQueryContracts[${i}] must not embed a queryId — query IDs live in runtime env only`);
      if (typeof contract.envName !== 'string' || !DUNE_ENV_NAME_RE.test(contract.envName)) {
        fail(`duneQueryContracts[${i}].envName must match DUNE_QUERY_*`);
      }
      for (const field of ['key', 'source', 'mode', 'refreshCadence']) {
        if (typeof contract[field] !== 'string' || contract[field].length === 0) {
          fail(`duneQueryContracts[${i}].${field} must be a non-empty string`);
        }
      }
      if (!Array.isArray(contract.expectedColumns) || contract.expectedColumns.length === 0) {
        fail(`duneQueryContracts[${i}].expectedColumns must be a non-empty array`);
      }
    });
  }

  const signals = input.signals;
  if (!signals || typeof signals !== 'object') {
    fail('signals must be an object with holderWall, stableSeer, and coinstellation groups');
  } else {
    for (const group of ['holderWall', 'stableSeer', 'coinstellation']) {
      if (!Array.isArray(signals[group]) || signals[group].length === 0) {
        fail(`signals.${group} must be a non-empty array`);
      }
    }
    (Array.isArray(signals.holderWall) ? signals.holderWall : []).forEach((entry, i) => {
      if (typeof entry?.tokenSymbol !== 'string') fail(`signals.holderWall[${i}].tokenSymbol must be a string`);
      if (!Number.isFinite(entry?.rank)) fail(`signals.holderWall[${i}].rank must be a finite number`);
      if (!Number.isFinite(entry?.balanceUSD)) fail(`signals.holderWall[${i}].balanceUSD must be a finite number`);
      if (typeof entry?.holderType !== 'string') fail(`signals.holderWall[${i}].holderType must be a string`);
    });
    (Array.isArray(signals.stableSeer) ? signals.stableSeer : []).forEach((entry, i) => {
      if (typeof entry?.tokenSymbol !== 'string') fail(`signals.stableSeer[${i}].tokenSymbol must be a string`);
      if (entry?.priceUSD !== null && (!Number.isFinite(entry?.priceUSD) || entry.priceUSD <= 0)) {
        fail(`signals.stableSeer[${i}].priceUSD must be a positive finite number or null`);
      }
      if (!Number.isFinite(entry?.volumeUSD)) fail(`signals.stableSeer[${i}].volumeUSD must be a finite number`);
      if (!Number.isFinite(entry?.txCount)) fail(`signals.stableSeer[${i}].txCount must be a finite number`);
      if (!MARKET_TRENDS.includes(entry?.trend)) fail(`signals.stableSeer[${i}].trend must be one of ${MARKET_TRENDS.join('|')}`);
    });
    (Array.isArray(signals.coinstellation) ? signals.coinstellation : []).forEach((entry, i) => {
      if (typeof entry?.id !== 'string' || entry.id.length === 0) fail(`signals.coinstellation[${i}].id must be a non-empty string`);
      if (!COINSTELLATION_NODE_TYPES.includes(entry?.type)) {
        fail(`signals.coinstellation[${i}].type must be one of ${COINSTELLATION_NODE_TYPES.join('|')}`);
      }
      if (!Number.isFinite(entry?.riskScore)) fail(`signals.coinstellation[${i}].riskScore must be a finite number`);
    });
  }

  const score = input.readinessInput?.score;
  if (score !== null && (typeof score !== 'number' || !Number.isFinite(score) || score < 0 || score > 100)) {
    fail('readinessInput.score must be a finite number between 0 and 100, or null');
  }

  return { ok: errors.length === 0, errors };
}

// ── Payload construction ─────────────────────────────────────────────────────

function mockSource(queryContract) {
  return {
    sourceType: 'mock',
    queryContract: typeof queryContract === 'string' ? queryContract : null,
  };
}

export function buildEvidencePayload(input) {
  const holderWall = input.signals.holderWall.map(entry => ({
    tokenSymbol: entry.tokenSymbol,
    rank: entry.rank,
    balanceUSD: entry.balanceUSD,
    holderType: normalizeHolderType(entry.holderType),
    holderLabel: entry.holderLabel ?? null,
    source: mockSource(entry.queryContract),
  }));

  const stableSeer = input.signals.stableSeer.map(entry => ({
    tokenSymbol: entry.tokenSymbol,
    priceUSD: entry.priceUSD,
    volumeUSD: entry.volumeUSD,
    txCount: entry.txCount,
    trend: entry.trend,
    pegSignal: normalizePegSignal(entry.priceUSD),
    source: mockSource(entry.queryContract),
  }));

  const coinstellation = input.signals.coinstellation.map(entry => ({
    id: entry.id,
    type: entry.type,
    label: entry.label ?? null,
    volumeUSD: Number.isFinite(entry.volumeUSD) ? entry.volumeUSD : null,
    riskScore: entry.riskScore,
    source: mockSource(entry.queryContract),
  }));

  const duneQueryContracts = input.duneQueryContracts.map(contract => ({
    key: contract.key,
    envName: contract.envName,
    source: contract.source,
    mode: contract.mode,
    refreshCadence: contract.refreshCadence,
    expectedColumns: [...contract.expectedColumns],
    executed: false,
  }));

  const score = input.readinessInput?.score ?? null;
  const band = getScoreBand(score);

  const checks = [
    {
      id: 'input-schema',
      label: 'Input fixture declares the expected schema',
      ok: input.$schema === SIMULATION_INPUT_SCHEMA,
      detail: `input $schema = ${input.$schema}`,
    },
    {
      id: 'dune-metadata-only',
      label: 'Dune query contracts are metadata only',
      ok: duneQueryContracts.every(c => c.executed === false && !('queryId' in c)),
      detail: `${duneQueryContracts.length} contracts declared by env-var name; none executed, no query IDs present`,
    },
    {
      id: 'holder-wall-normalized',
      label: 'Holder Wall signals normalize to canonical holder types',
      ok: holderWall.every(e => ['whale', 'institution', 'exchange', 'protocol', 'unknown'].includes(e.holderType)),
      detail: `${holderWall.length} holder signals normalized`,
    },
    {
      id: 'stable-seer-peg-signals',
      label: 'Stable Seer prices normalize to canonical peg signals',
      ok: stableSeer.every(e => ['stable', 'watch', 'stressed', 'unknown'].includes(e.pegSignal)),
      detail: `${stableSeer.length} stablecoin signals normalized`,
    },
    {
      id: 'coinstellation-node-types',
      label: 'Coinstellation nodes carry canonical node types',
      ok: coinstellation.every(e => COINSTELLATION_NODE_TYPES.includes(e.type)),
      detail: `${coinstellation.length} graph nodes normalized`,
    },
    {
      id: 'mock-provenance',
      label: 'Every signal declares mock provenance',
      ok: [...holderWall, ...stableSeer, ...coinstellation].every(e => e.source.sourceType === 'mock'),
      detail: 'sourceType is "mock" on all simulated signals',
    },
    {
      id: 'readiness-band-derived',
      label: 'Readiness score maps onto the canonical score band',
      ok: band.key !== 'unsupported' || score === null,
      detail: `score ${score} → band ${band.key} → recommendation ${band.recommendation}`,
    },
  ];
  const passed = checks.filter(c => c.ok).length;

  const payload = {
    $schema: SIMULATION_PAYLOAD_SCHEMA,
    artifactType: 'evidence_simulation',
    artifactVersion: '0.1.0-dev',
    mode: 'simulation-non-production',
    simulated: true,
    deterministic: true,
    generatedAt: input.generatedAt,
    generatedBy: 'scripts/evidence-sim/simulate-evidence.mjs',
    fixture: {
      schema: input.$schema,
      version: input.fixtureVersion ?? null,
      description: input.description ?? null,
    },
    subject: {
      type: input.subject.type,
      chain: input.subject.chain,
      symbol: input.subject.symbol,
    },
    safety: {
      dryRun: true,
      writesAllowed: false,
      mainnetAllowed: false,
      signerRequired: false,
      walletConnectionRequired: false,
      duneExecuteUsed: false,
      externalApiUsed: false,
      networkCallsMade: false,
      secretsRequired: false,
    },
    duneQueryContracts,
    signals: { holderWall, stableSeer, coinstellation },
    readiness: {
      score,
      scoreBand: band.key,
      recommendation: band.recommendation,
    },
    checks,
    summary: { total: checks.length, passed, failed: checks.length - passed },
    limitations: [
      'All signal values come from a static, hand-authored fixture; they do not describe any real wallet, holder, or market state.',
      'Dune query contracts are metadata-only declarations; no query was executed and no query IDs are included.',
      'This artifact is a simulation-harness output for the Dockerized evidence runtime; it is not a readiness packet and carries no proof.',
      'Normalization mirrors app conventions (holder types, peg signals, score bands); drift is guarded by test/evidence-simulation.test.mjs.',
    ],
    disclosure: 'Simulated evidence generated from static fixtures to rehearse the WalletWall evidence pipeline. Not production data, not live market data, and not financial advice. No Dune queries were executed and no network calls were made.',
    commitmentAlgorithm: 'sha256(stableStringify(payload))',
  };
  payload.payloadCommitment = computePayloadCommitment(payload);
  return payload;
}

export function simulate(input) {
  const validation = validateSimulationInput(input);
  if (!validation.ok) {
    return { ok: false, errors: validation.errors };
  }
  const payload = buildEvidencePayload(input);
  if (payload.summary.failed > 0) {
    const failing = payload.checks.filter(c => !c.ok).map(c => `${c.id}: ${c.detail}`);
    return { ok: false, errors: failing };
  }
  return { ok: true, payload };
}

// ── CLI ──────────────────────────────────────────────────────────────────────

export function formatHuman(payload) {
  const lines = [
    'WalletWall evidence simulation (static fixtures, non-production)',
    `Subject: ${payload.subject.symbol} on ${payload.subject.chain}`,
    `Signals: ${payload.signals.holderWall.length} holder wall / ${payload.signals.stableSeer.length} stable seer / ${payload.signals.coinstellation.length} coinstellation`,
    `Dune contracts declared (never executed): ${payload.duneQueryContracts.length}`,
    `Readiness: score ${payload.readiness.score} → ${payload.readiness.scoreBand} → ${payload.readiness.recommendation}`,
    ...payload.checks.map(c => `  ${c.ok ? 'PASS' : 'FAIL'} ${c.id} — ${c.detail}`),
    `Result: ${payload.summary.passed}/${payload.summary.total} checks passed.`,
    `Commitment: ${payload.payloadCommitment}`,
    `Artifact: ${ARTIFACT_RELATIVE_PATH}`,
  ];
  return lines.join('\n');
}

function writeArtifact(payload) {
  // Literal URLs only — the artifact path is a fixed repo-root location.
  mkdirSync(new URL('../../artifacts/', import.meta.url), { recursive: true });
  writeFileSync(
    new URL('../../artifacts/walletwall-evidence-simulation.json', import.meta.url),
    `${JSON.stringify(payload, null, 2)}\n`,
    'utf8',
  );
}

export function runCli({ argv = process.argv.slice(2), stdout = process.stdout, stderr = process.stderr } = {}) {
  const json = argv.includes('--json');
  let input;
  try {
    input = loadDefaultFixture();
  } catch (error) {
    stderr.write(`evidence-sim: failed to load fixture: ${error.message}\n`);
    return 1;
  }
  const result = simulate(input);
  if (!result.ok) {
    stderr.write(`evidence-sim: simulation failed closed:\n${result.errors.map(e => `  - ${e}`).join('\n')}\n`);
    return 1;
  }
  try {
    writeArtifact(result.payload);
  } catch (error) {
    stderr.write(`evidence-sim: failed to write artifact: ${error.message}\n`);
    return 1;
  }
  stdout.write(`${json ? JSON.stringify(result.payload, null, 2) : formatHuman(result.payload)}\n`);
  return 0;
}

const invokedPath = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : '';
if (import.meta.url === invokedPath) {
  process.exitCode = runCli();
}
