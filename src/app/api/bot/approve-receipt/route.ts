export const dynamic = "force-dynamic";
export const revalidate = 0;
import { NextRequest, NextResponse } from "next/server";
import crypto from "crypto";
import { Types } from "mongoose";
import { dbConnect } from "@/lib/mongoose";
import User from "@/models/User";
import { confirmMediaPurchaseAction } from "@/actions/purchaseActions";
function timingSafeEqualStr(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}
function isBotRequestAuthorized(req: NextRequest): boolean {
  const expectedSecret = String(process.env.BOT_RECEIPT_WEBHOOK_SECRET || process.env.MEDIA_PAYMENT_WEBHOOK_SECRET || "").trim();
  if (!expectedSecret) return false;
  const headerSecret = String(req.headers.get("x-bot-secret") || "").trim();
  if (headerSecret && timingSafeEqualStr(headerSecret, expectedSecret)) return true;
  const authHeader = String(req.headers.get("authorization") || "").trim();
  const bearerToken = authHeader.toLowerCase().startsWith("bearer ") ? authHeader.slice(7).trim() : "";
  if (bearerToken && timingSafeEqualStr(bearerToken, expectedSecret)) return true;
  return false;
}
async function isAuthorizedBotAdmin(params: { adminTelegramChatId?: string; adminUserId?: string }): Promise<boolean> {
  const chatId = String(params.adminTelegramChatId || "").trim();
  const adminUserId = String(params.adminUserId || "").trim();
  const envAdminChatId = String(process.env.ADMIN_TELEGRAM_CHAT_ID || "").trim();
  const adminIds = String(process.env.ADMIN_USER_IDS || process.env.UNLIMITED_USER_IDS || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (chatId && envAdminChatId && chatId === envAdminChatId) return true;
  if (adminUserId && adminIds.includes(adminUserId)) return true;
  await dbConnect();
  if (adminUserId && Types.ObjectId.isValid(adminUserId)) {
    const u: any = await (User as any).findById(adminUserId).select("_id role isAdmin").lean();
    if (u && (u.role === "admin" || u.isAdmin === true)) return true;
  }
  if (chatId) {
    const uByChat: any = await (User as any).findOne({ telegramChatId: chatId }).select("_id role isAdmin").lean();
    if (uByChat && (uByChat.role === "admin" || uByChat.isAdmin === true)) return true;
  }
  return false;
}
export async function POST(req: NextRequest) {
  try {
    if (!isBotRequestAuthorized(req)) return NextResponse.json({ success: false, error: "UNAUTHORIZED_BOT_REQUEST" }, { status: 401 });
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object") return NextResponse.json({ success: false, error: "INVALID_JSON_BODY" }, { status: 400 });
    const adminAllowed = await isAuthorizedBotAdmin({ adminTelegramChatId: body.adminTelegramChatId ?? body.fromChatId, adminUserId: body.adminUserId });
    if (!adminAllowed) return NextResponse.json({ success: false, error: "FORBIDDEN_ADMIN_ONLY" }, { status: 403 });
    const userId = String(body.userId || "").trim();
    const rawMediaType = String(body.mediaType || "").trim().toLowerCase();
    const mediaType: "track" | "video" | "" = rawMediaType === "track" || rawMediaType === "video" ? rawMediaType : "";
    const mediaId = String(body.mediaId || "").trim();
    const rawAmount = Number(body.amount);
    const amount = Number.isFinite(rawAmount) && rawAmount > 0 ? Math.round(rawAmount) : undefined;
    const receiptId = String(body.receiptId || "").trim();
    if (!userId || !mediaType || !mediaId) return NextResponse.json({ success: false, error: "MISSING_REQUIRED_FIELDS" }, { status: 400 });
    const transactionId = receiptId ? `bot_receipt:${receiptId}` : `bot_receipt:${mediaType}:${mediaId}:${userId}`;
    const result = await confirmMediaPurchaseAction({ userId, mediaType, mediaId, amount, provider: "telegram_bot_receipt", transactionId, verifiedByGateway: true });
    if (!result.success) return NextResponse.json({ success: false, error: result.errorCode || "CONFIRM_FAILED" }, { status: 422 });
    return NextResponse.json({ success: true, transactionId, userId, mediaType, mediaId, revenueRecipient: result.revenueRecipient, authorEarnedAmount: result.authorEarnedAmount, platformEarnedAmount: result.platformEarnedAmount }, { status: 200 });
  } catch (error) {
    console.error("🔥 [BOT APPROVE RECEIPT ERROR]:", error);
    return NextResponse.json({ success: false, error: "INTERNAL_SERVER_ERROR" }, { status: 500 });
  }
}