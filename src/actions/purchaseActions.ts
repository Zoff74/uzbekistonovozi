"use server";

import mongoose, { Types } from "mongoose";
import { dbConnect } from "@/lib/mongoose";
import User from "@/models/User";
import { Track } from "@/models/Track";
import { Video } from "@/models/Video";
import { revalidatePath } from "next/cache";
import { resolveDownloadRevenueSplit } from "@/lib/placementTariffs";
import { notifyAuthorAboutSale } from "@/actions/telegram.action";

const PurchaseSchema = new mongoose.Schema(
  {
    userId: { type: Types.ObjectId, required: true, index: true },
    mediaType: { type: String, enum: ["track", "video"], required: true },
    mediaId: { type: Types.ObjectId, required: true, index: true },
    authorId: { type: Types.ObjectId, index: true },
    amount: { type: Number, required: true },
    revenueRecipient: { type: String, enum: ["author", "platform"], default: "author" },
    authorEarnedAmount: { type: Number, default: 0 },
    platformEarnedAmount: { type: Number, default: 0 },
    provider: { type: String, required: true },
    transactionId: { type: String, required: true, unique: true },
    status: { type: String, enum: ["PAID"], default: "PAID" },
  },
  { timestamps: true }
);

const MediaPurchase = mongoose.models.MediaPurchase || mongoose.model("MediaPurchase", PurchaseSchema);

function escapeHtml(value: string): string {
  return String(value || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function getDefaultDownloadAmount(mediaType: "track" | "video", mediaDoc?: any): number {
  const fromDoc = Number(mediaDoc?.downloadPrice);
  if (Number.isFinite(fromDoc) && fromDoc > 0) return Math.round(fromDoc);
  if (mediaType === "video") {
    const envVideo = Number(process.env.NEXT_PUBLIC_VIDEO_DOWNLOAD_PRICE || 10000);
    return Number.isFinite(envVideo) && envVideo > 0 ? Math.round(envVideo) : 10000;
  }
  const envTrack = Number(process.env.NEXT_PUBLIC_TRACK_DOWNLOAD_PRICE || 5000);
  return Number.isFinite(envTrack) && envTrack > 0 ? Math.round(envTrack) : 5000;
}

async function sendAdminTelegramNotification(params: {
  mediaType: "track" | "video";
  mediaId: string;
  mediaTitle: string;
  mediaSinger: string;
  userId: string;
  amount: number;
  recipient: "author" | "platform";
  provider: string;
  transactionId: string;
}): Promise<void> {
  const botToken = String(process.env.TELEGRAM_BOT_TOKEN || "").trim();
  const adminChatId = String(process.env.ADMIN_TELEGRAM_CHAT_ID || "").trim();
  if (!botToken || !adminChatId) return;
  const mediaLabel = params.mediaType === "video" ? "ВИДЕО / КЛИП" : "ТРЕК";
  const rawTitlePart = [params.mediaSinger, params.mediaTitle].filter(Boolean).join(" — ") || params.mediaId;
  const shareLabel = params.recipient === "author" ? "100% автору" : "100% платформе (размещение не оплачено)";
  const text = [
    "💳 <b>Оплата скачивания подтверждена</b>",
    `📌 Тип: <b>${escapeHtml(mediaLabel)}</b>`,
    `🎵 Контент: <b>${escapeHtml(rawTitlePart)}</b>`,
    `🆔 Media ID: <code>${escapeHtml(params.mediaId)}</code>`,
    `👤 User ID: <code>${escapeHtml(params.userId)}</code>`,
    `💰 Сумма: <b>${escapeHtml(Number(params.amount || 0).toLocaleString())} сум</b> (${escapeHtml(shareLabel)})`,
    `🏦 Шлюз: <b>${escapeHtml(params.provider)}</b>`,
    `🧾 TX ID: <code>${escapeHtml(params.transactionId)}</code>`,
  ].join("\n");
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 5000);
  try {
    await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: adminChatId, text, parse_mode: "HTML", disable_web_page_preview: true }),
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeoutId);
  }
}

export async function confirmMediaPurchaseAction(params: {
  userId: string;
  mediaType: "track" | "video";
  mediaId: string;
  amount?: number;
  provider: "click" | "payme" | "uzum" | string;
  transactionId: string;
  verifiedByGateway: boolean;
}) {
  try {
    if (!params.verifiedByGateway) return { success: false, errorCode: "PAYMENT_NOT_VERIFIED" };
    if (!Types.ObjectId.isValid(params.userId) || !Types.ObjectId.isValid(params.mediaId) || !params.transactionId) {
      return { success: false, errorCode: "INVALID_PARAMS" };
    }
    if (params.mediaType !== "track" && params.mediaType !== "video") {
      return { success: false, errorCode: "INVALID_MEDIA_TYPE" };
    }
    await dbConnect();
    const TargetModel = params.mediaType === "video" ? (Video as any) : (Track as any);
    const [buyer, media] = await Promise.all([
      (User as any).findById(params.userId).select("_id").lean(),
      TargetModel.findById(params.mediaId)
        .select("_id title singer downloadPrice authorId author userId status isPaid isPaidActive expiresAt createdAt")
        .lean(),
    ]);
    if (!buyer || !media) return { success: false, errorCode: "ENTITY_NOT_FOUND" };

    const authorIdRaw = String(media.authorId?._id || media.authorId || media.author?._id || media.author || media.userId || "").trim();
    const authorDoc = authorIdRaw && Types.ObjectId.isValid(authorIdRaw)
      ? await (User as any).findById(authorIdRaw).select("_id telegramChatId role isAdmin").lean()
      : null;

    const rawAmount = Number(params.amount);
    const resolvedAmount =
      Number.isFinite(rawAmount) && rawAmount > 0
        ? Math.round(rawAmount)
        : getDefaultDownloadAmount(params.mediaType, media);

    const split = await resolveDownloadRevenueSplit({
      mediaDoc: media,
      authorDoc,
      totalAmount: resolvedAmount,
    });

    const existingTx = await (MediaPurchase as any).findOne({ transactionId: params.transactionId }).lean();
    let isNewPurchase = !existingTx;

    if (isNewPurchase) {
      try {
        await (MediaPurchase as any).create({
          userId: new Types.ObjectId(params.userId),
          mediaType: params.mediaType,
          mediaId: new Types.ObjectId(params.mediaId),
          authorId: authorIdRaw && Types.ObjectId.isValid(authorIdRaw) ? new Types.ObjectId(authorIdRaw) : undefined,
          amount: resolvedAmount,
          revenueRecipient: split.recipient,
          authorEarnedAmount: split.authorEarnedAmount,
          platformEarnedAmount: split.platformEarnedAmount,
          provider: params.provider,
          transactionId: params.transactionId,
          status: "PAID",
        });
      } catch (createErr: any) {
        if (createErr?.code === 11000) {
          isNewPurchase = false;
        } else {
          throw createErr;
        }
      }
    }

    const fieldToUpdate = params.mediaType === "video" ? "purchasedVideos" : "purchasedTracks";
    await (User as any).updateOne(
      { _id: new Types.ObjectId(params.userId) },
      { $addToSet: { [fieldToUpdate]: new Types.ObjectId(params.mediaId) } }
    );

    if (isNewPurchase) {
      if (split.recipient === "author" && split.authorEarnedAmount > 0 && authorDoc?.telegramChatId) {
        const displayTitle = [media.singer, media.title].filter(Boolean).join(" — ") || String(params.mediaId);
        await notifyAuthorAboutSale(
          String(authorDoc.telegramChatId),
          displayTitle,
          split.authorEarnedAmount
        ).catch((err) => console.warn("⚠️ [AUTHOR SALE TG WARNING]:", err));
      }

      await sendAdminTelegramNotification({
        mediaType: params.mediaType,
        mediaId: String(params.mediaId),
        mediaTitle: String(media.title || ""),
        mediaSinger: String(media.singer || ""),
        userId: String(params.userId),
        amount: resolvedAmount,
        recipient: split.recipient,
        provider: String(params.provider || "gateway"),
        transactionId: String(params.transactionId),
      }).catch((tgErr) => {
        console.warn("⚠️ [TELEGRAM PURCHASE NOTIFICATION WARNING]:", tgErr);
      });
    }

    revalidatePath("/dashboard");
    revalidatePath("/dashboard/profile");
    revalidatePath(params.mediaType === "video" ? "/videos" : "/tracks");
    return {
      success: true,
      amount: resolvedAmount,
      revenueRecipient: split.recipient,
      authorEarnedAmount: split.authorEarnedAmount,
      platformEarnedAmount: split.platformEarnedAmount,
    };
  } catch (error) {
    console.error("🔥 [CONFIRM MEDIA PURCHASE ERROR]:", error);
    return { success: false, errorCode: "SERVER_ERROR" };
  }
}