import { NextResponse, NextRequest } from "next/server";
import { dbConnect } from "@/lib/mongoose";
import User from "@/models/User";
export const dynamic = 'force-dynamic';
export const revalidate = 0;
function buildInstrumentSlug(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9а-яўғқҳҷӯӣқçğşîâû -]/g, '').split(/\s+/).filter(Boolean).sort().join('-');
}
export async function GET(req: NextRequest) {
  try {
    await dbConnect();
    const searchParams = req.nextUrl.searchParams;
    const instrumentFilter = searchParams.get("instrument")?.trim() || "";
    const instrumentIdFilter = searchParams.get("instrumentId")?.trim() || "";
    const baseCondition: any = {
      $or: [
        { "instruments.0": { $exists: true } },
        { "instrumentIds.0": { $exists: true } },
        { instrument: { $exists: true, $ne: "" } },
        { instrumentId: { $exists: true, $ne: "" } },
        { occupations: { $in: ["musiqachi", "Мусиқачи"] } },
        { occupation: { $regex: /musiqachi|мусиқачи/i } },
      ],
    };
    const filterConditions: any[] = [baseCondition];
    if (instrumentIdFilter) {
      const normalizedSlug = buildInstrumentSlug(instrumentIdFilter);
      filterConditions.push({
        $or: [
          { instrumentIds: { $in: [instrumentIdFilter, normalizedSlug] } },
          { instrumentId: { $in: [instrumentIdFilter, normalizedSlug] } },
        ],
      });
    }
    if (instrumentFilter) {
      const normalizedSlug = buildInstrumentSlug(instrumentFilter);
      filterConditions.push({
        $or: [
          { instruments: { $regex: instrumentFilter, $options: "i" } },
          { instrument: { $regex: instrumentFilter, $options: "i" } },
          { instrumentIds: normalizedSlug },
        ],
      });
    }
    const query = filterConditions.length > 1 ? { $and: filterConditions } : baseCondition;
    const users = await User.find(query).lean();
    const musicians = users.map((user: any) => {
      const userInstruments =
        Array.isArray(user.instruments) && user.instruments.length > 0
          ? user.instruments
          : user.instrument
            ? [user.instrument]
            : ["Мусиқачи"];
      const userInstrumentIds =
        Array.isArray(user.instrumentIds) && user.instrumentIds.length > 0
          ? user.instrumentIds
          : user.instrumentId
            ? [user.instrumentId]
            : userInstruments.map((inst: string) => buildInstrumentSlug(inst));
      const userOccupations =
        Array.isArray(user.occupations) && user.occupations.length > 0
          ? user.occupations
          : user.occupation
            ? user.occupation.split(",").map((s: string) => s.trim()).filter(Boolean)
            : [];
      return {
        _id: user._id,
        name: user.username,
        avatar: user.image,
        role: userInstruments.join(", "),
        occupation: user.occupation || "",
        occupations: userOccupations,
        instruments: userInstruments,
        instrumentIds: userInstrumentIds,
      };
    });
    return NextResponse.json(
      { success: true, musicians },
      {
        headers: {
          'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
          'Pragma': 'no-cache',
          'Expires': '0',
        },
      }
    );
  } catch (error) {
    console.error("Error fetching musicians:", error);
    return NextResponse.json({ success: false, error: "Internal Server Error" }, { status: 500 });
  }
}