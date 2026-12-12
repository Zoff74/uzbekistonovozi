"use server";
import { Types } from "mongoose";
import { dbConnect } from "@/lib/mongoose";
import { Track } from "@/models/Track";
import { Video } from "@/models/Video";
import User from "@/models/User";
import { revalidatePath } from "next/cache";

export type MediaKind = "track" | "video";
export type PlacementTariffKind = "initial" | "daily" | "monthly";

const DAY_MS = 24 * 60 * 60 * 1000;
const WARNING_WINDOW_MS = 3 * DAY_MS;
const REMINDERS_PER_DAY = 4;
const REMINDER_START_HOUR = 8;
const REMINDER_END_HOUR = 20;
const REMINDER_STEP_HOURS = (REMINDER_END_HOUR - REMINDER_START_HOUR) / (REMINDERS_PER_DAY - 1);
const TASHKENT_TZ = "Asia/Tashkent";

export interface MediaTariffConfig { mediaType: MediaKind; initialPrice: number; dailyPrice: number; monthlyPrice: number; downloadPrice: number; dailyDays: number; monthlyDays: number; warningDaysBeforeLock: number; remindersPerDay: number; reminderHours: number[]; }
export interface DownloadRevenueSplit { placementActive: boolean; recipient: "author" | "platform"; authorSharePercent: 100 | 0; platformSharePercent: 0 | 100; authorEarnedAmount: number; platformEarnedAmount: number; }

function parsePositiveInt(raw: unknown, fallback: number): number {
  const num = Number(raw);
  return Number.isFinite(num) && num >= 0 ? Math.round(num) : fallback;
}
function escapeHtml(value: unknown): string {
  return String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
function getUnlimitedIdSet(): Set<string> {
  const raw = process.env.UNLIMITED_USER_IDS || process.env.NEXT_PUBLIC_UNLIMITED_USER_IDS || "";
  return new Set(raw.split(",").map((s) => s.trim()).filter(Boolean));
}
function isExemptFromExpiry(userDoc: any, userId: string): boolean {
  if (userDoc?.role === "admin" || userDoc?.isAdmin === true) return true;
  const idStr = String(userId || userDoc?._id || "").trim();
  return Boolean(idStr && getUnlimitedIdSet().has(idStr));
}
function getTashkentClock(nowMs: number = Date.now()): { dateKey: string; hour: number; minute: number } {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: TASHKENT_TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(new Date(nowMs));
  const map: Record<string, string> = {};
  for (const p of parts) map[p.type] = p.value;
  return { dateKey: `${map.year}-${map.month}-${map.day}`, hour: Number(map.hour || 0) % 24, minute: Number(map.minute || 0) };
}
export function getActiveReminderSlotKey(nowMs: number = Date.now()): string | null {
  const { dateKey, hour } = getTashkentClock(nowMs);
  if (hour < REMINDER_START_HOUR || hour > REMINDER_END_HOUR) return null;
  const slotIndex = Math.min(REMINDERS_PER_DAY - 1, Math.floor((hour - REMINDER_START_HOUR) / REMINDER_STEP_HOURS));
  return `${dateKey}:slot_${slotIndex}`;
}
export async function getMediaTariffConfig(mediaType: MediaKind): Promise<MediaTariffConfig> {
  const reminderHours = [8, 12, 16, 20];
  if (mediaType === "video") {
    return { mediaType: "video", initialPrice: parsePositiveInt(process.env.NEXT_PUBLIC_VIDEO_PRICE_INITIAL ?? process.env.NEXT_PUBLIC_PRICE_INITIAL_FEE, 15000), dailyPrice: parsePositiveInt(process.env.NEXT_PUBLIC_VIDEO_PRICE_DAILY, 1500), monthlyPrice: parsePositiveInt(process.env.NEXT_PUBLIC_VIDEO_PRICE_MONTHLY, 40000), downloadPrice: parsePositiveInt(process.env.NEXT_PUBLIC_VIDEO_DOWNLOAD_PRICE, 10000), dailyDays: 1, monthlyDays: 30, warningDaysBeforeLock: 3, remindersPerDay: REMINDERS_PER_DAY, reminderHours };
  }
  return { mediaType: "track", initialPrice: parsePositiveInt(process.env.NEXT_PUBLIC_TRACK_PRICE_INITIAL ?? process.env.NEXT_PUBLIC_PRICE_INITIAL_FEE, 10000), dailyPrice: parsePositiveInt(process.env.NEXT_PUBLIC_TRACK_PRICE_DAILY, 1000), monthlyPrice: parsePositiveInt(process.env.NEXT_PUBLIC_TRACK_PRICE_MONTHLY, 25000), downloadPrice: parsePositiveInt(process.env.NEXT_PUBLIC_TRACK_DOWNLOAD_PRICE, 5000), dailyDays: 1, monthlyDays: 30, warningDaysBeforeLock: 3, remindersPerDay: REMINDERS_PER_DAY, reminderHours };
}
export async function getTariffPriceAndDays(mediaType: MediaKind, tariff: PlacementTariffKind): Promise<{ price: number; days: number }> {
  const cfg = await getMediaTariffConfig(mediaType);
  if (tariff === "daily") return { price: cfg.dailyPrice, days: cfg.dailyDays };
  if (tariff === "monthly") return { price: cfg.monthlyPrice, days: cfg.monthlyDays };
  return { price: cfg.initialPrice, days: cfg.monthlyDays };
}
export function computeNextExpiresAt(currentExpiresAt: unknown, addDays: number, nowMs: number = Date.now()): Date {
  const safeDays = Math.max(1, Math.round(Number(addDays) || 1));
  const currentMs = currentExpiresAt ? new Date(currentExpiresAt as any).getTime() : 0;
  const baseMs = Number.isFinite(currentMs) && currentMs > nowMs ? currentMs : nowMs;
  return new Date(baseMs + safeDays * DAY_MS);
}
export function isPlacementActiveForDoc(mediaDoc: any, authorDoc?: any, nowMs: number = Date.now()): boolean {
  if (!mediaDoc) return false;
  const authorId = String(mediaDoc?.authorId?._id || mediaDoc?.authorId || mediaDoc?.author?._id || mediaDoc?.author || mediaDoc?.userId || "").trim();
  if (isExemptFromExpiry(authorDoc, authorId)) return true;
  if (mediaDoc.status === "EXPIRED") return false;
  if (mediaDoc.isPaidActive !== true && mediaDoc.isPaid !== true) return false;
  const expMs = mediaDoc.expiresAt ? new Date(mediaDoc.expiresAt).getTime() : 0;
  return Number.isFinite(expMs) && expMs > nowMs;
}
export async function resolveDownloadRevenueSplit(params: { mediaDoc: any; authorDoc?: any; totalAmount: number; nowMs?: number }): Promise<DownloadRevenueSplit> {
  const cleanAmount = Math.max(0, Math.round(Number(params.totalAmount) || 0));
  const placementActive = isPlacementActiveForDoc(params.mediaDoc, params.authorDoc, params.nowMs ?? Date.now());
  return placementActive
    ? { placementActive: true, recipient: "author", authorSharePercent: 100, platformSharePercent: 0, authorEarnedAmount: cleanAmount, platformEarnedAmount: 0 }
    : { placementActive: false, recipient: "platform", authorSharePercent: 0, platformSharePercent: 100, authorEarnedAmount: 0, platformEarnedAmount: cleanAmount };
}
export function isWithinExpiryWarningWindow(expiresAt: unknown, nowMs: number = Date.now()): boolean {
  if (!expiresAt) return false;
  const expMs = new Date(expiresAt as any).getTime();
  if (!Number.isFinite(expMs) || expMs <= nowMs) return false;
  return expMs - nowMs <= WARNING_WINDOW_MS;
}
async function sendExpiryWarningToAuthor(params: { chatId: string; mediaType: MediaKind; title: string; singer: string; expiresAt: Date; dailyPrice: number; monthlyPrice: number }): Promise<boolean> {
  const botToken = String(process.env.TELEGRAM_BOT_TOKEN || "").trim();
  const chatId = String(params.chatId || "").trim();
  if (!botToken || !chatId || ["null", "undefined", ""].includes(chatId)) return false;
  const isVideo = params.mediaType === "video";
  const mediaLabel = isVideo ? "видео / клип" : "трек";
  const playbackNote = isVideo ? "просмотр видео останется открытым" : "прослушивание трека останется открытым";
  const itemName = [params.singer, params.title].filter(Boolean).join(" — ") || "Материал";
  const expiresFormatted = params.expiresAt.toLocaleString("ru-RU", { timeZone: TASHKENT_TZ });
  const text = ["⚠️ <b>Истекает срок оплаченного размещения</b>", `📌 Тип: <b>${escapeHtml(mediaLabel)}</b>`, `🎵 Материал: <b>${escapeHtml(itemName)}</b>`, `⏳ Срок действия: <b>${escapeHtml(expiresFormatted)}</b>`, `ℹ️ После окончания срока контакты скроются, а доход от скачиваний будет поступать платформе (${escapeHtml(playbackNote)}).`, `💳 Продлите размещение заранее: от <b>${escapeHtml(params.dailyPrice.toLocaleString())} сум</b>/сутки или <b>${escapeHtml(params.monthlyPrice.toLocaleString())} сум</b>/мес.`].join("\n");
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chat_id: chatId, text, parse_mode: "HTML", link_preview_options: { is_disabled: true } }), signal: controller.signal });
    return Boolean(res?.ok);
  } catch {
    return false;
  } finally {
    clearTimeout(timeoutId);
  }
}
export async function processExpiryRemindersAction(nowMs: number = Date.now()): Promise<{ success: boolean; slotKey: string | null; sentTracks: number; sentVideos: number }> {
  const slotKey = getActiveReminderSlotKey(nowMs);
  if (!slotKey) return { success: true, slotKey: null, sentTracks: 0, sentVideos: 0 };
  await dbConnect();
  const now = new Date(nowMs);
  const warningLimit = new Date(nowMs + WARNING_WINDOW_MS);
  const [trackCfg, videoCfg] = await Promise.all([getMediaTariffConfig("track"), getMediaTariffConfig("video")]);
  const reminderFilter = { expiresAt: { $gt: now, $lte: warningLimit }, expiryReminderSlotKey: { $ne: slotKey } };
  const [candidateTracks, candidateVideos] = await Promise.all([(Track as any).find(reminderFilter).lean(), (Video as any).find(reminderFilter).lean()]);
  const authorIds = Array.from(new Set([...candidateTracks, ...candidateVideos].map((doc: any) => String(doc?.authorId?._id || doc?.authorId || doc?.userId || "").trim()).filter((id) => Types.ObjectId.isValid(id)))).map((id) => new Types.ObjectId(id));
  const authors = authorIds.length > 0 ? await (User as any).find({ _id: { $in: authorIds } }).select("_id telegramChatId role isAdmin").lean() : [];
  const authorMap = new Map<string, any>(authors.map((u: any) => [String(u._id), u]));

  let sentTracks = 0;
  for (const doc of candidateTracks) {
    const aid = String(doc?.authorId?._id || doc?.authorId || doc?.userId || "").trim();
    const author = authorMap.get(aid);
    if (isExemptFromExpiry(author, aid)) continue;
    const chatId = String(author?.telegramChatId || "").trim();
    if (!chatId) continue;
    const ok = await sendExpiryWarningToAuthor({ chatId, mediaType: "track", title: String(doc.title || ""), singer: String(doc.singer || ""), expiresAt: new Date(doc.expiresAt), dailyPrice: trackCfg.dailyPrice, monthlyPrice: trackCfg.monthlyPrice });
    if (ok) { await (Track as any).updateOne({ _id: doc._id }, { $set: { expiryReminderSentAt: now, expiryReminderSlotKey: slotKey }, $inc: { expiryReminderCount: 1 } }); sentTracks += 1; }
  }

  let sentVideos = 0;
  for (const doc of candidateVideos) {
    const aid = String(doc?.authorId?._id || doc?.authorId || doc?.userId || "").trim();
    const author = authorMap.get(aid);
    if (isExemptFromExpiry(author, aid)) continue;
    const chatId = String(author?.telegramChatId || "").trim();
    if (!chatId) continue;
    const ok = await sendExpiryWarningToAuthor({ chatId, mediaType: "video", title: String(doc.title || ""), singer: String(doc.singer || ""), expiresAt: new Date(doc.expiresAt), dailyPrice: videoCfg.dailyPrice, monthlyPrice: videoCfg.monthlyPrice });
    if (ok) { await (Video as any).updateOne({ _id: doc._id }, { $set: { expiryReminderSentAt: now, expiryReminderSlotKey: slotKey }, $inc: { expiryReminderCount: 1 } }); sentVideos += 1; }
  }
  return { success: true, slotKey, sentTracks, sentVideos };
}
export async function applyPlacementTariffAction(params: { userId: string; mediaType: MediaKind; mediaId: string; tariff: PlacementTariffKind; amount?: number; paymentId?: string; verifiedPayment?: boolean }) {
  try {
    if (!params.verifiedPayment) return { success: false, errorCode: "PAYMENT_NOT_VERIFIED" };
    if (!Types.ObjectId.isValid(params.userId) || !Types.ObjectId.isValid(params.mediaId)) return { success: false, errorCode: "INVALID_ID" };
    if (params.mediaType !== "track" && params.mediaType !== "video") return { success: false, errorCode: "INVALID_MEDIA_TYPE" };
    if (!["initial", "daily", "monthly"].includes(params.tariff)) return { success: false, errorCode: "INVALID_TARIFF" };
    await dbConnect();
    const TargetModel: any = params.mediaType === "video" ? Video : Track;
    const [user, doc] = await Promise.all([(User as any).findById(params.userId).select("_id role isAdmin").lean(), TargetModel.findById(params.mediaId)]);
    if (!user || !doc) return { success: false, errorCode: "NOT_FOUND" };
    const { price, days } = await getTariffPriceAndDays(params.mediaType, params.tariff);
    const paidAmount = params.amount !== undefined && Number.isFinite(Number(params.amount)) ? Math.round(Number(params.amount)) : price;
    if (paidAmount < price) return { success: false, errorCode: "INSUFFICIENT_AMOUNT", requiredAmount: price };
    const nextExpiresAt = computeNextExpiresAt(doc.expiresAt, days);
    doc.expiresAt = nextExpiresAt;
    doc.isPaid = true;
    doc.isPaidActive = true;
    doc.status = "ACTIVE";
    doc.expiryReminderSentAt = null;
    doc.expiryReminderSlotKey = null;
    if (params.paymentId) doc.paymentId = String(params.paymentId).trim();
    await doc.save();
    revalidatePath("/dashboard");
    revalidatePath("/dashboard/profile");
    revalidatePath(params.mediaType === "video" ? "/videos" : "/tracks");
    revalidatePath(params.mediaType === "video" ? "/catalogVideos" : "/catalogSongs");
    return { success: true, mediaType: params.mediaType, mediaId: String(doc._id), tariff: params.tariff, amount: paidAmount, addedDays: days, expiresAt: nextExpiresAt.toISOString() };
  } catch (error) {
    console.error("[APPLY PLACEMENT TARIFF ERROR]:", error);
    return { success: false, errorCode: "SERVER_ERROR" };
  }
}