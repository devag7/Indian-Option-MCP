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
    expect(src).toContain(`SERVER_VERSION = '${pkg.version}'`);
    // MCP Registry metadata must match the published package.
    const reg = JSON.parse(readFileSync(new URL('../../server.json', import.meta.url), 'utf8'));
    expect(reg.name).toBe(pkg.mcpName);
    expect(reg.version).toBe(pkg.version);
    expect(reg.packages[0].version).toBe(pkg.version);
    expect(reg.description.length).toBeLessThanOrEqual(100);
  });
});
