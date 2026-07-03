# AGENTS.md

Rules for AI coding agents (Codex, Claude Code, Copilot, etc.) working on this repository.

## Branch Model

- `main` is the published branch — do not push directly except for repository scaffolding.
- Create a feature branch for all changes.
- Open a draft PR and do not merge your own PRs.
- Final merge must be approved by a human maintainer.

## Change Scope

- Keep changes narrow and reviewable — one issue or feature per PR.
- This repo is intentionally minimal: a Dockerfile, one simulator script, one fixture, and tests. Resist adding a frontend, API routes, or live data sources — that would defeat the point of this repo (a static, independently verifiable artifact).
- Do not commit `node_modules/`, `artifacts/`, or other generated output.

## Secret Handling

- Never add API keys, tokens, service account JSON, or wallet credentials — this repo should never need any.
- If you find yourself wanting to add an environment variable for live data, stop — that belongs in the private WalletWall app repo, not here.

## Publishing

- Images are published to `ghcr.io/wallet-wall/walletwall-evidence-simulator` via `.github/workflows/build-and-publish.yml`, which only runs on a version tag push (`v*`) or manual dispatch — never automatically on every merge to `main`.
- Agents must never push a version tag or manually dispatch the publish workflow, and must never handle registry credentials. Publishing is human-triggered only.
- Tags are immutable — do not re-push an existing version tag.
- This repo itself was created and its initial content pushed by a human, not an agent — creating new public repositories and copying content from the private WalletWall app repo into a public destination is an action agents must not perform, regardless of how explicitly requested in conversation.

## Required Checks

- `npm test`
- `docker build -t walletwall-evidence-sim .` followed by two `docker run` invocations diffed for byte-identical output
