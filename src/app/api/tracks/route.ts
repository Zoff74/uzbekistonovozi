export const dynamic = "force-dynamic";
export const revalidate = 0;
export const maxDuration = 120;
// src/app/api/tracks/route.ts
import { NextResponse, NextRequest } from "next/server";
import { dbConnect } from "@/lib/mongoose";
import { Track } from "@/models/Track";
import Category from "@/models/Category";
import User from "@/models/User";
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/auth.config";
import { Types } from "mongoose";
import { tr } from "@/utils/translate";

function resolveTrackChatId(explicitChatId?: string | null): string {
  return (
    (explicitChatId && String(explicitChatId).trim()) ||
    process.env.TELEGRAM_TRACK_CHAT_ID ||
    process.env.TELEGRAM_TRACK_CHANNEL_ID ||
    process.env.TELEGRAM_CHANNEL_ID ||
    process.env.TELEGRAM_STORAGE_CHAT_ID ||
    "@uzbekistonovozi_track"
  );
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
  console.log("[TRACK GET] Запрос на получение списка треков получен");
  try {
    await dbConnect();

    const searchParams = req.nextUrl.searchParams;
    const authorId = searchParams.get("author") || searchParams.get("userId");

    let filter: any = {};
    if (authorId) {
      const conditions: any[] = [
        { authorId: authorId },
        { author: authorId },
        { userId: authorId },
      ];

      if (Types.ObjectId.isValid(authorId)) {
        conditions.push({ authorId: new Types.ObjectId(authorId) });
        conditions.push({ author: new Types.ObjectId(authorId) });
        conditions.push({ userId: new Types.ObjectId(authorId) });
      }

      filter = { $or: conditions };
    }

    const tracks = await (Track as any)
      .find(filter)
      .populate("authorId", "name email image role isAdmin")
      .sort({ createdAt: -1 })
      .lean();

    const now = new Date();
    const unlimitedIds = getUnlimitedIds();

    const processedTracks = tracks.map((track: any) => {
      const authorIdStr = resolveAuthorId(track);
      const isAuthorUnlimited =
        (authorIdStr && unlimitedIds.has(authorIdStr)) ||
        track?.authorId?.role === "admin" ||
        track?.authorId?.isAdmin === true;

      if (isAuthorUnlimited) {
        return {
          ...track,
          status: track.status === "EXPIRED" ? "ACTIVE" : (track.status || "ACTIVE"),
          isPaidActive: true,
          isExpired: false,
        };
      }

      const expiresAt = track.expiresAt ? new Date(track.expiresAt) : null;
      const isExpired = Boolean(expiresAt && expiresAt < now && track.isPaidActive !== true);

      return {
        ...track,
        status: isExpired ? "EXPIRED" : (track.status || "ACTIVE"),
        isPaidActive: isExpired ? false : Boolean(track.isPaidActive),
        isExpired,
      };
    });

    return NextResponse.json(
      { success: true, tracks: processedTracks },
      {
        headers: {
          "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate",
          Pragma: "no-cache",
          Expires: "0",
        },
      }
    );
  } catch (error) {
    console.error("[TRACK GET ERROR] Ошибка при получении треков:", error);
    return NextResponse.json({ success: false, error: "Internal Server Error" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  console.log("[TRACK POST] Получен запрос на создание/загрузку нового трека");
  try {
    await dbConnect();

    const session = await getServerSession(authOptions);
    if (!session || !session.user || !(session.user as any).id) {
      return NextResponse.json(
        {
          success: false,
          message: tr(
            "Авторизация талаб қилинади",
            "Avtorizatsiya talab qilinadi",
            "Требуется авторизация",
            "Authorization required"
          ),
        },
        { status: 401 }
      );
    }

    const userId = String((session.user as any).id);
    const currentUser = await (User as any).findById(userId);
    if (!currentUser) {
      return NextResponse.json(
        {
          success: false,
          message: tr(
            "Фойдаланувчи топилмади",
            "Foydalanuvchi topilmadi",
            "Пользователь не найден",
            "User not found"
          ),
        },
        { status: 404 }
      );
    }

    const isAdmin = currentUser.role === "admin" || currentUser.isAdmin === true;
    const unlimitedIds = getUnlimitedIds();
    const hasUnlimited = unlimitedIds.has(userId);

    const formData = await req.formData();
    const title = formData.get("title") as string;
    const singer = formData.get("singer") as string;
    const genre = formData.get("genre") as string;
    const description = (formData.get("description") as string) || "";
    const contentTypeRaw = String(formData.get("contentType") || "").trim();
    const contentType = contentTypeRaw === "music" ? "music" : "song";

    const downloadPriceRaw = Number(formData.get("downloadPrice"));
    const defaultDownloadPrice = Number(process.env.NEXT_PUBLIC_TRACK_DOWNLOAD_PRICE || 5000);
    const downloadPrice =
      Number.isFinite(downloadPriceRaw) && downloadPriceRaw > 0
        ? Math.round(downloadPriceRaw)
        : defaultDownloadPrice;

    const coverUrlFromClient = formData.get("cover") as string;
    const coverFileId = (formData.get("coverFileId") as string) || "";

    const audioUrlFromClient = (formData.get("audioUrl") as string) || (formData.get("audio") as string);
    let audioFileId = (formData.get("audioFileId") as string) || "";

    const telegramMessageIdRaw = formData.get("telegramMessageId");
    const telegramMessageId = telegramMessageIdRaw ? Number(telegramMessageIdRaw) : undefined;
    const telegramChatId = resolveTrackChatId(formData.get("telegramChatId") as string | null);
    const paymentId = (formData.get("paymentId") as string) || "";

    if (!title || !singer || !audioUrlFromClient) {
      return NextResponse.json(
        {
          success: false,
          message: tr(
            "Барча мажбурий майдонларни тўлдиринг ва аудиофайлни танланг",
            "Barcha majburiy maydonlarni to'ldiring va audiofaylni tanlang",
            "Заполните все обязательные поля и выберите аудиофайл",
            "Fill in all required fields and select an audio file"
          ),
        },
        { status: 400 }
      );
    }

    if (!audioFileId) {
      if (audioUrlFromClient.includes("/api/tracks/stream/")) {
        audioFileId = audioUrlFromClient.split("/api/tracks/stream/")[1];
      } else if (!audioUrlFromClient.startsWith("http") && !audioUrlFromClient.startsWith("/")) {
        audioFileId = audioUrlFromClient;
      }
    }

    const coverUrl = coverUrlFromClient || "/default-cover.webp";
    const selectedGenre = genre || "Pop";

    const matchedCategory = await Category.findOne({
      $or: [{ name: selectedGenre }, { slug: selectedGenre.toLowerCase() }],
    }).lean();

    let isTrial = false;
    const expiresAt = new Date();
    const isPaid = formData.get("isPaid") === "true";

    if (isAdmin || hasUnlimited) {
      expiresAt.setTime(Date.now() + 365 * 24 * 60 * 60 * 1000);
    } else if (!currentUser.hasUsedFreeTrack) {
      isTrial = true;
      expiresAt.setTime(Date.now() + 24 * 60 * 60 * 1000);
      currentUser.hasUsedFreeTrack = true;
      await currentUser.save();
    } else {
      if (!isPaid) {
        return NextResponse.json(
          {
            success: false,
            error: tr(
              "Бепул треклар жойлаштириш лимити тугаган. Эндиги трекларни жойлаштириш учун, тўлов қилиш керак",
              "Bepul treklar joylashtirish limiti tugagan. Endigi treklarni joylashtirish uchun, to'lov qilish kerak.",
              "Бесплатный лимит треков исчерпан. Пожалуйста, оплатите размещение.",
              "Free track limit exceeded. Please pay for placement."
            ),
          },
          { status: 402 }
        );
      }
      expiresAt.setTime(Date.now() + 30 * 24 * 60 * 60 * 1000);
    }

    const authorObjectId = Types.ObjectId.isValid(userId) ? new Types.ObjectId(userId) : userId;

    const newTrack = await (Track as any).create({
      title,
      singer,
      genre: selectedGenre,
      description,
      contentType,
      downloadPrice,
      categoryId: matchedCategory ? (matchedCategory as any)._id : undefined,
      cover: coverUrl,
      coverFileId: coverFileId,
      audioUrl: audioUrlFromClient,
      audioFileId: audioFileId,
      telegramMessageId: telegramMessageId,
      telegramChatId: telegramChatId,
      paymentId: paymentId || undefined,
      authorId: authorObjectId,
      author: authorObjectId,
      userId: authorObjectId,
      status: "ACTIVE",
      expiresAt: expiresAt,
      isPaid: Boolean(isAdmin || hasUnlimited || isPaid),
      isPaidActive: Boolean(isAdmin || hasUnlimited || isPaid),
      plays: 0,
      downloadsCount: 0,
    });

    console.log(
      `[TRACK POST DB] Трек успешно сохранен. ID: ${newTrack._id}, chatId: ${telegramChatId}, audioFileId: ${audioFileId}, tgMsgId: ${telegramMessageId}`
    );

    return NextResponse.json({ success: true, track: newTrack, isTrial }, { status: 201 });
  } catch (error: any) {
    console.error("[TRACK POST ERROR] Ошибка:", error);
    return NextResponse.json({ success: false, message: error?.message || "Server error" }, { status: 500 });
  }
}