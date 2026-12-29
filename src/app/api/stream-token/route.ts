//src\app\api\stream-token\route.ts
export const dynamic = "force-dynamic";
export const revalidate = 0;

import { NextRequest, NextResponse } from "next/server";
import { isValidStreamMediaKind, signStreamToken } from "@/lib/streamToken";

export async function GET(request: NextRequest) {
  try {
    const kindParam = request.nextUrl.searchParams.get("kind");
    const fileId = String(request.nextUrl.searchParams.get("fileId") || "").trim();

    if (!isValidStreamMediaKind(kindParam) || !fileId || fileId === "undefined" || fileId === "null") {
      return NextResponse.json({ error: "Некорректные параметры запроса токена" }, { status: 400 });
    }

    const { token, expiresAt } = signStreamToken(kindParam, fileId);

    return NextResponse.json(
      { token, expiresAt },
      {
        status: 200,
        headers: {
          "Cache-Control": "no-store, no-cache, must-revalidate",
        },
      }
    );
  } catch (error) {
    console.error("Ошибка генерации stream-токена:", error);
    return NextResponse.json({ error: "Ошибка сервера при выдаче токена" }, { status: 500 });
  }
}