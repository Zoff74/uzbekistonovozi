export const dynamic = "force-dynamic";
export const revalidate = 0;
import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/auth.config";
import { dbConnect } from "@/lib/mongoose";
import { Track } from "@/models/Track";
import User from "@/models/User";
import mongoose, { Types } from "mongoose";
import { acquireStreamSlot, StreamSlotRelease } from "@/lib/streamConcurrency";
import { isStreamTokenEnforced, verifyStreamToken } from "@/lib/streamToken";

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const g = globalThis as any;
if (!g.__tgTrackPlayDedup) g.__tgTrackPlayDedup = new Map<string, number>();

function getOriginalMimeType(filePath: string, telegramContentType: string | null): string {
  if (telegramContentType && telegramContentType !== "application/octet-stream") return telegramContentType;
  const ext = filePath.split(".").pop()?.toLowerCase();
  const mimeMap: Record<string, string> = { mp3: "audio/mpeg", m4a: "audio/mp4", mp4: "audio/mp4", aac: "audio/aac", ogg: "audio/ogg", oga: "audio/ogg", opus: "audio/opus", wav: "audio/wav", flac: "audio/flac", webm: "audio/webm", wma: "audio/x-ms-wma" };
  return (ext && mimeMap[ext]) || telegramContentType || "application/octet-stream";
}

function escapeRegex(str: string): string { return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }

function shouldCountTrackPlay(request: NextRequest, rangeHeader: string | null, trackId: string): boolean {
  if (rangeHeader) {
    const normalized = rangeHeader.replace(/\s+/g, "").toLowerCase();
    if (normalized === "bytes=0-0" || normalized === "bytes=0-1" || !normalized.startsWith("bytes=0-")) return false;
  }
  const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || request.headers.get("x-real-ip") || "anon";
  const key = `track:${trackId}:${ip}`;
  const dedupMap: Map<string, number> = g.__tgTrackPlayDedup;
  const now = Date.now();
  if (now - (dedupMap.get(key) || 0) < 15000) return false;
  dedupMap.set(key, now);
  if (dedupMap.size > 5000) { for (const [k, ts] of dedupMap.entries()) { if (now - ts > 60000) dedupMap.delete(k); } }
  return true;
}

function wrapBodyWithSlotRelease(body: ReadableStream<Uint8Array> | null, slot: StreamSlotRelease): ReadableStream<Uint8Array> | null {
  if (!body) { slot.release(); return null; }
  const reader = body.getReader();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) { slot.release(); controller.close(); return; }
        if (value) { slot.touch(); controller.enqueue(value); }
      } catch (err) { slot.release(); controller.error(err); }
    },
    async cancel(reason) { slot.release(); try { await reader.cancel(reason); } catch {} },
  });
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ fileId: string }> | { fileId: string } }) {
  let slotToRelease: StreamSlotRelease | null = null;
  try {
    const fileId = (await params)?.fileId;
    if (!fileId || fileId === "undefined" || fileId === "null") return NextResponse.json({ error: "Невалидный fileId" }, { status: 400 });
    const token = request.nextUrl.searchParams.get("t");
    if (isStreamTokenEnforced() && !verifyStreamToken(token, "track", fileId)) {
      return NextResponse.json({ error: "Доступ к потоку запрещён" }, { status: 403 });
    }
    const rangeHeader = request.headers.get("range");
    const gate = acquireStreamSlot(request.headers, "track", fileId, rangeHeader);
    if (gate.allowed === false) {
      return NextResponse.json({ error: "Слишком много параллельных потоков" }, { status: 429, headers: { "Retry-After": String(gate.retryAfterSec) } });
    }
    slotToRelease = gate.slot;
    if (!BOT_TOKEN) { slotToRelease.release(); return NextResponse.json({ error: "Ошибка конфигурации бота" }, { status: 500 }); }
    await dbConnect();
    let track = Types.ObjectId.isValid(fileId) ? await (Track as any).findById(fileId).lean() : null;
    if (!track) {
      const safePattern = escapeRegex(fileId);
      track = await (Track as any).findOne({ $or: [{ audioFileId: fileId }, { previewFileId: fileId }, { audioUrl: { $regex: safePattern } }] }).lean();
    }
    if (!track) { slotToRelease.release(); return NextResponse.json({ error: "Трек не найден в базе данных" }, { status: 404 }); }
    let targetFileId = "";
    if (track.audioFileId && track.audioFileId.length > 10 && !track.audioFileId.startsWith("/")) targetFileId = track.audioFileId;
    else {
      const rawUrl = track.audioUrl || "";
      if (rawUrl.includes("/api/videos/stream/")) targetFileId = rawUrl.split("/api/videos/stream/")[1];
      else if (rawUrl.includes("/api/tracks/stream/")) targetFileId = rawUrl.split("/api/tracks/stream/")[1];
      else if (!rawUrl.startsWith("http") && !rawUrl.startsWith("/")) targetFileId = rawUrl;
    }
    if (!targetFileId && fileId.length > 20 && !fileId.includes("/")) targetFileId = fileId;
    const isPaidMode = (track.accessMode || "promo") === "paid_download";
    const wantsPreview = request.nextUrl.searchParams.get("preview") === "1" || (track.previewFileId && fileId === track.previewFileId);
    if (isPaidMode && wantsPreview) {
      if (!track.previewFileId) { slotToRelease.release(); return NextResponse.json({ error: "Превью недоступно" }, { status: 404 }); }
      targetFileId = track.previewFileId;
    } else if (isPaidMode) {
      const session = await getServerSession(authOptions);
      const userId = String((session?.user as any)?.id || "");
      const authorId = String(track.authorId?._id || track.authorId || "");
      const userDoc: any = userId ? await (User as any).findById(userId).lean().catch(() => null) : null;
      const unlimitedIds = String(process.env.UNLIMITED_USER_IDS || "").split(",").map((s) => s.trim()).filter(Boolean);
      const isAdminOrUnlimited = Boolean(userDoc && (userDoc.role === "admin" || userDoc.isAdmin === true || unlimitedIds.includes(userId)));
      const MediaPurchaseModel = mongoose.models.MediaPurchase;
      const hasPurchased = Boolean(userDoc && ((userDoc.purchasedTracks || []).some((p: any) => p?.toString() === String(track._id)) || (MediaPurchaseModel && (await (MediaPurchaseModel as any).findOne({ userId: new Types.ObjectId(userId), mediaType: "track", mediaId: track._id, status: "PAID" }).select("_id").lean()))));
      if (!userId || (authorId !== userId && !isAdminOrUnlimited && !hasPurchased)) {
        slotToRelease.release();
        return NextResponse.json({ error: "Требуется оплата для доступа к оригиналу" }, { status: 403 });
      }
    }
    if (!targetFileId || targetFileId.length < 10) { slotToRelease.release(); return NextResponse.json({ error: "Не удалось определить Telegram file_id трека" }, { status: 404 }); }
    const tgRes = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/getFile?file_id=${targetFileId}`, { cache: "no-store" });
    const tgData = await tgRes.json();
    if (!tgData?.ok || !tgData?.result?.file_path) { slotToRelease.release(); return NextResponse.json({ error: "Аудиофайл не найден в Telegram" }, { status: 404 }); }
    const filePath: string = tgData.result.file_path;
    const fileDownloadUrl = `https://api.telegram.org/file/bot${BOT_TOKEN}/${filePath}`;
    const isWma = filePath.toLowerCase().endsWith(".wma") || fileId.toLowerCase().includes(".wma");
    const fetchHeaders: HeadersInit = {};
    if (rangeHeader && !isWma) fetchHeaders["Range"] = rangeHeader;
    const telegramRes = await fetch(fileDownloadUrl, { headers: fetchHeaders, cache: "no-store" });
    if (!telegramRes.ok && telegramRes.status !== 206) { slotToRelease.release(); return NextResponse.json({ error: "Не удалось получить аудиопоток из Telegram" }, { status: telegramRes.status }); }
    if (!wantsPreview && shouldCountTrackPlay(request, rangeHeader, String(track._id))) {
      await (Track as any).updateOne({ _id: track._id }, { $inc: { plays: 1 } }).catch(() => {});
    }
    const responseHeaders = new Headers();
    responseHeaders.set("Content-Type", getOriginalMimeType(filePath, telegramRes.headers.get("content-type")));
    responseHeaders.set("Content-Disposition", "inline");
    responseHeaders.set("Accept-Ranges", "bytes");
    responseHeaders.set("Cache-Control", "no-store");
    const contentLength = telegramRes.headers.get("content-length");
    if (contentLength) responseHeaders.set("Content-Length", contentLength);
    const contentRange = telegramRes.headers.get("content-range");
    const isPartial = telegramRes.status === 206 && Boolean(contentRange) && !isWma;
    if (isPartial && contentRange) responseHeaders.set("Content-Range", contentRange);
    const activeSlot = slotToRelease;
    slotToRelease = null;
    const wrappedBody = wrapBodyWithSlotRelease(telegramRes.body, activeSlot);
    if (wrappedBody && request.signal) {
      request.signal.addEventListener("abort", () => { activeSlot.release(); }, { once: true });
    }
    return new NextResponse(wrappedBody, { status: isPartial ? 206 : 200, headers: responseHeaders });
  } catch (error: any) {
    slotToRelease?.release();
    console.error("Ошибка стриминга аудио:", error?.message || error);
    return NextResponse.json({ error: "Ошибка сервера при стриминге аудио" }, { status: 500 });
  }
}