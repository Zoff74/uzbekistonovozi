// src/app/api/tracks/[id]/route.ts
import { NextResponse } from "next/server";
import { dbConnect } from "@/lib/mongoose";
import { Track } from "@/models/Track";
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/auth.config";
import { tr } from "@/utils/translate";
import { revalidatePath } from "next/cache";

const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;

function hasUnlimitedPrivileges(sessionUser: any): boolean {
    if (!sessionUser) return false;
    const isAdmin = sessionUser.isAdmin === true || sessionUser.role === "admin";
    if (isAdmin) return true;
    if (sessionUser.isPrivilegedPoster === true) return true;
    const userId = String(sessionUser.id || "");
    if (!userId) return false;
    const rawIds = process.env.UNLIMITED_USER_IDS || "";
    const unlimitedSet = new Set(
        rawIds
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean)
    );
    return unlimitedSet.has(userId);
}

// 0. Получение трека
export async function GET(
    request: Request,
    { params }: { params: Promise<{ id: string }> | { id: string } }
) {
    try {
        await dbConnect();
        const { id } = await params;

        const track = await (Track as any).findById(id);
        if (!track) {
            return NextResponse.json({
                error: tr("Трек топилмади", "Trek topilmadi", "Трек не найден", "Track not found")
            }, { status: 404 });
        }

        return NextResponse.json({ success: true, track });
    } catch (error) {
        console.error("Get Track Error:", error);
        return NextResponse.json({
            error: tr("Сервер хатолиги", "Server xatoligi", "Ошибка сервера", "Server error")
        }, { status: 500 });
    }
}

// 1. Удаление трека
export async function DELETE(
    request: Request,
    { params }: { params: Promise<{ id: string }> | { id: string } }
) {
    try {
        const session = await getServerSession(authOptions);

        if (!session || !session.user) {
            return NextResponse.json({
                error: tr("Авторизация талаб қилинади", "Avtorizatsiya talab qilinadi", "Требуется авторизация", "Authorization required")
            }, { status: 401 });
        }

        await dbConnect();
        const { id } = await params;

        const track = await (Track as any).findById(id);
        if (!track) {
            return NextResponse.json({
                error: tr("Трек топилмади", "Trek topilmadi", "Трек не найден", "Track not found")
            }, { status: 404 });
        }

        const userId = String((session.user as any).id || "");
        const hasUnlimited = hasUnlimitedPrivileges(session.user);

        const trackAuthor = track.authorId || track.author || track.userId;
        const isAuthor = Boolean(trackAuthor && userId && trackAuthor.toString() === userId);

        if (!isAuthor && !hasUnlimited) {
            return NextResponse.json({
                error: tr("Рухсат йўқ", "Ruxsat yo'q", "Доступ запрещен", "Access denied")
            }, { status: 403 });
        }

        // ---------------------------------------------------------
        // 1. УДАЛЕНИЕ ОБЛОЖКИ ИЗ IMAGEKIT
        // ---------------------------------------------------------
        const imageFileId = track.imageFileId || track.coverFileId;
        const imageKitPrivateKey = process.env.IMAGEKIT_PRIVATE_KEY;

        if (imageKitPrivateKey && imageFileId) {
            try {
                const credentials = Buffer.from(imageKitPrivateKey + ":").toString("base64");
                await fetch(`https://api.imagekit.io/v1/files/${imageFileId}`, {
                    method: "DELETE",
                    headers: {
                        Authorization: `Basic ${credentials}`,
                    },
                });
            } catch (imgErr) {
                console.error("Ошибка удаления обложки из ImageKit:", imgErr);
            }
        }

        // ---------------------------------------------------------
        // 2. УДАЛЕНИЕ СООБЩЕНИЯ С АУДИО ИЗ TELEGRAM
        // ---------------------------------------------------------
        const botToken = process.env.TELEGRAM_BOT_TOKEN;
        const messageId = track.telegramMessageId || track.messageId;
        const chatId =
            track.telegramChatId ||
            track.chatId ||
            process.env.TELEGRAM_TRACK_CHAT_ID ||
            process.env.TELEGRAM_STORAGE_CHAT_ID;

        if (botToken && messageId && chatId) {
            try {
                await fetch(`https://api.telegram.org/bot${botToken}/deleteMessage`, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                        chat_id: chatId,
                        message_id: messageId,
                    }),
                });
            } catch (tgErr) {
                console.error("Ошибка удаления сообщения из Telegram:", tgErr);
            }
        }

        // 3. Удаление из MongoDB
        await (Track as any).findByIdAndDelete(id);

        revalidatePath("/");
        revalidatePath("/dashboard");
        revalidatePath("/catalogMusic");
        revalidatePath("/catalogSongs");
        revalidatePath("/catalogVokal");
        revalidatePath("/catalogInstrumentalMusic");
        revalidatePath("/api/tracks");

        return NextResponse.json({
            success: true,
            message: tr("Трек ўчирилди", "Trek o'chirildi", "Трек удален", "Track deleted")
        });
    } catch (error) {
        console.error("Delete Track Error:", error);
        return NextResponse.json({
            error: tr("Сервер хатолиги", "Server xatoligi", "Ошибка сервера", "Server error")
        }, { status: 500 });
    }
}

// 2. Редактирование / Обновление трека
export async function PUT(
    request: Request,
    { params }: { params: Promise<{ id: string }> | { id: string } }
) {
    try {
        const session = await getServerSession(authOptions);

        if (!session || !session.user) {
            return NextResponse.json({
                error: tr("Авторизация талаб қилинади", "Avtorizatsiya talab qilinadi", "Требуется авторизация", "Authorization required")
            }, { status: 401 });
        }

        await dbConnect();
        const { id } = await params;
        const body = await request.json();

        const track = await (Track as any).findById(id);
        if (!track) {
            return NextResponse.json({
                error: tr("Трек топилмади", "Trek topilmadi", "Трек не найден", "Track not found")
            }, { status: 404 });
        }

        const userId = String((session.user as any).id || "");
        const hasUnlimited = hasUnlimitedPrivileges(session.user);

        const trackAuthor = track.authorId || track.author || track.userId;
        const isAuthor = Boolean(trackAuthor && userId && trackAuthor.toString() === userId);

        if (!isAuthor && !hasUnlimited) {
            return NextResponse.json({
                error: tr("Рухсат йўқ", "Ruxsat yo'q", "Доступ запрещен", "Access denied")
            }, { status: 403 });
        }

        if (body.title !== undefined) track.title = body.title;
        if (body.singer !== undefined) track.singer = body.singer;
        if (body.genre !== undefined) track.genre = body.genre;
        if (body.description !== undefined) track.description = body.description;
        if (body.cover !== undefined) track.cover = body.cover;
        if (body.status !== undefined) track.status = body.status;

        if (body.audioUrl !== undefined && body.audioUrl !== track.audioUrl) {
            if (body.audioUrl === "") {
                track.audioUrl = "";
            } else {
                const createdAtTime = new Date(track.createdAt || track._id.getTimestamp()).getTime();
                const now = Date.now();

                if (!hasUnlimited && now - createdAtTime > TWENTY_FOUR_HOURS_MS) {
                    return NextResponse.json(
                        { error: tr("Аудиофайлни ўзгартириш муддати (24 соат) тугаган!", "Audiofaylni o'zgartirish muddati (24 soat) tugagan!", "Срок изменения аудиофайла (24 часа) истек!", "The time limit (24 hours) for changing the audio file has expired!") },
                        { status: 400 }
                    );
                }
                track.audioUrl = body.audioUrl;
            }
        }

        await track.save();

        revalidatePath("/");
        revalidatePath("/dashboard");
        revalidatePath("/catalogMusic");

        return NextResponse.json({
            success: true,
            message: tr("Трек янгиланди", "Trek yangilandi", "Трек обновлен", "Track updated"),
            track
        });
    } catch (error) {
        console.error("Update Track Error:", error);
        return NextResponse.json({
            error: tr("Сервер хатолиги", "Server xatoligi", "Ошибка сервера", "Server error")
        }, { status: 500 });
    }
}