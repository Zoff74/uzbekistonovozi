// src/app/api/upload/route.ts
const globalForUnhandledRejection = globalThis as typeof globalThis & { __uzovUnhandledRejectionGuardInstalled?: boolean };
if (!globalForUnhandledRejection.__uzovUnhandledRejectionGuardInstalled && typeof process !== "undefined" && typeof process.on === "function") {
  globalForUnhandledRejection.__uzovUnhandledRejectionGuardInstalled = true;
  if (typeof process.getMaxListeners === "function" && typeof process.setMaxListeners === "function") {
    const curMax = process.getMaxListeners();
    if (curMax > 0 && curMax < 30) process.setMaxListeners(30);
  }
  process.on("unhandledRejection", (reason: any) => {
    const msg = String(reason?.message || reason || "").toLowerCase();
    if (msg.includes("timeout") || msg.includes("updates.js") || msg.includes("dc 2 was lost") || msg.includes("connection") || reason?.stack?.includes("updates.js")) return;
  });
}
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const maxDuration = 600;
export const runtime = "nodejs";
import { NextResponse, NextRequest } from "next/server";
import ImageKit from "@imagekit/nodejs";
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/auth.config";
import path from "path";
import os from "os";
import fs from "fs/promises";
import { createReadStream, createWriteStream } from "fs";
import { Readable } from "stream";
import { pipeline } from "stream/promises";
import { execFile, spawn, ChildProcess } from "child_process";
import { promisify } from "util";
import readline from "readline";
import { TelegramClient } from "teleproto";
import { StringSession } from "teleproto/sessions";
const execFileAsync = promisify(execFile);
const MAX_VIDEO_SIZE_MB = Number(process.env.MAX_VIDEO_SIZE_MB || 2048);
const MAX_VIDEO_BYTES = MAX_VIDEO_SIZE_MB * 1024 * 1024;
const ETALON_WIDTH = 1280;
const ETALON_HEIGHT = 720;
const ETALON_VIDEO_BITRATE_KBPS = 2500;
const ETALON_AUDIO_BITRATE_KBPS = 128;
const ALLOWED_VIDEO_EXTENSIONS = [".mp4", ".mov", ".mkv", ".webm", ".avi", ".m4v"];
const PROGRESS_TTL_MS = 30 * 60 * 1000;
function logOut(msg: string) {
  try { process.stdout.write(`${msg}\n`); } catch { console.log(msg); }
}
interface QualityPreset {
  label: string;
  videoBitrateKbps: number;
  maxrateKbps: number;
  bufsizeKbps: number;
  audioBitrateKbps: number;
}
const QUALITY_PRESETS: Record<"144p" | "240p" | "360p" | "480p" | "720p", QualityPreset> = {
  "144p": { label: "144p", videoBitrateKbps: 350, maxrateKbps: 475, bufsizeKbps: 950, audioBitrateKbps: ETALON_AUDIO_BITRATE_KBPS },
  "240p": { label: "240p", videoBitrateKbps: 600, maxrateKbps: 810, bufsizeKbps: 1620, audioBitrateKbps: ETALON_AUDIO_BITRATE_KBPS },
  "360p": { label: "360p", videoBitrateKbps: 950, maxrateKbps: 1280, bufsizeKbps: 2560, audioBitrateKbps: ETALON_AUDIO_BITRATE_KBPS },
  "480p": { label: "480p", videoBitrateKbps: 1400, maxrateKbps: 1890, bufsizeKbps: 3780, audioBitrateKbps: ETALON_AUDIO_BITRATE_KBPS },
  "720p": { label: "720p", videoBitrateKbps: ETALON_VIDEO_BITRATE_KBPS, maxrateKbps: 3375, bufsizeKbps: 6750, audioBitrateKbps: ETALON_AUDIO_BITRATE_KBPS },
};
const imagekit = new ImageKit({ privateKey: process.env.IMAGEKIT_PRIVATE_KEY || "dummy_private_key" });
export interface UploadProgressState {
  stage: "uploading" | "converting" | "preparing_telegram" | "sending_telegram" | "done" | "error";
  percent: number;
  detail?: string;
  result?: { success: boolean; fileId: string; messageId: number; telegramMessageId: number; url: string; name: string };
  updatedAt: number;
}
export interface ActiveUploadJobControl {
  uploadId: string;
  cancelled: boolean;
  ffmpegChild: ChildProcess | null;
  tempFiles: Set<string>;
  cancel: () => Promise<void>;
}
const globalForUploadProgress = globalThis as typeof globalThis & { __uzovUploadProgressMap?: Map<string, UploadProgressState> };
const globalForActiveUploads = globalThis as typeof globalThis & { __uzovActiveUploadJobsMap?: Map<string, ActiveUploadJobControl> };
export function getUploadProgressMap(): Map<string, UploadProgressState> {
  if (!globalForUploadProgress.__uzovUploadProgressMap) globalForUploadProgress.__uzovUploadProgressMap = new Map<string, UploadProgressState>();
  return globalForUploadProgress.__uzovUploadProgressMap;
}
export function getActiveUploadJobsMap(): Map<string, ActiveUploadJobControl> {
  if (!globalForActiveUploads.__uzovActiveUploadJobsMap) globalForActiveUploads.__uzovActiveUploadJobsMap = new Map<string, ActiveUploadJobControl>();
  return globalForActiveUploads.__uzovActiveUploadJobsMap;
}
export function isUploadCancelled(uploadId: string): boolean {
  return Boolean(uploadId && getActiveUploadJobsMap().get(uploadId)?.cancelled);
}
function isClientDisconnectError(err: any): boolean {
  const code = String(err?.code || "").toUpperCase();
  const name = String(err?.name || "");
  const msg = String(err?.message || "").toLowerCase();
  return code === "ECONNRESET" || code === "ERR_STREAM_PREMATURE_CLOSE" || code === "EPIPE" || name === "AbortError" || msg.includes("aborted") || msg.includes("client disconnected");
}
function isMtprotoDisconnectedError(err: any): boolean {
  const msg = String(err?.message || err || "").toLowerCase();
  return msg.includes("cannot send requests while disconnected") || msg.includes("disconnected") || msg.includes("connection closed") || msg.includes("not connected");
}
async function killChildProcessTree(child: ChildProcess | null): Promise<void> {
  if (!child || child.exitCode !== null || child.killed) return;
  const pid = child.pid;
  try { child.kill("SIGKILL"); } catch {}
  if (process.platform === "win32" && pid) {
    try { await execFileAsync("taskkill", ["/F", "/T", "/PID", String(pid)], { timeout: 5000 }); } catch {}
  }
}
function registerUploadJobControl(uploadId: string, initialFiles: string[] = []): ActiveUploadJobControl {
  const jobsMap = getActiveUploadJobsMap();
  const tempFiles = new Set<string>(initialFiles.filter(Boolean));
  const control: ActiveUploadJobControl = {
    uploadId,
    cancelled: false,
    ffmpegChild: null,
    tempFiles,
    cancel: async () => {
      control.cancelled = true;
      const activeChild = control.ffmpegChild;
      control.ffmpegChild = null;
      await killChildProcessTree(activeChild);
      for (const file of Array.from(control.tempFiles)) await fs.unlink(file).catch(() => {});
      setUploadProgressState(uploadId, { stage: "error", percent: 0, detail: "Загрузка отменена пользователем" });
      logOut(`🛑 [UPLOAD CANCELLED] uploadId=${uploadId} | процесс остановлен и временные файлы удалены`);
    },
  };
  jobsMap.set(uploadId, control);
  return control;
}
export async function cancelUploadJobById(uploadId: string): Promise<{ found: boolean; cancelled: boolean }> {
  if (!uploadId) return { found: false, cancelled: false };
  const jobsMap = getActiveUploadJobsMap();
  const control = jobsMap.get(uploadId);
  if (!control) {
    setUploadProgressState(uploadId, { stage: "error", percent: 0, detail: "Загрузка отменена пользователем" });
    return { found: false, cancelled: true };
  }
  await control.cancel();
  jobsMap.delete(uploadId);
  return { found: true, cancelled: true };
}
function pruneStaleProgressEntries(map: Map<string, UploadProgressState>, now: number) {
  if (map.size < 20) return;
  for (const [key, value] of map.entries()) {
    if (now - value.updatedAt > PROGRESS_TTL_MS) map.delete(key);
  }
}
function setUploadProgressState(uploadId: string, state: Omit<UploadProgressState, "updatedAt">) {
  if (!uploadId) return;
  const now = Date.now();
  const map = getUploadProgressMap();
  pruneStaleProgressEntries(map, now);
  const prev = map.get(uploadId);
  const rawPercent = Math.max(0, Math.min(100, Number(state.percent) || 0));
  const monotonicPercent = state.stage === "error" ? 0 : state.stage === "done" ? 100 : prev && prev.stage === state.stage ? Math.max(prev.percent, rawPercent) : rawPercent;
  map.set(uploadId, { ...state, percent: Number(monotonicPercent.toFixed(4)), updatedAt: now });
  if (state.stage === "error") console.error(`🛑 [UPLOAD PROGRESS ERROR] uploadId=${uploadId} | detail=${state.detail || "нет описания"}`);
}
interface MediaProbeInfo {
  videoCodec: string;
  pixFmt: string;
  audioCodec: string;
  width: number;
  height: number;
  durationSec: number;
  bitrateKbps: number;
}
class UploadCancelledError extends Error {
  constructor(uploadId: string) {
    super(`Загрузка отменена (${uploadId})`);
    this.name = "UploadCancelledError";
  }
}
function assertNotCancelled(uploadId: string) {
  if (isUploadCancelled(uploadId)) throw new UploadCancelledError(uploadId);
}
function parseOutTimeToSeconds(line: string): number | null {
  const trimmed = line.trim();
  if (trimmed.startsWith("out_time_us=") || trimmed.startsWith("out_time_ms=")) {
    const val = Number(trimmed.split("=")[1] || 0);
    return Number.isFinite(val) && val > 0 ? val / 1_000_000 : 0;
  }
  if (trimmed.startsWith("out_time=")) {
    const match = (trimmed.split("=")[1]?.trim() || "").match(/^(\d+):(\d{2}):(\d{2}(?:\.\d+)?)$/);
    if (match) return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
  }
  return null;
}
function extractFfmpegErrorDetail(err: any, stderrTail: string[] = []): string {
  const stderr = typeof err?.stderr === "string" && err.stderr.trim() ? err.stderr.trim() : stderrTail.join(" | ").trim();
  if (stderr) return stderr.split(/\r?\n/).map((l: string) => l.trim()).filter(Boolean).slice(-10).join(" | ");
  return err?.message || String(err || "неизвестная ошибка ffmpeg");
}
function isAbove720pResolution(width: number, height: number): boolean {
  return (width > 0 && width > ETALON_WIDTH) || (height > 0 && height > ETALON_HEIGHT);
}
function selectQualityPreset(width: number, height: number, exceeds720p: boolean): QualityPreset {
  if (exceeds720p || width <= 0 || height <= 0) return QUALITY_PRESETS["720p"];
  const minorSide = Math.min(width, height);
  if (minorSide <= 180) return QUALITY_PRESETS["144p"];
  if (minorSide <= 288) return QUALITY_PRESETS["240p"];
  if (minorSide <= 400) return QUALITY_PRESETS["360p"];
  if (minorSide <= 540) return QUALITY_PRESETS["480p"];
  return QUALITY_PRESETS["720p"];
}
function computeEffectiveBitratePreset(basePreset: QualityPreset, inputSizeBytes: number, durationSec: number, probedBitrateKbps: number, isSourceAac: boolean): QualityPreset {
  let sourceTotalKbps = probedBitrateKbps > 0 ? probedBitrateKbps : 0;
  if (sourceTotalKbps <= 0 && inputSizeBytes > 0 && durationSec > 0) sourceTotalKbps = Math.round((inputSizeBytes * 8) / durationSec / 1000);
  if (sourceTotalKbps <= 0) return basePreset;
  const audioReserveKbps = isSourceAac ? 0 : basePreset.audioBitrateKbps;
  const estimatedSourceVideoKbps = Math.max(300, sourceTotalKbps - audioReserveKbps);
  if (estimatedSourceVideoKbps >= basePreset.videoBitrateKbps) return basePreset;
  const cappedVideoKbps = Math.max(350, estimatedSourceVideoKbps);
  const cappedMaxrateKbps = Math.max(cappedVideoKbps, Math.round(cappedVideoKbps * 1.35));
  const cappedBufsizeKbps = Math.max(cappedMaxrateKbps * 2, 1200);
  return { ...basePreset, videoBitrateKbps: cappedVideoKbps, maxrateKbps: cappedMaxrateKbps, bufsizeKbps: cappedBufsizeKbps };
}
function getEncoderThreads(): number {
  const cpuCount = typeof os.cpus === "function" ? os.cpus().length : 4;
  const envThreads = Number(process.env.FFMPEG_THREADS || 0);
  if (envThreads > 0) return Math.max(1, Math.min(32, envThreads));
  return Math.max(4, Math.min(8, cpuCount || 4));
}
function getMtprotoWorkers(): number {
  const raw = process.env.MTPROTO_WORKERS;
  if (raw === undefined || raw === "") return 2;
  const envWorkers = Number(raw);
  if (!Number.isFinite(envWorkers) || envWorkers < 1) return 2;
  return Math.max(1, Math.min(8, Math.floor(envWorkers)));
}
function getMtprotoUseWss(): boolean {
  const raw = String(process.env.MTPROTO_USE_WSS ?? "true").trim().toLowerCase();
  if (raw === "false" || raw === "0" || raw === "no") return false;
  return true;
}
async function probeMediaCodecs(inputPath: string, uploadId?: string): Promise<MediaProbeInfo | null> {
  if (uploadId) assertNotCancelled(uploadId);
  const probeStartMs = Date.now();
  for (let attempt = 1; attempt <= 2; attempt++) {
    if (uploadId) assertNotCancelled(uploadId);
    const attemptStartMs = Date.now();
    try {
      const { stdout } = await execFileAsync("ffprobe", ["-v", "error", "-show_entries", "format=duration,bit_rate:stream=codec_type,codec_name,pix_fmt,width,height,duration,bit_rate", "-of", "json", inputPath], { timeout: 60000 });
      const parsed = JSON.parse(stdout || "{}");
      const streams: any[] = Array.isArray(parsed.streams) ? parsed.streams : [];
      const videoStream = streams.find((s) => s.codec_type === "video");
      const audioStream = streams.find((s) => s.codec_type === "audio");
      const formatDuration = Number(parsed?.format?.duration || 0);
      const streamDuration = Number(videoStream?.duration || audioStream?.duration || 0);
      const durationSec = formatDuration > 0 ? formatDuration : streamDuration;
      const rawBitrate = Number(parsed?.format?.bit_rate || videoStream?.bit_rate || 0);
      const bitrateKbps = Number.isFinite(rawBitrate) && rawBitrate > 0 ? Math.round(rawBitrate / 1000) : 0;
      logOut(`⏱️ [TIMING ffprobe] uploadId=${uploadId || "-"} | attempt=${attempt} | ${((Date.now() - attemptStartMs) / 1000).toFixed(2)}s (total=${((Date.now() - probeStartMs) / 1000).toFixed(2)}s)`);
      return {
        videoCodec: String(videoStream?.codec_name || "").toLowerCase(),
        pixFmt: String(videoStream?.pix_fmt || "").toLowerCase(),
        audioCodec: String(audioStream?.codec_name || "").toLowerCase(),
        width: Number(videoStream?.width || 0),
        height: Number(videoStream?.height || 0),
        durationSec: Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 0,
        bitrateKbps,
      };
    } catch (err: any) {
      if (err instanceof UploadCancelledError || (uploadId && isUploadCancelled(uploadId))) throw new UploadCancelledError(uploadId || "");
      console.error(`❌ [FFPROBE ATTEMPT ${attempt} FAILED] uploadId=${uploadId || "-"} | elapsed=${((Date.now() - attemptStartMs) / 1000).toFixed(2)}s | file=${inputPath} | ${err?.stderr ? `${err.message} | ${String(err.stderr).trim()}` : (err?.message || String(err))}`);
      if (attempt < 2) await new Promise((r) => setTimeout(r, 1000));
    }
  }
  logOut(`⏱️ [TIMING ffprobe] uploadId=${uploadId || "-"} | failed after ${((Date.now() - probeStartMs) / 1000).toFixed(2)}s`);
  return null;
}
async function runFfmpegWithProgress(args: string[], durationSec: number, uploadId: string, stage: "converting" | "sending_telegram"): Promise<void> {
  assertNotCancelled(uploadId);
  const cmdStartMs = Date.now();
  const jobCtrl = getActiveUploadJobsMap().get(uploadId);
  return new Promise((resolve, reject) => {
    const stderrTail: string[] = [];
    let settled = false;
    let lastSec = 0;
    let fallbackPct = 0.0001;
    let firstProgressLogged = false;
    logOut(`🔧 [FFMPEG CMD] uploadId=${uploadId} | ffmpeg ${args.join(" ")}`);
    const child = spawn("ffmpeg", ["-nostdin", "-y", "-progress", "pipe:1", "-nostats", ...args], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    if (jobCtrl) jobCtrl.ffmpegChild = child;
    const clearRef = () => { if (jobCtrl && jobCtrl.ffmpegChild === child) jobCtrl.ffmpegChild = null; };
    if (child.stdout) {
      const rl = readline.createInterface({ input: child.stdout });
      rl.on("line", (line) => {
        if (isUploadCancelled(uploadId)) { void killChildProcessTree(child); return; }
        const trimmed = line.trim();
        if (!firstProgressLogged && trimmed) {
          firstProgressLogged = true;
          logOut(`📡 [FFMPEG PROGRESS START] uploadId=${uploadId} | firstLine=${trimmed}`);
        }
        const currentSec = parseOutTimeToSeconds(trimmed);
        if (currentSec !== null && currentSec >= 0) {
          if (currentSec > lastSec) lastSec = currentSec;
          if (durationSec > 0) {
            const pct = Math.min(99.9999, Math.max(0.0001, (lastSec / durationSec) * 100));
            setUploadProgressState(uploadId, { stage, percent: Number(pct.toFixed(4)) });
          } else {
            fallbackPct = Math.min(99.9999, Number((fallbackPct + 0.0025).toFixed(4)));
            setUploadProgressState(uploadId, { stage, percent: fallbackPct });
          }
        } else if (trimmed === "progress=end") {
          setUploadProgressState(uploadId, { stage, percent: 99.9999 });
        }
      });
    }
    if (child.stderr) {
      const errRl = readline.createInterface({ input: child.stderr });
      errRl.on("line", (line) => { if (line.trim()) { stderrTail.push(line.trim()); if (stderrTail.length > 30) stderrTail.shift(); } });
    }
    child.on("error", (err) => {
      clearRef();
      if (settled) return; settled = true;
      if (isUploadCancelled(uploadId)) { reject(new UploadCancelledError(uploadId)); return; }
      const detail = extractFfmpegErrorDetail(err, stderrTail);
      console.error(`❌ [FFMPEG SPAWN ERROR] uploadId=${uploadId} | elapsed=${((Date.now() - cmdStartMs) / 1000).toFixed(2)}s | ${detail}`);
      reject(new Error(detail));
    });
    child.on("close", (code, signal) => {
      clearRef();
      if (settled) return; settled = true;
      if (isUploadCancelled(uploadId)) { reject(new UploadCancelledError(uploadId)); return; }
      const elapsedSec = ((Date.now() - cmdStartMs) / 1000).toFixed(2);
      if (code === 0) {
        logOut(`⏱️ [TIMING ffmpeg process] uploadId=${uploadId} | stage=${stage} | ${elapsedSec}s`);
        setUploadProgressState(uploadId, { stage, percent: 100 });
        resolve();
      } else {
        const detail = extractFfmpegErrorDetail({ message: `ffmpeg завершился с кодом ${code}${signal ? ` (${signal})` : ""}` }, stderrTail);
        console.error(`❌ [FFMPEG EXIT ${code}${signal ? `/${signal}` : ""}] uploadId=${uploadId} | elapsed=${elapsedSec}s | ${detail}`);
        reject(new Error(detail));
      }
    });
  });
}
async function runEtalonMp4Transcode(inputPath: string, outputPath: string, durationSec: number, width: number, height: number, videoCodec: string, audioCodec: string, inputSizeBytes: number, probedBitrateKbps: number, uploadId: string): Promise<boolean> {
  assertNotCancelled(uploadId);
  getActiveUploadJobsMap().get(uploadId)?.tempFiles.add(outputPath);
  const exceeds720p = isAbove720pResolution(width, height);
  const scaleFilter = `scale='min(${ETALON_WIDTH},iw)':'min(${ETALON_HEIGHT},ih)':force_original_aspect_ratio=decrease:flags=fast_bilinear,scale=trunc(iw/2)*2:trunc(ih/2)*2`;
  const basePreset = selectQualityPreset(width, height, exceeds720p);
  const isSourceAac = audioCodec === "aac";
  const preset = computeEffectiveBitratePreset(basePreset, inputSizeBytes, durationSec, probedBitrateKbps, isSourceAac);
  const threads = getEncoderThreads();
  const audioArgs = isSourceAac ? ["-c:a", "copy"] : ["-c:a", "aac", "-b:a", `${preset.audioBitrateKbps}k`, "-ac", "2", "-ar", "44100", "-af", "aresample=async=1:first_pts=0"];
  const ffmpegArgs = ["-threads", String(threads), "-i", inputPath, "-vf", scaleFilter, "-fps_mode", "cfr", "-c:v", "libx264", "-threads", String(threads), "-profile:v", "high", "-level", "4.0", "-preset", "ultrafast", "-g", "60", "-keyint_min", "60", "-b:v", `${preset.videoBitrateKbps}k`, "-maxrate", `${preset.maxrateKbps}k`, "-bufsize", `${preset.bufsizeKbps}k`, "-pix_fmt", "yuv420p", "-movflags", "+faststart", "-max_muxing_queue_size", "1024", ...audioArgs, outputPath];
  const startMs = Date.now();
  setUploadProgressState(uploadId, { stage: "converting", percent: 0.0001 });
  logOut(`🎬 [UPLOAD VIDEO] uploadId=${uploadId} | Конвертируем в MP4 (${preset.label}, preset=ultrafast, threads=${threads}, v=${videoCodec || "unknown"}, a=${isSourceAac ? "copy(aac)" : `aac(${audioCodec || "unknown"})`}, ${width || "?"}x${height || "?"}, downscale720p=${exceeds720p}, v=${preset.videoBitrateKbps}k, ${durationSec.toFixed(1)}s)...`);
  try {
    await runFfmpegWithProgress(ffmpegArgs, durationSec, uploadId, "converting");
    assertNotCancelled(uploadId);
    const outStat = await fs.stat(outputPath);
    if (outStat.size <= 1024) {
      console.error(`❌ [FFMPEG TRANSCODE EMPTY] uploadId=${uploadId} | Итоговый файл пуст или повреждён (size=${outStat.size})`);
      await fs.unlink(outputPath).catch(() => {});
      return false;
    }
    const totalElapsed = ((Date.now() - startMs) / 1000).toFixed(2);
    setUploadProgressState(uploadId, { stage: "converting", percent: 100 });
    logOut(`✅ [UPLOAD VIDEO] uploadId=${uploadId} | MP4 готов за ${totalElapsed}s (${(outStat.size / 1024 / 1024).toFixed(2)} МБ)`);
    logOut(`⏱️ [TIMING ffmpeg transcode] uploadId=${uploadId} | ${totalElapsed}s`);
    return true;
  } catch (err: any) {
    await fs.unlink(outputPath).catch(() => {});
    if (err instanceof UploadCancelledError || isUploadCancelled(uploadId)) throw new UploadCancelledError(uploadId);
    const detail = extractFfmpegErrorDetail(err);
    console.error(`❌ [FFMPEG TRANSCODE FAILED] uploadId=${uploadId} | elapsed=${((Date.now() - startMs) / 1000).toFixed(2)}s | ${detail}`);
    throw new Error(detail);
  }
}
async function runFastRemuxToMp4(inputPath: string, outputPath: string, durationSec: number, uploadId: string): Promise<boolean> {
  assertNotCancelled(uploadId);
  getActiveUploadJobsMap().get(uploadId)?.tempFiles.add(outputPath);
  const startMs = Date.now();
  setUploadProgressState(uploadId, { stage: "converting", percent: 0.0001 });
  try {
    await runFfmpegWithProgress(["-i", inputPath, "-c:v", "copy", "-c:a", "copy", "-movflags", "+faststart", outputPath], durationSec, uploadId, "converting");
    assertNotCancelled(uploadId);
    const outStat = await fs.stat(outputPath);
    if (outStat.size <= 1024) {
      await fs.unlink(outputPath).catch(() => {});
      return false;
    }
    logOut(`⚡ [FAST REMUX MP4] uploadId=${uploadId} | Упаковано в MP4 без перекодирования за ${((Date.now() - startMs) / 1000).toFixed(2)}s`);
    return true;
  } catch (err: any) {
    await fs.unlink(outputPath).catch(() => {});
    if (err instanceof UploadCancelledError || isUploadCancelled(uploadId)) throw new UploadCancelledError(uploadId);
    return false;
  }
}
async function normalizeVideoForWeb(inputPath: string, originalName: string, tempDir: string, uniqueId: number, uploadId: string): Promise<{ filePath: string; isTempConverted: boolean; isDirectPassthrough: boolean }> {
  assertNotCancelled(uploadId);
  const normStartMs = Date.now();
  const extByName = path.extname(originalName || inputPath).toLowerCase();
  const isMp4 = extByName === ".mp4" || inputPath.toLowerCase().endsWith(".mp4");
  const probe = await probeMediaCodecs(inputPath, uploadId);
  assertNotCancelled(uploadId);
  const durationSec = probe?.durationSec || 0;
  const width = probe?.width || 0;
  const height = probe?.height || 0;
  const videoCodec = probe?.videoCodec || "";
  const pixFmt = probe?.pixFmt || "";
  const audioCodec = probe?.audioCodec || "";
  const bitrateKbps = probe?.bitrateKbps || 0;
  const exceeds720p = isAbove720pResolution(width, height);
  let inputSizeBytes = 0;
  try { const st = await fs.stat(inputPath); inputSizeBytes = st.size || 0; } catch {}
  if (isMp4 && !exceeds720p) {
    logOut(`⚡ [UPLOAD VIDEO] uploadId=${uploadId} | MP4 <= 720p (${width || "?"}x${height || "?"}) — отправляем КАК ЕСТЬ без конвертации (normalize=${((Date.now() - normStartMs) / 1000).toFixed(2)}s)`);
    return { filePath: inputPath, isTempConverted: false, isDirectPassthrough: true };
  }
  const outputPath = path.join(tempDir, `web_${uniqueId}.mp4`);
  if (!exceeds720p && videoCodec === "h264" && pixFmt === "yuv420p" && audioCodec === "aac") {
    const remuxed = await runFastRemuxToMp4(inputPath, outputPath, durationSec, uploadId);
    assertNotCancelled(uploadId);
    if (remuxed) {
      logOut(`⏱️ [TIMING normalizeVideoForWeb] uploadId=${uploadId} | remuxed=true | ${((Date.now() - normStartMs) / 1000).toFixed(2)}s`);
      return { filePath: outputPath, isTempConverted: true, isDirectPassthrough: false };
    }
  }
  logOut(`🗜️ [UPLOAD VIDEO] uploadId=${uploadId} | Конвертируем ${extByName || "video"} (${width || "?"}x${height || "?"}) в MP4`);
  try {
    const ok = await runEtalonMp4Transcode(inputPath, outputPath, durationSec, width, height, videoCodec, audioCodec, inputSizeBytes, bitrateKbps, uploadId);
    assertNotCancelled(uploadId);
    logOut(`⏱️ [TIMING normalizeVideoForWeb] uploadId=${uploadId} | converted=${ok} | ${((Date.now() - normStartMs) / 1000).toFixed(2)}s`);
    return ok ? { filePath: outputPath, isTempConverted: true, isDirectPassthrough: false } : { filePath: inputPath, isTempConverted: false, isDirectPassthrough: false };
  } catch (err: any) {
    await fs.unlink(outputPath).catch(() => {});
    if (err instanceof UploadCancelledError || isUploadCancelled(uploadId)) throw new UploadCancelledError(uploadId);
    console.error(`❌ [NORMALIZE VIDEO FAILED] uploadId=${uploadId} | elapsed=${((Date.now() - normStartMs) / 1000).toFixed(2)}s | codec=${videoCodec || "unknown"} | reason=${err?.message || "ошибка ffmpeg"}`);
    return { filePath: inputPath, isTempConverted: false, isDirectPassthrough: false };
  }
}
async function getMTProtoClient(uploadId?: string) {
  if (uploadId) assertNotCancelled(uploadId);
  const connectStartMs = Date.now();
  const apiId = Number(process.env.TELEGRAM_API_ID || 0);
  const apiHash = process.env.TELEGRAM_API_HASH || "";
  const stringSession = process.env.TELEGRAM_STRING_SESSION || "";
  if (!apiId || !apiHash || !stringSession) throw new Error("Не настроены параметры TELEGRAM_API_ID, TELEGRAM_API_HASH или TELEGRAM_STRING_SESSION");
  const useWSS = getMtprotoUseWss();
  const client = new TelegramClient(new StringSession(stringSession), apiId, apiHash, { connectionRetries: 5, requestRetries: 5, retryDelay: 1000, useWSS, autoReconnect: false, noUpdates: true } as any);
  try { client.setLogLevel("none" as any); } catch {}
  await client.connect();
  if (uploadId && isUploadCancelled(uploadId)) {
    await client.disconnect().catch(() => {});
    throw new UploadCancelledError(uploadId);
  }
  logOut(`⏱️ [TIMING MTProto connect] uploadId=${uploadId || "-"} | useWSS=${useWSS} | ${((Date.now() - connectStartMs) / 1000).toFixed(2)}s`);
  return client;
}
async function ensureMtprotoConnected(client: TelegramClient, uploadId: string): Promise<TelegramClient> {
  assertNotCancelled(uploadId);
  if (client.connected) return client;
  logOut(`🔌 [MTPROTO RECONNECT] uploadId=${uploadId} | соединение потеряно, переподключаем...`);
  try { await client.disconnect().catch(() => {}); } catch {}
  return getMTProtoClient(uploadId);
}
async function prepareTelegramThumbJpeg(coverBuffer: Buffer, tempDir: string, uniqueId: number, uploadId: string): Promise<string> {
  assertNotCancelled(uploadId);
  const rawCoverPath = path.join(tempDir, `cover_raw_${uniqueId}`);
  const jpgThumbPath = path.join(tempDir, `thumb_${uniqueId}.jpg`);
  const ctrl = getActiveUploadJobsMap().get(uploadId);
  ctrl?.tempFiles.add(rawCoverPath);
  ctrl?.tempFiles.add(jpgThumbPath);
  await fs.writeFile(rawCoverPath, coverBuffer);
  try {
    await execFileAsync("ffmpeg", ["-y", "-i", rawCoverPath, "-vf", "scale='min(320,iw)':'min(320,ih)':force_original_aspect_ratio=decrease", "-q:v", "4", jpgThumbPath], { timeout: 30000 });
    assertNotCancelled(uploadId);
    const stat = await fs.stat(jpgThumbPath);
    if (stat.size > 0) return jpgThumbPath;
    throw new Error("Пустой JPEG-файл миниатюры");
  } catch (err: any) {
    if (err instanceof UploadCancelledError || isUploadCancelled(uploadId)) throw new UploadCancelledError(uploadId);
    logOut(`⚠️ [THUMB JPEG FALLBACK] uploadId=${uploadId} | ${err?.message || String(err)} — записываем исходный буфер в ${jpgThumbPath}`);
    await fs.writeFile(jpgThumbPath, coverBuffer);
    return jpgThumbPath;
  } finally {
    await fs.unlink(rawCoverPath).catch(() => {});
  }
}
async function runVideoBackgroundJob(uploadId: string, inputPath: string, tempDir: string, uniqueId: number, originalName: string, videoChatId: string, coverBuffer: Buffer | null) {
  const jobStartMs = Date.now();
  const jobCtrl = getActiveUploadJobsMap().get(uploadId);
  if (jobCtrl) jobCtrl.tempFiles.add(inputPath);
  let convertedVideoPath = "";
  let thumbPath = "";
  let mtprotoClient: TelegramClient | null = null;
  let keepAliveTimer: ReturnType<typeof setInterval> | null = null;
  try {
    assertNotCancelled(uploadId);
    const normalized = await normalizeVideoForWeb(inputPath, originalName, tempDir, uniqueId, uploadId);
    assertNotCancelled(uploadId);
    const finalUploadPath = normalized.filePath;
    if (normalized.isTempConverted) {
      convertedVideoPath = normalized.filePath;
      jobCtrl?.tempFiles.add(convertedVideoPath);
    }
    let lastReportedPct = 0.0001;
    setUploadProgressState(uploadId, { stage: "preparing_telegram", percent: lastReportedPct });
    mtprotoClient = await getMTProtoClient(uploadId);
    assertNotCancelled(uploadId);
    const finalDisplayName = normalized.isTempConverted ? originalName.replace(/\.[^/.]+$/, "") + ".mp4" : originalName;
    if (coverBuffer) {
      thumbPath = await prepareTelegramThumbJpeg(coverBuffer, tempDir, uniqueId, uploadId);
      assertNotCancelled(uploadId);
    }
    const entityStartMs = Date.now();
    mtprotoClient = await ensureMtprotoConnected(mtprotoClient, uploadId);
    const targetEntity = await mtprotoClient.getEntity(videoChatId);
    assertNotCancelled(uploadId);
    logOut(`⏱️ [TIMING MTProto getEntity] uploadId=${uploadId} | ${((Date.now() - entityStartMs) / 1000).toFixed(2)}s`);
    setUploadProgressState(uploadId, { stage: "sending_telegram", percent: lastReportedPct });
    keepAliveTimer = setInterval(() => {
      if (isUploadCancelled(uploadId)) return;
      const cur = getUploadProgressMap().get(uploadId);
      if (!cur || cur.stage !== "sending_telegram") return;
      setUploadProgressState(uploadId, { stage: "sending_telegram", percent: lastReportedPct });
    }, 1000);
    const sendStartMs = Date.now();
    const workers = getMtprotoWorkers();
    let lastMilestonePct = -10;
    let lastProgressAtMs = sendStartMs;
    let uploadedMessage: any = null;
    for (let sendAttempt = 1; sendAttempt <= 3; sendAttempt++) {
      assertNotCancelled(uploadId);
      mtprotoClient = await ensureMtprotoConnected(mtprotoClient, uploadId);
      try {
        uploadedMessage = await mtprotoClient.sendFile(targetEntity, {
          file: finalUploadPath,
          caption: `🎬 ${finalDisplayName}`,
          parseMode: "html",
          thumb: thumbPath || undefined,
          forceDocument: true,
          workers,
          progressCallback: (progress: number) => {
            if (isUploadCancelled(uploadId)) return;
            const rawPct = progress <= 1 ? progress * 100 : progress;
            const nextPct = Math.min(99.9999, Math.max(lastReportedPct, Number(rawPct.toFixed(4))));
            lastReportedPct = nextPct;
            lastProgressAtMs = Date.now();
            setUploadProgressState(uploadId, { stage: "sending_telegram", percent: nextPct });
            const milestone = Math.floor(nextPct / 10) * 10;
            if (milestone >= lastMilestonePct + 10 || nextPct >= 99.9) {
              lastMilestonePct = Math.max(lastMilestonePct, milestone);
              logOut(`📡 [MTPROTO PROGRESS] uploadId=${uploadId} | attempt=${sendAttempt} | workers=${workers} | pct=${nextPct.toFixed(2)}% | +${((lastProgressAtMs - sendStartMs) / 1000).toFixed(1)}s`);
            }
          },
        } as any);
        break;
      } catch (sendErr: any) {
        if (sendErr instanceof UploadCancelledError || isUploadCancelled(uploadId)) throw new UploadCancelledError(uploadId);
        if (sendAttempt < 3 && isMtprotoDisconnectedError(sendErr)) {
          logOut(`⚠️ [MTPROTO SEND RETRY ${sendAttempt}/3] uploadId=${uploadId} | ${sendErr?.message || String(sendErr)}`);
          try { await mtprotoClient.disconnect().catch(() => {}); } catch {}
          mtprotoClient = await getMTProtoClient(uploadId);
          await new Promise((r) => setTimeout(r, 1000 * sendAttempt));
          continue;
        }
        throw sendErr;
      }
    }
    assertNotCancelled(uploadId);
    const nowMs = Date.now();
    const sendElapsedSec = ((nowMs - sendStartMs) / 1000).toFixed(2);
    const postProgressWaitSec = ((nowMs - lastProgressAtMs) / 1000).toFixed(2);
    logOut(`⏱️ [TIMING MTProto sendFile] uploadId=${uploadId} | workers=${workers} | ${sendElapsedSec}s (tailAfterLastProgress=${postProgressWaitSec}s, lastPct=${lastReportedPct.toFixed(2)}%)`);
    if (keepAliveTimer) { clearInterval(keepAliveTimer); keepAliveTimer = null; }
    await mtprotoClient.disconnect().catch(() => {});
    mtprotoClient = null;
    logOut(`📤 [UPLOAD VIDEO] uploadId=${uploadId} | Отправка в Telegram завершена за ${sendElapsedSec}s (bgTotal=${((Date.now() - jobStartMs) / 1000).toFixed(2)}s)`);
    const messageId = uploadedMessage.id;
    const postUrl = `https://t.me/uzbekistonovozi_video/${messageId}`;
    setUploadProgressState(uploadId, {
      stage: "done",
      percent: 100,
      result: { success: true, fileId: postUrl, messageId, telegramMessageId: messageId, url: postUrl, name: finalDisplayName },
    });
  } catch (error: any) {
    if (keepAliveTimer) { clearInterval(keepAliveTimer); keepAliveTimer = null; }
    if (mtprotoClient) await mtprotoClient.disconnect().catch(() => {});
    if (error instanceof UploadCancelledError || isUploadCancelled(uploadId)) {
      setUploadProgressState(uploadId, { stage: "error", percent: 0, detail: "Загрузка отменена пользователем" });
      return;
    }
    const detail = error?.message || String(error || "Ошибка при обработке файла");
    console.error(`🔥 [UPLOAD VIDEO BG ERROR] uploadId=${uploadId} | elapsed=${((Date.now() - jobStartMs) / 1000).toFixed(2)}s | detail=${detail}`, error);
    setUploadProgressState(uploadId, { stage: "error", percent: 0, detail });
  } finally {
    getActiveUploadJobsMap().delete(uploadId);
    await fs.unlink(inputPath).catch(() => {});
    if (convertedVideoPath) await fs.unlink(convertedVideoPath).catch(() => {});
    if (thumbPath) await fs.unlink(thumbPath).catch(() => {});
  }
}
export async function DELETE(request: NextRequest) {
  try {
    const session = await getServerSession(authOptions);
    if (!session || !session.user || !(session.user as any).id) return NextResponse.json({ error: "Требуется авторизация" }, { status: 401 });
    const uploadId = (request.nextUrl.searchParams.get("uploadId") || request.headers.get("x-upload-id") || "").trim();
    if (!uploadId) return NextResponse.json({ error: "Не передан uploadId" }, { status: 400 });
    const res = await cancelUploadJobById(uploadId);
    return NextResponse.json({ success: true, uploadId, found: res.found, cancelled: res.cancelled }, { status: 200 });
  } catch (error: any) {
    return NextResponse.json({ error: error?.message || "Ошибка при отмене загрузки" }, { status: 500 });
  }
}
export async function POST(request: NextRequest) {
  let inputPath = "";
  const uploadId = request.headers.get("x-upload-id") || `up_${Date.now()}`;
  try {
    const session = await getServerSession(authOptions);
    if (!session || !session.user || !(session.user as any).id) return NextResponse.json({ error: "Требуется авторизация" }, { status: 401 });
    setUploadProgressState(uploadId, { stage: "uploading", percent: 0.0001 });
    const formData = await request.formData();
    const file = formData.get("file") as File | null;
    const coverFile = formData.get("cover") as File | null;
    let uploadType = (formData.get("type") as string) || request.headers.get("x-upload-type") || "";
    if (!file) return NextResponse.json({ error: "Файл не передан" }, { status: 400 });
    const headerName = request.headers.get("x-file-name");
    let originalName = file.name || "file";
    if (headerName) { try { originalName = decodeURIComponent(headerName); } catch { originalName = headerName; } }
    if (!uploadType) {
      if (file.type.startsWith("image/") || originalName.match(/\.(jpg|jpeg|png|webp|avif)$/i)) uploadType = "avatar";
      else if (file.type.startsWith("audio/") || originalName.match(/\.(mp3|wav|wma|flac|aac|m4a)$/i)) uploadType = "audio";
      else uploadType = "video";
    }
    if (uploadType === "image" || uploadType === "cover" || uploadType === "avatar" || uploadType === "img") {
      const oldFileId = formData.get("oldFileId") as string | null;
      const buffer = Buffer.from(await file.arrayBuffer());
      const uniqueFileName = `${Date.now()}_${originalName.replace(/\s+/g, "_")}`;
      const mainFolder = process.env.NEXT_PUBLIC_IMAGEKIT_FOLDER || "";
      const folder = (formData.get("folder") as string) || (mainFolder ? `/${mainFolder}/covers` : "/uzbekistonovozi/covers");
      const uploadResponse: any = await imagekit.files.upload({ file: buffer.toString("base64"), fileName: uniqueFileName, folder });
      if (oldFileId && !oldFileId.startsWith("BAACAg")) { try { await imagekit.files.delete(oldFileId); } catch (err) { console.error("Ошибка при удалении старого файла:", err); } }
      setUploadProgressState(uploadId, { stage: "done", percent: 100 });
      return NextResponse.json({ success: true, fileId: uploadResponse.fileId, url: uploadResponse.url, name: uploadResponse.name });
    }
    if (uploadType === "video") {
      const ext = path.extname(originalName).toLowerCase();
      if (!ALLOWED_VIDEO_EXTENSIONS.includes(ext) || !(!file.type || file.type.startsWith("video/") || file.type === "application/octet-stream")) {
        return NextResponse.json({ error: `Неподдерживаемый формат видео (${ext || file.type || "unknown"}). Разрешены: ${ALLOWED_VIDEO_EXTENSIONS.join(", ")}` }, { status: 400 });
      }
      if (typeof file.size === "number" && file.size > MAX_VIDEO_BYTES) {
        return NextResponse.json({ error: `Файл слишком большой (${(file.size / 1024 / 1024).toFixed(1)} МБ). Максимум для Telegram: ${MAX_VIDEO_SIZE_MB} МБ (2 ГБ)` }, { status: 413 });
      }
    }
    const tempDir = os.tmpdir();
    const uniqueId = Date.now();
    inputPath = path.join(tempDir, `input_${uniqueId}_${originalName.replace(/[^a-zA-Z0-9.-]/g, "_")}`);
    const jobCtrl = registerUploadJobControl(uploadId, [inputPath]);
    const writeStartMs = Date.now();
    await pipeline(Readable.fromWeb(file.stream() as any), createWriteStream(inputPath));
    if (jobCtrl.cancelled || isUploadCancelled(uploadId)) {
      await fs.unlink(inputPath).catch(() => {});
      getActiveUploadJobsMap().delete(uploadId);
      return NextResponse.json({ success: false, cancelled: true, uploadId }, { status: 200 });
    }
    logOut(`⏱️ [TIMING temp write] uploadId=${uploadId} | ${((Date.now() - writeStartMs) / 1000).toFixed(2)}s`);
    const actualStat = await fs.stat(inputPath);
    if (uploadType === "video" && actualStat.size > MAX_VIDEO_BYTES) {
      getActiveUploadJobsMap().delete(uploadId);
      await fs.unlink(inputPath).catch(() => {});
      return NextResponse.json({ error: `Файл слишком большой (${(actualStat.size / 1024 / 1024).toFixed(1)} МБ). Максимум для Telegram: ${MAX_VIDEO_SIZE_MB} МБ (2 ГБ)` }, { status: 413 });
    }
    const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
    const privateChatId = process.env.TELEGRAM_STORAGE_CHAT_ID;
    const videoChatId = process.env.TELEGRAM_VIDEO_CHAT_ID || process.env.TELEGRAM_VIDEO_CHANNEL_ID || "@uzbekistonovozi_video";
    if (uploadType === "audio") {
      getActiveUploadJobsMap().delete(uploadId);
      if (!BOT_TOKEN || !privateChatId) { await fs.unlink(inputPath).catch(() => {}); return NextResponse.json({ error: "Не настроены параметры для аудио" }, { status: 500 }); }
      setUploadProgressState(uploadId, { stage: "sending_telegram", percent: 0.25 });
      const tgFormData = new globalThis.FormData();
      tgFormData.append("chat_id", privateChatId);
      const blob = await new Response(Readable.toWeb(createReadStream(inputPath)) as any).blob();
      tgFormData.append("document", blob, originalName);
      tgFormData.append("caption", `🎵 ${originalName}`);
      tgFormData.append("parse_mode", "HTML");
      if (coverFile) tgFormData.append("thumbnail", new Blob([await coverFile.arrayBuffer()], { type: coverFile.type || "image/jpeg" }), "cover.jpg");
      const response = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendDocument`, { method: "POST", body: tgFormData });
      await fs.unlink(inputPath).catch(() => {});
      const responseText = await response.text();
      const data = responseText ? JSON.parse(responseText) : {};
      const uploadedFile = response.ok && data?.result ? (data.result.document || data.result.audio) : null;
      if (uploadedFile && uploadedFile.file_id) {
        setUploadProgressState(uploadId, { stage: "done", percent: 100 });
        return NextResponse.json({ success: true, fileId: uploadedFile.file_id, messageId: data.result.message_id, url: `/api/tracks/stream/${uploadedFile.file_id}`, name: originalName });
      }
      return NextResponse.json({ error: data.description || "Ошибка загрузки аудио" }, { status: 500 });
    }
    if (uploadType === "video") {
      const coverBuffer = coverFile ? Buffer.from(await coverFile.arrayBuffer()) : null;
      const isDirectMp4 = path.extname(originalName).toLowerCase() === ".mp4";
      setUploadProgressState(uploadId, { stage: isDirectMp4 ? "preparing_telegram" : "converting", percent: 0.0001 });
      void runVideoBackgroundJob(uploadId, inputPath, tempDir, uniqueId, originalName, videoChatId, coverBuffer);
      return NextResponse.json({ success: true, queued: true, uploadId }, { status: 202 });
    }
    getActiveUploadJobsMap().delete(uploadId);
    await fs.unlink(inputPath).catch(() => {});
    return NextResponse.json({ error: "Неизвестный тип файла" }, { status: 400 });
  } catch (error: any) {
    getActiveUploadJobsMap().delete(uploadId);
    if (inputPath) await fs.unlink(inputPath).catch(() => {});
    if (error instanceof UploadCancelledError || isUploadCancelled(uploadId) || isClientDisconnectError(error)) {
      logOut(`🔌 [UPLOAD ABORTED/DISCONNECTED] uploadId=${uploadId} | ${error?.code || error?.message || "aborted"}`);
      return NextResponse.json({ success: false, cancelled: true, uploadId }, { status: 200 });
    }
    const detail = error?.message || String(error || "Ошибка при обработке файла");
    setUploadProgressState(uploadId, { stage: "error", percent: 0, detail });
    console.error(`🔥 [UPLOAD ERROR] uploadId=${uploadId} | detail=${detail}`, error);
    return NextResponse.json({ error: detail }, { status: 500 });
  }
}