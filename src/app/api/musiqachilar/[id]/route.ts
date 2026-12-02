import { NextResponse } from "next/server";
import { Types, Model } from "mongoose";
import { dbConnect } from "@/lib/mongoose";
import User from "@/models/User";
import { Track, ITrack } from "@/models/Track";
import { Video, IVideo } from "@/models/Video";

interface RouteParams {
  params: Promise<{
    id: string;
  }>;
}

const DAY_MS = 24 * 60 * 60 * 1000;

function isUserUnlimited(userRecord: any): boolean {
  if (!userRecord) return false;
  if (userRecord.role === "admin" || userRecord.isAdmin === true) return true;
  const unlimitedIds = String(process.env.UNLIMITED_USER_IDS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const strId = String(userRecord._id || "");
  return Boolean(strId && unlimitedIds.includes(strId));
}

function isItemOverdue(item: any, nowMs: number): boolean {
  if (!item || item.isPaidActive === true) return false;
  const createdMs = item.createdAt ? new Date(item.createdAt).getTime() : 0;
  if (!Number.isFinite(createdMs) || createdMs <= 0) return false;
  return nowMs - createdMs > DAY_MS;
}

export async function GET(request: Request, { params }: RouteParams) {
  try {
    await dbConnect();
    const { id } = await params;
    if (!Types.ObjectId.isValid(id)) {
      return NextResponse.json({ error: "Invalid ID format" }, { status: 400 });
    }
    const musicianRecord: any = await User.findById(id).lean();
    if (!musicianRecord) {
      return NextResponse.json({ error: "Musician not found" }, { status: 404 });
    }
    const objectId = new Types.ObjectId(id);
    const tracks = await (Track as Model<ITrack>).find({ authorId: objectId }).lean();
    const clips = await (Video as Model<IVideo>).find({ authorId: objectId }).lean();
    const nowMs = Date.now();
    const unlimited = isUserUnlimited(musicianRecord);
    const hasOverdueContent =
      !unlimited &&
      ([...tracks, ...clips].some((item: any) => isItemOverdue(item, nowMs)));

    const totalPlaysCount = tracks.reduce((acc, t: any) => acc + (Number(t.plays) || 0), 0);
    const userInstruments =
      Array.isArray(musicianRecord.instruments) && musicianRecord.instruments.length > 0
        ? musicianRecord.instruments
        : musicianRecord.instrument
          ? [musicianRecord.instrument]
          : [];
    const userInstrumentIds =
      Array.isArray(musicianRecord.instrumentIds) && musicianRecord.instrumentIds.length > 0
        ? musicianRecord.instrumentIds
        : musicianRecord.instrumentId
          ? [musicianRecord.instrumentId]
          : [];
    const userOccupations =
      Array.isArray(musicianRecord.occupations) && musicianRecord.occupations.length > 0
        ? musicianRecord.occupations
        : musicianRecord.occupation
          ? musicianRecord.occupation.split(",").map((s: string) => s.trim()).filter(Boolean)
          : [];
    const roleLabel =
      userInstruments.length > 0
        ? userInstruments.join(", ")
        : userOccupations.length > 0
          ? userOccupations.join(", ")
          : musicianRecord.occupation || "Мусиқачи";
    return NextResponse.json({
      musician: {
        _id: musicianRecord._id,
        name: musicianRecord.username,
        role: roleLabel,
        occupation: musicianRecord.occupation || "",
        occupations: userOccupations,
        instrument: musicianRecord.instrument || userInstruments[0] || "",
        instrumentId: musicianRecord.instrumentId || userInstrumentIds[0] || "",
        instruments: userInstruments,
        instrumentIds: userInstrumentIds,
        avatar: musicianRecord.image,
        bio: musicianRecord.bio,
        phone: hasOverdueContent ? "" : musicianRecord.phoneNumber,
        telegram: hasOverdueContent ? "" : musicianRecord.telegram,
        email: hasOverdueContent ? "" : musicianRecord.email,
        isVerified: musicianRecord.isTelegramVerified || false,
        isOverdue: hasOverdueContent,
        stats: {
          totalTracks: tracks.length,
          totalPlays: totalPlaysCount > 1000 ? `${(totalPlaysCount / 1000).toFixed(1)}K` : String(totalPlaysCount),
        }
      },
      tracks,
      clips,
    });
  } catch (error) {
    console.error("API Error fetching musician profile:", error);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}