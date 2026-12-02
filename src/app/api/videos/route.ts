export const dynamic = "force-dynamic";
export const revalidate = 0;
export const maxDuration = 60;
import { NextResponse, NextRequest } from "next/server";
import { dbConnect } from "@/lib/mongoose";
import { Video } from "@/models/Video";
import Category, { slugifyCategory } from "@/models/Category";
import User from "@/models/User";
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/auth.config";
import { Types } from "mongoose";
import ImageKit from "@imagekit/nodejs";

const imagekit = new ImageKit({
  privateKey: process.env.IMAGEKIT_PRIVATE_KEY || "dummy_private_key",
});

function escapeRegex(val: string): string {
  return val.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function getUnlimitedIds(): Set<string> {
  const raw = process.env.UNLIMITED_USER_IDS || process.env.NEXT_PUBLIC_UNLIMITED_USER_IDS || "";
  return new Set(
    raw
      .split(",")
      .map((id) => id.trim())
      .filter(Boolean)
  );
}

function resolveAuthorId(doc: any): string {
  const raw = doc?.authorId?._id || doc?.authorId || doc?.author?._id || doc?.author || doc?.userId;
  return raw ? String(raw) : "";
}

export async function GET(req: NextRequest) {
  console.log("[VIDEO GET] Запрос на получение списка видео получен");
  try {
    await dbConnect();
    const searchParams = req.nextUrl.searchParams;
    const authorId = searchParams.get("author") || searchParams.get("userId");
    const categoryParam =
      searchParams.get("category") ||
      searchParams.get("categoryId") ||
      searchParams.get("slug") ||
      searchParams.get("genre");

    const filter: any = {};
    if (authorId) {
      const authorOrConditions: any[] = [
        { authorId: authorId },
        { author: authorId },
        { userId: authorId },
      ];
      if (Types.ObjectId.isValid(authorId)) {
        authorOrConditions.push({ authorId: new Types.ObjectId(authorId) });
        authorOrConditions.push({ author: new Types.ObjectId(authorId) });
        authorOrConditions.push({ userId: new Types.ObjectId(authorId) });
      }
      filter.$or = authorOrConditions;
    }

    if (categoryParam && categoryParam.trim() !== "") {
      const rawCat = categoryParam.trim();
      const catConditions: any[] = [];
      let matchedCategory: any = null;
      if (Types.ObjectId.isValid(rawCat)) {
        matchedCategory = await Category.findById(rawCat).lean();
        catConditions.push({ categoryId: new Types.ObjectId(rawCat) }, { categoryId: rawCat });
      }
      if (!matchedCategory) {
        const normalizedSlug = slugifyCategory(rawCat);
        matchedCategory = await Category.findOne({
          $or: [
            { slug: rawCat },
            ...(normalizedSlug ? [{ slug: normalizedSlug }] : []),
            { name: new RegExp(`^${escapeRegex(rawCat)}$`, "i") },
          ],
        }).lean();
      }
      if (matchedCategory) {
        catConditions.push(
          { categoryId: matchedCategory._id },
          { categoryId: matchedCategory._id.toString() },
          { genre: new RegExp(`^${escapeRegex(String(matchedCategory.name || ""))}$`, "i") }
        );
        if (matchedCategory.slug) {
          catConditions.push({ genre: new RegExp(`^${escapeRegex(String(matchedCategory.slug))}$`, "i") });
        }
      } else {
        catConditions.push({ genre: new RegExp(escapeRegex(rawCat), "i") });
      }
      if (filter.$or) {
        filter.$and = [{ $or: filter.$or }, { $or: catConditions }];
        delete filter.$or;
      } else {
        filter.$or = catConditions;
      }
    }

    const videos = await (Video as any)
      .find(filter)
      .populate("authorId", "name email image role isAdmin")
      .sort({ createdAt: -1 })
      .lean();

    const now = new Date();
    const unlimitedIds = getUnlimitedIds();

    const processedVideos = videos.map((video: any) => {
      const authorIdStr = resolveAuthorId(video);
      const isAuthorUnlimited =
        (authorIdStr && unlimitedIds.has(authorIdStr)) ||
        video?.authorId?.role === "admin" ||
        video?.authorId?.isAdmin === true;

      if (isAuthorUnlimited) {
        return {
          ...video,
          status: video.status === "EXPIRED" ? "ACTIVE" : (video.status || "ACTIVE"),
          isPaidActive: true,
          isExpired: false,
        };
      }

      const expiresAt = video.expiresAt ? new Date(video.expiresAt) : null;
      const isExpired = Boolean(expiresAt && expiresAt < now && video.isPaidActive !== true);

      return {
        ...video,
        status: isExpired ? "EXPIRED" : video.status || "ACTIVE",
        isPaidActive: isExpired ? false : Boolean(video.isPaidActive),
        isExpired,
      };
    });

    return NextResponse.json(
      { success: true, videos: processedVideos },
      {
        headers: {
          "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate",
          Pragma: "no-cache",
          Expires: "0",
        },
      }
    );
  } catch (error) {
    console.error("[VIDEO GET ERROR] Ошибка при получении видео:", error);
    return NextResponse.json({ success: false, error: "Internal Server Error" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  console.log("[VIDEO POST] Получен запрос на сохранение метаданных нового видео в БД");
  try {
    await dbConnect();
    const session = await getServerSession(authOptions);
    if (!session || !session.user || !(session.user as any).id) {
      return NextResponse.json({ success: false, message: "Требуется авторизация" }, { status: 401 });
    }
    const userId = String((session.user as any).id);
    const currentUser = await (User as any).findById(userId);
    if (!currentUser) {
      return NextResponse.json({ success: false, message: "Пользователь не найден" }, { status: 404 });
    }
    const isAdmin = currentUser.role === "admin" || currentUser.isAdmin === true;
    const unlimitedIds = getUnlimitedIds();
    const hasUnlimited = unlimitedIds.has(userId);

    const formData = await req.formData();
    const title = formData.get("title") as string;
    const singer = formData.get("singer") as string;
    const genre = formData.get("genre") as string;
    const categoryIdInput = ((formData.get("categoryId") as string) || "").trim();
    const categorySlugInput = ((formData.get("categorySlug") as string) || "").trim();
    const duration = (formData.get("duration") as string) || "0:00";
    const telegramUrl = formData.get("telegramUrl") as string;
    const coverInput = formData.get("cover");

    if (!title || !singer || !telegramUrl) {
      return NextResponse.json({ success: false, message: "Заполните название, исполнителя и Telegram ссылку на видео" }, { status: 400 });
    }

    let coverUrl = "/default-cover.webp";
    let coverFileId = "";
    if (coverInput instanceof File && coverInput.size > 0) {
      console.log("[VIDEO POST COVER] Загрузка обложки клипа в ImageKit...");
      const coverBuffer = Buffer.from(await coverInput.arrayBuffer());
      const uniqueCoverName = `${Date.now()}_${coverInput.name.replace(/\s+/g, "_")}`;
      const uploadResponse: any = await imagekit.files.upload({
        file: coverBuffer.toString("base64"),
        fileName: uniqueCoverName,
        folder: "/uzbekistonovozi/covers/clips",
      });
      coverUrl = uploadResponse.url;
      coverFileId = uploadResponse.fileId || "";
    } else if (typeof coverInput === "string" && coverInput.trim() !== "") {
      coverUrl = coverInput;
    }

    let matchedCategory: any = null;
    if (categoryIdInput && Types.ObjectId.isValid(categoryIdInput)) {
      matchedCategory = await Category.findById(categoryIdInput).lean();
    }
    const selectedGenre = genre || matchedCategory?.name || "Pop";
    const normalizedSlug = slugifyCategory(categorySlugInput || selectedGenre);
    if (!matchedCategory) {
      matchedCategory = await Category.findOne({
        $or: [
          ...(categorySlugInput ? [{ slug: categorySlugInput }] : []),
          ...(normalizedSlug ? [{ slug: normalizedSlug }] : []),
          { name: new RegExp(`^${escapeRegex(selectedGenre)}$`, "i") },
        ],
      }).lean();
    }

    const isPaid = formData.get("isPaid") === "true";
    const expiresAt = new Date();
    let isPaidActive = false;

    if (isAdmin || hasUnlimited) {
      expiresAt.setTime(Date.now() + 365 * 24 * 60 * 60 * 1000);
      isPaidActive = true;
    } else if (isPaid) {
      expiresAt.setTime(Date.now() + 30 * 24 * 60 * 60 * 1000);
      isPaidActive = true;
    } else {
      // 24 часа на проверку публикации и оплату по тарифу
      expiresAt.setTime(Date.now() + 24 * 60 * 60 * 1000);
      isPaidActive = false;
    }

    const authorObjectId = Types.ObjectId.isValid(userId) ? new Types.ObjectId(userId) : userId;

    const newVideo = await (Video as any).create({
      title,
      singer,
      genre: selectedGenre,
      categoryId: matchedCategory ? (matchedCategory as any)._id : undefined,
      duration,
      cover: coverUrl,
      coverFileId: coverFileId,
      telegramUrl: telegramUrl,
      videoUrl: telegramUrl,
      authorId: authorObjectId,
      author: authorObjectId,
      userId: authorObjectId,
      status: "ACTIVE",
      expiresAt,
      isPaid: isPaidActive,
      isPaidActive,
      views: 0,
      downloadsCount: 0,
    });

    console.log("[VIDEO POST SUCCESS] Видео успешно сохранено в БД.");
    return NextResponse.json({ success: true, video: newVideo, isPaidActive }, { status: 201 });
  } catch (error: any) {
    console.error("[VIDEO POST ERROR] Ошибка:", error);
    return NextResponse.json({ success: false, message: error?.message || "Server error" }, { status: 500 });
  }
}