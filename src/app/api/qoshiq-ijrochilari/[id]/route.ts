import { NextResponse } from "next/server";
import { Types, Model } from "mongoose";
import { dbConnect } from "@/lib/mongoose";
import User from "@/models/User";
import { Track, ITrack } from "@/models/Track";
import { Video, IVideo } from "@/models/Video";
interface RouteParams { params: Promise<{ id: string }>; }
const DAY_MS = 24 * 60 * 60 * 1000;
function isUserUnlimited(userRecord: any): boolean {
  if (!userRecord) return false;
  if (userRecord.role === "admin" || userRecord.isAdmin === true) return true;
  const unlimitedIds = String(process.env.UNLIMITED_USER_IDS || "").split(",").map((s) => s.trim()).filter(Boolean);
  const strId = String(userRecord._id || "");
  return Boolean(strId && unlimitedIds.includes(strId));
}
function isItemExpired(item: any, nowMs: number): boolean {
  if (!item) return false;
  if (item.status === "EXPIRED") return true;
  if (item.expiresAt) {
    const expMs = new Date(item.expiresAt).getTime();
    if (Number.isFinite(expMs) && expMs <= nowMs) return true;
  }
  if (item.isPaidActive === true) return false;
  const createdMs = item.createdAt ? new Date(item.createdAt).getTime() : 0;
  return Number.isFinite(createdMs) && createdMs > 0 && nowMs - createdMs > DAY_MS;
}
export async function GET(request: Request, { params }: RouteParams) {
  try {
    await dbConnect();
    const { id } = await params;
    if (!Types.ObjectId.isValid(id)) return NextResponse.json({ error: "Invalid ID format" }, { status: 400 });
    const singerRecord: any = await User.findById(id).lean();
    if (!singerRecord) return NextResponse.json({ error: "Singer not found" }, { status: 404 });
    const objectId = new Types.ObjectId(id);
    const [rawTracks, rawClips] = await Promise.all([(Track as Model<ITrack>).find({ authorId: objectId }).lean(), (Video as Model<IVideo>).find({ authorId: objectId }).lean()]);
    const nowMs = Date.now();
    const unlimited = isUserUnlimited(singerRecord);
    const tracks = rawTracks.map((t: any) => ({ ...t, isExpired: !unlimited && isItemExpired(t, nowMs) }));
    const clips = rawClips.map((c: any) => ({ ...c, isExpired: !unlimited && isItemExpired(c, nowMs) }));
    const hasOverdueContent = !unlimited && [...tracks, ...clips].some((item: any) => item.isExpired);
    const totalPlaysCount = tracks.reduce((acc, t: any) => acc + (Number(t.plays) || 0), 0);
    const userOccupations = Array.isArray(singerRecord.occupations) && singerRecord.occupations.length > 0 ? singerRecord.occupations : singerRecord.occupation ? singerRecord.occupation.split(",").map((s: string) => s.trim()).filter(Boolean) : [];
    const roleLabel = userOccupations.length > 0 ? userOccupations.join(", ") : singerRecord.occupation || singerRecord.role || "Хонанда / Ижрочи";
    return NextResponse.json({
      singer: {
        _id: singerRecord._id,
        name: singerRecord.username,
        role: roleLabel,
        occupation: singerRecord.occupation || "",
        occupations: userOccupations,
        instruments: Array.isArray(singerRecord.instruments) ? singerRecord.instruments : [],
        instrumentIds: Array.isArray(singerRecord.instrumentIds) ? singerRecord.instrumentIds : [],
        avatar: singerRecord.image,
        bio: singerRecord.bio,
        phone: hasOverdueContent ? "" : singerRecord.phoneNumber,
        telegram: hasOverdueContent ? "" : singerRecord.telegram,
        email: hasOverdueContent ? "" : singerRecord.email,
        isVerified: singerRecord.isTelegramVerified || false,
        isOverdue: hasOverdueContent,
        stats: { totalTracks: tracks.length, totalPlays: totalPlaysCount > 1000 ? `${(totalPlaysCount / 1000).toFixed(1)}K` : String(totalPlaysCount) },
      },
      tracks,
      clips,
    });
  } catch (error) {
    console.error("API Error fetching singer profile:", error);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}