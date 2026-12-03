import "server-only";
/**
 * Server-side MinIO AIStor S3 + Admin v4 HTTP client
 * (.vibe/memory/object-storage.md).
 *
 * Uses Node.js built-in crypto (AWS SigV4 + MinIO madmin Argon2id/AES-256-GCM
 * payload envelope) and fetch with explicit request timeouts. Credentials and
 * signatures are never placed in thrown error messages or logs.
 */
import crypto from "node:crypto";
import { getEnv } from "../env";

export type StorageCredentials = {
  endpoint: string;
  accessKey: string;
  secretKey: string;
};

export type StorageErrorCode =
  | "config_missing"
  | "unreachable"
  | "auth_failed"
  | "permission_denied"
  | "not_found"
  | "already_exists"
  | "not_empty"
  | "invalid_request"
  | "internal";

export class StorageProviderError extends Error {
  constructor(
    readonly code: StorageErrorCode,
    readonly safeMessage: string,
    options: { cause?: unknown; status?: number } = {},
  ) {
    super(safeMessage, { cause: options.cause });
    this.name = "StorageProviderError";
    this.status = options.status;
  }

  readonly status?: number;
}

export type RemoteBucketSummary = {
  name: string;
  createdAt: string | null;
};

export type RemoteObjectSummary = {
  key: string;
  size: number;
  lastModified: string | null;
  etag: string | null;
};

export type RemoteObjectList = {
  objects: RemoteObjectSummary[];
  isTruncated: boolean;
  nextContinuationToken: string | null;
};

export type RemoteUserInfo = {
  status: "enabled" | "disabled";
  policyName: string | null;
};

const DEFAULT_REGION     = "us-east-1";
const REQUEST_TIMEOUT_MS = 10_000;
const MADMIN_ARGON_TIME  = 1;
const MADMIN_ARGON_MEM   = 64 * 1024;
const MADMIN_ARGON_PARA  = 4;
const MADMIN_PBKDF_COST  = 8192;
const MADMIN_BUF_SIZE    = 16_384;

const MADMIN_ALGO_ARGON2_AES_GCM = 0x00;
const MADMIN_ALGO_ARGON2_CHACHA  = 0x01;
const MADMIN_ALGO_PBKDF2_AES_GCM = 0x02;

// ---------------------------------------------------------------------------
// Configuration

/**
 * Description: Build the MinIO AIStor endpoint and provisioner credentials from env.
 * Input: None.
 * Output: StorageCredentials; throws StorageProviderError("config_missing") if secret is absent.
 * Use case: Provisioner S3 and IAM operations on the backend.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-28
 * Last modified: 2026-11-28
 */
export function getProvisionerCredentials(): StorageCredentials {
  const { aistor } = getEnv();
  if (!aistor.provisionerSecretKey) {
    throw new StorageProviderError(
      "config_missing",
      "Object storage provisioner credentials are not configured.",
    );
  }
  const scheme = aistor.useSsl ? "https" : "http";
  return {
    endpoint: `${scheme}://${aistor.host}:${aistor.port}`,
    accessKey: aistor.provisionerAccessKey,
    secretKey: aistor.provisionerSecretKey,
  };
}

/**
 * Description: Build tenant-scoped S3 credentials sharing the configured AIStor endpoint.
 * Input: The tenant's storage access key and decrypted secret key.
 * Output: StorageCredentials targeting only the configured endpoint with tenant auth.
 * Use case: Tenant object upload, download, delete, listing and isolation checks.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-28
 * Last modified: 2026-11-28
 */
export function getTenantStorageCredentials(accessKey: string, secretKey: string): StorageCredentials {
  const { aistor } = getEnv();
  const scheme = aistor.useSsl ? "https" : "http";
  return {
    endpoint: `${scheme}://${aistor.host}:${aistor.port}`,
    accessKey,
    secretKey,
  };
}

/**
 * Description: Build platform-bucket S3 credentials (`md-platform`) from runtime env.
 * Input: None.
 * Output: `{ bucketName, credentials }` or throws StorageProviderError("config_missing").
 * Use case: Platform-scoped objects and support attachment fallback when a tenant bucket is unavailable.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export function getPlatformStorageContext(): { bucketName: string; credentials: StorageCredentials } {
  const { aistor } = getEnv();
  const accessKey  = process.env.AISTOR_PLATFORM_ACCESS_KEY?.trim() || "md-platform";
  const secretKey  = process.env.AISTOR_PLATFORM_SECRET_KEY?.trim() || "";
  if (!secretKey) {
    throw new StorageProviderError(
      "config_missing",
      "Platform object storage credentials are not configured.",
    );
  }
  const scheme = aistor.useSsl ? "https" : "http";
  return {
    bucketName: "md-platform",
    credentials: {
      endpoint: `${scheme}://${aistor.host}:${aistor.port}`,
      accessKey,
      secretKey,
    },
  };
}

/**
 * Description: Build backup-bucket S3 credentials (`md-backups`) from runtime env.
 * Input: None.
 * Output: `{ bucketName, credentials }` or null when backup credentials are not configured.
 * Use case: Background reconciliation and future tenant database backup storage.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export function getBackupStorageContext(): { bucketName: string; credentials: StorageCredentials } | null {
  const { aistor } = getEnv();
  const accessKey  = process.env.AISTOR_BACKUP_ACCESS_KEY?.trim() || "md-backup";
  const secretKey  = process.env.AISTOR_BACKUP_SECRET_KEY?.trim() || "";
  if (!secretKey) return null;
  const scheme = aistor.useSsl ? "https" : "http";
  return {
    bucketName: "md-backups",
    credentials: {
      endpoint: `${scheme}://${aistor.host}:${aistor.port}`,
      accessKey,
      secretKey,
    },
  };
}

// ---------------------------------------------------------------------------
// AWS SigV4 + MinIO madmin payload encryption

function hmacSha256(key: crypto.BinaryLike, data: crypto.BinaryLike): Buffer {
  return crypto.createHmac("sha256", key).update(data).digest();
}

function sha256Hex(data: crypto.BinaryLike): string {
  return crypto.createHash("sha256").update(data).digest("hex");
}

/**
 * RFC 3986 percent-encoding required by AWS Signature Version 4.
 */
function encodeSigV4Component(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/**
 * Description: Sign an HTTP request with AWS Signature Version 4 (s3 service).
 * Input: Method, parsed URL, payload bytes, credentials and extra headers.
 * Output: Complete headers including Authorization, x-amz-date and x-amz-content-sha256.
 * Use case: All S3 REST and MinIO Admin v4 HTTP calls.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-28
 * Last modified: 2026-11-28
 */
function signSigV4(
  method: string,
  url: URL,
  body: Uint8Array,
  credentials: StorageCredentials,
  extraHeaders: Record<string, string> = {},
): Record<string, string> {
  const now       = new Date();
  const amzDate   = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const dateStamp = amzDate.slice(0, 8);
  const payloadHash = sha256Hex(body);

  const rawHeaders: Record<string, string> = {
    host: url.host,
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": amzDate,
    ...extraHeaders,
  };

  const lowerEntries = Object.entries(rawHeaders).map(
    ([key, val]) => [key.toLowerCase(), val.trim()] as const,
  );
  lowerEntries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

  const canonicalHeaders = lowerEntries.map(([k, v]) => `${k}:${v}\n`).join("");
  const signedHeaders    = lowerEntries.map(([k]) => k).join(";");

  const canonicalUri = url.pathname
    .split("/")
    .map((segment) => encodeSigV4Component(decodeURIComponent(segment)))
    .join("/");

  const queryEntries = [...url.searchParams.entries()].map(
    ([k, v]) => [encodeSigV4Component(k), encodeSigV4Component(v)] as const,
  );
  queryEntries.sort(([k1, v1], [k2, v2]) =>
    k1 === k2 ? (v1 < v2 ? -1 : v1 > v2 ? 1 : 0) : k1 < k2 ? -1 : 1,
  );
  const canonicalQuery = queryEntries.map(([k, v]) => `${k}=${v}`).join("&");

  const canonicalRequest = [
    method,
    canonicalUri || "/",
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join("\n");

  const scope        = `${dateStamp}/${DEFAULT_REGION}/s3/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256Hex(canonicalRequest)].join("\n");
  const kDate        = hmacSha256(`AWS4${credentials.secretKey}`, dateStamp);
  const kRegion      = hmacSha256(kDate, DEFAULT_REGION);
  const kService     = hmacSha256(kRegion, "s3");
  const kSigning     = hmacSha256(kService, "aws4_request");
  const signature    = crypto.createHmac("sha256", kSigning).update(stringToSign).digest("hex");

  return {
    ...rawHeaders,
    Authorization: `AWS4-HMAC-SHA256 Credential=${credentials.accessKey}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
}

/**
 * Description: Encrypt a MinIO Admin v4 payload using madmin-go's Argon2id + sio AES-256-GCM envelope.
 * Input: Secret key and plaintext buffer.
 * Output: Binary envelope (`salt || algoId || nonce8 || sio chunks`).
 * Use case: Calling add-user and idp/builtin/policy/attach.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-28
 * Last modified: 2026-11-28
 */
export function madminEncrypt(secretKey: string, plaintext: Uint8Array): Buffer {
  const salt = crypto.randomBytes(32);
  const key  = crypto.argon2Sync("argon2id", {
    message: Buffer.from(secretKey, "utf8"),
    nonce: salt,
    passes: MADMIN_ARGON_TIME,
    parallelism: MADMIN_ARGON_PARA,
    memory: MADMIN_ARGON_MEM,
    tagLength: 32,
  });
  const nonce8 = crypto.randomBytes(8);
  const iv0    = Buffer.concat([nonce8, Buffer.alloc(4, 0)]);
  const c0     = crypto.createCipheriv("aes-256-gcm", key, iv0);
  c0.final();
  const tag0   = c0.getAuthTag();

  const chunks: Buffer[] = [salt, Buffer.from([MADMIN_ALGO_ARGON2_AES_GCM]), nonce8];
  let offset = 0;
  let seq    = 1;

  // Empty or single/final chunk handling matches secure-io/sio-go writer.go.
  do {
    const remaining = plaintext.length - offset;
    const isFinal   = remaining <= MADMIN_BUF_SIZE;
    const sliceLen  = isFinal ? remaining : MADMIN_BUF_SIZE;
    const chunk     = plaintext.subarray(offset, offset + sliceLen);
    const iv        = Buffer.concat([nonce8, Buffer.alloc(4, 0)]);
    iv.writeUInt32LE(seq, 8);
    const aad    = Buffer.concat([Buffer.from([isFinal ? 0x80 : 0x00]), tag0]);
    const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(aad);
    const ct  = Buffer.concat([cipher.update(chunk), cipher.final()]);
    const tag = cipher.getAuthTag();
    chunks.push(ct, tag);
    offset += sliceLen;
    seq    += 1;
  } while (offset < plaintext.length);

  return Buffer.concat(chunks);
}

/**
 * Description: Decrypt a MinIO Admin v4 response encrypted by madmin.EncryptData.
 * Input: Secret key and ciphertext buffer.
 * Output: Decrypted plaintext buffer.
 * Use case: Reading encrypted responses from MinIO Admin endpoints.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-28
 * Last modified: 2026-11-28
 */
export function madminDecrypt(secretKey: string, payload: Uint8Array): Buffer {
  if (payload.length < 32 + 1 + 8 + 16) {
    throw new StorageProviderError("internal", "Malformed encrypted admin response.");
  }
  const salt   = payload.subarray(0, 32);
  const algoId = payload[32];
  const nonce8 = payload.subarray(33, 41);
  const body   = payload.subarray(41);

  let key: Buffer;
  let algorithm: "aes-256-gcm" | "chacha20-poly1305";
  if (algoId === MADMIN_ALGO_ARGON2_AES_GCM) {
    key = crypto.argon2Sync("argon2id", {
      message: Buffer.from(secretKey, "utf8"),
      nonce: salt,
      passes: MADMIN_ARGON_TIME,
      parallelism: MADMIN_ARGON_PARA,
      memory: MADMIN_ARGON_MEM,
      tagLength: 32,
    });
    algorithm = "aes-256-gcm";
  } else if (algoId === MADMIN_ALGO_ARGON2_CHACHA) {
    key = crypto.argon2Sync("argon2id", {
      message: Buffer.from(secretKey, "utf8"),
      nonce: salt,
      passes: MADMIN_ARGON_TIME,
      parallelism: MADMIN_ARGON_PARA,
      memory: MADMIN_ARGON_MEM,
      tagLength: 32,
    });
    algorithm = "chacha20-poly1305";
  } else if (algoId === MADMIN_ALGO_PBKDF2_AES_GCM) {
    key = crypto.pbkdf2Sync(Buffer.from(secretKey, "utf8"), salt, MADMIN_PBKDF_COST, 32, "sha256");
    algorithm = "aes-256-gcm";
  } else {
    throw new StorageProviderError("internal", "Unsupported admin response encryption format.");
  }

  const iv0 = Buffer.concat([nonce8, Buffer.alloc(4, 0)]);
  const c0  = crypto.createCipheriv(algorithm, key, iv0) as crypto.CipherGCM;
  c0.final();
  const tag0 = c0.getAuthTag();

  const maxChunk = MADMIN_BUF_SIZE + 16;
  const out: Buffer[] = [];
  let offset = 0;
  let seq    = 1;

  while (offset < body.length) {
    const remaining = body.length - offset;
    const isFinal   = remaining <= maxChunk;
    const sliceLen  = isFinal ? remaining : maxChunk;
    if (sliceLen < 16) {
      throw new StorageProviderError("internal", "Corrupted encrypted admin response.");
    }
    const ct  = body.subarray(offset, offset + sliceLen - 16);
    const tag = body.subarray(offset + sliceLen - 16, offset + sliceLen);
    const iv  = Buffer.concat([nonce8, Buffer.alloc(4, 0)]);
    iv.writeUInt32LE(seq, 8);
    const aad = Buffer.concat([Buffer.from([isFinal ? 0x80 : 0x00]), tag0]);
    const dec = crypto.createDecipheriv(algorithm, key, iv) as crypto.DecipherGCM;
    dec.setAAD(aad);
    dec.setAuthTag(tag);
    out.push(Buffer.concat([dec.update(ct), dec.final()]));
    offset += sliceLen;
    seq    += 1;
  }

  return Buffer.concat(out);
}

// ---------------------------------------------------------------------------
// HTTP + XML parsing helpers

type RawResponse = {
  status: number;
  headers: Headers;
  body: Buffer;
};

function decodeXmlEntities(text: string): string {
  return text
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");
}

function encodeXmlEntities(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function xmlTagValue(xml: string, tagName: string): string | null {
  const open  = `<${tagName}>`;
  const close = `</${tagName}>`;
  const start = xml.indexOf(open);
  if (start === -1) return null;
  const end = xml.indexOf(close, start + open.length);
  if (end === -1) return null;
  return decodeXmlEntities(xml.slice(start + open.length, end));
}

function xmlBlocks(xml: string, tagName: string): string[] {
  const blocks: string[] = [];
  const open  = `<${tagName}>`;
  const close = `</${tagName}>`;
  let cursor  = 0;
  while (cursor < xml.length) {
    const start = xml.indexOf(open, cursor);
    if (start === -1) break;
    const end = xml.indexOf(close, start + open.length);
    if (end === -1) break;
    blocks.push(xml.slice(start + open.length, end));
    cursor = end + close.length;
  }
  return blocks;
}

function parseS3ErrorCode(xmlText: string): string | null {
  return xmlTagValue(xmlText, "Code");
}

function mapHttpError(status: number, bodyText: string): StorageProviderError {
  const s3Code = parseS3ErrorCode(bodyText);
  if (status === 401 || s3Code === "InvalidAccessKeyId" || s3Code === "SignatureDoesNotMatch") {
    return new StorageProviderError(
      "auth_failed",
      "Object storage authentication failed. Check the storage credentials.",
      { status },
    );
  }
  if (status === 403 || s3Code === "AccessDenied") {
    return new StorageProviderError(
      "permission_denied",
      "Access to the requested storage resource was denied.",
      { status },
    );
  }
  if (status === 404 || s3Code === "NoSuchBucket" || s3Code === "NoSuchKey") {
    return new StorageProviderError(
      "not_found",
      "The requested storage bucket or object was not found.",
      { status },
    );
  }
  if (status === 409) {
    if (s3Code === "BucketNotEmpty") {
      return new StorageProviderError("not_empty", "The storage bucket is not empty.", { status });
    }
    return new StorageProviderError(
      "already_exists",
      "A storage resource with this name already exists.",
      { status },
    );
  }
  if (status >= 400 && status < 500) {
    return new StorageProviderError(
      "invalid_request",
      "The storage request was rejected as invalid.",
      { status },
    );
  }
  return new StorageProviderError(
    "internal",
    "The storage provider returned an unexpected error. Try again.",
    { status },
  );
}

async function sendSignedRequest(
  method: "GET" | "HEAD" | "PUT" | "POST" | "DELETE",
  pathAndQuery: string,
  credentials: StorageCredentials,
  options: {
    body?: Uint8Array | string;
    headers?: Record<string, string>;
  } = {},
): Promise<RawResponse> {
  const url = new URL(pathAndQuery, credentials.endpoint);
  const bodyBuf =
    options.body === undefined
      ? Buffer.alloc(0)
      : typeof options.body === "string"
        ? Buffer.from(options.body, "utf8")
        : Buffer.from(options.body);
  const headers = signSigV4(method, url, bodyBuf, credentials, options.headers);

  let response: Response;
  try {
    response = await fetch(url, {
      method,
      headers,
      body: method === "GET" || method === "HEAD" || method === "DELETE" ? undefined : bodyBuf,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    throw new StorageProviderError(
      "unreachable",
      "Could not connect to the object storage service. Check that it is running and try again.",
      { cause: error },
    );
  }

  const responseBytes = Buffer.from(await response.arrayBuffer());
  return { status: response.status, headers: response.headers, body: responseBytes };
}

function encodeObjectPath(bucketName: string, key?: string): string {
  const encodedBucket = encodeURIComponent(bucketName);
  if (!key) return `/${encodedBucket}`;
  const encodedKey = key.split("/").map(encodeURIComponent).join("/");
  return `/${encodedBucket}/${encodedKey}`;
}

// ---------------------------------------------------------------------------
// S3 bucket & object operations

/**
 * Description: List all buckets visible to the given credentials.
 * Input: Credentials (defaults to provisioner).
 * Output: Array of bucket names and creation timestamps.
 * Use case: Listing eligible buckets for Manual assignment.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-28
 * Last modified: 2026-11-28
 */
export async function listRemoteBuckets(
  credentials: StorageCredentials = getProvisionerCredentials(),
): Promise<RemoteBucketSummary[]> {
  const res = await sendSignedRequest("GET", "/", credentials);
  const text = res.body.toString("utf8");
  if (res.status < 200 || res.status >= 300) throw mapHttpError(res.status, text);

  return xmlBlocks(text, "Bucket").flatMap((block) => {
    const name = xmlTagValue(block, "Name");
    if (!name) return [];
    return [{ name, createdAt: xmlTagValue(block, "CreationDate") }];
  });
}

/**
 * Description: Check whether a bucket exists on the storage server.
 * Input: Bucket name and credentials.
 * Output: True when the bucket exists (200), false on 404; throws on outage/auth errors.
 * Use case: Automatic collision checks and Manual bucket verification.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-28
 * Last modified: 2026-11-28
 */
export async function remoteBucketExists(
  bucketName: string,
  credentials: StorageCredentials = getProvisionerCredentials(),
): Promise<boolean> {
  const res = await sendSignedRequest("HEAD", encodeObjectPath(bucketName), credentials);
  if (res.status === 200) return true;
  if (res.status === 404) return false;
  throw mapHttpError(res.status, res.body.toString("utf8"));
}

/**
 * Description: Create a new bucket on the storage server.
 * Input: Bucket name and credentials.
 * Output: Nothing; throws StorageProviderError("already_exists") if already present.
 * Use case: Automatic bucket creation for a new tenant.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-28
 * Last modified: 2026-11-28
 */
export async function createRemoteBucket(
  bucketName: string,
  credentials: StorageCredentials = getProvisionerCredentials(),
): Promise<void> {
  const res = await sendSignedRequest("PUT", encodeObjectPath(bucketName), credentials);
  if (res.status >= 200 && res.status < 300) return;
  throw mapHttpError(res.status, res.body.toString("utf8"));
}

/**
 * Description: Delete an empty bucket from the storage server.
 * Input: Bucket name and credentials.
 * Output: Nothing; ignores 404 (idempotent cleanup).
 * Use case: Compensation rollback when tenant DB creation fails after bucket creation.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-28
 * Last modified: 2026-11-28
 */
export async function deleteRemoteBucket(
  bucketName: string,
  credentials: StorageCredentials = getProvisionerCredentials(),
): Promise<void> {
  const res = await sendSignedRequest("DELETE", encodeObjectPath(bucketName), credentials);
  if (res.status >= 200 && res.status < 300) return;
  if (res.status === 404) return;
  throw mapHttpError(res.status, res.body.toString("utf8"));
}

/**
 * Description: Read all tags on a bucket.
 * Input: Bucket name and credentials.
 * Output: Key-value tag map (empty object when no tags exist).
 * Use case: Verifying md-owner tags before Manual assignment or during validation.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-28
 * Last modified: 2026-11-28
 */
export async function getRemoteBucketTags(
  bucketName: string,
  credentials: StorageCredentials = getProvisionerCredentials(),
): Promise<Record<string, string>> {
  const res = await sendSignedRequest("GET", `${encodeObjectPath(bucketName)}?tagging=`, credentials);
  const text = res.body.toString("utf8");
  if (res.status === 404 && (parseS3ErrorCode(text) === "NoSuchTagSet" || !parseS3ErrorCode(text))) {
    return {};
  }
  if (res.status === 404) {
    throw mapHttpError(res.status, text);
  }
  if (res.status < 200 || res.status >= 300) {
    throw mapHttpError(res.status, text);
  }
  const tags: Record<string, string> = {};
  for (const block of xmlBlocks(text, "Tag")) {
    const k = xmlTagValue(block, "Key");
    const v = xmlTagValue(block, "Value");
    if (k !== null && v !== null) tags[k] = v;
  }
  return tags;
}

/**
 * Description: Write the complete tag set of a bucket.
 * Input: Bucket name, key-value tags and credentials.
 * Output: Nothing (calls DELETE ?tagging when tags is empty).
 * Use case: Setting md-owner=tenant:<id> and reverting tags on rollback.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-28
 * Last modified: 2026-11-28
 */
export async function setRemoteBucketTags(
  bucketName: string,
  tags: Record<string, string>,
  credentials: StorageCredentials = getProvisionerCredentials(),
): Promise<void> {
  const entries = Object.entries(tags);
  if (entries.length === 0) {
    const res = await sendSignedRequest("DELETE", `${encodeObjectPath(bucketName)}?tagging=`, credentials);
    if ((res.status >= 200 && res.status < 300) || res.status === 404) return;
    throw mapHttpError(res.status, res.body.toString("utf8"));
  }
  const tagXml = entries
    .map(
      ([k, v]) =>
        `<Tag><Key>${encodeXmlEntities(k)}</Key><Value>${encodeXmlEntities(v)}</Value></Tag>`,
    )
    .join("");
  const xml = `<Tagging><TagSet>${tagXml}</TagSet></Tagging>`;
  const md5 = crypto.createHash("md5").update(xml, "utf8").digest("base64");
  const res = await sendSignedRequest("PUT", `${encodeObjectPath(bucketName)}?tagging=`, credentials, {
    body: xml,
    headers: { "Content-Type": "application/xml", "Content-MD5": md5 },
  });
  if (res.status >= 200 && res.status < 300) return;
  throw mapHttpError(res.status, res.body.toString("utf8"));
}

/**
 * Description: Read a bucket's resource policy JSON, or null when private (no policy).
 * Input: Bucket name and credentials.
 * Output: Policy JSON string or null.
 * Use case: Ensuring no anonymous/public policy exists on a tenant bucket.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-28
 * Last modified: 2026-11-28
 */
export async function getRemoteBucketPolicy(
  bucketName: string,
  credentials: StorageCredentials = getProvisionerCredentials(),
): Promise<string | null> {
  const res = await sendSignedRequest("GET", `${encodeObjectPath(bucketName)}?policy=`, credentials);
  const text = res.body.toString("utf8");
  if (res.status === 404 && parseS3ErrorCode(text) === "NoSuchBucketPolicy") {
    return null;
  }
  if (res.status >= 200 && res.status < 300) return text;
  throw mapHttpError(res.status, text);
}

/**
 * Description: Remove any bucket-level policy so anonymous/public access is denied.
 * Input: Bucket name and credentials.
 * Output: Nothing (404 when already absent).
 * Use case: Enforcing private access on newly created and manually assigned buckets.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-28
 * Last modified: 2026-11-28
 */
export async function clearRemoteBucketPolicy(
  bucketName: string,
  credentials: StorageCredentials = getProvisionerCredentials(),
): Promise<void> {
  const res = await sendSignedRequest("DELETE", `${encodeObjectPath(bucketName)}?policy=`, credentials);
  if ((res.status >= 200 && res.status < 300) || res.status === 404) return;
  throw mapHttpError(res.status, res.body.toString("utf8"));
}

/**
 * Description: List objects in a bucket using S3 ListObjectsV2.
 * Input: Bucket name, optional prefix/maxKeys/continuationToken, and credentials.
 * Output: Object summaries, truncation flag and continuation token.
 * Use case: Checking bucket emptiness in listings and tenant object listing.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-28
 * Last modified: 2026-11-28
 */
export async function listRemoteObjects(
  bucketName: string,
  options: { prefix?: string; maxKeys?: number; continuationToken?: string } = {},
  credentials: StorageCredentials = getProvisionerCredentials(),
): Promise<RemoteObjectList> {
  const params = new URLSearchParams({ "list-type": "2" });
  if (options.prefix) params.set("prefix", options.prefix);
  if (options.maxKeys !== undefined) params.set("max-keys", String(options.maxKeys));
  if (options.continuationToken) params.set("continuation-token", options.continuationToken);

  const res = await sendSignedRequest(
    "GET",
    `${encodeObjectPath(bucketName)}?${params.toString()}`,
    credentials,
  );
  const text = res.body.toString("utf8");
  if (res.status < 200 || res.status >= 300) throw mapHttpError(res.status, text);

  const objects: RemoteObjectSummary[] = xmlBlocks(text, "Contents").flatMap((block) => {
    const key = xmlTagValue(block, "Key");
    if (!key) return [];
    const size = Number(xmlTagValue(block, "Size") ?? "0");
    return [
      {
        key,
        size: Number.isFinite(size) ? size : 0,
        lastModified: xmlTagValue(block, "LastModified"),
        etag: xmlTagValue(block, "ETag")?.replaceAll('"', "") ?? null,
      },
    ];
  });

  return {
    objects,
    isTruncated: xmlTagValue(text, "IsTruncated") === "true",
    nextContinuationToken: xmlTagValue(text, "NextContinuationToken"),
  };
}

/**
 * Description: Upload an object into a bucket using the supplied credentials.
 * Input: Bucket name, object key, bytes, content type and credentials.
 * Output: ETag if returned by the server.
 * Use case: Tenant-scoped object uploads.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-28
 * Last modified: 2026-11-28
 */
export async function putRemoteObject(
  bucketName: string,
  key: string,
  bytes: Uint8Array,
  contentType = "application/octet-stream",
  credentials: StorageCredentials,
): Promise<{ etag: string | null }> {
  const res = await sendSignedRequest("PUT", encodeObjectPath(bucketName, key), credentials, {
    body: bytes,
    headers: { "Content-Type": contentType },
  });
  if (res.status < 200 || res.status >= 300) {
    throw mapHttpError(res.status, res.body.toString("utf8"));
  }
  return { etag: res.headers.get("etag")?.replaceAll('"', "") ?? null };
}

/**
 * Description: Download an object from a bucket using the supplied credentials.
 * Input: Bucket name, object key and credentials.
 * Output: Object bytes and metadata, or null on 404 NoSuchKey.
 * Use case: Tenant-scoped object downloads.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-28
 * Last modified: 2026-11-28
 */
export async function getRemoteObject(
  bucketName: string,
  key: string,
  credentials: StorageCredentials,
): Promise<{ bytes: Uint8Array; contentType: string | null; etag: string | null } | null> {
  const res = await sendSignedRequest("GET", encodeObjectPath(bucketName, key), credentials);
  if (res.status === 404 && parseS3ErrorCode(res.body.toString("utf8")) === "NoSuchKey") {
    return null;
  }
  if (res.status < 200 || res.status >= 300) {
    throw mapHttpError(res.status, res.body.toString("utf8"));
  }
  return {
    bytes: new Uint8Array(res.body),
    contentType: res.headers.get("content-type"),
    etag: res.headers.get("etag")?.replaceAll('"', "") ?? null,
  };
}

/**
 * Description: Delete an object from a bucket using the supplied credentials.
 * Input: Bucket name, object key and credentials.
 * Output: Nothing.
 * Use case: Tenant-scoped object deletion.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-28
 * Last modified: 2026-11-28
 */
export async function deleteRemoteObject(
  bucketName: string,
  key: string,
  credentials: StorageCredentials,
): Promise<void> {
  const res = await sendSignedRequest("DELETE", encodeObjectPath(bucketName, key), credentials);
  if (res.status >= 200 && res.status < 300) return;
  if (res.status === 404 && parseS3ErrorCode(res.body.toString("utf8")) === "NoSuchKey") return;
  throw mapHttpError(res.status, res.body.toString("utf8"));
}

// ---------------------------------------------------------------------------
// MinIO AIStor Admin v4 IAM operations

/**
 * Description: Create or update a canned IAM policy in MinIO AIStor.
 * Input: Policy name, policy JSON object and provisioner credentials.
 * Output: Nothing.
 * Use case: Scoping a tenant IAM user exclusively to its assigned bucket.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-28
 * Last modified: 2026-11-28
 */
export async function putCannedPolicy(
  policyName: string,
  policyDocument: Record<string, unknown>,
  credentials: StorageCredentials = getProvisionerCredentials(),
): Promise<void> {
  const res = await sendSignedRequest(
    "PUT",
    `/minio/admin/v4/add-canned-policy?name=${encodeURIComponent(policyName)}`,
    credentials,
    { body: JSON.stringify(policyDocument) },
  );
  if (res.status >= 200 && res.status < 300) return;
  throw mapHttpError(res.status, res.body.toString("utf8"));
}

/**
 * Description: Read a canned IAM policy from MinIO AIStor.
 * Input: Policy name and provisioner credentials.
 * Output: Parsed policy object or null when missing.
 * Use case: Verifying that a tenant policy matches the least-privilege template.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-28
 * Last modified: 2026-11-28
 */
export async function getCannedPolicy(
  policyName: string,
  credentials: StorageCredentials = getProvisionerCredentials(),
): Promise<Record<string, unknown> | null> {
  const res = await sendSignedRequest(
    "GET",
    `/minio/admin/v4/info-canned-policy?name=${encodeURIComponent(policyName)}&v=2`,
    credentials,
  );
  if (res.status === 404) return null;
  const text = res.body.toString("utf8");
  if (res.status < 200 || res.status >= 300) throw mapHttpError(res.status, text);
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch (error) {
    throw new StorageProviderError("internal", "Could not parse storage policy details.", {
      cause: error,
    });
  }
}

/**
 * Description: Delete a canned IAM policy from MinIO AIStor (idempotent on 404).
 * Input: Policy name and provisioner credentials.
 * Output: Nothing.
 * Use case: Compensation rollback when tenant creation fails.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-28
 * Last modified: 2026-11-28
 */
export async function deleteCannedPolicy(
  policyName: string,
  credentials: StorageCredentials = getProvisionerCredentials(),
): Promise<void> {
  const res = await sendSignedRequest(
    "DELETE",
    `/minio/admin/v4/remove-canned-policy?name=${encodeURIComponent(policyName)}`,
    credentials,
  );
  if ((res.status >= 200 && res.status < 300) || res.status === 404) return;
  throw mapHttpError(res.status, res.body.toString("utf8"));
}

/**
 * Description: Create or update a MinIO AIStor IAM user with an encrypted admin payload.
 * Input: Access key, secret key, initial status and provisioner credentials.
 * Output: Nothing.
 * Use case: Provisioning a dedicated IAM identity per tenant bucket.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-28
 * Last modified: 2026-11-28
 */
export async function createOrUpdateStorageUser(
  accessKey: string,
  secretKey: string,
  status: "enabled" | "disabled" = "enabled",
  credentials: StorageCredentials = getProvisionerCredentials(),
): Promise<void> {
  const encrypted = madminEncrypt(
    credentials.secretKey,
    Buffer.from(JSON.stringify({ secretKey, status }), "utf8"),
  );
  const res = await sendSignedRequest(
    "PUT",
    `/minio/admin/v4/add-user?accessKey=${encodeURIComponent(accessKey)}`,
    credentials,
    { body: encrypted, headers: { "Content-Type": "application/octet-stream" } },
  );
  if (res.status >= 200 && res.status < 300) return;
  throw mapHttpError(res.status, res.body.toString("utf8"));
}

/**
 * Description: Attach a canned policy to a built-in MinIO AIStor user.
 * Input: Access key, policy name and provisioner credentials.
 * Output: Nothing.
 * Use case: Binding a tenant IAM user strictly to its bucket policy.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-28
 * Last modified: 2026-11-28
 */
export async function attachStorageUserPolicy(
  accessKey: string,
  policyName: string,
  credentials: StorageCredentials = getProvisionerCredentials(),
): Promise<void> {
  const encrypted = madminEncrypt(
    credentials.secretKey,
    Buffer.from(JSON.stringify({ policies: [policyName], user: accessKey }), "utf8"),
  );
  const res = await sendSignedRequest("POST", "/minio/admin/v4/idp/builtin/policy/attach", credentials, {
    body: encrypted,
    headers: { "Content-Type": "application/octet-stream" },
  });
  if (res.status >= 200 && res.status < 300) return;
  throw mapHttpError(res.status, res.body.toString("utf8"));
}

/**
 * Description: Read a built-in MinIO AIStor user's status and attached policy.
 * Input: Access key and provisioner credentials.
 * Output: Status and policy name, or null if the user does not exist.
 * Use case: Verifying tenant IAM identity isolation and status.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-28
 * Last modified: 2026-11-28
 */
export async function getStorageUserInfo(
  accessKey: string,
  credentials: StorageCredentials = getProvisionerCredentials(),
): Promise<RemoteUserInfo | null> {
  const res = await sendSignedRequest(
    "GET",
    `/minio/admin/v4/user-info?accessKey=${encodeURIComponent(accessKey)}`,
    credentials,
  );
  if (res.status === 404) return null;
  const text = res.body.toString("utf8");
  if (res.status < 200 || res.status >= 300) throw mapHttpError(res.status, text);
  try {
    const parsed = JSON.parse(text) as { status?: string; policyName?: string };
    return {
      status: parsed.status === "disabled" ? "disabled" : "enabled",
      policyName: typeof parsed.policyName === "string" ? parsed.policyName : null,
    };
  } catch (error) {
    throw new StorageProviderError("internal", "Could not parse storage user details.", {
      cause: error,
    });
  }
}

/**
 * Description: Enable or disable a MinIO AIStor user.
 * Input: Access key, status and provisioner credentials.
 * Output: Nothing.
 * Use case: Suspending or reactivating a tenant's storage identity.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-28
 * Last modified: 2026-11-28
 */
export async function setStorageUserStatus(
  accessKey: string,
  status: "enabled" | "disabled",
  credentials: StorageCredentials = getProvisionerCredentials(),
): Promise<void> {
  const res = await sendSignedRequest(
    "PUT",
    `/minio/admin/v4/set-user-status?accessKey=${encodeURIComponent(accessKey)}&status=${status}`,
    credentials,
  );
  if (res.status >= 200 && res.status < 300) return;
  throw mapHttpError(res.status, res.body.toString("utf8"));
}

/**
 * Description: Delete a built-in MinIO AIStor user (idempotent on 404).
 * Input: Access key and provisioner credentials.
 * Output: Nothing.
 * Use case: Compensation rollback when tenant creation fails.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-28
 * Last modified: 2026-11-28
 */
export async function deleteStorageUser(
  accessKey: string,
  credentials: StorageCredentials = getProvisionerCredentials(),
): Promise<void> {
  const res = await sendSignedRequest(
    "DELETE",
    `/minio/admin/v4/remove-user?accessKey=${encodeURIComponent(accessKey)}`,
    credentials,
  );
  if ((res.status >= 200 && res.status < 300) || res.status === 404) return;
  throw mapHttpError(res.status, res.body.toString("utf8"));
}
