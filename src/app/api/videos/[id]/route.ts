import { NextResponse, NextRequest } from "next/server";
import { revalidatePath } from "next/cache";
import mongoose from "mongoose";
import { dbConnect } from "@/lib/mongoose";
import { Video } from "@/models/Video";
import Category, { slugifyCategory } from "@/models/Category";
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/auth.config";
import { tr } from "@/utils/translate";
import { deleteVideoFromTelegramStorage } from "@/actions/telegram.action";
import ImageKit from "@imagekit/nodejs";
//src\app\api\videos\[id]\route.ts
export const dynamic = 'force-dynamic';

const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;

const imagekit = new ImageKit({
    privateKey: process.env.IMAGEKIT_PRIVATE_KEY || "dummy_private_key",
});

function hasUnlimitedPrivileges(sessionUser: any): boolean {
    if (!sessionUser) return false;
    const isAdmin = sessionUser.role === "admin" || sessionUser.isAdmin === true;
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

async function resolveCategoryObjectId(params: {
    categoryId?: string | null;
    categorySlug?: string;
    genre?: string;
}): Promise<mongoose.Types.ObjectId | null> {
    if (params.categoryId && mongoose.Types.ObjectId.isValid(params.categoryId)) {
        const foundById = await Category.findById(params.categoryId).select("_id").lean();
        if (foundById?._id) return foundById._id as mongoose.Types.ObjectId;
    }
    const slugCandidate = slugifyCategory(params.categorySlug || params.genre || "");
    if (slugCandidate) {
        const foundBySlug = await Category.findOne({ slug: slugCandidate }).select("_id").lean();
        if (foundBySlug?._id) return foundBySlug._id as mongoose.Types.ObjectId;
    }
    const cleanGenre = String(params.genre || "").trim();
    if (cleanGenre) {
        const escaped = cleanGenre.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const foundByName = await Category.findOne({ name: new RegExp(`^${escaped}$`, "i") }).select("_id").lean();
        if (foundByName?._id) return foundByName._id as mongoose.Types.ObjectId;
    }
    return null;
}

// 0. Получение видео по ID (для формы редактирования)
export async function GET(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        await dbConnect();
        const { id } = await params;
        const video = await (Video as any).findById(id);
        if (!video) {
            return NextResponse.json({
                error: tr(
                    "Клип топилмади",
                    "Klip topilmadi",
                    "Клип не найден",
                    "Clip not found"
                )
            }, { status: 404 });
        }
        return NextResponse.json({
            success: true,
            video
        });
    } catch (error) {
        console.error("Get Video Error:", error);
        return NextResponse.json({
            error: tr(
                "Сервер хатолиги",
                "Server xatoligi",
                "Ошибка сервера",
                "Server error"
            )
        }, { status: 500 });
    }
}

// 1. Удаление видео
export async function DELETE(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const session = await getServerSession(authOptions);
        if (!session || !session.user) {
            return NextResponse.json({
                error: tr(
                    "Авторизация талаб қилинади",
                    "Avtorizatsiya talab qilinadi",
                    "Требуется авторизация",
                    "Authorization required"
                )
            }, { status: 401 });
        }
        await dbConnect();
        const { id } = await params;
        const video = await (Video as any).findById(id);
        if (!video) {
            return NextResponse.json({
                error: tr(
                    "Клип топилмади",
                    "Klip topilmadi",
                    "Клип не найден",
                    "Clip not found"
                )
            }, { status: 404 });
        }
        const userId = String((session.user as any).id || "");
        const hasUnlimited = hasUnlimitedPrivileges(session.user);
        const videoAuthor = video.authorId || video.author || video.userId;
        const isAuthor = Boolean(videoAuthor && userId && videoAuthor.toString() === userId);
        if (!isAuthor && !hasUnlimited) {
            return NextResponse.json({
                error: tr(
                    "Рухсат йўқ",
                    "Ruxsat yo'q",
                    "Доступ запрещен",
                    "Access denied"
                )
            }, { status: 403 });
        }
        // Очистка обложки из ImageKit по coverFileId
        if (video.coverFileId) {
            try {
                await imagekit.files.delete(video.coverFileId);
                console.log(`[IMAGEKIT CLEANUP] Обложка клипа ${video.coverFileId} удалена из ImageKit.`);
            } catch (coverErr: any) {
                console.warn(`[IMAGEKIT DELETE WARNING] Не удалось удалить обложку:`, coverErr.message);
            }
        }
        // Очистка файла из общего котла Telegram (с автоизвлечением ID и приведением к number)
        const rawTelegramRef = video.telegramMessageId || video.fileId || video.videoUrl;
        let telegramMsgId = "";
        if (rawTelegramRef) {
            const match = String(rawTelegramRef).match(/\/(\d+)$/);
            telegramMsgId = match ? match[1] : String(rawTelegramRef);
        }
        if (telegramMsgId) {
            try {
                await deleteVideoFromTelegramStorage(Number(telegramMsgId));
                console.log(`[TELEGRAM CLEANUP] Сообщение ${telegramMsgId} удалено из общего котла Telegram.`);
            } catch (tgDelErr: any) {
                console.warn(`[TELEGRAM DELETE WARNING] Не удалось удалить файл из хранилища Telegram:`, tgDelErr.message);
            }
        }
        const deletedVideo = await (Video as any).findByIdAndDelete(id);
        if (!deletedVideo) {
            return NextResponse.json({ error: "Клип не найден в базе данных при удалении" }, { status: 404 });
        }
        revalidatePath('/dashboard');
        revalidatePath('/catalogVideos');
        revalidatePath('/videos');
        revalidatePath('/catalog');
        revalidatePath('/api/videos');
        revalidatePath('/', 'layout');
        return NextResponse.json({
            success: true,
            message: tr(
                "Клип ўчирилди",
                "Klip o'chirildi",
                "Клип удален",
                "Clip deleted"
            )
        });
    } catch (error) {
        console.error("Delete Video Error:", error);
        return NextResponse.json({
            error: tr(
                "Сервер хатолиги",
                "Server xatoligi",
                "Ошибка сервера",
                "Server error"
            )
        }, { status: 500 });
    }
}

// 2. Редактирование / Обновление видеоклипа (с автоочисткой старых файлов)
export async function PUT(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const session = await getServerSession(authOptions);
        if (!session || !session.user) {
            return NextResponse.json({
                error: tr(
                    "Авторизация талаб қилинади",
                    "Avtorizatsiya talab qilinadi",
                    "Требуется авторизация",
                    "Authorization required"
                )
            }, { status: 401 });
        }
        await dbConnect();
        const { id } = await params;
        const body = await request.json();
        const video = await (Video as any).findById(id);
        if (!video) {
            return NextResponse.json({
                error: tr(
                    "Клип топилмади",
                    "Klip topilmadi",
                    "Клип не найден",
                    "Clip not found"
                )
            }, { status: 404 });
        }
        const userId = String((session.user as any).id || "");
        const hasUnlimited = hasUnlimitedPrivileges(session.user);
        const videoAuthor = video.authorId || video.author || video.userId;
        const isAuthor = Boolean(videoAuthor && userId && videoAuthor.toString() === userId);
        if (!isAuthor && !hasUnlimited) {
            return NextResponse.json({
                error: tr(
                    "Рухсат йўқ",
                    "Ruxsat yo'q",
                    "Доступ запрещен",
                    "Access denied"
                )
            }, { status: 403 });
        }
        const oldCoverFileId = video.coverFileId;
        if (body.title !== undefined) video.title = body.title;
        if (body.singer !== undefined) video.singer = body.singer;
        if (body.genre !== undefined) video.genre = body.genre;
        if (body.description !== undefined) video.description = body.description;
        if (body.cover !== undefined) video.cover = body.cover;
        if (body.coverFileId !== undefined) video.coverFileId = body.coverFileId;
        if (body.status !== undefined) video.status = body.status;
        if (body.categoryId !== undefined || body.categorySlug !== undefined || body.genre !== undefined) {
            const resolvedCategoryId = await resolveCategoryObjectId({
                categoryId: body.categoryId,
                categorySlug: body.categorySlug,
                genre: body.genre !== undefined ? body.genre : video.genre,
            });
            if (resolvedCategoryId) {
                video.categoryId = resolvedCategoryId;
            } else if (body.categoryId === null) {
                video.categoryId = null;
            }
        }
        if (body.videoUrl !== undefined && body.videoUrl !== video.videoUrl) {
            if (body.videoUrl === "") {
                video.videoUrl = "";
            } else {
                const createdAtTime = new Date(video.createdAt || video._id.getTimestamp()).getTime();
                const now = Date.now();
                const diff = now - createdAtTime;
                if (!hasUnlimited && diff > TWENTY_FOUR_HOURS_MS && diff > 0) {
                    return NextResponse.json(
                        {
                            error: tr(
                                "Видеофайлга ўзгартириш киритиш муддати (24 соат) тугаган!",
                                "Videofaylga o'zgartirish kiritish muddati (24 soat) tugagan!",
                                "Разрешенный срок для внесений изменений в видеофайл (24 часа) истек!",
                                "The time limit (24 hours) for changing the video file has expired!"
                            )
                        },
                        { status: 400 }
                    );
                }
                video.videoUrl = body.videoUrl;
            }
        }
        await video.save();
        // Если обложка изменилась, удаляем старую из ImageKit
        if (body.coverFileId && body.coverFileId !== oldCoverFileId && oldCoverFileId) {
            try {
                await imagekit.files.delete(oldCoverFileId);
                console.log(`[CLEANUP] Старая обложка клипа ${oldCoverFileId} удалена из ImageKit`);
            } catch (err: any) {
                console.warn("[CLEANUP WARNING] Не удалось удалить старую обложку:", err.message);
            }
        }
        revalidatePath('/dashboard');
        revalidatePath('/catalogVideos');
        revalidatePath('/videos');
        revalidatePath('/catalog');
        revalidatePath('/api/videos');
        revalidatePath('/', 'layout');
        return NextResponse.json({
            success: true,
            message: tr(
                "Видео янгиланди",
                "Video yangilandi",
                "Видео обновлено",
                "Video updated"
            ),
            video
        });
    } catch (error) {
        console.error("Update Video Error:", error);
        return NextResponse.json({
            error: tr(
                "Сервер хатолиги",
                "Server xatoligi",
                "Ошибка сервера",
                "Server error"
            )
        }, { status: 500 });
    }
}