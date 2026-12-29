"use server";
import mongoose, { Types } from "mongoose";
import { dbConnect } from "@/lib/mongoose";
import { Track, type MediaAccessMode } from "@/models/Track";
import User from "@/models/User";
import { revalidatePath } from "next/cache";
import ImageKit from "@imagekit/nodejs";
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/auth.config";
import { normalizePreviewPercent } from "@/lib/mediaPreview";
const imagekit = new ImageKit({ privateKey: process.env.IMAGEKIT_PRIVATE_KEY || "dummy_key" });
const DAY_MS = 24 * 60 * 60 * 1000;
const MediaPurchaseModel = mongoose.models.MediaPurchase;
interface CreateTrackInput { title: string; singer: string; genre: string; contentType?: "music" | "song"; durationSec?: number; accessMode?: MediaAccessMode; previewPercent?: number; previewFileId?: string | null; previewMessageId?: number; downloadPrice?: number; paymentId?: string; isPaid?: boolean; audioUrl: string; audioFileId?: string; telegramMessageId?: number; telegramChatId?: string; cover: string; coverFileId?: string; authorId: string; }
interface UpdateTrackInput { trackId: string; title?: string; singer?: string; genre?: string; contentType?: "music" | "song"; durationSec?: number; accessMode?: MediaAccessMode; previewPercent?: number; previewFileId?: string | null; previewMessageId?: number; downloadPrice?: number; paymentId?: string; audioUrl?: string; audioFileId?: string; telegramMessageId?: number; telegramChatId?: string; cover?: string; coverFileId?: string; }
function resolveTrackChatId(explicitChatId?: string): string {
  return explicitChatId || process.env.TELEGRAM_TRACK_CHAT_ID || process.env.TELEGRAM_STORAGE_CHAT_ID || "@uzbekistonovozi_track";
}
function resolveDownloadPrice(rawPrice?: number): number {
  const envVal = Number(process.env.NEXT_PUBLIC_TRACK_DOWNLOAD_PRICE || 5000);
  const defaultPrice = Number.isFinite(envVal) && envVal >= 0 ? Math.round(envVal) : 5000;
  return rawPrice !== undefined && Number.isFinite(Number(rawPrice)) && Number(rawPrice) >= 0 ? Math.round(Number(rawPrice)) : defaultPrice;
}
function getUnlimitedIds(): string[] {
  return String(process.env.UNLIMITED_USER_IDS || "").split(",").map((id) => id.trim()).filter(Boolean);
}
function isUnlimitedUser(userDoc: any, userId: string): boolean {
  if (!userDoc && !userId) return false;
  if (userDoc?.role === "admin" || userDoc?.isAdmin === true) return true;
  const idStr = String(userId || userDoc?._id || "");
  return Boolean(idStr && getUnlimitedIds().includes(idStr));
}
export async function createTrackAction(data: CreateTrackInput) {
  try {
    await dbConnect();
    if (!data.title || !data.audioUrl || !data.authorId) return { success: false, errorCode: "FIELD_REQUIRED" };
    const user = await User.findById(data.authorId);
    if (!user) return { success: false, errorCode: "USER_NOT_FOUND" };
    const unlimited = isUnlimitedUser(user, String(data.authorId));
    const paidFlag = Boolean(unlimited || data.isPaid || data.paymentId);
    const expiresAt = paidFlag ? new Date(Date.now() + (unlimited ? 365 : 30) * DAY_MS) : null;
    const fixedAudioUrl = data.audioUrl.includes("/api/videos/stream/") ? data.audioUrl.replace("/api/videos/stream/", "/api/tracks/stream/") : data.audioUrl;
    const accessMode: MediaAccessMode = data.accessMode === "paid_download" ? "paid_download" : "promo";
    const previewPercent = normalizePreviewPercent(data.previewPercent);
    const newTrack = new Track({
      title: data.title, singer: data.singer || "Номаълум ижрочи", genre: data.genre || "Pop", contentType: data.contentType || "song",
      durationSec: Number(data.durationSec) || 0, accessMode, previewPercent, previewFileId: accessMode === "paid_download" ? (data.previewFileId || null) : null, previewMessageId: accessMode === "paid_download" ? data.previewMessageId : undefined,
      downloadPrice: resolveDownloadPrice(data.downloadPrice), paymentId: data.paymentId || undefined, audioUrl: fixedAudioUrl,
      audioFileId: data.audioFileId || "", telegramMessageId: data.telegramMessageId || undefined, telegramChatId: resolveTrackChatId(data.telegramChatId),
      cover: data.cover || "/default-cover.webp", coverFileId: data.coverFileId || "", authorId: data.authorId,
      status: paidFlag ? "ACTIVE" : "EXPIRED", expiresAt, isPaid: paidFlag, isPaidActive: paidFlag, plays: 0, downloadsCount: 0,
    });
    await newTrack.save();
    revalidatePath("/tracks");
    revalidatePath("/catalogMusic");
    revalidatePath("/catalogSongs");
    revalidatePath("/dashboard");
    return { success: true, trackId: newTrack._id.toString(), messageCode: "TRACK_CREATED_SUCCESS" };
  } catch (error: any) {
    console.error("Трек яратишда хатолик:", error);
    return { success: false, errorCode: "SERVER_ERROR" };
  }
}
export async function updateTrackAction(data: UpdateTrackInput) {
  try {
    await dbConnect();
    if (!data.trackId) return { success: false, errorCode: "TRACK_ID_REQUIRED" };
    const TrackModel: any = Track;
    const track = await TrackModel.findById(data.trackId);
    if (!track) return { success: false, errorCode: "TRACK_NOT_FOUND" };
    if (data.coverFileId && track.coverFileId && data.coverFileId !== track.coverFileId) {
      try { await imagekit.files.delete(track.coverFileId); } catch (err) { console.warn("Не удалось удалить старую обложку трека из ImageKit:", err); }
    }
    const rawAudioUrl = data.audioUrl !== undefined ? data.audioUrl : track.audioUrl;
    const fixedAudioUrl = rawAudioUrl && rawAudioUrl.includes("/api/videos/stream/") ? rawAudioUrl.replace("/api/videos/stream/", "/api/tracks/stream/") : rawAudioUrl;
    const updateFields: any = {};
    if (data.title !== undefined) updateFields.title = data.title;
    if (data.singer !== undefined) updateFields.singer = data.singer;
    if (data.genre !== undefined) updateFields.genre = data.genre;
    if (data.contentType !== undefined) updateFields.contentType = data.contentType;
    if (data.durationSec !== undefined) updateFields.durationSec = Math.max(0, Math.round(Number(data.durationSec) || 0));
    if (data.accessMode !== undefined) updateFields.accessMode = data.accessMode === "paid_download" ? "paid_download" : "promo";
    if (data.previewPercent !== undefined) updateFields.previewPercent = normalizePreviewPercent(data.previewPercent);
    if (updateFields.accessMode === "promo") { updateFields.previewFileId = null; updateFields.previewMessageId = undefined; }
    else if (data.previewFileId !== undefined) { updateFields.previewFileId = data.previewFileId; if (data.previewMessageId !== undefined) updateFields.previewMessageId = data.previewMessageId; }
    else if (updateFields.previewPercent !== undefined && updateFields.previewPercent !== track.previewPercent) { updateFields.previewFileId = null; updateFields.previewMessageId = undefined; }
    if (data.downloadPrice !== undefined) updateFields.downloadPrice = resolveDownloadPrice(data.downloadPrice);
    if (data.paymentId !== undefined) updateFields.paymentId = data.paymentId;
    if (fixedAudioUrl !== undefined) updateFields.audioUrl = fixedAudioUrl;
    if (data.audioFileId !== undefined) updateFields.audioFileId = data.audioFileId;
    if (data.telegramMessageId !== undefined) updateFields.telegramMessageId = data.telegramMessageId;
    if (data.telegramChatId !== undefined) updateFields.telegramChatId = resolveTrackChatId(data.telegramChatId);
    if (data.cover !== undefined) updateFields.cover = data.cover;
    if (data.coverFileId !== undefined) updateFields.coverFileId = data.coverFileId;
    const updatedTrack = await TrackModel.findByIdAndUpdate(data.trackId, { $set: updateFields }, { new: true });
    revalidatePath("/tracks");
    revalidatePath("/catalogMusic");
    revalidatePath("/catalogSongs");
    revalidatePath("/dashboard");
    return { success: true, trackId: updatedTrack._id.toString(), messageCode: "TRACK_UPDATED_SUCCESS" };
  } catch (error: any) {
    console.error("Трекни янгилашда хатолик:", error);
    return { success: false, errorCode: "SERVER_ERROR" };
  }
}
export async function checkTrackDownloadAccessAction(trackId: string): Promise<{ allowed: boolean; reason?: "UNAUTHORIZED" | "NOT_FOUND" | "PAYMENT_REQUIRED" }> {
  try {
    if (!trackId || !Types.ObjectId.isValid(trackId)) return { allowed: false, reason: "NOT_FOUND" };
    await dbConnect();
    const track: any = await (Track as any).findById(trackId).lean();
    if (!track) return { allowed: false, reason: "NOT_FOUND" };
    if ((track.accessMode || "promo") === "promo") return { allowed: true };
    const session = await getServerSession(authOptions);
    const userId = String((session?.user as any)?.id || (session?.user as any)?._id || "");
    if (!userId) return { allowed: false, reason: "UNAUTHORIZED" };
    const user: any = await (User as any).findById(userId).lean();
    if (!user) return { allowed: false, reason: "NOT_FOUND" };
    const authorId = String(track.authorId?._id || track.authorId || track.userId || "");
    const authorUser = authorId ? (authorId === userId ? user : await (User as any).findById(authorId).lean().catch(() => null)) : null;
    if (isUnlimitedUser(user, userId) || isUnlimitedUser(authorUser, authorId) || (authorId && authorId === userId)) return { allowed: true };
    const purchasedList: any[] = user.purchasedTracks || [];
    const hasPurchasedInUser = purchasedList.some((pid: any) => pid?.toString() === trackId.toString());
    if (hasPurchasedInUser) return { allowed: true };
    if (MediaPurchaseModel) {
      const paidTx = await (MediaPurchaseModel as any).findOne({ userId: new Types.ObjectId(userId), mediaType: "track", mediaId: new Types.ObjectId(trackId), status: "PAID" }).select("_id").lean();
      if (paidTx) return { allowed: true };
    }
    return { allowed: false, reason: "PAYMENT_REQUIRED" };
  } catch {
    return { allowed: false, reason: "PAYMENT_REQUIRED" };
  }
}