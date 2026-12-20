import type { ExternalLoginItem } from './correlate.ts';
import type { ExternalProvider } from './types.ts';

export const NATIVE_HOST_NAME = 'dev.twofang.bridge';
const BW_SESSION_KEY = 'twofang_bw_session_v1';

export interface BridgeProviderStatus {
  installed: boolean;
  status: string;
  userEmail?: string;
  serverUrl?: string;
  error?: string;
}

export interface BridgePingResult {
  ok: boolean;
  version?: string;
  platform?: string;
  providers?: {
    bitwarden: BridgeProviderStatus;
    onepassword: BridgeProviderStatus;
  };
  error?: string;
}

export async function hasNativeMessagingPermission(): Promise<boolean> {
  if (!chrome.permissions) return false;
  return chrome.permissions.contains({ permissions: ['nativeMessaging'] });
}

export async function requestNativeMessagingPermission(): Promise<boolean> {
  if (!chrome.permissions) return false;
  return chrome.permissions.request({ permissions: ['nativeMessaging'] });
}

/**
 * Store Bitwarden session token strictly in RAM (chrome.storage.session) — never persisted to disk.
 */
export async function getBitwardenSession(): Promise<string | undefined> {
  if (!chrome.storage?.session) return undefined;
  const res = await chrome.storage.session.get(BW_SESSION_KEY);
  const token = res[BW_SESSION_KEY];
  return typeof token === 'string' && token.trim() ? token.trim() : undefined;
}

export async function setBitwardenSession(token: string | null): Promise<void> {
  if (!chrome.storage?.session) return;
  if (!token || !token.trim()) {
    await chrome.storage.session.remove(BW_SESSION_KEY);
  } else {
    await chrome.storage.session.set({ [BW_SESSION_KEY]: token.trim() });
  }
}

export async function callNativeBridge<T extends { ok: boolean; error?: string }>(
  payload: Record<string, unknown>,
): Promise<T> {
  const granted = await hasNativeMessagingPermission();
  if (!granted) {
    throw new Error('Native messaging permission not granted yet');
  }
  if (!chrome.runtime?.sendNativeMessage) {
    throw new Error('Native messaging API unavailable');
  }
  const resp = (await chrome.runtime.sendNativeMessage(NATIVE_HOST_NAME, payload)) as T | undefined;
  if (!resp) {
    throw new Error('No response from 2fang-bridge. Verify the bridge installer has been run.');
  }
  return resp;
}

export async function pingBridge(): Promise<BridgePingResult> {
  const session = await getBitwardenSession();
  return callNativeBridge<BridgePingResult>({ action: 'ping', session });
}

export async function unlockBitwardenCli(masterPassword: string): Promise<string> {
  const res = await callNativeBridge<{ ok: boolean; session?: string; error?: string }>({
    action: 'bitwarden.unlock',
    masterPassword,
  });
  if (!res.ok || !res.session) {
    throw new Error(res.error || 'Failed to unlock Bitwarden CLI');
  }
  await setBitwardenSession(res.session);
  return res.session;
}

export async function syncBitwardenVault(): Promise<void> {
  const session = await getBitwardenSession();
  const res = await callNativeBridge<{ ok: boolean; error?: string }>({
    action: 'bitwarden.sync',
    session,
  });
  if (!res.ok) throw new Error(res.error || 'Bitwarden sync failed');
}

export async function listExternalLogins(
  provider: ExternalProvider,
): Promise<ExternalLoginItem[]> {
  const session = provider === 'bitwarden' ? await getBitwardenSession() : undefined;
  const action = provider === 'bitwarden' ? 'bitwarden.listLogins' : 'onepassword.listLogins';
  const res = await callNativeBridge<{
    ok: boolean;
    logins?: ExternalLoginItem[];
    error?: string;
  }>({ action, session });
  if (!res.ok) {
    throw new Error(res.error || `Failed to list ${provider} logins`);
  }
  return res.logins ?? [];
}

export async function fetchExternalLiveTotp(
  provider: ExternalProvider,
  itemId: string,
): Promise<{ code: string; remaining: number; period: number }> {
  const session = provider === 'bitwarden' ? await getBitwardenSession() : undefined;
  const action = provider === 'bitwarden' ? 'bitwarden.getTotp' : 'onepassword.getTotp';
  const res = await callNativeBridge<{ ok: boolean; code?: string; error?: string }>({
    action,
    itemId,
    session,
  });
  if (!res.ok || !res.code) {
    throw new Error(res.error || `Failed to get OTP from ${provider}`);
  }
  const period = 30;
  const nowSec = Math.floor(Date.now() / 1000);
  const remaining = period - (nowSec % period);
  return { code: res.code, remaining, period };
}

export async function attachTotpToBitwardenItem(
  itemId: string,
  otpauthUri: string,
): Promise<{ itemId: string; itemName: string }> {
  const session = await getBitwardenSession();
  const res = await callNativeBridge<{
    ok: boolean;
    itemId?: string;
    itemName?: string;
    error?: string;
  }>({
    action: 'bitwarden.attachTotp',
    itemId,
    otpauthUri,
    session,
  });
  if (!res.ok) {
    throw new Error(res.error || 'Failed to attach OTP to Bitwarden item');
  }
  return { itemId: res.itemId || itemId, itemName: res.itemName || '' };
}

export async function createBitwardenLoginWithTotp(params: {
  name: string;
  username: string;
  uris: string[];
  otpauthUri: string;
}): Promise<{ itemId: string; itemName: string }> {
  const session = await getBitwardenSession();
  const res = await callNativeBridge<{
    ok: boolean;
    itemId?: string;
    itemName?: string;
    error?: string;
  }>({
    action: 'bitwarden.createLoginWithTotp',
    ...params,
    session,
  });
  if (!res.ok || !res.itemId) {
    throw new Error(res.error || 'Failed to create Bitwarden login item');
  }
  return { itemId: res.itemId, itemName: res.itemName || params.name };
}
