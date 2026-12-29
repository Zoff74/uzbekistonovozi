export const dynamic = "force-dynamic";
export const revalidate = 0;
export const maxDuration = 600;

import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/auth.config";
import { dbConnect } from "@/lib/mongoose";
import { Video } from "@/models/Video";
import { Track } from "@/models/Track";
import User from "@/models/User";
import mongoose, { Types } from "mongoose";
import { TelegramClient } from "teleproto";
import { StringSession } from "teleproto/sessions";
import bigInt from "big-integer";

const g = globalThis as any;

function getUnlimitedIds(): string[] {
  return String(process.env.UNLIMITED_USER_IDS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function isUnlimitedUser(userDoc: any, userId: string): boolean {
  if (!userDoc && !userId) return false;
  if (userDoc?.role === "admin" || userDoc?.isAdmin === true) return true;
  const unlimitedIds = getUnlimitedIds();
  const idStr = String(userId || userDoc?._id || "");
  return Boolean(idStr && unlimitedIds.includes(idStr));
}

async function getDownloadTelegramClient(): Promise<TelegramClient> {
  if (g.__tgDownloadClient && g.__tgDownloadClient.connected) return g.__tgDownloadClient;
  if (g.__tgDownloadClientPromise) return g.__tgDownloadClientPromise;

  const apiId = Number(process.env.TELEGRAM_API_ID || 0);
  const apiHash = process.env.TELEGRAM_API_HASH || "";
  const stringSession = process.env.TELEGRAM_STRING_SESSION || "";

  g.__tgDownloadClientPromise = (async () => {
    try {
      const client = new TelegramClient(
        new StringSession(stringSession),
        apiId,
        apiHash,
        {
          connectionRetries: 5,
          useWSS: true,
          autoReconnect: true,
          noUpdates: true,
          timeout: 60000,
        } as any
      );
      (client as any).setLogLevel("none" as any);
      await client.connect();
      g.__tgDownloadClient = client;
      return client;
    } finally {
      g.__tgDownloadClientPromise = null;
    }
  })();

  return g.__tgDownloadClientPromise;
}

function extractMessageId(doc: any): number {
  const directMsgId = Number(doc?.telegramMessageId || 0);
  if (Number.isFinite(directMsgId) && directMsgId > 0) return directMsgId;

  const candidates = [doc?.telegramUrl, doc?.videoUrl, doc?.audioUrl, doc?.telegramFileId];
  for (const candidate of candidates) {
    if (!candidate) continue;
    const str = String(candidate).trim();
    const match = str.match(/\/(\d+)(?:\/?)$/);
    if (match) {
      const num = Number(match[1]);
      if (!Number.isNaN(num) && num > 0) return num;
    }
    if (/^\d+$/.test(str)) {
      const num = Number(str);
      if (!Number.isNaN(num) && num > 0) return num;
    }
  }
  return 0;
}

function resolveExtension(type: "track" | "video", mimeType: string): string {
  if (type === "video") return "mp4";
  const cleanMime = mimeType.toLowerCase();
  if (cleanMime.includes("wav")) return "wav";
  if (cleanMime.includes("flac")) return "flac";
  if (cleanMime.includes("ogg")) return "ogg";
  if (cleanMime.includes("aac") || cleanMime.includes("mp4")) return "m4a";
  return "mp3";
}

function sanitizeFileName(name: string): string {
  return name.replace(/[<>:"/\\|?*\x00-\x1F]/g, "_").trim() || "media_file";
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ type: string; id: string }> | { type: string; id: string } }
) {
  try {
    const resolvedParams = await params;
    const type = resolvedParams?.type;
    const id = resolvedParams?.id;

    if ((type !== "track" && type !== "video") || !id || !Types.ObjectId.isValid(id)) {
      return NextResponse.json(
        { success: false, message: "Некорректные параметры загрузки" },
        { status: 400 }
      );
    }

    const session = await getServerSession(authOptions);
    const userId = String((session?.user as any)?.id || "");
    if (!userId) {
      return NextResponse.json(
        { success: false, message: "Требуется авторизация" },
        { status: 401 }
      );
    }

    await dbConnect();

    const currentUser = await (User as any).findById(userId).lean();
    if (!currentUser) {
      return NextResponse.json(
        { success: false, message: "Пользователь не найден" },
        { status: 404 }
      );
    }

    const TargetModel = type === "video" ? (Video as any) : (Track as any);
    const item = await TargetModel.findById(id).lean();
    if (!item) {
      return NextResponse.json(
        { success: false, message: "Файл не найден" },
        { status: 404 }
      );
    }

    const purchasedList: any[] =
      type === "video" ? currentUser.purchasedVideos || [] : currentUser.purchasedTracks || [];
    let hasPurchased = purchasedList.some((pid: any) => pid?.toString() === id.toString());

    const MediaPurchaseModel = mongoose.models.MediaPurchase;
    if (!hasPurchased && MediaPurchaseModel) {
      const paidTx = await (MediaPurchaseModel as any)
        .findOne({
          userId: new Types.ObjectId(userId),
          mediaType: type,
          mediaId: new Types.ObjectId(id),
          status: "PAID",
        })
        .select("_id")
        .lean();
      hasPurchased = Boolean(paidTx);
    }

    const authorId = String(item.authorId?._id || item.authorId || item.userId || "");
    const isCurrentUserUnlimited = isUnlimitedUser(currentUser, userId);
    const isAuthor = Boolean(authorId && authorId === userId);

    if (!isCurrentUserUnlimited && !isAuthor && !hasPurchased) {
      return NextResponse.json(
        { success: false, message: "Требуется оплата для скачивания оригинала" },
        { status: 402 }
      );
    }

    const client = await getDownloadTelegramClient();
    const chatId =
      type === "video"
        ? process.env.TELEGRAM_VIDEO_CHAT_ID || "@uzbekistonovozi_video"
        : process.env.TELEGRAM_TRACK_CHAT_ID ||
          process.env.TELEGRAM_STORAGE_CHAT_ID ||
          "@uzbekistonovozi_track";

    const entity = await client.getEntity(chatId);
    const messageIdNum = extractMessageId(item);
    let media: any = null;
    if (messageIdNum) {
      const messages = await client.getMessages(entity, { ids: [messageIdNum] });
      media = messages[0]?.media;
    }

    if (!media || !media.document) {
      return NextResponse.json(
        { success: false, message: "Оригинал файла недоступен в хранилище" },
        { status: 404 }
      );
    }

    const totalFileSize = Number(media.document.size || 0);
    const mimeType = type === "video" ? "video/mp4" : media.document.mimeType || "audio/mpeg";
    const ext = resolveExtension(type, mimeType);
    const rawTitle = item.singer ? `${item.singer} - ${item.title}` : item.title;
    const safeFilename = `${sanitizeFileName(rawTitle)}.${ext}`;

    let isStreamClosed = false;
    const abortController = new AbortController();

    const readableStream = new ReadableStream({
      async start(controller) {
        try {
          const generator = client.iterDownload({
            file: media,
            offset: bigInt(0),
            fileSize: bigInt(totalFileSize),
            chunkSize: 1024 * 1024,
            requestSize: 1024 * 1024,
          } as any);

          for await (const chunk of generator) {
            if (isStreamClosed || abortController.signal.aborted) break;
            controller.enqueue(new Uint8Array(Buffer.from(chunk)));
          }

          if (!isStreamClosed && !abortController.signal.aborted) {
            isStreamClosed = true;
            await dbConnect().catch(() => {});
            await TargetModel.updateOne(
              { _id: new Types.ObjectId(id) },
              { $inc: { downloadsCount: 1 } }
            ).catch(() => {});
            controller.close();
          }
        } catch (err) {
          if (!isStreamClosed) {
            isStreamClosed = true;
            try {
              controller.error(err);
            } catch {}
          }
        }
      },
      cancel() {
        isStreamClosed = true;
        abortController.abort();
      },
    });

    return new NextResponse(readableStream, {
      status: 200,
      headers: {
        "Content-Type": mimeType,
        "Content-Length": String(totalFileSize),
        "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(safeFilename)}`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    console.error("🔥 [SECURE DOWNLOAD ERROR]:", error);
    return NextResponse.json(
      { success: false, message: "Ошибка при скачивании файла" },
      { status: 500 }
    );
  }
}