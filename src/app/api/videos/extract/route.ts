//src\app\api\videos\extract\route.ts
export const dynamic = 'force-dynamic';
export const revalidate = 0;

import { NextResponse, NextRequest } from "next/server";

export async function GET(req: NextRequest) {
    const { searchParams } = new URL(req.url);
    const rawParam = searchParams.get("url") || searchParams.get("fileId");

    if (!rawParam) {
        return NextResponse.json({ error: "File ID or URL is required" }, { status: 400 });
    }

    try {
        const cleanedParam = rawParam.trim().split("?")[0].replace(/\/+$/, "");
        if (!cleanedParam || cleanedParam === "undefined" || cleanedParam === "null") {
            return NextResponse.json({ error: "Invalid fileId or URL" }, { status: 400 });
        }

        let messageId = "";
        let channelUsername = process.env.TELEGRAM_VIDEO_CHAT_ID || "@uzbekistonovozi_video";

        if (cleanedParam.includes("t.me/")) {
            const match = cleanedParam.match(/\/([^\/]+)\/(\d+)$/);
            if (match) {
                channelUsername = match[1];
                messageId = match[2];
            }
        } else {
            messageId = cleanedParam;
        }

        if (!messageId) {
            return NextResponse.json({ error: "Could not extract message ID" }, { status: 400 });
        }

        const cleanChannelName = channelUsername.replace("@", "");
        const directPostUrl = `https://t.me/${cleanChannelName}/${messageId}`;

        return NextResponse.json({
            success: true,
            videoUrl: `/api/videos/stream/${encodeURIComponent(messageId)}`,
            fileId: messageId,
            messageId: messageId,
            directUrl: directPostUrl
        });
    } catch (error: any) {
        console.error("🔥 [EXTRACT CRITICAL ERROR]:", error);
        return NextResponse.json({ error: error.message || "Internal server error" }, { status: 500 });
    }
}