# Security Policy

## Reporting a vulnerability

Please report security issues privately through GitHub's [private vulnerability reporting](https://github.com/devag7/Indian-Option-MCP/security/advisories/new) rather than a public issue. Include steps to reproduce and the affected version. You should get a response within a few days.

## Scope

This server runs locally over stdio and only reads public market data. It never places orders. Relevant reports include anything that could leak credentials (for example `KITE_*` environment variables), execute code from fetched data, or write outside the archive cache directory.
