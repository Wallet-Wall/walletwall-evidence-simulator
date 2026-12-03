# WalletWall Evidence Simulator

A reproducible, fixture-only container that rehearses [WalletWall](https://walletwall.org)'s evidence normalization pipeline. It exists so anyone — no WalletWall account, no Vercel team access, no API keys — can build or pull this image and independently verify what the simulator actually does.

> [!NOTE]
> **Maintenance mode.** This verification artifact is kept, but it is not under active development. Its fixture describes signals for the Holder Wall, Stable Seer and Coinstellation standalone surfaces, which WalletWall has since retired, and its Dune dependency contracts are historical metadata: WalletWall's production serving now uses owned sources. For current status, see [What you can use today](https://docs.walletwall.org/concepts/product-status).

## Official WalletWall links

- Home: https://walletwall.org/
- Docs: https://docs.walletwall.org/
- Stablecoin Vault: https://vault.walletwall.org/

> **This is a verification artifact, not a live product surface.** It never queries Dune, never makes a network call, never touches real wallet or market data. Every signal in its output comes from a single static, hand-authored fixture checked into this repo.

## What it proves

WalletWall's private application repo runs this exact same simulator internally as part of its CI and its own container publishing pipeline. This public repo is a source-and-build mirror of that self-contained piece, so the claim "we normalize signals without executing Dune queries, and our evidence pipeline behaves the way we say it does" isn't something you have to take on trust — you can build it and check.

Two runs of the image always produce byte-for-byte identical output, including the same `sha256(stableStringify(payload))` commitment. If you pull a published image and the commitment matches what's documented for that version, you're running the exact code that was tested and scanned before release — nothing substituted.

## What it does

1. Loads a static input fixture (`scripts/evidence-sim/fixtures/simulation-input.json`) — hand-authored mock data, no real wallets, holders, or market values.
2. Normalizes the fixture's Holder Wall / Stable Seer / Coinstellation signals using WalletWall's canonical vocabulary (holder types, peg signals, vault readiness score bands).
3. Represents Dune query dependencies as **metadata contracts only** — env-var name, mode, refresh cadence, expected columns. No query IDs, no execution, ever.
4. Emits a deterministic JSON payload with a cryptographic commitment, explicit `simulated: true` / `mode: simulation-non-production` markers, and a `limitations[]` array disclosing exactly what the output does and doesn't guarantee.
5. Fails closed (non-zero exit) on any missing or malformed required field.

## Run it

```bash
docker build -t walletwall-evidence-sim .
docker run --rm walletwall-evidence-sim
```

Or without Docker:

```bash
npm test                 # run the test suite
node scripts/evidence-sim/simulate-evidence.mjs          # human-readable summary + artifact
node scripts/evidence-sim/simulate-evidence.mjs --json    # full JSON payload on stdout
```

## What this is not

- **Not the production WalletWall app.** The live app deploys on Vercel; this repo has no frontend, no API routes, no user data.
- **Not a source of real data.** Every value is a static fixture. Nothing here reflects a real wallet, holder, or market condition.
- **Not proof of anything on-chain.** It normalizes signal shapes; it doesn't attest to blockchain state.

## License

[MIT](./LICENSE)
