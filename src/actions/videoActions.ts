"use server";
import mongoose, { Types } from "mongoose";
import { dbConnect } from "@/lib/mongoose";
import { Video, type MediaAccessMode } from "@/models/Video";
import Category, { slugifyCategory } from "@/models/Category";
import User from "@/models/User";
import { revalidatePath } from "next/cache";
import ImageKit from "@imagekit/nodejs";
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/auth.config";
import { normalizePreviewPercent } from "@/lib/mediaPreview";
const imagekit = new ImageKit({ privateKey: process.env.IMAGEKIT_PRIVATE_KEY || "dummy_key" });
const DAY_MS = 24 * 60 * 60 * 1000;
const MediaPurchaseModel = mongoose.models.MediaPurchase;
interface CreateVideoInput { title: string; singer: string; genre?: string; categoryId?: string; categorySlug?: string; duration?: string; durationSec?: number; accessMode?: MediaAccessMode; previewPercent?: number; previewFileId?: string | null; previewMessageId?: number; downloadPrice?: number; paymentId?: string; isPaid?: boolean; cover: string; coverFileId?: string; authorId: string; telegramUrl: string; }
interface UpdateVideoInput { videoId: string; title?: string; singer?: string; genre?: string; categoryId?: string; categorySlug?: string; duration?: string; durationSec?: number; accessMode?: MediaAccessMode; previewPercent?: number; previewFileId?: string | null; previewMessageId?: number; downloadPrice?: number; paymentId?: string; telegramUrl?: string; cover?: string; coverFileId?: string; }
function resolveVideoDownloadPrice(rawPrice?: number): number {
  const defaultPrice = Number(process.env.NEXT_PUBLIC_VIDEO_DOWNLOAD_PRICE || 10000);
  const fallback = Number.isFinite(defaultPrice) && defaultPrice >= 0 ? Math.round(defaultPrice) : 10000;
  return rawPrice !== undefined && Number.isFinite(Number(rawPrice)) && Number(rawPrice) >= 0 ? Math.round(Number(rawPrice)) : fallback;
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
async function resolveCategoryObjectId(params: { categoryId?: string; categorySlug?: string; genre?: string }): Promise<mongoose.Types.ObjectId | null> {
  if (params.categoryId && mongoose.Types.ObjectId.isValid(params.categoryId)) {
    const foundById = await Category.findById(params.categoryId).select("_id").lean();
    if (foundById?._id) return foundById._id as mongoose.Types.ObjectId;
  }
  const slugCandidate = slugifyCategory(params.categorySlug || params.genre || "");
  if (slugCandidate) {
    const foundBySlug = await Category.findOne({ slug: slugCandidate }).select("_id").lean();
    if (foundBySlug?._id) return foundBySlug._id as mongoose.Types.ObjectId;
  }
  const cleanGenre = String(params.genre || "").trim();
  if (cleanGenre) {
    const escaped = cleanGenre.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const foundByName = await Category.findOne({ name: new RegExp(`^${escaped}$`, "i") }).select("_id").lean();
    if (foundByName?._id) return foundByName._id as mongoose.Types.ObjectId;
  }
  return null;
}
export async function createVideoAction(data: CreateVideoInput) {
  try {
    await dbConnect();
    const { title, singer, genre, categoryId, categorySlug, duration, durationSec, accessMode: rawAccessMode, previewPercent: rawPreviewPercent, previewFileId, previewMessageId, downloadPrice, paymentId, isPaid, cover, coverFileId, authorId, telegramUrl } = data;
    if (!title || !authorId || !telegramUrl) return { success: false, errorCode: "FIELD_REQUIRED" };
    const user = await User.findById(authorId);
    if (!user) return { success: false, errorCode: "USER_NOT_FOUND" };
    const unlimited = isUnlimitedUser(user, String(authorId));
    const paidFlag = Boolean(unlimited || isPaid || paymentId);
    const expiresAt = paidFlag ? new Date(Date.now() + (unlimited ? 365 : 30) * DAY_MS) : null;
    const resolvedCategoryId = await resolveCategoryObjectId({ categoryId, categorySlug, genre });
    const accessMode: MediaAccessMode = rawAccessMode === "paid_download" ? "paid_download" : "promo";
    const previewPercent = normalizePreviewPercent(rawPreviewPercent);
    const newVideo = new Video({
      title, singer: singer || "Номаълум ижрочи", genre: genre || "Clip", categoryId: resolvedCategoryId, duration: duration || "3:45", durationSec: Number(durationSec) || 0,
      accessMode, previewPercent, previewFileId: accessMode === "paid_download" ? (previewFileId || null) : null, previewMessageId: accessMode === "paid_download" ? previewMessageId : undefined,
      downloadPrice: resolveVideoDownloadPrice(downloadPrice), paymentId: paymentId || undefined, telegramUrl, videoUrl: telegramUrl,
      cover: cover || "/default-cover.webp", coverFileId: coverFileId || "", authorId, status: paidFlag ? "ACTIVE" : "EXPIRED",
      expiresAt, isPaid: paidFlag, isPaidActive: paidFlag, views: 0, downloadsCount: 0,
    });
    await newVideo.save();
    revalidatePath("/videos");
    revalidatePath("/catalogVideos");
    revalidatePath("/dashboard");
    return { success: true, videoId: newVideo._id.toString(), messageCode: "VIDEO_CREATED_SUCCESS" };
  } catch (error: any) {
    console.error("Видео яратишда хатолик:", error);
    return { success: false, errorCode: "SERVER_ERROR" };
  }
}
export async function updateVideoAction(data: UpdateVideoInput) {
  try {
    await dbConnect();
    if (!data.videoId) return { success: false, errorCode: "VIDEO_ID_REQUIRED" };
    const VideoModel: any = Video;
    const video = await VideoModel.findById(data.videoId);
    if (!video) return { success: false, errorCode: "VIDEO_NOT_FOUND" };
    if (data.coverFileId && video.coverFileId && data.coverFileId !== video.coverFileId) {
      try { await imagekit.files.delete(video.coverFileId); } catch (err) { console.warn("Не удалось удалить старую обложку клипа из ImageKit:", err); }
    }
    const updateFields: any = {};
    if (data.title !== undefined) updateFields.title = data.title;
    if (data.singer !== undefined) updateFields.singer = data.singer;
    if (data.genre !== undefined) updateFields.genre = data.genre;
    if (data.duration !== undefined) updateFields.duration = data.duration;
    if (data.durationSec !== undefined) updateFields.durationSec = Math.max(0, Math.round(Number(data.durationSec) || 0));
    if (data.accessMode !== undefined) updateFields.accessMode = data.accessMode === "paid_download" ? "paid_download" : "promo";
    if (data.previewPercent !== undefined) updateFields.previewPercent = normalizePreviewPercent(data.previewPercent);
    if (updateFields.accessMode === "promo") { updateFields.previewFileId = null; updateFields.previewMessageId = undefined; }
    else if (data.previewFileId !== undefined) { updateFields.previewFileId = data.previewFileId; if (data.previewMessageId !== undefined) updateFields.previewMessageId = data.previewMessageId; }
    else if (updateFields.previewPercent !== undefined && updateFields.previewPercent !== video.previewPercent) { updateFields.previewFileId = null; updateFields.previewMessageId = undefined; }
    if (data.downloadPrice !== undefined) updateFields.downloadPrice = resolveVideoDownloadPrice(data.downloadPrice);
    if (data.paymentId !== undefined) updateFields.paymentId = data.paymentId;
    if (data.telegramUrl !== undefined) { updateFields.telegramUrl = data.telegramUrl; updateFields.videoUrl = data.telegramUrl; }
    if (data.cover !== undefined) updateFields.cover = data.cover;
    if (data.coverFileId !== undefined) updateFields.coverFileId = data.coverFileId;
    if (data.categoryId !== undefined || data.categorySlug !== undefined || data.genre !== undefined) {
      const resolvedCategoryId = await resolveCategoryObjectId({ categoryId: data.categoryId, categorySlug: data.categorySlug, genre: data.genre !== undefined ? data.genre : video.genre });
      if (resolvedCategoryId) updateFields.categoryId = resolvedCategoryId;
    }
    const updatedVideo = await VideoModel.findByIdAndUpdate(data.videoId, { $set: updateFields }, { new: true });
    revalidatePath("/videos");
    revalidatePath("/catalogVideos");
    revalidatePath("/dashboard");
    return { success: true, videoId: updatedVideo._id.toString(), messageCode: "VIDEO_UPDATED_SUCCESS" };
  } catch (error: any) {
    console.error("Видео янгилашда хатолик:", error);
    return { success: false, errorCode: "SERVER_ERROR" };
  }
}
export async function checkVideoDownloadAccessAction(videoId: string): Promise<{ allowed: boolean; reason?: "UNAUTHORIZED" | "NOT_FOUND" | "PAYMENT_REQUIRED" }> {
  try {
    if (!videoId || !Types.ObjectId.isValid(videoId)) return { allowed: false, reason: "NOT_FOUND" };
    await dbConnect();
    const video: any = await (Video as any).findById(videoId).lean();
    if (!video) return { allowed: false, reason: "NOT_FOUND" };
    if ((video.accessMode || "promo") === "promo") return { allowed: true };
    const session = await getServerSession(authOptions);
    const userId = String((session?.user as any)?.id || "");
    if (!userId) return { allowed: false, reason: "UNAUTHORIZED" };
    const user: any = await (User as any).findById(userId).lean();
    if (!user) return { allowed: false, reason: "NOT_FOUND" };
    const authorId = String(video.authorId?._id || video.authorId || video.userId || "");
    const authorUser = authorId ? (authorId === userId ? user : await (User as any).findById(authorId).lean().catch(() => null)) : null;
    if (isUnlimitedUser(user, userId) || isUnlimitedUser(authorUser, authorId) || (authorId && authorId === userId)) return { allowed: true };
    const purchasedList: any[] = user.purchasedVideos || [];
    const hasPurchased = purchasedList.some((pid: any) => pid?.toString() === videoId.toString());
    if (hasPurchased) return { allowed: true };
    if (MediaPurchaseModel) {
      const paidTx = await (MediaPurchaseModel as any).findOne({ userId: new Types.ObjectId(userId), mediaType: "video", mediaId: new Types.ObjectId(videoId), status: "PAID" }).select("_id").lean();
      if (paidTx) return { allowed: true };
    }
    return { allowed: false, reason: "PAYMENT_REQUIRED" };
  } catch {
    return { allowed: false, reason: "PAYMENT_REQUIRED" };
  }
}