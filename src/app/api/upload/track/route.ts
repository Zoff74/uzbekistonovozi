export const dynamic = "force-dynamic";
export const revalidate = 0;
export const maxDuration = 120;
export const runtime = "nodejs";

// src/app/api/upload/track/route.ts
import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/auth.config";
import {
  generateAndUploadPreview,
  normalizePreviewPercent,
  probeDurationSec,
} from "@/lib/mediaPreview";
import path from "path";
import os from "os";
import fs from "fs/promises";
import { createReadStream, createWriteStream } from "fs";
import { Readable } from "stream";
import { pipeline } from "stream/promises";

const ALLOWED_AUDIO_EXTENSIONS = [".mp3", ".wav", ".wma", ".flac", ".aac", ".m4a", ".ogg", ".oga", ".opus"];
const MAX_TRACK_SIZE_MB = Number(process.env.MAX_TRACK_SIZE_MB || 200);
const MAX_TRACK_BYTES = MAX_TRACK_SIZE_MB * 1024 * 1024;

function resolveTrackChatId(): string {
  return (
    process.env.TELEGRAM_TRACK_CHAT_ID ||
    process.env.TELEGRAM_STORAGE_CHAT_ID ||
    "@uzbekistonovozi_track"
  );
}

function isAllowedAudioFile(file: File, originalName: string): boolean {
  const ext = path.extname(originalName || file.name || "").toLowerCase();
  const mime = String(file.type || "").toLowerCase();
  const extOk = ALLOWED_AUDIO_EXTENSIONS.includes(ext);
  const mimeOk = !mime || mime.startsWith("audio/") || mime === "application/octet-stream";
  return extOk && mimeOk;
}

export async function POST(request: NextRequest) {
  let tempInputPath = "";

  try {
    const session = await getServerSession(authOptions);
    if (!session || !session.user || !(session.user as any).id) {
      return NextResponse.json({ error: "Требуется авторизация" }, { status: 401 });
    }

    const botToken = process.env.TELEGRAM_BOT_TOKEN;
    const targetChatId = resolveTrackChatId();
    if (!botToken || !targetChatId) {
      return NextResponse.json(
        { error: "Не настроены параметры Telegram для загрузки треков" },
        { status: 500 }
      );
    }

    const formData = await request.formData();
    const file = formData.get("file") as File | null;
    const coverFile = (formData.get("cover") as File | null) || (formData.get("thumbnail") as File | null);
    const captionTitle = String(formData.get("title") || "").trim();
    const captionSinger = String(formData.get("singer") || "").trim();
    const rawAccessMode = String(formData.get("accessMode") || "promo").trim();
    const accessMode: "promo" | "paid_download" =
      rawAccessMode === "paid_download" ? "paid_download" : "promo";
    const previewPercent = normalizePreviewPercent(Number(formData.get("previewPercent") ?? 75));

    if (!file) {
      return NextResponse.json({ error: "Аудиофайл не передан" }, { status: 400 });
    }

    const headerName = request.headers.get("x-file-name");
    let originalName = file.name || "track.mp3";
    if (headerName) {
      try {
        originalName = decodeURIComponent(headerName);
      } catch {
        originalName = headerName;
      }
    }

    if (!isAllowedAudioFile(file, originalName)) {
      const ext = path.extname(originalName).toLowerCase() || file.type || "unknown";
      return NextResponse.json(
        {
          error: `Неподдерживаемый формат аудио (${ext}). Разрешены: ${ALLOWED_AUDIO_EXTENSIONS.join(", ")}`,
        },
        { status: 400 }
      );
    }

    if (typeof file.size === "number" && file.size > MAX_TRACK_BYTES) {
      return NextResponse.json(
        {
          error: `Аудиофайл слишком большой (${(file.size / 1024 / 1024).toFixed(1)} МБ). Максимум: ${MAX_TRACK_SIZE_MB} МБ`,
        },
        { status: 413 }
      );
    }

    const uniqueId = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const safeName = originalName.replace(/[^a-zA-Z0-9._-]/g, "_");
    tempInputPath = path.join(os.tmpdir(), `track_${uniqueId}_${safeName}`);

    await pipeline(Readable.fromWeb(file.stream() as any), createWriteStream(tempInputPath));

    const actualStat = await fs.stat(tempInputPath);
    if (actualStat.size <= 0) {
      return NextResponse.json({ error: "Аудиофайл пуст" }, { status: 400 });
    }
    if (actualStat.size > MAX_TRACK_BYTES) {
      return NextResponse.json(
        {
          error: `Аудиофайл слишком большой (${(actualStat.size / 1024 / 1024).toFixed(1)} МБ). Максимум: ${MAX_TRACK_SIZE_MB} МБ`,
        },
        { status: 413 }
      );
    }

    const displayLabel = captionSinger && captionTitle ? `${captionSinger} — ${captionTitle}` : captionTitle || originalName;
    const tgFormData = new globalThis.FormData();
    tgFormData.append("chat_id", targetChatId);

    const fileBlob = await new Response(Readable.toWeb(createReadStream(tempInputPath)) as any).blob();
    tgFormData.append("document", fileBlob, originalName);
    tgFormData.append("caption", `🎵 ${displayLabel}`);
    tgFormData.append("parse_mode", "HTML");

    if (coverFile && typeof coverFile.arrayBuffer === "function") {
      const coverBuf = await coverFile.arrayBuffer();
      if (coverBuf.byteLength > 0) {
        tgFormData.append(
          "thumbnail",
          new Blob([coverBuf], { type: coverFile.type || "image/jpeg" }),
          "cover.jpg"
        );
      }
    }

    const tgResponse = await fetch(`https://api.telegram.org/bot${botToken}/sendDocument`, {
      method: "POST",
      body: tgFormData,
      cache: "no-store",
    });

    const responseText = await tgResponse.text();
    let tgData: any = {};
    try {
      tgData = responseText ? JSON.parse(responseText) : {};
    } catch {
      return NextResponse.json(
        { error: `Некорректный ответ Telegram API (${tgResponse.status})` },
        { status: 502 }
      );
    }

    const uploadedFile = tgResponse.ok && tgData?.result ? tgData.result.document || tgData.result.audio : null;
    if (!uploadedFile || !uploadedFile.file_id) {
      return NextResponse.json(
        { error: tgData?.description || "Ошибка отправки трека в Telegram-канал" },
        { status: 502 }
      );
    }

    const fileId: string = String(uploadedFile.file_id);
    const telegramMessageId: number = Number(tgData.result.message_id);
    const durationSec = await probeDurationSec(tempInputPath);

    let previewFileId: string | null = null;
    let previewMessageId: number | null = null;
    let previewDurationSec: number | null = null;
    let previewWarning: string | undefined;

    if (accessMode === "paid_download") {
      const previewResult = await generateAndUploadPreview({
        inputPath: tempInputPath,
        originalName,
        previewPercent,
        kind: "audio",
        caption: `🎧 Превью (${previewPercent}%): ${displayLabel}`,
        chatId: targetChatId,
        botToken,
        knownDurationSec: durationSec,
      });

      if (previewResult.success && previewResult.previewFileId) {
        previewFileId = previewResult.previewFileId;
        previewMessageId = previewResult.previewMessageId ?? null;
        previewDurationSec = previewResult.previewDurationSec ?? null;
      } else {
        previewWarning = previewResult.error || "Не удалось сгенерировать превью";
        console.warn("[UPLOAD TRACK PREVIEW WARNING]", previewWarning);
      }
    }

    return NextResponse.json({
      success: true,
      fileId,
      messageId: telegramMessageId,
      telegramMessageId,
      telegramChatId: targetChatId,
      url: `/api/tracks/stream/${fileId}`,
      name: originalName,
      durationSec,
      accessMode,
      previewPercent,
      previewFileId,
      previewMessageId,
      previewDurationSec,
      previewWarning,
    });
  } catch (error: any) {
    console.error("[UPLOAD TRACK ERROR]", error);
    return NextResponse.json(
      { error: error?.message || "Ошибка при загрузке трека" },
      { status: 500 }
    );
  } finally {
    if (tempInputPath) {
      await fs.unlink(tempInputPath).catch(() => {});
    }
  }
}