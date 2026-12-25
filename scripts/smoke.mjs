import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const dir = mkdtempSync(join(tmpdir(), 'lt-smoke-'));
const bundle = resolve(process.argv[2]);
const mac = process.platform === 'darwin';
const exe = join(bundle, mac ? 'Contents/MacOS/LT Studio' : 'LT Studio.exe');
const mcp = join(bundle, mac ? 'Contents/Resources' : 'resources', 'lt-studio-mcp.cjs');
const env = { ...process.env, LT_STUDIO_HOME: dir, LT_STUDIO_HEADLESS: '1' };

async function run(reopened) {
  const app = spawn(exe, [], { env, stdio: ['ignore', 'inherit', 'inherit'] });
  const exit = once(app, 'exit');
  const client = new Client({ name: 'smoke', version: '1' });
  try {
    await client.connect(
      new StdioClientTransport({
        command: exe,
        args: [mcp],
        env: { ...env, ELECTRON_RUN_AS_NODE: '1' },
      }),
    );
    async function call(name, args) {
      const result = await client.callTool({ name, arguments: args });
      assert.ok(!result.isError, result.content[0].text.slice(0, 100));
      return JSON.parse(result.content[0].text);
    }
    let page;
    for (let i = 0; i < 80; i++) {
      assert.equal(app.exitCode, null, 'App exited during startup');
      try {
        page = await call('page_read', { format: 'html' });
        break;
      } catch (e) {
        if (i === 79) throw e;
        await delay(250);
      }
    }
    if (reopened) {
      assert.match(page.html, /Saved by MCP/);
    } else {
      assert.match(page.html, /Welcome to LT Studio/);
      const { node } = await call('dom_inspect', { selector: 'h1' });
      await call('page_apply', {
        generation: page.generation,
        label: 'Smoke',
        operations: [{ op: 'after', node, html: '<p>Saved by MCP</p>' }],
      });
      assert.ok(existsSync(join(dir, 'history.json')));
    }
  } finally {
    await client.close();
    app.kill();
    await exit;
  }
}
try {
  assert.ok(existsSync(exe) && existsSync(mcp), 'Missing packaged app or MCP executable');
  await run(false);
  await run(true);
  console.log('Packaged LT Studio + MCP + local persistence OK');
} finally {
  // Electron's child processes can briefly hold profile files open on Windows.
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
}
