//src/lib/mediaPreview.ts
// src/lib/mediaPreview.ts
import { execFile } from "child_process";
import { promisify } from "util";
import path from "path";
import os from "os";
import fs from "fs/promises";
import { createReadStream } from "fs";
import { Readable } from "stream";

const execFileAsync = promisify(execFile);

const FFMPEG_BIN = process.env.FFMPEG_PATH || "ffmpeg";
const FFPROBE_BIN = process.env.FFPROBE_PATH || "ffprobe";

export interface PreviewGenerationResult {
  success: boolean;
  previewFileId?: string;
  previewMessageId?: number;
  durationSec?: number;
  previewDurationSec?: number;
  error?: string;
}

export function normalizePreviewPercent(raw?: number | null): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return 75;
  return Math.min(90, Math.max(20, Math.round(n)));
}

export function computePreviewDurationSec(
  durationSec: number,
  previewPercent: number
): number {
  if (!Number.isFinite(durationSec) || durationSec <= 0) return 0;
  const pct = normalizePreviewPercent(previewPercent) / 100;
  const rawSec = Math.floor(durationSec * pct);
  const maxAllowed = Math.max(durationSec - 5, 15);
  return Math.min(Math.max(rawSec, 15), maxAllowed);
}

export async function probeDurationSec(filePath: string): Promise<number> {
  try {
    const { stdout } = await execFileAsync(
      FFPROBE_BIN,
      [
        "-v",
        "error",
        "-show_entries",
        "format=duration",
        "-of",
        "default=noprint_wrappers=1:nokey=1",
        filePath,
      ],
      { timeout: 15000 }
    );
    const sec = Number(String(stdout || "").trim());
    return Number.isFinite(sec) && sec > 0 ? Math.round(sec) : 0;
  } catch {
    return 0;
  }
}

async function uploadBufferOrFileToTelegram(params: {
  filePath: string;
  fileName: string;
  chatId: string;
  botToken: string;
  caption: string;
}): Promise<{ ok: boolean; fileId?: string; messageId?: number; error?: string }> {
  const formData = new globalThis.FormData();
  formData.append("chat_id", params.chatId);

  const webStream = Readable.toWeb(createReadStream(params.filePath)) as ReadableStream;
  const blob = await new Response(webStream).blob();
  formData.append("document", blob, params.fileName);
  formData.append("caption", params.caption);
  formData.append("parse_mode", "HTML");

  const res = await fetch(`https://api.telegram.org/bot${params.botToken}/sendDocument`, {
    method: "POST",
    body: formData,
    cache: "no-store",
  });

  const text = await res.text();
  let data: any = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    return { ok: false, error: `Invalid Telegram response (${res.status})` };
  }

  const doc = res.ok && data?.result ? data.result.document || data.result.audio || data.result.video : null;
  if (!doc?.file_id) {
    return { ok: false, error: data?.description || `Telegram upload failed (${res.status})` };
  }

  return {
    ok: true,
    fileId: String(doc.file_id),
    messageId: Number(data.result.message_id),
  };
}

/**
 * Генерирует обрезанное превью без перекодирования (-c copy) и заливает в Telegram.
 * Вызывается ТОЛЬКО для accessMode === "paid_download".
 */
export async function generateAndUploadPreview(params: {
  inputPath: string;
  originalName: string;
  previewPercent: number;
  kind: "audio" | "video";
  caption: string;
  chatId: string;
  botToken: string;
  knownDurationSec?: number;
}): Promise<PreviewGenerationResult> {
  const ext = path.extname(params.originalName || "").toLowerCase() || (params.kind === "video" ? ".mp4" : ".mp3");
  const unique = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const tempOutPath = path.join(os.tmpdir(), `preview_${params.kind}_${unique}${ext}`);

  try {
    const durationSec =
      params.knownDurationSec && params.knownDurationSec > 0
        ? Math.round(params.knownDurationSec)
        : await probeDurationSec(params.inputPath);

    if (!durationSec || durationSec < 20) {
      return { success: false, durationSec, error: "Файл слишком короткий или длительность не определена" };
    }

    const pct = normalizePreviewPercent(params.previewPercent);
    const previewDurationSec = computePreviewDurationSec(durationSec, pct);

    const args = ["-y", "-i", params.inputPath, "-t", String(previewDurationSec), "-c", "copy"];
    if (params.kind === "video" && ext === ".mp4") {
      args.push("-movflags", "+faststart");
    }
    args.push(tempOutPath);

    await execFileAsync(FFMPEG_BIN, args, { timeout: 60000 });

    const stat = await fs.stat(tempOutPath).catch(() => null);
    if (!stat || stat.size <= 0) {
      return { success: false, durationSec, previewDurationSec, error: "Пустой файл превью после FFmpeg" };
    }

    const previewName = `preview_${pct}pct_${params.originalName.replace(/[^a-zA-Z0-9._-]/g, "_")}`;
    const uploaded = await uploadBufferOrFileToTelegram({
      filePath: tempOutPath,
      fileName: previewName,
      chatId: params.chatId,
      botToken: params.botToken,
      caption: params.caption,
    });

    if (!uploaded.ok || !uploaded.fileId) {
      return {
        success: false,
        durationSec,
        previewDurationSec,
        error: uploaded.error || "Ошибка загрузки превью в Telegram",
      };
    }

    return {
      success: true,
      previewFileId: uploaded.fileId,
      previewMessageId: uploaded.messageId,
      durationSec,
      previewDurationSec,
    };
  } catch (error: any) {
    return {
      success: false,
      error: error?.message || "Ошибка FFmpeg при создании превью",
    };
  } finally {
    await fs.unlink(tempOutPath).catch(() => {});
  }
}