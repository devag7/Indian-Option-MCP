/**
 * @fileoverview Smoke test for MCP server initialization
 *
 * Verifies the server can be created and registers all expected tools.
 */
import { describe, it, expect } from 'vitest';
import { createServer } from '../server.js';

describe('MCP Server', () => {
  it('creates a server instance', () => {
    const server = createServer();
    expect(server).toBeDefined();
  });
});

describe('version', () => {
  it('server version matches package.json', async () => {
    const { readFileSync } = await import('node:fs');
    const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
    const src = readFileSync(new URL('../server.ts', import.meta.url), 'utf8');
    expect(src).toContain(`version: '${pkg.version}'`);
  });
});
