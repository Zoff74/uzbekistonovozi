//src\app\api\videos\stream\[fileId]\route.ts
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const maxDuration = 600;
import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/auth.config";
import { dbConnect } from "@/lib/mongoose";
import { Video } from "@/models/Video";
import User from "@/models/User";
import mongoose, { Types } from "mongoose";
import { TelegramClient, Api } from "teleproto";
import { StringSession } from "teleproto/sessions";
import bigInt from "big-integer";
import fs from "fs";
import fsp from "fs/promises";
import path from "path";
import os from "os";
import { Readable } from "stream";
import { acquireStreamSlot, StreamSlotRelease } from "@/lib/streamConcurrency";
import { isStreamTokenEnforced, verifyStreamToken } from "@/lib/streamToken";

if (typeof process !== "undefined" && process.setMaxListeners) process.setMaxListeners(100);

interface CachedMediaEntry { media: any; totalFileSize: number; mimeType: string; expiresAt: number; videoDocId?: string; }

const g = globalThis as any;
if (!g.__tgVideoMediaCache) g.__tgVideoMediaCache = new Map<string, CachedMediaEntry>();
if (!g.__tgVideoViewDedup) g.__tgVideoViewDedup = new Map<string, number>();

const STREAM_CACHE_DIR = path.join(os.tmpdir(), "uzov_video_stream_cache");
const PART_SIZE = 512 * 1024;
const PREFETCH_PARTS = 2;

function getCacheFilePath(fileId: string): string { return path.join(STREAM_CACHE_DIR, `${fileId.replace(/[^a-zA-Z0-9_-]/g, "_")}.bin`); }

function shouldCountVideoView(request: NextRequest, rangeHeader: string | null, keyId: string): boolean {
  if (rangeHeader) {
    const normalized = rangeHeader.replace(/\s+/g, "").toLowerCase();
    if (normalized === "bytes=0-0" || normalized === "bytes=0-1" || !normalized.startsWith("bytes=0-")) return false;
  }
  const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || request.headers.get("x-real-ip") || "anon";
  const key = `video:${keyId}:${ip}`;
  const dedupMap: Map<string, number> = g.__tgVideoViewDedup;
  const now = Date.now();
  if (now - (dedupMap.get(key) || 0) < 15000) return false;
  dedupMap.set(key, now);
  if (dedupMap.size > 5000) { for (const [k, ts] of dedupMap.entries()) { if (now - ts > 60000) dedupMap.delete(k); } }
  return true;
}

async function incrementVideoViewsIfNeeded(request: NextRequest, rangeHeader: string | null, fileId: string, docId?: string) {
  const targetKey = docId || fileId;
  if (!shouldCountVideoView(request, rangeHeader, targetKey)) return;
  await dbConnect().catch(() => {});
  if (docId && Types.ObjectId.isValid(docId)) { await (Video as any).updateOne({ _id: docId }, { $inc: { views: 1 } }).catch(() => {}); return; }
  if (Types.ObjectId.isValid(fileId)) await (Video as any).updateOne({ _id: fileId }, { $inc: { views: 1 } }).catch(() => {});
  else await (Video as any).updateOne({ $or: [{ telegramFileId: fileId }, { previewFileId: fileId }, { telegramUrl: fileId }, { videoUrl: fileId }] }, { $inc: { views: 1 } }).catch(() => {});
}

async function resetSharedTelegramClient(staleClient?: TelegramClient | null): Promise<void> {
  if (g.__tgSharedVideoClient === staleClient || !staleClient) g.__tgSharedVideoClient = null;
  if (staleClient) await staleClient.disconnect().catch(() => {});
}

async function getSharedTelegramClient(forceReconnect = false, staleClient?: TelegramClient | null): Promise<TelegramClient> {
  if (forceReconnect) await resetSharedTelegramClient(staleClient || g.__tgSharedVideoClient);
  if (!forceReconnect && g.__tgSharedVideoClient && g.__tgSharedVideoClient.connected) return g.__tgSharedVideoClient;
  if (g.__tgSharedVideoClientPromise) return g.__tgSharedVideoClientPromise;
  g.__tgSharedVideoClientPromise = (async () => {
    try {
      const apiId = Number(process.env.TELEGRAM_API_ID || 0);
      const apiHash = process.env.TELEGRAM_API_HASH || "";
      const stringSession = process.env.TELEGRAM_STRING_SESSION || "";
      const client = new TelegramClient(new StringSession(stringSession), apiId, apiHash, { connectionRetries: 5, useWSS: false, autoReconnect: true, noUpdates: true, timeout: 30000 } as any);
      (client as any).setLogLevel("none" as any);
      await client.connect();
      g.__tgSharedVideoClient = client;
      return client;
    } finally { g.__tgSharedVideoClientPromise = null; }
  })();
  return g.__tgSharedVideoClientPromise;
}

function extractMessageId(video: any, fileId: string, isPreview?: boolean): number {
  const candidates = isPreview ? [video?.previewMessageId, fileId] : [fileId, video?.telegramMessageId, video?.telegramUrl, video?.videoUrl, video?.telegramFileId];
  for (const candidate of candidates) {
    if (!candidate) continue;
    const str = String(candidate).trim();
    const match = str.match(/\/(\d+)(?:\/?)$/);
    if (match && Number(match[1]) > 0) return Number(match[1]);
    if (/^\d+$/.test(str) && Number(str) > 0) return Number(str);
  }
  return 0;
}

async function findVideoDoc(fileId: string) {
  await dbConnect();
  return Types.ObjectId.isValid(fileId)
    ? await (Video as any).findById(fileId).lean()
    : await (Video as any).findOne({ $or: [{ telegramFileId: fileId }, { previewFileId: fileId }, { telegramUrl: fileId }, { videoUrl: fileId }] }).lean();
}

async function resolveVideoMedia(client: TelegramClient, cacheKey: string, videoDoc: any, isPreview: boolean, targetRef: string): Promise<CachedMediaEntry | null> {
  const mediaCache: Map<string, CachedMediaEntry> = g.__tgVideoMediaCache;
  const now = Date.now();
  const cached = mediaCache.get(cacheKey);
  if (cached && cached.expiresAt > now) return cached;
  const entity = await client.getEntity(process.env.TELEGRAM_VIDEO_CHAT_ID || "@uzbekistonovozi_video");
  const messageIdNum = extractMessageId(videoDoc, targetRef, isPreview);
  let media: any = null;
  if (messageIdNum) {
    try { media = (await client.getMessages(entity, { ids: [messageIdNum] }))[0]?.media; } catch (err) { console.error(`⚠️ Ошибка получения сообщения ${messageIdNum}:`, err); }
  }
  const totalFileSize = Number(media?.document?.size || 0);
  if (!media?.document || !totalFileSize) return null;
  const entry: CachedMediaEntry = { media, totalFileSize, mimeType: media.document.mimeType || videoDoc.mimeType || "video/mp4", expiresAt: now + 10 * 60 * 1000, videoDocId: videoDoc._id ? String(videoDoc._id) : undefined };
  mediaCache.set(cacheKey, entry);
  return entry;
}

function parseRange(rangeHeader: string | null, totalSize: number): { start: number; end: number } | null {
  let start = 0, end = totalSize - 1;
  if (rangeHeader) {
    const parts = rangeHeader.replace(/bytes=/, "").split("-");
    start = parseInt(parts[0], 10) || 0;
    if (parts[1] !== undefined && parts[1] !== "") end = Math.min(parseInt(parts[1], 10), totalSize - 1);
  }
  return start >= totalSize || start > end ? null : { start, end };
}

function wrapNodeReadStreamWithSlot(nodeStream: fs.ReadStream, slot: StreamSlotRelease): ReadableStream<Uint8Array> {
  const webStream = Readable.toWeb(nodeStream) as ReadableStream<Uint8Array>;
  const reader = webStream.getReader();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) { slot.release(); controller.close(); return; }
        if (value) { slot.touch(); controller.enqueue(value); }
      } catch (err) { slot.release(); controller.error(err); }
    },
    async cancel(reason) { slot.release(); try { await reader.cancel(reason); } catch {} try { nodeStream.destroy(); } catch {} },
  });
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ fileId: string }> | { fileId: string } }) {
  let slotToRelease: StreamSlotRelease | null = null;
  try {
    const fileId = (await params)?.fileId;
    if (!fileId || fileId === "undefined" || fileId === "null") return NextResponse.json({ error: "Невалидный fileId" }, { status: 400 });
    const token = request.nextUrl.searchParams.get("t");
    if (isStreamTokenEnforced() && !verifyStreamToken(token, "video", fileId)) {
      return NextResponse.json({ error: "Доступ к потоку запрещён" }, { status: 403 });
    }
    const rangeHeader = request.headers.get("range");
    const gate = acquireStreamSlot(request.headers, "video", fileId, rangeHeader);
    if (gate.allowed === false) {
      return NextResponse.json({ error: "Слишком много параллельных потоков" }, { status: 429, headers: { "Retry-After": String(gate.retryAfterSec) } });
    }
    slotToRelease = gate.slot;

    const videoDoc = await findVideoDoc(fileId);
    if (!videoDoc) { slotToRelease.release(); return NextResponse.json({ error: "Медиафайл не найден" }, { status: 404 }); }

    const isPaidMode = (videoDoc.accessMode || "promo") === "paid_download";
    const wantsPreview = request.nextUrl.searchParams.get("preview") === "1" || (videoDoc.previewFileId && fileId === videoDoc.previewFileId);
    if (isPaidMode && wantsPreview) {
      if (!videoDoc.previewFileId && !videoDoc.previewMessageId) { slotToRelease.release(); return NextResponse.json({ error: "Превью недоступно" }, { status: 404 }); }
    } else if (isPaidMode) {
      const session = await getServerSession(authOptions);
      const userId = String((session?.user as any)?.id || "");
      const authorId = String(videoDoc.authorId?._id || videoDoc.authorId || videoDoc.userId || "");
      const userDoc: any = userId ? await (User as any).findById(userId).lean().catch(() => null) : null;
      const unlimitedIds = String(process.env.UNLIMITED_USER_IDS || "").split(",").map((s) => s.trim()).filter(Boolean);
      const isAdminOrUnlimited = Boolean(userDoc && (userDoc.role === "admin" || userDoc.isAdmin === true || unlimitedIds.includes(userId)));
      const MediaPurchaseModel = mongoose.models.MediaPurchase;
      const hasPurchased = Boolean(userDoc && ((userDoc.purchasedVideos || []).some((p: any) => p?.toString() === String(videoDoc._id)) || (MediaPurchaseModel && (await (MediaPurchaseModel as any).findOne({ userId: new Types.ObjectId(userId), mediaType: "video", mediaId: videoDoc._id, status: "PAID" }).select("_id").lean()))));
      if (!userId || (authorId !== userId && !isAdminOrUnlimited && !hasPurchased)) {
        slotToRelease.release();
        return NextResponse.json({ error: "Требуется оплата для доступа к оригиналу" }, { status: 403 });
      }
    }

    const usePreviewSource = Boolean(isPaidMode && wantsPreview);
    const cacheKey = usePreviewSource ? `preview:${String(videoDoc._id)}` : fileId;
    const targetRef = usePreviewSource ? String(videoDoc.previewMessageId || videoDoc.previewFileId || fileId) : fileId;
    const cacheFilePath = getCacheFilePath(cacheKey);
    const fallbackMime = String(videoDoc.mimeType || "video/mp4");

    try {
      const cachedStat = await fsp.stat(cacheFilePath);
      if (cachedStat.size > 0) {
        const parsed = parseRange(rangeHeader, cachedStat.size);
        if (!parsed) { slotToRelease.release(); return new NextResponse(null, { status: 416, headers: { "Content-Range": `bytes */${cachedStat.size}` } }); }
        if (!usePreviewSource) void incrementVideoViewsIfNeeded(request, rangeHeader, fileId, String(videoDoc._id));
        const { start, end } = parsed;
        const nodeStream = fs.createReadStream(cacheFilePath, { start, end });
        const headers: Record<string, string> = { "Content-Type": fallbackMime, "Content-Disposition": "inline", "Accept-Ranges": "bytes", "Content-Length": String(end - start + 1), "X-Total-Size": String(cachedStat.size), "X-Cache": "HIT", "Cache-Control": "no-store" };
        if (rangeHeader) headers["Content-Range"] = `bytes ${start}-${end}/${cachedStat.size}`;
        const activeSlot = slotToRelease;
        slotToRelease = null;
        const wrapped = wrapNodeReadStreamWithSlot(nodeStream, activeSlot);
        if (request.signal) { request.signal.addEventListener("abort", () => { activeSlot.release(); try { nodeStream.destroy(); } catch {} }, { once: true }); }
        return new NextResponse(wrapped, { status: rangeHeader ? 206 : 200, headers });
      }
    } catch {}

    let client = await getSharedTelegramClient();
    let mediaEntry = await resolveVideoMedia(client, cacheKey, videoDoc, usePreviewSource, targetRef);
    if (!mediaEntry) {
      client = await getSharedTelegramClient(true, client);
      mediaEntry = await resolveVideoMedia(client, cacheKey, videoDoc, usePreviewSource, targetRef);
    }
    if (!mediaEntry) { slotToRelease.release(); return NextResponse.json({ error: "Медиафайл не найден в Telegram" }, { status: 404 }); }
    const { media, totalFileSize, mimeType, videoDocId } = mediaEntry;
    const parsed = parseRange(rangeHeader, totalFileSize);
    if (!parsed) { slotToRelease.release(); return new NextResponse(null, { status: 416, headers: { "Content-Range": `bytes */${totalFileSize}` } }); }
    const { start, end } = parsed;
    if (rangeHeader && start === 0 && end === 0) {
      slotToRelease.release();
      return new NextResponse(new Uint8Array([0]), { status: 206, headers: { "Content-Type": mimeType, "Content-Disposition": "inline", "Accept-Ranges": "bytes", "Content-Length": "1", "Content-Range": `bytes 0-0/${totalFileSize}`, "X-Total-Size": String(totalFileSize), "Cache-Control": "no-store" } });
    }
    if (!usePreviewSource) void incrementVideoViewsIfNeeded(request, rangeHeader, fileId, videoDocId);
    const doc = media.document;
    const dcId = Number(doc.dcId || 2);
    const location = new Api.InputDocumentFileLocation({ id: bigInt(String(doc.id)), accessHash: bigInt(String(doc.accessHash)), fileReference: doc.fileReference, thumbSize: "" });
    const isFullSequentialFromZero = !rangeHeader || (start === 0 && end >= totalFileSize - 1);
    let bgWriteStream: fs.WriteStream | null = null;
    let bgWriteFailed = false;
    let expectedSeqOffset = 0;
    const partFilePath = `${cacheFilePath}.part`;
    if (isFullSequentialFromZero) {
      await fsp.mkdir(STREAM_CACHE_DIR, { recursive: true }).catch(() => {});
      bgWriteStream = fs.createWriteStream(partFilePath, { flags: "w" });
      bgWriteStream.on("error", () => { bgWriteFailed = true; });
    }
    const chunkSizeToFetch = end - start + 1;
    const alignedOffset = Math.floor(start / 4096) * 4096;
    let bytesToSkip = start - alignedOffset;
    let bytesRemaining = chunkSizeToFetch;
    let nextFetchOffset = alignedOffset;
    const maxOffset = end + 1;
    let isStreamClosed = false;
    const activeSlot = slotToRelease;
    slotToRelease = null;

    const fetchPartWithRetry = async (offsetBytes: number): Promise<Buffer> => {
      let forceNextReconnect = false;
      let lastClient: TelegramClient | null = null;
      for (let attempt = 1; attempt <= 6; attempt++) {
        if (isStreamClosed) return Buffer.alloc(0);
        let currentClient: TelegramClient | null = null;
        try {
          currentClient = await getSharedTelegramClient(forceNextReconnect, lastClient);
          lastClient = currentClient;
          forceNextReconnect = false;
          const result: any = await Promise.race([
            currentClient.invoke(new Api.upload.GetFile({ location, offset: bigInt(offsetBytes), limit: PART_SIZE }), dcId),
            new Promise<never>((_, reject) => setTimeout(() => reject(new Error("TG_CHUNK_TIMEOUT")), 20000)),
          ]);
          return Buffer.from(result.bytes || []);
        } catch (err: any) {
          if (isStreamClosed || attempt === 6) throw err;
          const errMsg = String(err?.message || err?.errorMessage || "");
          if (errMsg.includes("FILE_REFERENCE")) {
            g.__tgVideoMediaCache.delete(cacheKey);
            const refreshClient = await getSharedTelegramClient(true, currentClient || lastClient).catch(() => null);
            if (refreshClient) {
              lastClient = refreshClient;
              const refreshed = await resolveVideoMedia(refreshClient, cacheKey, videoDoc, usePreviewSource, targetRef).catch(() => null);
              if (refreshed?.media?.document) location.fileReference = refreshed.media.document.fileReference;
            }
          } else if (attempt >= 2) forceNextReconnect = true;
          const floodMatch = errMsg.match(/FLOOD_WAIT_(\d+)/);
          await new Promise((r) => setTimeout(r, floodMatch ? Math.min(30, Number(floodMatch[1]) || 2) * 1000 : 250 * attempt));
        }
      }
      throw new Error("Не удалось получить чанк видео из Telegram");
    };

    const prefetched = new Map<number, Promise<Buffer>>();
    const schedulePrefetch = (fromOffset: number) => {
      for (let i = 0; i < PREFETCH_PARTS; i++) {
        const off = fromOffset + i * PART_SIZE;
        if (off >= maxOffset || prefetched.has(off)) continue;
        prefetched.set(off, fetchPartWithRetry(off));
      }
    };

    const finalizeBgCache = async (completedFullFile: boolean) => {
      prefetched.clear();
      activeSlot.release();
      if (bgWriteStream && !bgWriteStream.destroyed) bgWriteStream.end();
      if (isFullSequentialFromZero && !bgWriteFailed && completedFullFile) {
        try { const st = await fsp.stat(partFilePath); if (st.size >= totalFileSize) await fsp.rename(partFilePath, cacheFilePath); } catch {}
      } else if (isFullSequentialFromZero) await fsp.unlink(partFilePath).catch(() => {});
    };

    const readableStream = new ReadableStream({
      async pull(controller) {
        if (isStreamClosed) return;
        try {
          if (bytesRemaining > 0 && nextFetchOffset < maxOffset) {
            schedulePrefetch(nextFetchOffset);
            const offsetToRead = nextFetchOffset;
            nextFetchOffset += PART_SIZE;
            const promise = prefetched.get(offsetToRead) || fetchPartWithRetry(offsetToRead);
            prefetched.delete(offsetToRead);
            let buffer = await promise;
            if (isStreamClosed) return;
            if (buffer.length === 0) { isStreamClosed = true; await finalizeBgCache(false); controller.error(new Error("Пустой чанк видео из Telegram")); return; }
            if (bgWriteStream && !bgWriteFailed && !bgWriteStream.destroyed && offsetToRead === expectedSeqOffset) { bgWriteStream.write(buffer); expectedSeqOffset += buffer.length; }
            if (bytesToSkip > 0) { if (buffer.length <= bytesToSkip) { bytesToSkip -= buffer.length; return; } buffer = buffer.subarray(bytesToSkip); bytesToSkip = 0; }
            if (buffer.length > bytesRemaining) buffer = buffer.subarray(0, bytesRemaining);
            bytesRemaining -= buffer.length;
            activeSlot.touch();
            controller.enqueue(new Uint8Array(buffer));
            return;
          }
          if (!isStreamClosed) { isStreamClosed = true; await finalizeBgCache(isFullSequentialFromZero && bytesRemaining <= 0); try { controller.close(); } catch {} }
        } catch (err) {
          if (!isStreamClosed) { isStreamClosed = true; await finalizeBgCache(false); console.error("🔥 [VIDEO STREAM CHUNK ERROR]:", err); try { controller.error(err); } catch {} }
        }
      },
      cancel() { isStreamClosed = true; void finalizeBgCache(false); },
    });

    if (request.signal) { request.signal.addEventListener("abort", () => { isStreamClosed = true; void finalizeBgCache(false); }, { once: true }); }

    const headers: Record<string, string> = { "Content-Type": mimeType, "Content-Disposition": "inline", "Accept-Ranges": "bytes", "Content-Length": String(chunkSizeToFetch), "X-Total-Size": String(totalFileSize), "X-Cache": "MISS-BG", "Cache-Control": "no-store" };
    if (rangeHeader) headers["Content-Range"] = `bytes ${start}-${end}/${totalFileSize}`;
    return new NextResponse(readableStream, { status: rangeHeader ? 206 : 200, headers });
  } catch (error: any) {
    slotToRelease?.release();
    console.error("🔥 [STREAM ERROR]:", error);
    return NextResponse.json({ error: "Ошибка проксирования" }, { status: 500 });
  }
}