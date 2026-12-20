#!/usr/bin/env node
/**
 * 2fang-bridge — Chrome Native Messaging host connecting 2fang to local
 * Bitwarden CLI (`bw`) and 1Password CLI (`op`).
 *
 * Security design:
 * - Communicates solely over local Chrome Native Messaging stdin/stdout.
 * - Never returns passwords, notes, credit cards, or identities — only login
 *   metadata (name, username, uris, revisionDate) and OTP fields/codes.
 * - Never writes session keys or passwords to disk.
 */

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const BRIDGE_VERSION = '1.3.0';
const IS_WIN = process.platform === 'win32';

// Chrome launches Native Messaging hosts with a minimal PATH on macOS/Linux;
// include common Homebrew, Nix, Volta, and user bin paths automatically.
const EXTRA_PATHS = IS_WIN
  ? []
  : [
      '/opt/homebrew/bin',
      '/usr/local/bin',
      path.join(os.homedir(), '.local', 'bin'),
      path.join(os.homedir(), 'bin'),
      '/snap/bin',
    ];

const AUGMENTED_PATH = [
  ...EXTRA_PATHS,
  ...(process.env.PATH || '').split(path.delimiter),
]
  .filter(Boolean)
  .filter((v, i, arr) => arr.indexOf(v) === i)
  .join(path.delimiter);

function resolveBin(name) {
  const envOverride = process.env[`TWOFANG_${name.toUpperCase()}_BIN`];
  if (envOverride && fs.existsSync(envOverride)) return envOverride;
  return name;
}

function runCli(binName, args, extraEnv = {}, timeoutMs = 20_000) {
  return new Promise((resolve, reject) => {
    execFile(
      resolveBin(binName),
      args,
      {
        env: { ...process.env, PATH: AUGMENTED_PATH, ...extraEnv },
        timeout: timeoutMs,
        maxBuffer: 25 * 1024 * 1024,
        windowsHide: true,
      },
      (err, stdout, stderr) => {
        if (err) {
          const msg = (stderr || stdout || err.message || '').trim();
          reject(new Error(msg || `${binName} exited with error`));
          return;
        }
        resolve({ stdout: stdout.trim(), stderr: stderr.trim() });
      },
    );
  });
}

async function checkBitwardenStatus(session) {
  try {
    const env = session ? { BW_SESSION: session } : {};
    const { stdout } = await runCli('bw', ['status'], env, 8000);
    const parsed = JSON.parse(stdout);
    return {
      installed: true,
      status: parsed.status || 'unknown', // unauthenticated | locked | unlocked
      userEmail: parsed.userEmail || undefined,
      serverUrl: parsed.serverUrl || undefined,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/ENOENT|not found|not recognized/i.test(msg)) {
      return { installed: false, status: 'not_installed' };
    }
    return { installed: true, status: 'error', error: msg };
  }
}

async function checkOnePasswordStatus() {
  try {
    const { stdout } = await runCli('op', ['whoami', '--format', 'json'], {}, 8000);
    const parsed = JSON.parse(stdout);
    return {
      installed: true,
      status: 'unlocked',
      userEmail: parsed.email || undefined,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/ENOENT|not found|not recognized/i.test(msg)) {
      return { installed: false, status: 'not_installed' };
    }
    return { installed: true, status: 'locked', error: msg };
  }
}

function bwArgs(args, session) {
  const out = [...args, '--nointeraction'];
  if (session) out.push('--session', session);
  return out;
}

async function handleRequest(req) {
  const action = req?.action;

  switch (action) {
    case 'ping': {
      const [bw, op] = await Promise.all([
        checkBitwardenStatus(req.session),
        checkOnePasswordStatus(),
      ]);
      return {
        ok: true,
        version: BRIDGE_VERSION,
        platform: process.platform,
        providers: { bitwarden: bw, onepassword: op },
      };
    }

    // --- Bitwarden CLI ---
    case 'bitwarden.status': {
      const info = await checkBitwardenStatus(req.session);
      return { ok: true, ...info };
    }

    case 'bitwarden.unlock': {
      if (!req.masterPassword) {
        return { ok: false, error: 'Master password is required to unlock Bitwarden CLI' };
      }
      const { stdout } = await runCli(
        'bw',
        ['unlock', '--passwordenv', 'BW_MASTER_PW_TMP', '--raw'],
        { BW_MASTER_PW_TMP: req.masterPassword },
        20_000,
      );
      if (!stdout) {
        return { ok: false, error: 'Bitwarden unlock returned empty session key' };
      }
      return { ok: true, session: stdout };
    }

    case 'bitwarden.sync': {
      await runCli('bw', bwArgs(['sync'], req.session), {}, 25_000);
      return { ok: true };
    }

    case 'bitwarden.listLogins': {
      const { stdout } = await runCli('bw', bwArgs(['list', 'items'], req.session), {}, 25_000);
      const items = JSON.parse(stdout);
      // Strictly strip passwords, notes, cards, and identities — return ONLY safe login metadata + totp!
      const logins = (Array.isArray(items) ? items : [])
        .filter((it) => it && it.type === 1 && !it.deletedDate && it.login)
        .map((it) => ({
          provider: 'bitwarden',
          id: String(it.id),
          name: String(it.name || ''),
          username: String(it.login.username || ''),
          uris: Array.isArray(it.login.uris)
            ? it.login.uris.map((u) => String(u?.uri || '')).filter(Boolean)
            : [],
          hasTotp: Boolean(it.login.totp),
          totp: it.login.totp ? String(it.login.totp) : undefined,
          revisionDate: it.revisionDate ? String(it.revisionDate) : undefined,
        }));
      return { ok: true, logins };
    }

    case 'bitwarden.getTotp': {
      if (!req.itemId) return { ok: false, error: 'Missing itemId' };
      const { stdout } = await runCli(
        'bw',
        bwArgs(['get', 'totp', String(req.itemId)], req.session),
        {},
        10_000,
      );
      const code = stdout.replace(/\s+/g, '');
      if (!/^\d{4,10}$/.test(code)) {
        return { ok: false, error: 'Bitwarden item did not return a valid OTP code' };
      }
      return { ok: true, code };
    }

    case 'bitwarden.attachTotp': {
      if (!req.itemId || !req.otpauthUri) {
        return { ok: false, error: 'Missing itemId or otpauthUri' };
      }
      // 1. Fetch full existing item so password, notes, custom fields & URIs stay 100% intact
      const { stdout: itemJson } = await runCli(
        'bw',
        bwArgs(['get', 'item', String(req.itemId)], req.session),
        {},
        15_000,
      );
      const item = JSON.parse(itemJson);
      if (!item || item.type !== 1 || !item.login) {
        return { ok: false, error: 'Target Bitwarden item is not a Login item' };
      }
      item.login.totp = String(req.otpauthUri);
      const encoded = Buffer.from(JSON.stringify(item), 'utf8').toString('base64');
      await runCli(
        'bw',
        bwArgs(['edit', 'item', String(req.itemId), encoded], req.session),
        {},
        20_000,
      );
      return { ok: true, itemId: String(req.itemId), itemName: String(item.name || '') };
    }

    case 'bitwarden.createLoginWithTotp': {
      if (!req.name || !req.otpauthUri) {
        return { ok: false, error: 'Missing name or otpauthUri' };
      }
      const newItem = {
        organizationId: null,
        folderId: null,
        type: 1,
        reprompt: 0,
        name: String(req.name),
        notes: 'Created by 2fang 2FA sync',
        favorite: false,
        login: {
          uris: Array.isArray(req.uris)
            ? req.uris.map((uri) => ({ match: null, uri: String(uri) }))
            : [],
          username: req.username ? String(req.username) : null,
          password: null,
          totp: String(req.otpauthUri),
        },
      };
      const encoded = Buffer.from(JSON.stringify(newItem), 'utf8').toString('base64');
      const { stdout } = await runCli(
        'bw',
        bwArgs(['create', 'item', encoded], req.session),
        {},
        20_000,
      );
      const created = JSON.parse(stdout);
      return { ok: true, itemId: String(created.id), itemName: String(created.name || req.name) };
    }

    // --- 1Password CLI (`op`) ---
    case 'onepassword.status': {
      const info = await checkOnePasswordStatus();
      return { ok: true, ...info };
    }

    case 'onepassword.listLogins': {
      const { stdout } = await runCli(
        'op',
        ['item', 'list', '--categories', 'Login', '--format', 'json'],
        {},
        25_000,
      );
      const items = JSON.parse(stdout);
      const logins = (Array.isArray(items) ? items : []).map((it) => ({
        provider: 'onepassword',
        id: String(it.id),
        name: String(it.title || ''),
        username: String(it.additional_information || ''),
        uris: Array.isArray(it.urls)
          ? it.urls.map((u) => String(u?.href || '')).filter(Boolean)
          : [],
        hasTotp: true, // Checked on demand via op item get --otp
        revisionDate: it.updated_at ? String(it.updated_at) : undefined,
      }));
      return { ok: true, logins };
    }

    case 'onepassword.getTotp': {
      if (!req.itemId) return { ok: false, error: 'Missing itemId' };
      const { stdout } = await runCli('op', ['item', 'get', String(req.itemId), '--otp'], {}, 15_000);
      const code = stdout.replace(/\s+/g, '');
      if (!/^\d{4,10}$/.test(code)) {
        return { ok: false, error: '1Password item has no OTP field configured' };
      }
      return { ok: true, code };
    }

    default:
      return { ok: false, error: `Unknown bridge action: ${String(action)}` };
  }
}

// --- Chrome Native Messaging 4-byte UInt32LE Framing ---
function writeNativeMessage(obj) {
  const json = Buffer.from(JSON.stringify(obj), 'utf8');
  const header = Buffer.alloc(4);
  header.writeUInt32LE(json.length, 0);
  process.stdout.write(Buffer.concat([header, json]));
}

let inputBuffer = Buffer.alloc(0);

process.stdin.on('data', (chunk) => {
  inputBuffer = Buffer.concat([inputBuffer, chunk]);
  void drainMessages();
});

let draining = false;
async function drainMessages() {
  if (draining) return;
  draining = true;
  try {
    while (inputBuffer.length >= 4) {
      const msgLen = inputBuffer.readUInt32LE(0);
      if (msgLen > 10 * 1024 * 1024) {
        writeNativeMessage({ ok: false, error: 'Message exceeds 10MB limit' });
        process.exit(1);
      }
      if (inputBuffer.length < 4 + msgLen) break;

      const payloadBytes = inputBuffer.subarray(4, 4 + msgLen);
      inputBuffer = inputBuffer.subarray(4 + msgLen);

      let parsed;
      try {
        parsed = JSON.parse(payloadBytes.toString('utf8'));
      } catch {
        writeNativeMessage({ ok: false, error: 'Malformed JSON message' });
        continue;
      }

      try {
        const response = await handleRequest(parsed);
        writeNativeMessage(response);
      } catch (err) {
        writeNativeMessage({
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  } finally {
    draining = false;
  }
}

process.stdin.on('end', () => {
  process.exit(0);
});
