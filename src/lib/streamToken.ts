import crypto from "crypto";

export type StreamMediaKind = "track" | "video";

export const STREAM_TOKEN_TTL_MS = 30 * 1000;

const STREAM_TOKEN_SECRET =
  process.env.NEXTAUTH_SECRET ||
  process.env.JWT_SECRET ||
  "uzov_stream_secret_fallback";

export interface SignedStreamToken {
  token: string;
  expiresAt: number;
}

export function isValidStreamMediaKind(value: unknown): value is StreamMediaKind {
  return value === "track" || value === "video";
}

export function signStreamToken(
  kind: StreamMediaKind,
  fileId: string,
  ttlMs = STREAM_TOKEN_TTL_MS,
  nowMs = Date.now()
): SignedStreamToken {
  const normalizedFileId = String(fileId || "").trim();
  const expiresAt = nowMs + Math.max(1000, ttlMs);
  const expStr = String(expiresAt);
  const sig = crypto
    .createHmac("sha256", STREAM_TOKEN_SECRET)
    .update(`${kind}:${normalizedFileId}:${expStr}`)
    .digest("hex");

  return {
    token: `${expStr}.${sig}`,
    expiresAt,
  };
}

export function verifyStreamToken(
  token: string | null | undefined,
  kind: StreamMediaKind,
  fileId: string,
  nowMs = Date.now()
): boolean {
  if (!token || typeof token !== "string") return false;
  const normalizedFileId = String(fileId || "").trim();
  if (!normalizedFileId) return false;

  const parts = token.split(".");
  if (parts.length !== 2) return false;

  const [expStr, sig] = parts;
  if (!expStr || !sig) return false;

  const expMs = Number(expStr);
  if (!Number.isFinite(expMs) || nowMs > expMs) return false;

  const expectedHex = crypto
    .createHmac("sha256", STREAM_TOKEN_SECRET)
    .update(`${kind}:${normalizedFileId}:${expStr}`)
    .digest("hex");

  const sigBuf = Buffer.from(sig, "utf8");
  const expectedBuf = Buffer.from(expectedHex, "utf8");
  if (sigBuf.length !== expectedBuf.length) return false;

  try {
    return crypto.timingSafeEqual(sigBuf, expectedBuf);
  } catch {
    return false;
  }
}

export function isStreamTokenEnforced(): boolean {
  return process.env.DISABLE_STREAM_TOKEN !== "true";
}