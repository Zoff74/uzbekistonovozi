import { NextRequest, NextResponse } from "next/server";
import { getUploadProgressMap } from "@/app/api/upload/route";

// src\app\api\upload\progress\[uploadId]\route.ts
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const runtime = "nodejs";

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate",
  Pragma: "no-cache",
  Expires: "0",
};

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ uploadId: string }> }
) {
  const { uploadId } = await context.params;
  const map = getUploadProgressMap();
  const state = map.get(uploadId);

  if (!state) {
    return NextResponse.json(
      {
        uploadId,
        stage: "uploading",
        percent: 0,
        isFinal: false,
      },
      { status: 200, headers: NO_STORE_HEADERS }
    );
  }

  return NextResponse.json(
    {
      ...state,
      uploadId,
      isFinal: state.stage === "done" || state.stage === "error",
    },
    { status: 200, headers: NO_STORE_HEADERS }
  );
}