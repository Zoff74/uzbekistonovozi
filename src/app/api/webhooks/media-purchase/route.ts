export const dynamic = "force-dynamic";
export const revalidate = 0;

import { NextRequest, NextResponse } from "next/server";
import crypto from "crypto";
import { Types } from "mongoose";
import { confirmMediaPurchaseAction } from "@/actions/purchaseActions";

function timingSafeEqualStr(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length === 0 || bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function isGatewayRequestAuthorized(req: NextRequest, rawBody: string): boolean {
  const secret = String(process.env.MEDIA_PAYMENT_WEBHOOK_SECRET || "").trim();
  if (!secret) return false;

  const headerSecret = String(req.headers.get("x-webhook-secret") || "").trim();
  if (headerSecret && timingSafeEqualStr(headerSecret, secret)) return true;

  const signature = String(req.headers.get("x-webhook-signature") || "").trim();
  if (signature) {
    const cleanSig = signature.replace(/^sha256=/i, "").trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(cleanSig)) return false;
    const expectedHex = crypto.createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");
    return timingSafeEqualStr(cleanSig, expectedHex);
  }

  return false;
}

export async function POST(req: NextRequest) {
  try {
    const rawBody = await req.text();
    if (!isGatewayRequestAuthorized(req, rawBody)) {
      return NextResponse.json({ success: false, error: "INVALID_WEBHOOK_SIGNATURE" }, { status: 401 });
    }

    let payload: any = null;
    try {
      payload = JSON.parse(rawBody || "{}");
    } catch {
      return NextResponse.json({ success: false, error: "INVALID_JSON_PAYLOAD" }, { status: 400 });
    }

    const status = String(payload?.status || payload?.state || "").toUpperCase();
    if (!["PAID", "SUCCESS", "COMPLETED", "CONFIRMED"].includes(status)) {
      return NextResponse.json({ success: true, ignored: true, status }, { status: 200 });
    }

    const meta = payload?.metadata || payload?.payload || payload || {};
    const userId = String(meta?.userId || payload?.userId || "").trim();
    const rawType = String(meta?.mediaType || payload?.mediaType || "").trim().toLowerCase();
    const mediaType: "track" | "video" | "" = rawType === "track" || rawType === "video" ? rawType : "";
    const mediaId = String(meta?.mediaId || payload?.mediaId || "").trim();
    const rawAmount = Number(payload?.amount ?? meta?.amount);
    const amount = Number.isFinite(rawAmount) && rawAmount > 0 ? Math.round(rawAmount) : undefined;
    const provider = String(payload?.provider || meta?.provider || "gateway").trim().toLowerCase();
    const transactionId = String(payload?.transactionId || payload?.transId || payload?.id || meta?.transactionId || "").trim();

    if (!userId || !mediaType || !mediaId || !transactionId) {
      return NextResponse.json({ success: false, error: "MISSING_PAYMENT_METADATA" }, { status: 400 });
    }
    if (!Types.ObjectId.isValid(userId) || !Types.ObjectId.isValid(mediaId)) {
      return NextResponse.json({ success: false, error: "INVALID_OBJECT_ID" }, { status: 400 });
    }

    const result = await confirmMediaPurchaseAction({
      userId,
      mediaType,
      mediaId,
      amount,
      provider,
      transactionId,
      verifiedByGateway: true,
    });

    if (!result.success) {
      return NextResponse.json({ success: false, error: result.errorCode || "CONFIRM_FAILED" }, { status: 422 });
    }

    return NextResponse.json({
      success: true,
      transactionId,
      userId,
      mediaType,
      mediaId,
      revenueRecipient: result.revenueRecipient,
      authorEarnedAmount: result.authorEarnedAmount,
      platformEarnedAmount: result.platformEarnedAmount,
    }, { status: 200 });
  } catch (error) {
    console.error("🔥 [MEDIA PURCHASE WEBHOOK ERROR]:", error);
    return NextResponse.json({ success: false, error: "WEBHOOK_PROCESSING_ERROR" }, { status: 500 });
  }
}