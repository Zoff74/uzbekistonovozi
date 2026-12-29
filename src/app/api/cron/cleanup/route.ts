export const dynamic = "force-dynamic";
export const revalidate = 0;
import { NextRequest, NextResponse } from "next/server";
import { Types } from "mongoose";
import { dbConnect } from "@/lib/mongoose";
import { Track } from "@/models/Track";
import { Video } from "@/models/Video";
import User from "@/models/User";
import { processExpiryRemindersAction } from "@/lib/placementTariffs";
function isAuthorized(req: NextRequest): boolean {
  const secret = String(process.env.CRON_SECRET || "").trim();
  if (!secret) return false;
  const auth = String(req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
  const headerKey = String(req.headers.get("x-cron-secret") || "").trim();
  return auth === secret || headerKey === secret;
}
async function handleCleanup(req: NextRequest) {
  if (!isAuthorized(req)) return NextResponse.json({ success: false, error: "UNAUTHORIZED" }, { status: 401 });
  try {
    const nowMs = Date.now();
    const now = new Date(nowMs);
    const reminders = await processExpiryRemindersAction(nowMs);
    await dbConnect();
    const unlimitedIds = String(process.env.UNLIMITED_USER_IDS || "").split(",").map((s) => s.trim()).filter(Boolean);
    const adminReceiverId = String(process.env.ADMIN_RECEIVER_ID || "").trim();
    const admins = await (User as any).find({ $or: [{ role: "admin" }, { isAdmin: true }] }, { _id: 1 }).lean();
    const exemptStrIds = Array.from(new Set([...unlimitedIds, ...(adminReceiverId ? [adminReceiverId] : []), ...admins.map((u: any) => String(u._id))]));
    const exemptObjIds = exemptStrIds.filter((id) => Types.ObjectId.isValid(id)).map((id) => new Types.ObjectId(id));
    const exemptAll = Array.from(new Set([...exemptStrIds, ...exemptObjIds]));
    const expiredFilter = { expiresAt: { $ne: null, $lte: now }, status: { $ne: "EXPIRED" }, ...(exemptAll.length ? { authorId: { $nin: exemptAll }, userId: { $nin: exemptAll }, author: { $nin: exemptAll } } : {}) };
    const [tracksRes, videosRes] = await Promise.all([(Track as any).updateMany(expiredFilter, { $set: { status: "EXPIRED", isPaidActive: false } }), (Video as any).updateMany(expiredFilter, { $set: { status: "EXPIRED", isPaidActive: false } })]);
    return NextResponse.json({ success: true, reminders, expired: { tracks: tracksRes.modifiedCount || 0, videos: videosRes.modifiedCount || 0 } });
  } catch (err: any) {
    console.error("[CRON CLEANUP ERROR]:", err);
    return NextResponse.json({ success: false, error: "SERVER_ERROR" }, { status: 500 });
  }
}
export async function GET(req: NextRequest) { return handleCleanup(req); }
export async function POST(req: NextRequest) { return handleCleanup(req); }