# Security Policy

## Scope

This repository contains a static-fixture container simulator only. It has no live data sources, no API keys, no secrets, no network calls, and no user-facing surface.

In scope for security reports:
- A secret, key, or credential-shaped value present anywhere in this repo
- A way to make the simulator make a network call or execute a Dune query
- A way to make the container run as anything other than a non-root user

Out of scope:
- The production WalletWall application (a separate, private repository)
- Vulnerabilities in the `node:24-alpine` base image itself — report those upstream

## Reporting

Open a private security advisory on this repository, or contact the WalletWall team through [walletwall.org](https://walletwall.org).
