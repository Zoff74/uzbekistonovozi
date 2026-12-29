export const dynamic = "force-dynamic";
export const revalidate = 0;

import crypto from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { Types } from "mongoose";
import { authOptions } from "@/app/api/auth/[...nextauth]/auth.config";
import { dbConnect } from "@/lib/mongoose";
import { Video } from "@/models/Video";
import { confirmMediaPurchaseAction } from "@/actions/purchaseActions";
import { getMediaEnvTariffs } from "@/lib/envConfig";

const ALLOWED_PROVIDERS = new Set(["click", "payme", "uzum"]);

export async function POST(req: NextRequest) {
  try {
    const session = await getServerSession(authOptions);
    const sessionUserId = String((session?.user as any)?.id || "").trim();
    if (!session || !sessionUserId || !Types.ObjectId.isValid(sessionUserId)) {
      return NextResponse.json({ success: false, error: "UNAUTHORIZED" }, { status: 401 });
    }

    const body = await req.json().catch(() => null);
    const videoId = String(body?.videoId || "").trim();
    const rawProvider = String(body?.provider || "click").trim().toLowerCase();
    const provider = ALLOWED_PROVIDERS.has(rawProvider) ? rawProvider : "click";

    if (!Types.ObjectId.isValid(videoId)) {
      return NextResponse.json({ success: false, error: "INVALID_VIDEO_ID" }, { status: 400 });
    }

    await dbConnect();
    const video = await (Video as any).findById(videoId).select("_id downloadPrice").lean();
    if (!video) {
      return NextResponse.json({ success: false, error: "VIDEO_NOT_FOUND" }, { status: 404 });
    }

    const videoPrice = Number(video.downloadPrice);
    const amount =
      Number.isFinite(videoPrice) && videoPrice > 0
        ? Math.round(videoPrice)
        : getMediaEnvTariffs("video").downloadPrice;
    const transactionId = `srv_${sessionUserId}_${videoId}_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;

    // Временный контур до подключения реального callback от Click/Payme/Uzum:
    // TODO: заменить на проверку реального статуса транзакции у платёжного шлюза перед выдачей verifiedByGateway: true.
    const result = await confirmMediaPurchaseAction({
      userId: sessionUserId,
      mediaType: "video",
      mediaId: videoId,
      amount,
      provider,
      transactionId,
      verifiedByGateway: true,
    });

    if (!result.success) {
      return NextResponse.json(
        { success: false, error: result.errorCode || "CONFIRM_FAILED" },
        { status: 422 }
      );
    }

    return NextResponse.json(
      {
        success: true,
        transactionId,
        amount,
        provider,
        revenueRecipient: result.revenueRecipient,
        authorEarnedAmount: result.authorEarnedAmount,
        platformEarnedAmount: result.platformEarnedAmount,
      },
      { status: 200 }
    );
  } catch (error) {
    console.error("🔥 [VIDEO PURCHASE CONFIRM ERROR]:", error);
    return NextResponse.json({ success: false, error: "PURCHASE_CONFIRM_ERROR" }, { status: 500 });
  }
}