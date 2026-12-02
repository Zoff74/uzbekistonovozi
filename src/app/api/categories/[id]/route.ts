import { NextResponse } from "next/server";
import mongoose from "mongoose";
import { dbConnect } from "@/lib/mongoose";
import Category, { slugifyCategory } from "@/models/Category";
import { Track, ITrack } from "@/models/Track";
import { Video, IVideo } from "@/models/Video";
import { Model } from "mongoose";
import { tr } from "@/utils/translate";
import "@/models/User";
const TrackModel = Track as unknown as Model<ITrack>;
const VideoModel = Video as unknown as Model<IVideo>;
interface RouteParams {
  params: Promise<{
    id: string;
  }>;
}
function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
function buildGenreMatchers(rawCategoryName: string, rawSlug?: string): RegExp[] {
  const clean = String(rawCategoryName || "").trim();
  const variants = new Set<string>();
  if (clean) variants.add(clean);
  if (rawSlug) variants.add(String(rawSlug).trim());
  const lower = clean.toLowerCase();
  if (lower === "pop" || lower === "поп") {
    variants.add("pop");
    variants.add("поп");
  }
  return Array.from(variants)
    .filter(Boolean)
    .map((v) => new RegExp(escapeRegex(v), "i"));
}
export async function GET(request: Request, { params }: RouteParams) {
  try {
    await dbConnect();
    const { id } = await params;
    let category: any = null;
    if (mongoose.Types.ObjectId.isValid(id)) {
      category = await Category.findById(id).lean();
    }
    if (!category) {
      const normalizedSlug = slugifyCategory(id);
      category = await Category.findOne({
        $or: [{ slug: id }, ...(normalizedSlug ? [{ slug: normalizedSlug }] : [])],
      }).lean();
    }
    if (!category) {
      return NextResponse.json(
        {
          error: tr(
            "Категория топилмади",
            "Kategoriya topilmadi",
            "Категория не найдена",
            "Category not found"
          ),
        },
        { status: 404 }
      );
    }
    const categoryIdStr = category._id.toString();
    const categorySlug = category.slug || slugifyCategory(String(category.name || ""));
    const matchers = buildGenreMatchers(String(category.name || ""), categorySlug);
    const orConditions: any[] = [{ categoryId: category._id }, { categoryId: categoryIdStr }];
    for (const rx of matchers) {
      orConditions.push({ genre: { $regex: rx } });
    }
    const [tracks, videos] = await Promise.all([
      TrackModel.find({
        $or: orConditions,
      })
        .populate({
          path: "authorId",
          select: "occupation occupations role image username",
        })
        .lean(),
      VideoModel.find({
        $or: orConditions,
      })
        .populate({
          path: "authorId",
          select: "occupation occupations role image username",
        })
        .lean(),
    ]);
    const now = Date.now();
    return NextResponse.json({
      _id: categoryIdStr,
      name: category.name,
      slug: categorySlug,
      tracks: tracks.map((trItem: any) => ({
        _id: trItem._id.toString(),
        title: trItem.title,
        singer: trItem.singer,
        artistId: (trItem.authorId?._id || trItem.authorId || trItem.artistId || trItem.singerId || "").toString(),
        genre: trItem.genre || category.name,
        duration: trItem.duration || "3:00",
        cover: trItem.cover || "",
        audioUrl: trItem.audioUrl || "",
      })),
      videos: videos.map((vidItem: any) => {
        const expiresAtMs = vidItem.expiresAt ? new Date(vidItem.expiresAt).getTime() : 0;
        const isExpired = Boolean(expiresAtMs && expiresAtMs < now);
        return {
          _id: vidItem._id.toString(),
          id: vidItem._id.toString(),
          title: vidItem.title,
          singer: vidItem.singer,
          duration: vidItem.duration || "0:00",
          videoUrl: vidItem.videoUrl || "",
          telegramUrl: vidItem.telegramUrl || "",
          cover: vidItem.cover || "/default-cover.webp",
          views: vidItem.views || 0,
          status: vidItem.status || "ACTIVE",
          expiresAt: vidItem.expiresAt ? new Date(vidItem.expiresAt).toISOString() : "",
          createdAt: vidItem.createdAt ? new Date(vidItem.createdAt).toISOString() : "",
          genre: vidItem.genre || category.name,
          downloadsCount: vidItem.downloadsCount || 0,
          isPaidActive: Boolean(vidItem.isPaidActive),
          isExpired,
          authorId: vidItem.authorId || null,
        };
      }),
    });
  } catch (error) {
    console.error("Категория тафсилотларини олишда хатолик:", error);
    return NextResponse.json(
      {
        error: tr("Сервер хатолиги", "Server xatoligi", "Ошибка сервера", "Server error"),
      },
      { status: 500 }
    );
  }
}