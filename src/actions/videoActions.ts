"use server";
import mongoose from "mongoose";
import { dbConnect } from "@/lib/mongoose";
import { Video } from "@/models/Video";
import Category, { slugifyCategory } from "@/models/Category";
import User from "@/models/User";
import { revalidatePath } from "next/cache";
import ImageKit from "@imagekit/nodejs";
const imagekit = new ImageKit({ privateKey: process.env.IMAGEKIT_PRIVATE_KEY || "dummy_key" });
interface CreateVideoInput {
  title: string;
  singer: string;
  genre?: string;
  categoryId?: string;
  categorySlug?: string;
  duration?: string;
  cover: string;
  coverFileId?: string;
  authorId: string;
  telegramUrl: string;
}
async function resolveCategoryObjectId(params: {
  categoryId?: string;
  categorySlug?: string;
  genre?: string;
}): Promise<mongoose.Types.ObjectId | null> {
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
    const { title, singer, genre, categoryId, categorySlug, duration, cover, coverFileId, authorId, telegramUrl } = data;
    if (!title || !authorId || !telegramUrl) return { success: false, errorCode: "FIELD_REQUIRED" };
    const user = await User.findById(authorId);
    if (!user) return { success: false, errorCode: "USER_NOT_FOUND" };
    const isAdmin = user.role === "admin";
    const rawUnlimitedIds = process.env.UNLIMITED_USER_IDS || "";
    const unlimitedIds = rawUnlimitedIds.split(",").map((id) => id.trim()).filter(Boolean);
    const hasUnlimited = unlimitedIds.includes(authorId.toString());
    const expiresAt = new Date();
    let isPaidActive = false;
    if (isAdmin || hasUnlimited) {
      expiresAt.setTime(Date.now() + 365 * 24 * 60 * 60 * 1000);
      isPaidActive = true;
    } else {
      expiresAt.setTime(Date.now() + 30 * 24 * 60 * 60 * 1000);
      isPaidActive = false;
    }
    const resolvedCategoryId = await resolveCategoryObjectId({ categoryId, categorySlug, genre });
    const newVideo = new Video({
      title,
      singer: singer || "Номаълум ижрочи",
      genre: genre || "Clip",
      categoryId: resolvedCategoryId,
      duration: duration || "3:45",
      telegramUrl,
      videoUrl: telegramUrl,
      cover: cover || "/default-cover.webp",
      coverFileId: coverFileId || "",
      authorId,
      status: "ACTIVE",
      expiresAt,
      isPaidActive,
      views: 0,
      downloadsCount: 0,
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
interface UpdateVideoInput {
  videoId: string;
  title?: string;
  singer?: string;
  genre?: string;
  categoryId?: string;
  categorySlug?: string;
  duration?: string;
  telegramUrl?: string;
  cover?: string;
  coverFileId?: string;
}
export async function updateVideoAction(data: UpdateVideoInput) {
  try {
    await dbConnect();
    if (!data.videoId) return { success: false, errorCode: "VIDEO_ID_REQUIRED" };
    const VideoModel: any = Video;
    const video = await VideoModel.findById(data.videoId);
    if (!video) return { success: false, errorCode: "VIDEO_NOT_FOUND" };
    if (data.coverFileId && video.coverFileId && data.coverFileId !== video.coverFileId) {
      try {
        await imagekit.files.delete(video.coverFileId);
      } catch (err) {
        console.warn("Не удалось удалить старую обложку клипа из ImageKit:", err);
      }
    }
    const updateFields: any = {};
    if (data.title !== undefined) updateFields.title = data.title;
    if (data.singer !== undefined) updateFields.singer = data.singer;
    if (data.genre !== undefined) updateFields.genre = data.genre;
    if (data.duration !== undefined) updateFields.duration = data.duration;
    if (data.telegramUrl !== undefined) {
      updateFields.telegramUrl = data.telegramUrl;
      updateFields.videoUrl = data.telegramUrl;
    }
    if (data.cover !== undefined) updateFields.cover = data.cover;
    if (data.coverFileId !== undefined) updateFields.coverFileId = data.coverFileId;
    if (data.categoryId !== undefined || data.categorySlug !== undefined || data.genre !== undefined) {
      const resolvedCategoryId = await resolveCategoryObjectId({
        categoryId: data.categoryId,
        categorySlug: data.categorySlug,
        genre: data.genre !== undefined ? data.genre : video.genre,
      });
      if (resolvedCategoryId) {
        updateFields.categoryId = resolvedCategoryId;
      }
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