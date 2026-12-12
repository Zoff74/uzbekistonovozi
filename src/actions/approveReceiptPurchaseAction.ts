"use server";

import { Types } from "mongoose";
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/auth.config";
import { dbConnect } from "@/lib/mongoose";
import User from "@/models/User";
import { confirmMediaPurchaseAction } from "@/actions/purchaseActions";

function isDbAdmin(userDoc: any, userId: string): boolean {
  if (!userDoc) return false;
  if (userDoc.role === "admin" || userDoc.isAdmin === true) return true;
  const adminIds = String(process.env.ADMIN_USER_IDS || process.env.UNLIMITED_USER_IDS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const idStr = String(userId || userDoc._id || "");
  return Boolean(idStr && adminIds.includes(idStr));
}

function getFallbackDownloadPrice(mediaType: "track" | "video"): number {
  if (mediaType === "video") {
    const val = Number(process.env.NEXT_PUBLIC_VIDEO_DOWNLOAD_PRICE || 10000);
    return Number.isFinite(val) && val > 0 ? Math.round(val) : 10000;
  }
  const val = Number(process.env.NEXT_PUBLIC_TRACK_DOWNLOAD_PRICE || 5000);
  return Number.isFinite(val) && val > 0 ? Math.round(val) : 5000;
}

export async function approveReceiptPurchaseAction(params: {
  userId: string;
  mediaType: "track" | "video";
  mediaId: string;
  amount?: number;
  receiptId?: string;
  providerLabel?: string;
}) {
  try {
    const session = await getServerSession(authOptions);
    const sessionUserId = String((session?.user as any)?.id || (session?.user as any)?._id || "").trim();
    if (!session || !sessionUserId || !Types.ObjectId.isValid(sessionUserId)) {
      return { success: false, errorCode: "FORBIDDEN_ADMIN_ONLY" };
    }

    await dbConnect();
    const actorUser: any = await (User as any)
      .findById(sessionUserId)
      .select("_id role isAdmin")
      .lean();

    if (!actorUser || !isDbAdmin(actorUser, sessionUserId)) {
      return { success: false, errorCode: "FORBIDDEN_ADMIN_ONLY" };
    }

    const mediaType = params.mediaType === "video" ? "video" : "track";
    const cleanReceiptId = String(params.receiptId || "").trim();
    const transactionId = cleanReceiptId
      ? `receipt:${cleanReceiptId}`
      : `receipt:${mediaType}:${params.mediaId}:${params.userId}:${Date.now()}`;

    const provider = String(params.providerLabel || "admin_receipt").trim() || "admin_receipt";
    const rawAmount = Number(params.amount);
    const amount =
      Number.isFinite(rawAmount) && rawAmount > 0 ? Math.round(rawAmount) : getFallbackDownloadPrice(mediaType);

    return await confirmMediaPurchaseAction({
      userId: String(params.userId || "").trim(),
      mediaType,
      mediaId: String(params.mediaId || "").trim(),
      amount,
      provider,
      transactionId,
      verifiedByGateway: true,
    });
  } catch (error) {
    console.error("🔥 [APPROVE RECEIPT PURCHASE ERROR]:", error);
    return { success: false, errorCode: "SERVER_ERROR" };
  }
}