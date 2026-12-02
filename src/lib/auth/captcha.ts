import "server-only";
import { createHmac, hkdfSync, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import sharp from "sharp";
import { getEnv } from "../env";
import { getRedis } from "../redis";
import { withTimeout } from "../with-timeout";
import {
  CAPTCHA_ALLOWED_CHARS,
  CAPTCHA_DIGIT_CHARS,
  CAPTCHA_GLYPH_PATHS,
  CAPTCHA_LOWER_CHARS,
  CAPTCHA_UPPER_CHARS,
} from "./captcha-glyphs";

export type AuthScope = "platform" | "tenant";

export type CaptchaChallengePayload = {
  challengeId: string;
  challengeToken: string;
  imageDataUrl: string;
};

export type CaptchaVerifyResult =
  | { valid: true }
  | { valid: false; reason: "missing" | "invalid_token" | "expired_or_used" | "mismatch" | "unavailable" };

const CAPTCHA_LENGTH        = 6;
const CAPTCHA_TTL_SECONDS   = 300;
const CAPTCHA_IMAGE_WIDTH   = 240;
const CAPTCHA_IMAGE_HEIGHT  = 78;
const REDIS_TIMEOUT_MS      = 3_000;
const REFRESH_LIMIT_WINDOW  = 60;
const REFRESH_LIMIT_MAX     = 30;
const HKDF_SALT             = "md-auth-captcha";
const HKDF_INFO             = "captcha-hmac-v1";
const DISALLOWED_CHARS_RE   = /[0OiLJ]/;

// Atomic single-use check-and-consume Lua script: reads stored JSON, verifies binding & deletes in one step.
const CONSUME_CAPTCHA_LUA = `
local val = redis.call("GET", KEYS[1])
if not val then
  return nil
end
redis.call("DEL", KEYS[1])
return val
`;

const REFRESH_LIMIT_LUA = `
local current = redis.call("INCR", KEYS[1])
if current == 1 then
  redis.call("EXPIRE", KEYS[1], tonumber(ARGV[1]))
end
return current
`;

let cachedCaptchaKey: { secret: string; key: Buffer } | undefined;

/**
 * Description: Derive the CAPTCHA HMAC key from TENANT_SECRETS_KEY with HKDF-SHA256.
 * Input: None.
 * Output: 32-byte key buffer, refreshed automatically if environment config changes.
 * Use case: Signing challenge tokens and hashing stored CAPTCHA answers.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
function getCaptchaKey(): Buffer {
  const secret = getEnv().tenantSecretsKey;
  if (cachedCaptchaKey?.secret !== secret) {
    cachedCaptchaKey = {
      secret,
      key: Buffer.from(hkdfSync("sha256", secret, HKDF_SALT, HKDF_INFO, 32)),
    };
  }
  return cachedCaptchaKey.key;
}

/**
 * Description: Compute an HMAC-SHA256 hex digest using the CAPTCHA key.
 * Input: Canonical string to authenticate.
 * Output: 64-character hex digest.
 * Use case: Token signatures, stored answer hashes, and binding digests.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
function signValue(payload: string): string {
  return createHmac("sha256", getCaptchaKey()).update(payload).digest("hex");
}

/**
 * Description: Compare two equal-length hex digests in constant time.
 * Input: Expected hex digest and actual hex digest.
 * Output: True when equal in constant time.
 * Use case: Token signature and case-sensitive answer verification.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
function safeHexEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
}

/**
 * Description: Redis key for an active backend CAPTCHA challenge.
 * Input: Auth scope ("platform" | "tenant") and opaque challenge ID.
 * Output: Scoped Redis key string.
 * Use case: Storing, refreshing, and single-use consuming CAPTCHAs.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
function challengeKey(scope: AuthScope, challengeId: string): string {
  return `auth:captcha:challenge:${scope}:${challengeId}`;
}

/**
 * Description: Create a signed challenge token binding scope and challenge ID.
 * Input: Auth scope and challenge ID.
 * Output: `${challengeId}.${signature}` string safe to place in a hidden form field.
 * Use case: createCaptchaChallenge.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export function signCaptchaToken(scope: AuthScope, challengeId: string): string {
  const sig = signValue(`token:${scope}:${challengeId}`);
  return `${challengeId}.${sig}`;
}

/**
 * Description: Parse and cryptographically validate a submitted CAPTCHA challenge token.
 * Input: Expected auth scope and submitted challenge token string.
 * Output: Validated challengeId if authentic, or null when tampered or malformed.
 * Use case: Refreshing old challenges and verifying submitted CAPTCHAs.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export function verifyCaptchaToken(scope: AuthScope, token: string | null | undefined): string | null {
  if (!token) return null;
  const parts       = token.trim().split(".");
  const challengeId = parts[0];
  const sig         = parts[1];
  if (parts.length !== 2 || !challengeId || !sig) return null;
  if (!/^[A-Za-z0-9_-]{24,64}$/.test(challengeId) || !/^[0-9a-f]{64}$/.test(sig)) {
    return null;
  }
  const expectedSig = signValue(`token:${scope}:${challengeId}`);
  return safeHexEqual(expectedSig, sig) ? challengeId : null;
}

/**
 * Description: Pick one cryptographically random character from a character set.
 * Input: Non-empty allowed character string.
 * Output: Single random character.
 * Use case: generateCaptchaCode.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
function pickRandomChar(charset: string): string {
  const ch = charset[randomInt(0, charset.length)];
  if (!ch) throw new Error("Empty CAPTCHA charset");
  return ch;
}

/**
 * Description: Generate a 6-character mixed-case alphanumeric CAPTCHA code excluding 0, O, i, L, J.
 * Input: None.
 * Output: 6-character code containing at least one uppercase letter, lowercase letter, and digit.
 * Use case: createCaptchaChallenge and unit verification of allowed alphabet.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export function generateCaptchaCode(): string {
  const chars = [
    pickRandomChar(CAPTCHA_UPPER_CHARS),
    pickRandomChar(CAPTCHA_LOWER_CHARS),
    pickRandomChar(CAPTCHA_DIGIT_CHARS),
  ];

  while (chars.length < CAPTCHA_LENGTH) {
    chars.push(pickRandomChar(CAPTCHA_ALLOWED_CHARS));
  }

  // CSPRNG Fisher-Yates shuffle so uppercase/lowercase/digit positions are unpredictable.
  for (let i = chars.length - 1; i > 0; i--) {
    const j   = randomInt(0, i + 1);
    const tmp = chars[i]!;
    chars[i]  = chars[j]!;
    chars[j]  = tmp;
  }

  const code = chars.join("");
  if (DISALLOWED_CHARS_RE.test(code)) {
    throw new Error("Generated CAPTCHA violated excluded character policy");
  }
  return code;
}

/**
 * Description: Build a randomized red-shade HSL background gradient for each CAPTCHA.
 * Input: None.
 * Output: Start color, mid color, end color, and accent color CSS strings.
 * Use case: renderCaptchaSvg.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
function buildRandomRedPalette(): {
  start: string;
  mid: string;
  end: string;
  noiseRed: string;
  noiseDarkRed: string;
} {
  // Keep hue cleanly inside red-crimson-rose bands (344..360 or 0..11) with readable lightness.
  const baseHueRaw = randomInt(344, 372);
  const hue1       = baseHueRaw % 360;
  const hue2       = (baseHueRaw + randomInt(3, 12)) % 360;
  const hue3       = (baseHueRaw - randomInt(3, 10) + 360) % 360;
  const sat        = randomInt(64, 92);
  const lightStart = randomInt(81, 90);
  const lightMid   = randomInt(76, 86);
  const lightEnd   = randomInt(83, 92);

  return {
    start: `hsl(${hue1} ${sat}% ${lightStart}%)`,
    mid: `hsl(${hue2} ${Math.min(95, sat + 5)}% ${lightMid}%)`,
    end: `hsl(${hue3} ${sat}% ${lightEnd}%)`,
    noiseRed: `hsla(${hue1} 75% 42% / 0.24)`,
    noiseDarkRed: `hsla(${hue2} 72% 30% / 0.18)`,
  };
}

/**
 * Description: Pick a randomized, clearly legible dark/saturated color per CAPTCHA character.
 * Input: None.
 * Output: HSL color string contrasting cleanly against red backgrounds.
 * Use case: renderCaptchaSvg.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
function buildRandomCharacterColor(): string {
  // Distinct non-pastel hue slices so neighboring characters vary visibly in color.
  const hueBands: Array<[number, number]> = [
    [210, 250], // cobalt / indigo
    [150, 195], // emerald / deep teal
    [270, 315], // plum / deep violet
    [340, 358], // deep burgundy
    [20, 42],   // dark rust / espresso
    [195, 225], // slate navy
  ];
  const [minH, maxH] = hueBands[randomInt(0, hueBands.length)]!;
  const h            = randomInt(minH, maxH + 1);
  const s            = randomInt(62, 92);
  const l            = randomInt(18, 34);
  return `hsl(${h} ${s}% ${l}%)`;
}

/**
 * Description: Construct the randomized SVG markup for a CAPTCHA string using vector glyph paths.
 * Input: The 6-character CAPTCHA string.
 * Output: Complete self-contained SVG string with red background, distraction geometry, and styled characters.
 * Use case: renderCaptchaImageBuffer.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export function renderCaptchaSvg(code: string): string {
  const palette      = buildRandomRedPalette();
  const gradAngle    = randomInt(5, 45);
  const blobs: string[] = [];
  const distractions: string[] = [];
  const speckles: string[] = [];
  const glyphs: string[] = [];

  for (let i = 0; i < 4; i++) {
    const cx = randomInt(15, CAPTCHA_IMAGE_WIDTH - 15);
    const cy = randomInt(10, CAPTCHA_IMAGE_HEIGHT - 10);
    const rx = randomInt(28, 65);
    const ry = randomInt(16, 36);
    const op = (randomInt(10, 22) / 100).toFixed(2);
    const hue = (randomInt(345, 372)) % 360;
    blobs.push(
      `<ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}" fill="hsla(${hue} 78% 48% / ${op})" />`,
    );
  }

  // Background wavy curves across red canvas for mild distortion.
  for (let i = 0; i < 4; i++) {
    const y1  = randomInt(12, CAPTCHA_IMAGE_HEIGHT - 12);
    const y2  = randomInt(8, CAPTCHA_IMAGE_HEIGHT - 8);
    const cy1 = randomInt(5, CAPTCHA_IMAGE_HEIGHT - 5);
    const cy2 = randomInt(5, CAPTCHA_IMAGE_HEIGHT - 5);
    const sw  = (randomInt(10, 18) / 10).toFixed(1);
    distractions.push(
      `<path d="M 4 ${y1} C ${randomInt(60, 95)} ${cy1}, ${randomInt(140, 185)} ${cy2}, ${CAPTCHA_IMAGE_WIDTH - 4} ${y2}" fill="none" stroke="${i % 2 === 0 ? palette.noiseRed : palette.noiseDarkRed}" stroke-width="${sw}" stroke-linecap="round" />`,
    );
  }

  // Mild random speckle noise across the image.
  for (let i = 0; i < 42; i++) {
    const cx = randomInt(4, CAPTCHA_IMAGE_WIDTH - 4);
    const cy = randomInt(4, CAPTCHA_IMAGE_HEIGHT - 4);
    const r  = (randomInt(8, 18) / 10).toFixed(1);
    const op = (randomInt(18, 42) / 100).toFixed(2);
    const h  = randomInt(340, 375) % 360;
    speckles.push(`<circle cx="${cx}" cy="${cy}" r="${r}" fill="hsla(${h} 70% 34% / ${op})" />`);
  }

  // Character glyphs spaced across the canvas with varying color, angle, vertical jitter, and scale.
  const cellWidth = (CAPTCHA_IMAGE_WIDTH - 24) / code.length;
  for (let i = 0; i < code.length; i++) {
    const ch   = code[i];
    const path = ch ? CAPTCHA_GLYPH_PATHS[ch] : undefined;
    if (!ch || !path) {
      throw new Error(`Missing glyph path for CAPTCHA character: ${ch ?? ""}`);
    }
    const color       = buildRandomCharacterColor();
    const angle       = randomInt(-16, 17);
    const scale       = (randomInt(128, 146) / 100).toFixed(2);
    const tx          = (14 + i * cellWidth + randomInt(-2, 3)).toFixed(1);
    const ty          = (16 + randomInt(-4, 5)).toFixed(1);
    const strokeWidth = (randomInt(29, 34) / 10).toFixed(1);

    // Subtle soft crimson under-stroke improves separation against intersecting curves.
    glyphs.push(
      `<g transform="translate(${tx}, ${ty}) rotate(${angle} 12 17) scale(${scale})">` +
        `<path d="${path}" fill="none" stroke="rgba(255,255,255,0.45)" stroke-width="${Number(strokeWidth) + 1.4}" stroke-linecap="round" stroke-linejoin="round" transform="translate(0.7, 0.7)" />` +
        `<path d="${path}" fill="none" stroke="${color}" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round" />` +
        `</g>`,
    );
  }

  // One light foreground thin line across top without hurting human legibility.
  const fgY1 = randomInt(22, 54);
  const fgY2 = randomInt(22, 54);
  const fgLine = `<path d="M 8 ${fgY1} Q ${randomInt(90, 150)} ${randomInt(14, 64)} ${CAPTCHA_IMAGE_WIDTH - 8} ${fgY2}" fill="none" stroke="hsla(350 75% 32% / 0.25)" stroke-width="1.2" stroke-linecap="round" />`;

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${CAPTCHA_IMAGE_WIDTH}" height="${CAPTCHA_IMAGE_HEIGHT}" viewBox="0 0 ${CAPTCHA_IMAGE_WIDTH} ${CAPTCHA_IMAGE_HEIGHT}">`,
    `<defs>`,
    `<linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="${gradAngle}%">`,
    `<stop offset="0%" stop-color="${palette.start}" />`,
    `<stop offset="50%" stop-color="${palette.mid}" />`,
    `<stop offset="100%" stop-color="${palette.end}" />`,
    `</linearGradient>`,
    `</defs>`,
    `<rect width="${CAPTCHA_IMAGE_WIDTH}" height="${CAPTCHA_IMAGE_HEIGHT}" rx="8" fill="url(#bg)" />`,
    ...blobs,
    ...distractions,
    ...speckles,
    ...glyphs,
    fgLine,
    `</svg>`,
  ].join("");
}

/**
 * Description: Rasterize a CAPTCHA SVG into a PNG image buffer using Sharp.
 * Input: The CAPTCHA answer code string.
 * Output: PNG byte buffer ready to convert to base64 data URI or image response.
 * Use case: createCaptchaChallenge.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export async function renderCaptchaImageBuffer(code: string): Promise<Buffer> {
  const svg = renderCaptchaSvg(code);
  return sharp(Buffer.from(svg, "utf8")).png().toBuffer();
}

/**
 * Description: Rate-limit CAPTCHA image generation/refresh per IP without altering auth attempt counts.
 * Input: Auth scope and normalized client IP.
 * Output: True if within refresh allowance, false if exceeding 30 requests/minute.
 * Use case: /api/auth/captcha endpoint protection.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export async function checkCaptchaGenerationRateLimit(
  scope: AuthScope,
  clientIp: string,
): Promise<boolean> {
  const ipHash = signValue(`cap-rl:${clientIp}`).slice(0, 32);
  const key    = `auth:captcha:rl:${scope}:${ipHash}`;
  const count  = await withTimeout(
    async () => {
      const redis = await getRedis();
      return redis.eval(REFRESH_LIMIT_LUA, {
        keys: [key],
        arguments: [String(REFRESH_LIMIT_WINDOW)],
      });
    },
    REDIS_TIMEOUT_MS,
    () => new Error("Redis timeout during CAPTCHA rate limit check"),
  );
  return Number(count) <= REFRESH_LIMIT_MAX;
}

/**
 * Description: Delete a previous CAPTCHA challenge immediately so refreshed images cannot be replayed.
 * Input: Auth scope and optional previous challenge token.
 * Output: None.
 * Use case: refreshCaptchaChallenge.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export async function invalidateCaptchaChallenge(
  scope: AuthScope,
  previousToken: string | null | undefined,
): Promise<void> {
  const challengeId = verifyCaptchaToken(scope, previousToken);
  if (!challengeId) return;

  await withTimeout(
    async () => {
      const redis = await getRedis();
      await redis.del(challengeKey(scope, challengeId));
    },
    REDIS_TIMEOUT_MS,
    () => new Error("Redis timeout invalidating CAPTCHA challenge"),
  );
}

/**
 * Description: Create a new backend CAPTCHA challenge, store its HMAC-hashed answer in Redis, and return image + opaque token.
 * Input: Auth scope, optional previous token to invalidate, and optional cookie session binding ID.
 * Output: CaptchaChallengePayload containing opaque token and data URL image (never the answer).
 * Use case: Initial login page load and CAPTCHA refresh endpoint.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export async function createCaptchaChallenge(
  scope: AuthScope,
  options?: { previousToken?: string | null; bindingId?: string | null },
): Promise<CaptchaChallengePayload> {
  if (options?.previousToken) {
    await invalidateCaptchaChallenge(scope, options.previousToken).catch(() => undefined);
  }

  const challengeId    = randomBytes(24).toString("base64url");
  const code           = generateCaptchaCode();
  const answerHash     = signValue(`answer:${scope}:${challengeId}:${code}`);
  const bindingHash    = options?.bindingId ? signValue(`bind:${scope}:${options.bindingId}`) : null;
  const challengeToken = signCaptchaToken(scope, challengeId);

  const imageBuffer = await renderCaptchaImageBuffer(code);

  await withTimeout(
    async () => {
      const redis = await getRedis();
      await redis.set(
        challengeKey(scope, challengeId),
        JSON.stringify({ answerHash, bindingHash }),
        { EX: CAPTCHA_TTL_SECONDS },
      );
    },
    REDIS_TIMEOUT_MS,
    () => new Error("Redis timeout creating CAPTCHA challenge"),
  );

  return {
    challengeId,
    challengeToken,
    imageDataUrl: `data:image/png;base64,${imageBuffer.toString("base64")}`,
  };
}

/**
 * Description: Atomically verify and consume a CAPTCHA challenge (single-use, case-sensitive, TTL-enforced).
 * Input: Scope, submitted challenge token, submitted user answer, and optional cookie binding ID.
 * Output: CaptchaVerifyResult indicating valid or exact failure reason.
 * Use case: Platform Owner login and Tenant login before authenticating credentials.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export async function verifyAndConsumeCaptcha(input: {
  scope: AuthScope;
  challengeToken: string | null | undefined;
  answer: string | null | undefined;
  bindingId?: string | null;
}): Promise<CaptchaVerifyResult> {
  const rawAnswer = input.answer?.trim() ?? "";
  if (!rawAnswer || !input.challengeToken) {
    return { valid: false, reason: "missing" };
  }

  const challengeId = verifyCaptchaToken(input.scope, input.challengeToken);
  if (!challengeId) {
    return { valid: false, reason: "invalid_token" };
  }

  let rawStored: unknown;
  try {
    rawStored = await withTimeout(
      async () => {
        const redis = await getRedis();
        return redis.eval(CONSUME_CAPTCHA_LUA, {
          keys: [challengeKey(input.scope, challengeId)],
          arguments: [],
        });
      },
      REDIS_TIMEOUT_MS,
      () => new Error("Redis timeout verifying CAPTCHA"),
    );
  } catch {
    return { valid: false, reason: "unavailable" };
  }

  if (typeof rawStored !== "string" || !rawStored) {
    return { valid: false, reason: "expired_or_used" };
  }

  let parsed: { answerHash?: string; bindingHash?: string | null };
  try {
    parsed = JSON.parse(rawStored) as { answerHash?: string; bindingHash?: string | null };
  } catch {
    return { valid: false, reason: "expired_or_used" };
  }

  if (typeof parsed.answerHash !== "string") {
    return { valid: false, reason: "expired_or_used" };
  }

  // If the challenge was minted with a browser binding cookie, require matching binding cookie on verify.
  if (parsed.bindingHash) {
    const providedBind = input.bindingId ? signValue(`bind:${input.scope}:${input.bindingId}`) : "";
    if (!providedBind || !safeHexEqual(parsed.bindingHash, providedBind)) {
      return { valid: false, reason: "invalid_token" };
    }
  }

  const submittedHash = signValue(`answer:${input.scope}:${challengeId}:${rawAnswer}`);
  if (!safeHexEqual(parsed.answerHash, submittedHash)) {
    return { valid: false, reason: "mismatch" };
  }

  return { valid: true };
}
