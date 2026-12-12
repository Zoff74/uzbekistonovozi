// src/app/api/health/route.ts
export const dynamic = "force-dynamic";
export const revalidate = 0;
import { NextResponse } from "next/server";
export async function GET() {
  return NextResponse.json({ ok: true, ts: Date.now() }, { status: 200 });
}
export async function HEAD() {
  return new NextResponse(null, { status: 200 });
}