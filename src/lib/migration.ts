import { encodeBase32 } from './otp.ts';
import type { ParsedOtpAuth } from './otpauth.ts';
import type { OtpAlgorithm, OtpType } from './types.ts';

function decodeBase64(b64: string): Uint8Array {
  // Handle URL-safe base64 & whitespace/missing padding
  const normalized = b64.replace(/-/g, '+').replace(/_/g, '/').replace(/\s+/g, '');
  const padLen = (4 - (normalized.length % 4)) % 4;
  const binary = atob(normalized + '='.repeat(padLen));
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

class ProtoReader {
  private pos = 0;
  private readonly bytes: Uint8Array;

  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
  }

  hasMore(): boolean {
    return this.pos < this.bytes.length;
  }

  readVarint(): number {
    let result = 0;
    let shift = 0;
    while (this.pos < this.bytes.length) {
      const byte = this.bytes[this.pos++];
      result += (byte & 0x7f) * 2 ** shift;
      if ((byte & 0x80) === 0) return result;
      shift += 7;
      if (shift > 53) {
        // Consume remaining varint bytes without overflowing JS safe integer
        while (this.pos < this.bytes.length && (this.bytes[this.pos++] & 0x80) !== 0) {
          // skip
        }
        return result;
      }
    }
    throw new Error('Unexpected end of protobuf varint');
  }

  readBytes(): Uint8Array {
    const len = this.readVarint();
    if (this.pos + len > this.bytes.length) {
      throw new Error('Protobuf length-delimited field out of bounds');
    }
    const slice = this.bytes.subarray(this.pos, this.pos + len);
    this.pos += len;
    return slice;
  }

  skip(wireType: number): void {
    switch (wireType) {
      case 0:
        this.readVarint();
        return;
      case 1:
        this.pos += 8;
        return;
      case 2:
        this.readBytes();
        return;
      case 5:
        this.pos += 4;
        return;
      default:
        throw new Error(`Unsupported protobuf wire type: ${wireType}`);
    }
  }
}

function mapAlgorithm(val: number): OtpAlgorithm {
  switch (val) {
    case 2:
      return 'SHA256';
    case 3:
      return 'SHA512';
    case 1:
    default:
      return 'SHA1';
  }
}

function mapDigits(val: number): number {
  return val === 2 ? 8 : 6;
}

function mapType(val: number): OtpType {
  return val === 1 ? 'hotp' : 'totp';
}

function decodeOtpParameters(bytes: Uint8Array): ParsedOtpAuth | null {
  const reader = new ProtoReader(bytes);
  const decoder = new TextDecoder();

  let secretBytes: Uint8Array | null = null;
  let rawName = '';
  let issuer = '';
  let algorithm: OtpAlgorithm = 'SHA1';
  let digits = 6;
  let type: OtpType = 'totp';
  let counter = 0;

  while (reader.hasMore()) {
    const tag = reader.readVarint();
    const fieldNumber = tag >>> 3;
    const wireType = tag & 0x07;

    if (fieldNumber === 1 && wireType === 2) {
      secretBytes = reader.readBytes();
    } else if (fieldNumber === 2 && wireType === 2) {
      rawName = decoder.decode(reader.readBytes()).trim();
    } else if (fieldNumber === 3 && wireType === 2) {
      issuer = decoder.decode(reader.readBytes()).trim();
    } else if (fieldNumber === 4 && wireType === 0) {
      algorithm = mapAlgorithm(reader.readVarint());
    } else if (fieldNumber === 5 && wireType === 0) {
      digits = mapDigits(reader.readVarint());
    } else if (fieldNumber === 6 && wireType === 0) {
      type = mapType(reader.readVarint());
    } else if (fieldNumber === 7 && wireType === 0) {
      counter = reader.readVarint();
    } else {
      reader.skip(wireType);
    }
  }

  if (!secretBytes || secretBytes.length === 0) {
    return null;
  }

  let label = rawName;
  const colonIdx = label.indexOf(':');
  if (colonIdx !== -1) {
    const prefix = label.slice(0, colonIdx).trim();
    label = label.slice(colonIdx + 1).trim();
    if (!issuer) issuer = prefix;
  }

  if (!label) {
    label = issuer || 'Account';
  }

  return {
    type,
    issuer,
    label,
    secret: encodeBase32(secretBytes),
    algorithm,
    digits,
    period: 30,
    counter,
  };
}

/**
 * Check whether a QR payload or URI is a Google Authenticator migration export URI.
 */
export function isOtpAuthMigrationUri(uri: string): boolean {
  return uri.trim().toLowerCase().startsWith('otpauth-migration://');
}

/**
 * Decode a Google Authenticator `otpauth-migration://offline?data=...` URI into ParsedOtpAuth entries.
 */
export function parseOtpAuthMigrationUri(rawUri: string): ParsedOtpAuth[] {
  const trimmed = rawUri.trim();
  if (!isOtpAuthMigrationUri(trimmed)) {
    throw new Error('URI must start with otpauth-migration://');
  }

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error('Malformed otpauth-migration:// URI');
  }

  const dataParam = url.searchParams.get('data');
  if (!dataParam) {
    throw new Error('Missing data parameter in Google Authenticator migration URI');
  }

  const payloadBytes = decodeBase64(dataParam);
  const reader = new ProtoReader(payloadBytes);
  const accounts: ParsedOtpAuth[] = [];

  while (reader.hasMore()) {
    const tag = reader.readVarint();
    const fieldNumber = tag >>> 3;
    const wireType = tag & 0x07;
    if (fieldNumber === 1 && wireType === 2) {
      const entry = decodeOtpParameters(reader.readBytes());
      if (entry) accounts.push(entry);
    } else {
      reader.skip(wireType);
    }
  }

  if (accounts.length === 0) {
    throw new Error('No 2FA accounts found in Google Authenticator migration payload');
  }

  return accounts;
}
