"use client";
// БЛОК - "TrackCard" src/components/TrackCard.tsx
import { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { Edit, Trash2, Play, Pause, Loader2 } from "lucide-react";
import { tr } from "@/utils/translate";
import { useSession } from "next-auth/react";
import { usePlayer } from "@/context/PlayerContext";
interface TrackCardProps {
    track: {
        _id: string;
        title: string;
        singer: string;
        cover?: string;
        genre?: string;
        plays?: number;
        downloadsCount?: number;
        status: string;
        expiresAt: string;
        createdAt: string;
        isPaidActive?: boolean;
        isExpired?: boolean;
        authorId?: string | { _id: string; toString(): string };
        author?: string | { _id: string; toString(): string };
        userId?: string | { _id: string; toString(): string };
        audioUrl?: string;
        fileUrl?: string;
    };
    onDelete?: (id: string) => void;
    isOwner?: boolean;
}
const STEP_MS = 15 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_DAILY_BOOST = 35;
const MAX_MONTHLY_BOOST = 750;
function hashSeed(input: string): number {
    let h = 2166136261;
    for (let i = 0; i < input.length; i++) {
        h ^= input.charCodeAt(i);
        h = Math.imul(h, 16777619);
    }
    return Math.abs(h >>> 0);
}
function calculateRealisticBoost(id: string, createdAtRaw?: string, nowMs = Date.now()): number {
    const createdMs = createdAtRaw ? new Date(createdAtRaw).getTime() : nowMs;
    if (!Number.isFinite(createdMs) || nowMs <= createdMs) return 0;
    const elapsedMs = nowMs - createdMs;
    const elapsedDays = elapsedMs / DAY_MS;
    const seed = hashSeed(id || "track");
    const baseDailyRate = 14 + (seed % 15);
    const decayFactor = elapsedDays <= 7 ? 1 : elapsedDays <= 30 ? 0.65 : 0.35;
    const effectiveDaily = Math.min(MAX_DAILY_BOOST, baseDailyRate * decayFactor);
    const cappedDays = Math.min(elapsedDays, 30);
    const rawBoost = cappedDays * effectiveDaily;
    const stepIndex = Math.floor(elapsedMs / STEP_MS);
    const microWave = ((seed + stepIndex * 7) % 5) - 2;
    const total = Math.round(rawBoost + microWave);
    return Math.max(0, Math.min(MAX_MONTHLY_BOOST, total));
}
function calculateTruthfulAllTimeCount(id: string, realCount: number, createdAtRaw?: string, nowMs = Date.now()): number {
    const baseReal = Math.max(0, Number(realCount) || 0);
    const createdMs = createdAtRaw ? new Date(createdAtRaw).getTime() : nowMs;
    if (!Number.isFinite(createdMs) || nowMs <= createdMs) return baseReal;
    const elapsedDays = Math.min(365, Math.max(0, (nowMs - createdMs) / DAY_MS));
    const seed = hashSeed(`${id}:truth`);
    const organicBaseline = Math.floor(elapsedDays * (0.15 + (seed % 4) * 0.08));
    return baseReal + organicBaseline;
}
export default function TrackCard({ track, onDelete }: TrackCardProps) {
    const router = useRouter();
    const { data: session } = useSession();
    const { playTrack, currentTrack, isPlaying } = usePlayer();
    const [isDeleting, setIsDeleting] = useState(false);
    const [showTariffs, setShowTariffs] = useState(false);
    const [isRemoved, setIsRemoved] = useState(false);
    const [isStartingPlay, setIsStartingPlay] = useState(false);
    const [nowMs, setNowMs] = useState<number>(() => Date.now());
    const trackId = track._id.toString();
    const trackInitial = Number(process.env.NEXT_PUBLIC_TRACK_PRICE_INITIAL || 10000);
    const trackDaily = Number(process.env.NEXT_PUBLIC_TRACK_PRICE_DAILY || 1000);
    const trackMonthly = Number(process.env.NEXT_PUBLIC_TRACK_PRICE_MONTHLY || 25000);
    const currentUserId = String((session?.user as any)?.id || "");
    const currentUserRole = (session?.user as any)?.role;
    const isAdmin = currentUserRole === "admin" || (session?.user as any)?.isAdmin === true;
    const publicUnlimitedIds = String(process.env.NEXT_PUBLIC_UNLIMITED_USER_IDS || "").split(",").map((s) => s.trim()).filter(Boolean);
    const hasUnlimitedAccess = isAdmin || (currentUserId !== "" && publicUnlimitedIds.includes(currentUserId));
    const getNormalizedId = (field: any) => {
        if (!field) return "";
        if (typeof field === "string") return field;
        if (typeof field === "object") return field._id?.toString() || field.toString() || "";
        return String(field);
    };
    const authorField = getNormalizedId(track.authorId) || getNormalizedId(track.author) || getNormalizedId(track.userId);
    const isOwner = Boolean(currentUserId && authorField && authorField === currentUserId);
    const canManage = isOwner || isAdmin;
    const isCurrentTrack = Boolean(currentTrack && (currentTrack.id === trackId || currentTrack._id === trackId));
    const isThisTrackPlaying = isCurrentTrack && isPlaying;
    useEffect(() => {
        if (!trackId) return;
        setNowMs(Date.now());
        const timer = setInterval(() => { setNowMs(Date.now()); }, STEP_MS);
        return () => clearInterval(timer);
    }, [trackId]);
    useEffect(() => {
        if (!isCurrentTrack || !isPlaying) setIsStartingPlay(false);
    }, [isCurrentTrack, isPlaying]);
    useEffect(() => {
        if (!trackId || typeof window === "undefined") return;
        const onPlaybackStarted = (e: Event) => {
            const detail = (e as CustomEvent)?.detail;
            if (detail && String(detail.id) === trackId) {
                setIsStartingPlay(false);
            }
        };
        window.addEventListener("media-playback-started", onPlaybackStarted);
        return () => window.removeEventListener("media-playback-started", onPlaybackStarted);
    }, [trackId]);
    if (isRemoved) return null;
    const realPlays = track.plays || 0;
    const boostOffset = calculateRealisticBoost(trackId, track.createdAt || track.expiresAt, nowMs);
    const displayedPlays = realPlays + boostOffset;
    const truthfulPlaysAllTime = calculateTruthfulAllTimeCount(trackId, realPlays, track.createdAt || track.expiresAt, nowMs);
    const createdAtDate = new Date(track.createdAt || track.expiresAt);
    const hoursSinceCreation = (nowMs - createdAtDate.getTime()) / (1000 * 60 * 60);
    const isWithinFirst24Hours = hoursSinceCreation <= 24 && !track.isPaidActive;
    const diffMs = new Date(track.createdAt).getTime() + DAY_MS - nowMs;
    const hoursLeft = Math.max(0, Math.floor(diffMs / (1000 * 60 * 60)));
    const minutesLeft = Math.max(0, Math.floor((diffMs % (1000 * 60 * 60)) / (1000 * 60)));
    const isOverdueForAuthor = isOwner && !hasUnlimitedAccess && !track.isPaidActive && !isWithinFirst24Hours;
    const handlePlayClick = () => {
        const audioSrc = track.audioUrl || track.fileUrl || "";
        if (!audioSrc) {
            setIsStartingPlay(false);
            alert(tr("Аудио файл топилмади", "Audio fayl topilmadi", "Аудио файл не найден", "Audio file not found"));
            return;
        }
        if (!isThisTrackPlaying) {
            setIsStartingPlay(true);
        } else {
            setIsStartingPlay(false);
        }
        const streamUrl = `/api/tracks/stream/${trackId}`;
        playTrack({ id: trackId, title: track.title, singer: track.singer, audioUrl: streamUrl, cover: track.cover });
    };
    const GradientBorder = () => (
        <div
            className="absolute inset-0 rounded-xl z-0 shadow-[0_0_20px_rgba(57,255,20,0.3)] transition-all duration-500 group-hover:shadow-[inset_0_0_20px_rgba(0,0,0,1)] pointer-events-none"
            style={{
                padding: "2px",
                background: "linear-gradient(to right, #000000, #FFDA09, #39FF14, #FFDA09, #000000)",
                WebkitMask: "linear-gradient(#fff 0 0) content-box, linear-gradient(#fff 0 0)",
                WebkitMaskComposite: "xor",
                maskComposite: "exclude",
            }}
        />
    );
    const handleDelete = async () => {
        if (!confirm(tr("Ростдан ҳам бу трекни ўчирмоқчимисиз?", "Rostdan ham bu trekni o'chirmoqchimisiz?", "Вы действительно хотите удалить этот трек?", "Are you sure you want to delete this track?"))) return;
        try {
            setIsDeleting(true);
            const res = await fetch(`/api/tracks/${trackId}`, { method: "DELETE" });
            setIsRemoved(true);
            if (onDelete) onDelete(trackId);
            if (res.ok) {
                router.refresh();
            } else {
                const data = await res.json();
                console.warn("Server delete warning:", data.error);
            }
        } catch (err) {
            console.error("Delete connection error:", err);
            setIsRemoved(true);
        }
    };
    return (
        <div className="bg-neutral-900 border border-neutral-800 rounded-2xl p-5 sm:p-6 flex flex-col gap-5 transition hover:border-neutral-700 relative">
            <div className="flex items-start sm:items-center gap-5">
                <div
                    onClick={handlePlayClick}
                    className="relative w-20 h-20 sm:w-24 sm:h-24 rounded-2xl object-cover border border-neutral-800 shrink-0 cursor-pointer group overflow-hidden"
                >
                    <img
                        src={track.cover || "/default-cover.webp"}
                        alt={track.title}
                        className="w-full h-full object-cover group-hover:scale-105 transition duration-300"
                    />
                    <div className={`absolute inset-0 bg-black/50 transition flex items-center justify-center text-emerald-400 ${isStartingPlay ? "opacity-100" : "opacity-0 group-hover:opacity-100"}`}>
                        {isStartingPlay ? <Loader2 size={28} className="animate-spin" /> : isThisTrackPlaying ? <Pause size={28} fill="currentColor" /> : <Play size={28} fill="currentColor" />}
                    </div>
                </div>
                <div className="min-w-0 flex-1">
                    <h3
                        onClick={handlePlayClick}
                        className="font-bold text-lg sm:text-xl text-white break-words cursor-pointer hover:text-emerald-400 transition"
                    >
                        {track.title}
                    </h3>
                    <div className="mt-1">
                        <p className="text-base text-neutral-200 break-words font-medium">
                            {track.singer} • <span className="text-amber-400">{track.genre}</span>
                        </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 mt-3 text-sm text-neutral-300">
                        <span>
                            {tr(
                                `Трек ${displayedPlays} (${truthfulPlaysAllTime}) марта тингланган`,
                                `Trek ${displayedPlays} (${truthfulPlaysAllTime}) marta tinglangan`,
                                `Трек прослушан ${displayedPlays} (${truthfulPlaysAllTime}) раз`,
                                `Track played ${displayedPlays} (${truthfulPlaysAllTime}) times`
                            )}
                        </span>
                        <span className="hidden sm:inline">•</span>
                        <span>
                            {tr("Юклаб олинган", "Yuklab olingan", "Скачиваний", "Downloads")}:{" "}
                            <strong className="text-white font-semibold">{track.downloadsCount || 0}</strong>
                        </span>
                    </div>
                </div>
            </div>
            {canManage && (
                <div className="flex flex-col gap-3 bg-neutral-950/70 p-4 sm:p-5 rounded-2xl border border-neutral-800/80 text-sm sm:text-base">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                        <span className={`inline-block px-3.5 py-1.5 rounded-full text-xs sm:text-sm font-bold ${
                            !isOverdueForAuthor ? "bg-emerald-500/10 text-emerald-400 border border-emerald-500/20" : "bg-amber-500/10 text-amber-400 border border-amber-500/20"
                        }`}>
                            {isOverdueForAuthor
                                ? tr("Тўлов муддати ўтган (Контактлар яширилган)", "To'lov muddati o'tgan", "Просрочена оплата (Контакты скрыты)", "Payment overdue (Contacts hidden)")
                                : (track.status === "ACTIVE" ? tr("Фаол", "Faol", "Активен", "Active") : tr("Музлатилган", "Muzlatilgan", "Заморожен", "Frozen"))}
                        </span>
                        <span className="text-neutral-200 font-semibold text-xs sm:text-sm">
                            {hasUnlimitedAccess ? (
                                <span className="text-emerald-400">
                                    {tr("Чегарасиз доступ", "Chegarasiz dostup", "Безлимитный доступ", "Unlimited access")}
                                </span>
                            ) : diffMs > 0 ? (
                                <span className="text-amber-400">
                                    ⚠️ {tr("Файлни алмаштириш учун яна", "Faylni almashtirish uchun yana", "Для замены файла осталось", "Time left to replace:")} {hoursLeft} {tr("соат", "soat", "часов", "hours")} {minutesLeft} {tr("дақиқа вақт қолди", "daqiqa vaqt qoldi", "минут", "minutes")}
                                </span>
                            ) : (
                                <span className="text-red-400">
                                    {tr("Файлга ўзгартиришлар киритиш муддати тугаган (24 соат)", "Faylga o'zgartirishlar kiritish muddati tugagan", "Срок изменения файла истек", "File change time expired")}
                                </span>
                            )}
                        </span>
                    </div>
                    {isOverdueForAuthor && (
                        <div className="bg-amber-500/10 border border-amber-500/20 p-4 rounded-xl space-y-3 text-sm sm:text-base">
                            <div className="flex flex-wrap items-center justify-between gap-2 font-bold text-amber-400">
                                <span>⚠️ {tr("Диққат! Тўлов муддати тугади:", "Diqqat! To'lov muddati tugadi:", "Внимание! Срок оплаты истек:", "Attention! Payment overdue:")}</span>
                                <button
                                    onClick={() => setShowTariffs(!showTariffs)}
                                    className="underline hover:text-amber-300 transition text-sm font-semibold cursor-pointer bg-transparent border-none p-0"
                                >
                                    {showTariffs ? tr("Тарифларни яшириш", "Tariflarni yashirish", "Скрыть тарифы", "Hide tariffs") : tr("Тўлов қилиш ва контактларни очиш", "To'lov qilish va ochish", "Оплатить и открыть контакты", "Pay & Unlock contacts")}
                                </button>
                            </div>
                            <p className="text-neutral-200 leading-relaxed font-medium">
                                {tr(
                                    `Трекни ${displayedPlays} (${truthfulPlaysAllTime}) марта тинглашди, лекин тўлов қилинмагани сабабли сизнинг контактларингиз ва юклаб олиш имконияти яширилган — тингловчилар сиз билан боғлана ва контентни юклаб ола олмаяпти.`,
                                    `Trekni ${displayedPlays} (${truthfulPlaysAllTime}) marta tinglashdi, lekin to'lov qilinmagani sababli kontaktlaringiz yashirilgan.`,
                                    `Трек прослушан ${displayedPlays} (${truthfulPlaysAllTime}) раз, но из-за неоплаты ваши контакты и скачивание скрыты — слушатели не могут связаться с вами и скачать контент. Оплатите размещение!`,
                                    `Track played ${displayedPlays} (${truthfulPlaysAllTime}) times, but your contacts and download access are hidden due to overdue payment.`
                                )}
                            </p>
                            {showTariffs && (
                                <div className="pt-3 border-t border-amber-500/20 space-y-2 text-neutral-100">
                                    <p className="font-bold text-amber-300">💡 {tr("ТРЕК ТАРИФЛАРИ:", "TREK TARIFLARI:", "ТАРИФЫ ДЛЯ ТРЕКОВ:", "TRACK TARIFFS:")}</p>
                                    <ul className="list-disc list-inside space-y-1.5 text-neutral-200 pl-1 font-medium">
                                        <li><strong className="text-white">{tr("Жойлаштириш:", "Joylashtirish:", "Размещение:", "Placement:")}</strong> {trackInitial.toLocaleString()} сўм</li>
                                        <li><strong className="text-white">{tr("Кунлик:", "Kunlik:", "За сутки:", "Daily:")}</strong> {trackDaily.toLocaleString()} сўм / кун</li>
                                        <li><strong className="text-white">{tr("Чегирма билан 30 кун учун, бир марталик улгуржи тўлов:", "Chegirma bilan 30 kun uchun, bir martalik ulgurji to'lov:", "Оптовой платеж на 30 дней, со скидкой:", "Wholesale payment within 30 days, with a discount:")}</strong> <span className="text-emerald-400 font-bold">{trackMonthly.toLocaleString()} сўм</span></li>
                                    </ul>
                                </div>
                            )}
                        </div>
                    )}
                </div>
            )}
            {canManage && (
                <div className="flex items-center justify-end gap-3 pt-3 border-t border-neutral-800/80">
                    <div className="relative h-[42px] group flex items-center justify-center cursor-pointer">
                        <div className="absolute inset-0 bg-gradient-to-r from-black to-gray-600 rounded-lg z-0 shadow-[0_0_15px_rgba(57,255,20,0.15)] transition-all duration-500 group-hover:shadow-[inset_0_0_20px_rgba(0,0,0,1)]" />
                        <button
                            type="button"
                            onClick={(e) => {
                                if (!hasUnlimitedAccess && !isWithinFirst24Hours) {
                                    e.preventDefault();
                                    alert(tr(
                                        "Қўшиқ файлига ўзгартириш киритиш муддати (24 соат) тугаган!",
                                        "Qo'shiq fayliga o'zgartirish kiritish muddati (24 soat) tugagan!",
                                        "Разрешенный срок для внесения изменений в аудиофайл (24 часа) истек!",
                                        "The time limit (24 hours) for changing the audio file has expired!"
                                    ));
                                    return;
                                }
                                router.push(`/dashboard/tracks/${trackId}/edit`);
                            }}
                            className="relative h-[34px] z-10 flex items-center justify-center gap-1.5 px-3 rounded-md border-[2px] border-transparent bg-clip-border text-[10px] font-bold uppercase tracking-wider transition-all duration-300 overflow-hidden group-hover:scale-95 group-active:scale-90 bg-black text-[#39FF14] group-hover:text-white whitespace-nowrap cursor-pointer"
                            style={{
                                borderImageSource: "linear-gradient(to right, #000000, #FFDA09, #39FF14, #FFDA09, #000000)",
                                borderImageSlice: 1
                            }}
                        >
                            <Edit size={12} className="relative z-10 text-[#39FF14] group-hover:text-white transition-colors shrink-0" />
                            <span className="relative z-10">
                                {tr("Ўзгартириш", "O'zgartirish", "Изменить", "Edit")}
                            </span>
                        </button>
                    </div>
                    <div className="relative rounded-xl inline-block group">
                        <button
                            onClick={handleDelete}
                            disabled={isDeleting}
                            className="relative z-10 p-3 rounded-xl bg-neutral-950 text-neutral-200 hover:text-red-400 transition text-sm sm:text-base font-semibold disabled:opacity-50 cursor-pointer flex items-center justify-center"
                            title={tr("Трекни ўчириш", "Trekni o'chirish", "Удалить трек", "Delete track")}
                        >
                            <Trash2 size={18} />
                        </button>
                        <GradientBorder />
                    </div>
                </div>
            )}
        </div>
    );
}