export const dynamic = "force-dynamic";
export const revalidate = 0;
import { NextRequest, NextResponse } from "next/server";
import crypto from "crypto";
import { Types } from "mongoose";
import { dbConnect } from "@/lib/mongoose";
import User from "@/models/User";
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
    const mediaType = String(body.mediaType || "").trim().toLowerCase();
    const receiptId = String(body.receiptId || "").trim();
    let targetChatId = String(body.buyerTelegramChatId || body.telegramChatId || "").trim();
    if (!targetChatId && userId && Types.ObjectId.isValid(userId)) {
      await dbConnect();
      const buyer: any = await (User as any).findById(userId).select("telegramChatId").lean();
      targetChatId = String(buyer?.telegramChatId || "").trim();
    }
    const botToken = String(process.env.TELEGRAM_BOT_TOKEN || "").trim();
    let notifiedUser = false;
    if (botToken && targetChatId) {
      const mediaLabel = mediaType === "video" ? "видео / клип" : "трек";
      const receiptLabel = receiptId ? ` (чек #${receiptId})` : "";
      const text = [`❌ <b>Оплата не подтверждена${receiptLabel}</b>`, `При проверке оплаты за скачивание (${mediaLabel}) обнаружена ошибка или платёж не поступил.`, `Проверьте сумму и реквизиты и отправьте чек повторно.`].join("\n");
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 5000);
      try {
        const tgRes = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chat_id: targetChatId, text, parse_mode: "HTML", disable_web_page_preview: true }), signal: controller.signal });
        notifiedUser = Boolean(tgRes?.ok);
      } catch { notifiedUser = false; } finally { clearTimeout(timeoutId); }
    }
    return NextResponse.json({ success: true, notifiedUser, receiptId: receiptId || null }, { status: 200 });
  } catch (error) {
    console.error("🔥 [BOT REJECT RECEIPT ERROR]:", error);
    return NextResponse.json({ success: false, error: "INTERNAL_SERVER_ERROR" }, { status: 500 });
  }
}