import { spawn } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const BRIDGE_PATH = path.resolve(import.meta.dirname, '..', 'bridge', '2fang-bridge.mjs');

function sendNativeRequest(payload: Record<string, unknown>): Promise<any> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [BRIDGE_PATH], { stdio: ['pipe', 'pipe', 'pipe'] });
    const chunks: Buffer[] = [];

    child.stdout.on('data', (chunk: Buffer) => {
      chunks.push(chunk);
      const buf = Buffer.concat(chunks);
      if (buf.length >= 4) {
        const len = buf.readUInt32LE(0);
        if (buf.length >= 4 + len) {
          const json = buf.subarray(4, 4 + len).toString('utf8');
          child.stdin.end();
          resolve(JSON.parse(json));
        }
      }
    });

    child.on('error', reject);
    const body = Buffer.from(JSON.stringify(payload), 'utf8');
    const header = Buffer.alloc(4);
    header.writeUInt32LE(body.length, 0);
    child.stdin.write(Buffer.concat([header, body]));
  });
}

describe('2fang-bridge Chrome Native Messaging framing protocol', () => {
  it('responds cleanly to ping with 4-byte length-prefixed JSON', async () => {
    const resp = await sendNativeRequest({ action: 'ping' });
    expect(resp.ok).toBe(true);
    expect(resp.version).toBe('1.3.0');
    expect(resp.providers).toHaveProperty('bitwarden');
    expect(resp.providers).toHaveProperty('onepassword');
  }, 15_000);

  it('returns structured error for unknown bridge action', async () => {
    const resp = await sendNativeRequest({ action: 'unknown.cmd' });
    expect(resp.ok).toBe(false);
    expect(resp.error).toMatch(/Unknown bridge action/);
  });
});
