import "server-only";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import QRCode from "qrcode";
import { decryptSecret, encryptSecret, type EncryptedSecret } from "../secrets/crypto";

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const TOTP_STEP_SECONDS = 30;
const TOTP_DIGITS = 6;
const TOTP_DRIFT_STEPS = 1;
const TOTP_SECRET_BYTES = 20;
const PAYLOAD_VERSION = 1;
const NONCE_BYTES = 12;
const AUTH_TAG_BYTES = 16;

export const PENDING_TOTP_TTL_MS = 15 * 60 * 1000;

export type TotpVerificationResult =
  | { valid: true; step: number }
  | { valid: false; reason: "invalid_format" | "mismatch" | "replayed" };

/**
 * Description: Encode raw entropy bytes into unpadded RFC 4648 Base32.
 * Input: A byte buffer of arbitrary length.
 * Output: Uppercase Base32 string compatible with standard authenticator apps.
 * Use case: generateTotpSecret.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export function encodeBase32(bytes: Uint8Array): string {
  let bits   = 0;
  let value  = 0;
  let output = "";

  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }

  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

/**
 * Description: Decode an RFC 4648 Base32 secret back into raw bytes.
 * Input: A Base32 secret string (whitespace and '=' padding tolerated).
 * Output: Raw byte Buffer; throws if an invalid Base32 character is present.
 * Use case: computeTotpCode.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export function decodeBase32(secret: string): Buffer {
  const cleaned = secret.trim().toUpperCase().replace(/[\s=]+/g, "");
  let bits      = 0;
  let value     = 0;
  const out: number[] = [];

  for (const ch of cleaned) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) {
      throw new Error("Invalid Base32 TOTP secret");
    }
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }

  return Buffer.from(out);
}

/**
 * Description: Generate a fresh 160-bit CSPRNG TOTP secret encoded in Base32.
 * Input: None.
 * Output: A 32-character Base32 secret string.
 * Use case: Starting 2FA enrollment for a Platform Owner or Tenant User.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export function generateTotpSecret(): string {
  return encodeBase32(randomBytes(TOTP_SECRET_BYTES));
}

/**
 * Description: Compute the RFC 6238 / RFC 4226 6-digit TOTP code for a given time step.
 * Input: The Base32 secret and integer 30-second time step.
 * Output: Zero-padded 6-digit numeric OTP string.
 * Use case: verifyTotpCode and automated tests.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export function computeTotpCodeForStep(secret: string, step: number): string {
  const key     = decodeBase32(secret);
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));

  const digest = createHmac("sha1", key).update(counter).digest();
  const offset = (digest[digest.length - 1] ?? 0) & 0x0f;
  const binary =
    (((digest[offset] ?? 0) & 0x7f) << 24) |
    (((digest[offset + 1] ?? 0) & 0xff) << 16) |
    (((digest[offset + 2] ?? 0) & 0xff) << 8) |
    ((digest[offset + 3] ?? 0) & 0xff);

  return String(binary % 10 ** TOTP_DIGITS).padStart(TOTP_DIGITS, "0");
}

/**
 * Description: Convert a millisecond epoch timestamp to its 30-second TOTP step number.
 * Input: Timestamp in milliseconds (defaults to current time).
 * Output: Floor integer step count.
 * Use case: verifyTotpCode.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export function getTotpStep(nowMs: number = Date.now()): number {
  return Math.floor(nowMs / 1000 / TOTP_STEP_SECONDS);
}

/**
 * Description: Verify a 6-digit TOTP code in constant time with +/- 1 step skew tolerance and replay protection.
 * Input: Base32 secret, submitted 6-digit code, optional last accepted step, and optional timestamp override.
 * Output: Structured verification result including the matched time step when valid.
 * Use case: Enabling 2FA during setup and verifying 2FA during login.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export function verifyTotpCode(
  secret: string,
  submittedCode: string,
  options?: { lastUsedStep?: number | null; nowMs?: number },
): TotpVerificationResult {
  const normalized = submittedCode.trim();
  if (!/^\d{6}$/.test(normalized)) {
    return { valid: false, reason: "invalid_format" };
  }

  const submittedBuf = Buffer.from(normalized, "utf8");
  const currentStep  = getTotpStep(options?.nowMs);
  const lastStep     = options?.lastUsedStep ?? null;

  let matchedStep: number | null = null;
  for (let delta = -TOTP_DRIFT_STEPS; delta <= TOTP_DRIFT_STEPS; delta++) {
    const candidateStep = currentStep + delta;
    if (candidateStep < 0) continue;
    const expectedBuf = Buffer.from(computeTotpCodeForStep(secret, candidateStep), "utf8");
    if (expectedBuf.length === submittedBuf.length && timingSafeEqual(expectedBuf, submittedBuf)) {
      matchedStep = candidateStep;
    }
  }

  if (matchedStep === null) {
    return { valid: false, reason: "mismatch" };
  }
  if (lastStep !== null && matchedStep <= lastStep) {
    return { valid: false, reason: "replayed" };
  }
  return { valid: true, step: matchedStep };
}

/**
 * Description: Build a standard otpauth:// provisioning URI for authenticator apps.
 * Input: Issuer name, account identifier (email/username), and Base32 secret.
 * Output: RFC-compliant otpauth://totp/... URI string.
 * Use case: renderTotpQrDataUrl.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export function buildOtpAuthUri(input: {
  issuer: string;
  accountLabel: string;
  secret: string;
}): string {
  const issuer = input.issuer.trim();
  const label  = `${encodeURIComponent(issuer)}:${encodeURIComponent(input.accountLabel.trim())}`;
  const params = new URLSearchParams({
    secret: input.secret,
    issuer,
    algorithm: "SHA1",
    digits: String(TOTP_DIGITS),
    period: String(TOTP_STEP_SECONDS),
  });
  return `otpauth://totp/${label}?${params.toString()}`;
}

/**
 * Description: Render an otpauth provisioning URI as a self-contained PNG data URL QR code.
 * Input: The otpauth:// URI string.
 * Output: PNG data: URL ready for an <img src="..."> element.
 * Use case: Displaying the authenticator QR code during 2FA setup.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export async function renderTotpQrDataUrl(otpauthUri: string): Promise<string> {
  return QRCode.toDataURL(otpauthUri, {
    width: 224,
    margin: 2,
    errorCorrectionLevel: "M",
    color: {
      dark: "#0f172a",
      light: "#ffffff",
    },
  });
}

/**
 * Description: Serialize an AES-256-GCM EncryptedSecret record into a compact storage string.
 * Input: EncryptedSecret returned by encryptSecret.
 * Output: Versioned dot-separated Base64URL string.
 * Use case: Storing encrypted TOTP secrets on tenant user records.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export function serializeEncryptedTotpPayload(record: EncryptedSecret): string {
  return [
    String(record.keyVersion),
    Buffer.from(record.nonce).toString("base64url"),
    Buffer.from(record.ciphertext).toString("base64url"),
    Buffer.from(record.authTag).toString("base64url"),
  ].join(".");
}

/**
 * Description: Parse a serialized AES-256-GCM payload string back into EncryptedSecret buffers.
 * Input: Serialized payload string from a tenant user row.
 * Output: Validated EncryptedSecret struct; throws on malformed input.
 * Use case: decryptTenantTotpSecret.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
function toArrayBufferBytes(buf: Buffer): Uint8Array<ArrayBuffer> {
  const ab = new ArrayBuffer(buf.byteLength);
  new Uint8Array(ab).set(buf);
  return new Uint8Array(ab);
}

/**
 * Description: Parse a serialized AES-256-GCM payload string back into EncryptedSecret buffers.
 * Input: Serialized payload string from a tenant user row.
 * Output: Validated EncryptedSecret struct; throws on malformed input.
 * Use case: decryptTenantTotpSecret.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export function deserializeEncryptedTotpPayload(serialized: string): EncryptedSecret {
  const parts = serialized.split(".");
  const vRaw  = parts[0];
  const nRaw  = parts[1];
  const cRaw  = parts[2];
  const tRaw  = parts[3];
  if (parts.length !== 4 || !vRaw || !nRaw || !cRaw || !tRaw) {
    throw new Error("Malformed encrypted TOTP secret payload");
  }
  const keyVersion = Number.parseInt(vRaw, 10);
  const nonce      = Buffer.from(nRaw, "base64url");
  const ciphertext = Buffer.from(cRaw, "base64url");
  const authTag    = Buffer.from(tRaw, "base64url");

  if (
    keyVersion !== PAYLOAD_VERSION ||
    nonce.length !== NONCE_BYTES ||
    authTag.length !== AUTH_TAG_BYTES ||
    ciphertext.length === 0
  ) {
    throw new Error("Invalid encrypted TOTP secret envelope");
  }

  return {
    keyVersion,
    nonce: toArrayBufferBytes(nonce),
    ciphertext: toArrayBufferBytes(ciphertext),
    authTag: toArrayBufferBytes(authTag),
  };
}

/**
 * Description: Build scope-specific AAD so a tenant user's TOTP secret cannot move between users, tenants, or setup state.
 * Input: Tenant ID, user ID, and whether the secret is pending verification or active.
 * Output: Immutable AAD binding string.
 * Use case: encryptTenantTotpSecret and decryptTenantTotpSecret.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
function tenantTotpAad(tenantId: string, userId: string, scope: "active" | "pending"): string {
  return `tenant-user-totp:${tenantId}:${userId}:${scope}`;
}

/**
 * Description: Encrypt a tenant user's TOTP Base32 secret bound to its tenant, user, and state.
 * Input: Plaintext Base32 secret, tenant ID, user ID, and state scope.
 * Output: Encrypted payload string safe to store in `users`.
 * Use case: Tenant/Customer 2FA setup and activation.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export function encryptTenantTotpSecret(
  secret: string,
  tenantId: string,
  userId: string,
  scope: "active" | "pending",
): string {
  const encrypted = encryptSecret(secret, tenantTotpAad(tenantId, userId, scope));
  return serializeEncryptedTotpPayload(encrypted);
}

/**
 * Description: Decrypt a tenant user's stored TOTP secret with strict AAD verification.
 * Input: Encrypted payload string, tenant ID, user ID, and state scope.
 * Output: Plaintext Base32 secret kept only in server memory for verification.
 * Use case: Verifying tenant user 2FA setup OTP and login OTP.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export function decryptTenantTotpSecret(
  payload: string,
  tenantId: string,
  userId: string,
  scope: "active" | "pending",
): string {
  const parsed = deserializeEncryptedTotpPayload(payload);
  return decryptSecret(parsed, tenantTotpAad(tenantId, userId, scope));
}
