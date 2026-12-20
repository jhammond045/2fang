import type {
  Account,
  CropRect,
  ExcludedField,
  FieldBinding,
  PageQrCandidate,
  Settings,
  SiteAccountMatch,
} from './types.ts';

// Messages sent to the Background Service Worker
export type BackgroundRequest =
  | { type: 'GET_SITE_MATCHES'; host: string; pathname: string }
  | { type: 'GENERATE_CODE'; accountId: string; consumeHotp?: boolean }
  | { type: 'SAVE_FIELD_BINDING'; accountId: string; binding: FieldBinding }
  | { type: 'SET_BINDING_AUTOFILL'; accountId: string; bindingId: string; autoFill: boolean }
  | { type: 'REMOVE_FIELD_BINDING'; accountId: string; bindingId: string }
  | { type: 'ADD_EXCLUDED_FIELD'; excluded: Omit<ExcludedField, 'id' | 'createdAt'> }
  | { type: 'REMOVE_EXCLUDED_FIELD'; excludedId: string }
  | { type: 'CHECK_PASTE_LEARN'; pastedCode: string; host: string; binding: FieldBinding }
  | { type: 'CAPTURE_VISIBLE_TAB'; tabId?: number }
  | { type: 'ADD_OTPAUTH_URI'; uri: string; domain?: string }
  | { type: 'OPEN_CAMERA_SCANNER'; domain?: string; tabId?: number }
  | { type: 'OPEN_WELCOME' }
  | { type: 'OPEN_SYNC' }
  | { type: 'START_PAGE_REGION_SCAN'; tabId: number; domain?: string }
  | { type: 'SCAN_CAPTURED_REGION'; rect: CropRect; domain?: string }
  | { type: 'GET_SETTINGS' };

export type BackgroundResponse =
  | {
      ok: true;
      matches: SiteAccountMatch[];
      excludedFields: ExcludedField[];
      settings: Settings;
      locked: boolean;
    }
  | { ok: true; code: string; remaining: number; period: number }
  | { ok: true; dataUrl: string }
  | { ok: true; account: Account; duplicate: boolean }
  | { ok: true; excluded: ExcludedField }
  | { ok: true; learned: boolean; account?: Account; bindingId?: string }
  | { ok: true; settings: Settings }
  | { ok: true }
  | { ok: false; error: string };

// Messages sent from Popup/Background to Content Script
export type ContentRequest =
  | {
      type: 'FILL_ACCOUNT_CODE';
      accountId: string;
      issuer: string;
      label: string;
      code: string;
      binding?: FieldBinding;
      autoFillDefault: boolean;
    }
  | {
      type: 'START_FIELD_PICKER';
      accountId: string;
      issuer: string;
      label: string;
      code: string;
      autoFillDefault: boolean;
    }
  | { type: 'GET_QR_CANDIDATES' }
  | { type: 'START_REGION_SELECT'; domain?: string }
  | { type: 'SHOW_TOAST'; message: string; tone?: 'success' | 'info' | 'error' }
  | { type: 'REFRESH_PAGE_BINDINGS' };

export type ContentResponse =
  | { ok: true; filled: boolean; binding?: FieldBinding; reason?: string }
  | { ok: true; candidates: PageQrCandidate[] }
  | { ok: true }
  | { ok: false; error: string };

export async function sendToBackground<T = BackgroundResponse>(
  message: BackgroundRequest,
): Promise<T> {
  return chrome.runtime.sendMessage(message) as Promise<T>;
}

export async function sendToTab<T = ContentResponse>(
  tabId: number,
  message: ContentRequest,
): Promise<T> {
  return chrome.tabs.sendMessage(tabId, message) as Promise<T>;
}
