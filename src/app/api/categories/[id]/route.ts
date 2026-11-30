//src\app\api\categories\[id]\route.ts
import { NextResponse } from "next/server";
import { dbConnect } from "@/lib/mongoose";
import Category from "@/models/Category";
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
function buildGenreMatchers(rawCategoryName: string): RegExp[] {
  const clean = String(rawCategoryName || "").trim();
  if (!clean) return [];
  const lower = clean.toLowerCase();
  const variants = new Set<string>([clean]);
  if (lower === "pop" || lower === "поп") {
    variants.add("pop");
    variants.add("поп");
  }
  return Array.from(variants).map((v) => new RegExp(escapeRegex(v), "i"));
}
export async function GET(request: Request, { params }: RouteParams) {
  try {
    await dbConnect();
    const { id } = await params;
    const category = await Category.findById(id).lean();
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
    const matchers = buildGenreMatchers(String(category.name || ""));
    const orConditions: any[] = [{ categoryId: id }];
    for (const rx of matchers) {
      orConditions.push({ genre: { $regex: rx } });
    }
    const [tracks, videos] = await Promise.all([
      TrackModel.find({
        $or: orConditions,
      })
        .populate({
          path: "authorId",
          select: "occupation role image username",
        })
        .lean(),
      VideoModel.find({
        $or: orConditions,
      })
        .populate({
          path: "authorId",
          select: "occupation role image username",
        })
        .lean(),
    ]);
    const singersMap = new Map<string, any>();
    const collectSinger = (item: any) => {
      const singerName = item.singer ? String(item.singer).trim() : "";
      if (singerName && !singersMap.has(singerName)) {
        const author = item.authorId;
        const authorOccupation = author?.occupation || author?.role || "Савдогар";
        singersMap.set(singerName, {
          _id: author?._id
            ? author._id.toString()
            : item.artistId || item.singerId
              ? (item.artistId || item.singerId).toString()
              : item._id.toString(),
          name: singerName,
          avatar: item.singerAvatar || item.artistAvatar || author?.image || "",
          role: authorOccupation,
          occupation: authorOccupation,
        });
      }
    };
    tracks.forEach(collectSinger);
    videos.forEach(collectSinger);
    const singers = Array.from(singersMap.values());
    const now = Date.now();
    return NextResponse.json({
      name: category.name,
      singers,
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