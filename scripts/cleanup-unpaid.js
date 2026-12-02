// scripts/cleanup-unpaid.js
// ЗАПУСК: npm run cleanup (или по cron)
const mongoose = require('mongoose');
require('dotenv').config({ path: '.env.local' });

const DAY_MS = 24 * 60 * 60 * 1000;

function getUnlimitedObjectIds() {
    const raw = process.env.UNLIMITED_USER_IDS || process.env.NEXT_PUBLIC_UNLIMITED_USER_IDS || '';
    return raw
        .split(',')
        .map((s) => s.trim())
        .filter((id) => mongoose.Types.ObjectId.isValid(id))
        .map((id) => new mongoose.Types.ObjectId(id));
}

async function runCleanup() {
    try {
        const MONGODB_URI = process.env.MONGODB_URI;
        if (!MONGODB_URI) {
            throw new Error("MONGODB_URI не найден в .env.local");
        }

        await mongoose.connect(MONGODB_URI);
        console.log('[Cleanup]: Успешное подключение к MongoDB');

        const now = new Date();
        const graceCutoff = new Date(now.getTime() - DAY_MS);
        const unlimitedIds = getUnlimitedObjectIds();

        let User, Track, Video;
        try {
            User = mongoose.model('User');
        } catch {
            User = mongoose.model('User', new mongoose.Schema({}, { strict: false }));
        }

        try {
            Track = mongoose.model('Track');
        } catch {
            Track = mongoose.model('Track', new mongoose.Schema({}, { strict: false }));
        }

        try {
            Video = mongoose.model('Video');
        } catch {
            Video = mongoose.model('Video', new mongoose.Schema({}, { strict: false }));
        }

        const adminUsers = await User.find(
            { $or: [{ role: 'admin' }, { isAdmin: true }] },
            { _id: 1 }
        ).lean();

        const exemptAuthorIds = [
            ...unlimitedIds,
            ...adminUsers.map((u) => u._id).filter(Boolean),
        ];

        const query = {
            expiresAt: { $lte: now },
            $and: [
                {
                    $or: [
                        { createdAt: { $exists: false } },
                        { createdAt: null },
                        { createdAt: { $lte: graceCutoff } },
                    ],
                },
                {
                    $or: [
                        { isPaid: { $ne: true } },
                        { isPaidActive: { $ne: true } },
                    ],
                },
                ...(exemptAuthorIds.length > 0
                    ? [
                          {
                              authorId: { $nin: exemptAuthorIds },
                              userId: { $nin: exemptAuthorIds },
                          },
                      ]
                    : []),
            ],
        };

        // ВНИМАНИЕ: Никакого удаления! Только перевод в статус EXPIRED,
        // чтобы контент оставался на сайте, но контакты и скачивание закрывались до оплаты.
        const updatedTracks = await Track.updateMany(query, { $set: { status: 'EXPIRED', isPaidActive: false } });
        const updatedVideos = await Video.updateMany(query, { $set: { status: 'EXPIRED', isPaidActive: false } });

        console.log(
            `[Cleanup Success]: Переведено в статус EXPIRED (без удаления): треков: ${updatedTracks.modifiedCount}, видео: ${updatedVideos.modifiedCount}`
        );

        await mongoose.disconnect();
        process.exit(0);
    } catch (error) {
        console.error('[Cleanup Error]: Ошибка при обновлении статусов просроченного контента:', error);
        process.exit(1);
    }
}

runCleanup();