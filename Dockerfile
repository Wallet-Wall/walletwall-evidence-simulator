# ─────────────────────────────────────────────────────────────
# WalletWall evidence simulation runtime (public verification mirror)
#
# Reproduces scripts/evidence-sim/simulate-evidence.mjs from the private
# WalletWall app: a static-fixture, no-network rehearsal of the evidence
# pipeline (Holder Wall / Stable Seer / Coinstellation signals →
# deterministic evidence payload). This repo exists so anyone — no
# WalletWall account, no Vercel team access — can build or pull this
# image and independently verify the output.
#
#   docker build -t walletwall-evidence-sim .
#   docker run --rm walletwall-evidence-sim        # JSON payload on stdout
#
# Two consecutive runs must produce byte-identical output, including the
# same sha256(stableStringify(payload)) commitment the private app's own
# CI has produced since this repo's first commit. Verified in
# .github/workflows/build-and-publish.yml.
# ─────────────────────────────────────────────────────────────
FROM node:24-alpine

LABEL org.opencontainers.image.title="walletwall-evidence-simulator" \
      org.opencontainers.image.description="WalletWall evidence simulation runtime — static fixtures only, no Dune execution, no secrets, no network" \
      org.opencontainers.image.source="https://github.com/Wallet-Wall/walletwall-evidence-simulator" \
      org.opencontainers.image.licenses="MIT"

WORKDIR /app

COPY scripts/evidence-sim/ ./scripts/evidence-sim/

# The simulator runs via plain `node` and never invokes a package manager, so
# strip npm/npx/corepack/yarn from the base image entirely rather than accept
# their bundled dependency surface — keeps "no package managers invoked at
# runtime" true by construction. Combined with the artifacts-dir setup below
# into a single RUN so the two steps don't produce an extra image layer.
# The simulator writes its artifact to /app/artifacts; keep the runtime non-root.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /opt/yarn-* \
    /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg \
    && mkdir -p /app/artifacts && chown -R node:node /app
USER node

CMD ["node", "scripts/evidence-sim/simulate-evidence.mjs", "--json"]
