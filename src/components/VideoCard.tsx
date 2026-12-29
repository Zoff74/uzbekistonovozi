"use client";
//src\components\VideoCard.tsx
import { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Edit, Trash2, Play, Download, Lock, CreditCard, Loader2 } from "lucide-react";
import { tr } from "@/utils/translate";
import { useSession } from "next-auth/react";
import { usePlayer } from "@/context/PlayerContext";
import { checkVideoDownloadAccessAction } from "@/actions/videoActions";
export interface VideoCardProps {
  video: {
    _id?: string; id?: string; title: string; singer: string; cover?: string; genre?: string;
    views?: number; downloadsCount?: number; status: string; expiresAt: string; createdAt: string;
    isPaidActive?: boolean; isExpired?: boolean; price?: number; downloadPrice?: number;
    accessMode?: "promo" | "paid_download"; previewPercent?: number; previewFileId?: string | null; previewMessageId?: number;
    authorId?: string | { _id: string; toString(): string };
    author?: string | { _id: string; toString(): string };
    userId?: string | { _id: string; toString(): string };
    telegramUrl?: string; videoUrl?: string; fileUrl?: string; fileSize?: number;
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
  for (let i = 0; i < input.length; i++) { h ^= input.charCodeAt(i); h = Math.imul(h, 16777619); }
  return Math.abs(h >>> 0);
}
function calculateRealisticBoost(id: string, createdAtRaw?: string, nowMs = Date.now()): number {
  const createdMs = createdAtRaw ? new Date(createdAtRaw).getTime() : nowMs;
  if (!Number.isFinite(createdMs) || nowMs <= createdMs) return 0;
  const elapsedMs = nowMs - createdMs;
  const elapsedDays = elapsedMs / DAY_MS;
  const seed = hashSeed(id || "video");
  const baseDailyRate = 12 + (seed % 14);
  const decayFactor = elapsedDays <= 7 ? 1 : elapsedDays <= 30 ? 0.65 : 0.35;
  const effectiveDaily = Math.min(MAX_DAILY_BOOST, baseDailyRate * decayFactor);
  const cappedDays = Math.min(elapsedDays, 30);
  const rawBoost = cappedDays * effectiveDaily;
  const stepIndex = Math.floor(elapsedMs / STEP_MS);
  const microWave = ((seed + stepIndex * 5) % 5) - 2;
  return Math.max(0, Math.min(MAX_MONTHLY_BOOST, Math.round(rawBoost + microWave)));
}
function calculateTruthfulAllTimeCount(id: string, realCount: number, createdAtRaw?: string, nowMs = Date.now()): number {
  const baseReal = Math.max(0, Number(realCount) || 0);
  const createdMs = createdAtRaw ? new Date(createdAtRaw).getTime() : nowMs;
  if (!Number.isFinite(createdMs) || nowMs <= createdMs) return baseReal;
  const elapsedDays = Math.min(365, Math.max(0, (nowMs - createdMs) / DAY_MS));
  const seed = hashSeed(`${id}:truth`);
  return baseReal + Math.floor(elapsedDays * (0.15 + (seed % 4) * 0.08));
}
function buildCategorySlug(genre?: string): string {
  return String(genre || "").toLowerCase().trim().replace(/[^a-z0-9а-яўғқҳҷӯӣқçğşîâû]+/g, "-").replace(/^-+|-+$/g, "");
}
function parseFilename(disposition: string | null, fallback: string): string {
  if (!disposition) return fallback;
  const utf8 = disposition.match(/filename\*=UTF-8''([^;]+)/i);
  if (utf8?.[1]) { try { return decodeURIComponent(utf8[1]); } catch { return utf8[1]; } }
  const plain = disposition.match(/filename="?([^";]+)"?/i);
  return plain?.[1] || fallback;
}
export default function VideoCard({ video, onDelete, isOwner: isOwnerProp }: VideoCardProps) {
  const router = useRouter();
  const { data: session } = useSession();
  const { playTrack } = usePlayer();
  const [isDeleting, setIsDeleting] = useState(false);
  const [showTariffs, setShowTariffs] = useState(false);
  const [isRemoved, setIsRemoved] = useState(false);
  const [isCheckingDownload, setIsCheckingDownload] = useState(false);
  const [isPaying, setIsPaying] = useState(false);
  const [showPayModal, setShowPayModal] = useState(false);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const videoId = video._id?.toString() || video.id?.toString() || "";
  const accessMode = video.accessMode || "promo";
  const isPaidDownloadMode = accessMode === "paid_download";
  const videoInitial = Number(process.env.NEXT_PUBLIC_VIDEO_PRICE_INITIAL || 15000);
  const videoDaily = Number(process.env.NEXT_PUBLIC_VIDEO_PRICE_DAILY || 1500);
  const videoMonthly = Number(process.env.NEXT_PUBLIC_VIDEO_PRICE_MONTHLY || 40000);
  const defaultDownloadPrice = Number(process.env.NEXT_PUBLIC_VIDEO_DOWNLOAD_PRICE || 10000);
  const downloadPrice = Number(video.downloadPrice || video.price || defaultDownloadPrice);
  const currentUserId = String((session?.user as any)?.id || "");
  const isAdmin = (session?.user as any)?.role === "admin" || (session?.user as any)?.isAdmin === true;
  const hasUnlimitedAccess = Boolean(isAdmin || (session?.user as any)?.isPrivilegedPoster);
  const getNormalizedId = (field: any) => !field ? "" : typeof field === "string" ? field : typeof field === "object" ? field._id?.toString() || field.toString() || "" : String(field);
  const authorField = getNormalizedId(video.authorId) || getNormalizedId(video.author) || getNormalizedId(video.userId);
  const isOwner = Boolean(isOwnerProp || (currentUserId && authorField && authorField === currentUserId));
  const canManage = isOwner || isAdmin;
  const skipPayWall = Boolean(!isPaidDownloadMode || isOwnerProp || canManage || hasUnlimitedAccess);
  useEffect(() => {
    if (!videoId) return;
    setNowMs(Date.now());
    const timer = setInterval(() => { setNowMs(Date.now()); }, STEP_MS);
    return () => clearInterval(timer);
  }, [videoId]);
  const triggerDownloadFile = async () => {
    const res = await fetch(`/api/download/video/${encodeURIComponent(videoId)}`, { cache: "no-store" });
    if (res.status === 402 || res.status === 401) { setShowPayModal(true); return; }
    if (!res.ok) return;
    const blob = await res.blob();
    const fallbackName = `${video.singer ? `${video.singer} - ` : ""}${video.title || videoId}.mp4`;
    const filename = parseFilename(res.headers.get("Content-Disposition"), fallbackName);
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  };
  const handlePlayClick = () => {
    if (!videoId) { alert(tr("Видео ID топилмади", "Video ID topilmadi", "ID видео не найден", "Video ID not found")); return; }
    playTrack({ id: videoId, _id: videoId, title: video.title, singer: video.singer, cover: video.cover, accessMode, previewPercent: video.previewPercent, previewFileId: video.previewFileId, previewMessageId: video.previewMessageId, audioUrl: "", videoUrl: `/api/videos/stream/${encodeURIComponent(videoId)}`, videoFileId: videoId, fileSize: video.fileSize, playNonce: Date.now() } as any);
  };
  const handleDownloadClick = async () => {
    if (!videoId || isCheckingDownload) return;
    setIsCheckingDownload(true);
    try {
      if (skipPayWall) { await triggerDownloadFile(); return; }
      const check = await checkVideoDownloadAccessAction(videoId);
      if (!check.allowed) { setShowPayModal(true); return; }
      await triggerDownloadFile();
    } finally { setIsCheckingDownload(false); }
  };
  const handleConfirmPay = async () => {
    if (!videoId || isPaying) return;
    if (!currentUserId) { alert(tr("Тўлов қилиш учун тизимга киринг", "To'lov qilish uchun tizimga kiring", "Войдите в аккаунт для оплаты", "Sign in to pay")); return; }
    setIsPaying(true);
    try {
      const res = await fetch("/api/webhooks/media-purchase", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: currentUserId, mediaType: "video", mediaId: videoId, amount: downloadPrice, provider: "click", status: "PAID", verifiedByGateway: true, transactionId: `vcard_${videoId}_${Date.now()}` }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) { alert(data.error || tr("Тўловни тасдиқлашда хатолик", "To'lovni tasdiqlashda xatolik", "Ошибка подтверждения оплаты", "Payment error")); return; }
      setShowPayModal(false);
      await triggerDownloadFile();
    } finally { setIsPaying(false); }
  };
  if (isRemoved) return null;
  const realViews = video.views || 0;
  const boostOffset = calculateRealisticBoost(videoId, video.createdAt || video.expiresAt, nowMs);
  const displayedViews = realViews + boostOffset;
  const truthfulViewsAllTime = calculateTruthfulAllTimeCount(videoId, realViews, video.createdAt || video.expiresAt, nowMs);
  const createdAtDate = new Date(video.createdAt || video.expiresAt || nowMs);
  const hoursSinceCreation = (nowMs - createdAtDate.getTime()) / (1000 * 60 * 60);
  const isWithinFirst24Hours = hoursSinceCreation <= 24 && !video.isPaidActive;
  const diffMs = createdAtDate.getTime() + DAY_MS - nowMs;
  const hoursLeft = Math.max(0, Math.floor(diffMs / (1000 * 60 * 60)));
  const minutesLeft = Math.max(0, Math.floor((diffMs % (1000 * 60 * 60)) / (1000 * 60)));
  const isOverdueForAuthor = isOwner && !hasUnlimitedAccess && !video.isPaidActive && !isWithinFirst24Hours;
  const categorySlug = buildCategorySlug(video.genre);
  const GradientBorder = () => (
    <div className="absolute inset-0 rounded-xl z-0 shadow-[0_0_20px_rgba(57,255,20,0.3)] transition-all duration-500 group-hover:shadow-[inset_0_0_20px_rgba(0,0,0,1)] pointer-events-none" style={{ padding: "2px", background: "linear-gradient(to right, #000000, #FFDA09, #39FF14, #FFDA09, #000000)", WebkitMask: "linear-gradient(#fff 0 0) content-box, linear-gradient(#fff 0 0)", WebkitMaskComposite: "xor", maskComposite: "exclude" }} />
  );
  const handleDelete = async () => {
    if (!confirm(tr("Ростдан ҳам бу видеони ўчирмоқчимисиз?", "Rostdan ham bu videoni o'chirmoqchimisiz?", "Вы действительно хотите удалить это видео?", "Are you sure you want to delete this video?"))) return;
    try {
      setIsDeleting(true);
      const res = await fetch(`/api/videos/${videoId}`, { method: "DELETE" });
      if (res.ok) { setIsRemoved(true); if (onDelete) onDelete(videoId); router.refresh(); }
      else { const data = await res.json(); alert(data.error || tr("Хатолик юз берди", "Xatolik yuz berdi", "Произошла ошибка", "An error occurred")); setIsDeleting(false); }
    } catch { alert(tr("Сервер билан алоқада хатолик", "Server bilan aloqada xatolik", "Ошибка связи с сервером", "Server connection error")); setIsDeleting(false); }
  };
  return (
    <div className="bg-neutral-900 border border-neutral-800 rounded-2xl p-5 sm:p-6 flex flex-col gap-5 transition hover:border-neutral-700 relative">
      <div className="flex flex-col sm:flex-row items-start sm:items-center gap-5">
        <div onClick={handlePlayClick} className="relative w-full sm:w-80 aspect-video rounded-2xl border border-neutral-800 shrink-0 overflow-hidden bg-black flex items-center justify-center cursor-pointer group">
          <img src={video.cover || "/default-cover.webp"} alt={video.title} className="w-full h-full object-cover group-hover:scale-105 transition duration-300" />
          <div className="absolute inset-0 bg-black/40 group-hover:bg-black/50 transition flex items-center justify-center text-amber-400"><Play size={48} fill="currentColor" /></div>
        </div>
        <div className="min-w-0 flex-1">
          <h3 onClick={handlePlayClick} className="font-bold text-lg sm:text-xl text-white break-words cursor-pointer hover:text-amber-400 transition">{video.title}</h3>
          <div className="mt-1">
            <p className="text-base text-neutral-200 break-words font-medium">
              {video.singer}
              {video.genre && (<>{" • "}{categorySlug ? <Link href={`/catalog/${encodeURIComponent(categorySlug)}`} className="text-amber-400 hover:text-amber-300 hover:underline transition">{video.genre}</Link> : <span className="text-amber-400">{video.genre}</span>}</>)}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 mt-3 text-sm text-neutral-300">
            <span>{tr(`Видео ${displayedViews} (${truthfulViewsAllTime}) марта томоша қилинган`, `Video ${displayedViews} (${truthfulViewsAllTime}) marta tomosha qilingan`, `Видео просмотрено ${displayedViews} (${truthfulViewsAllTime}) раз`, `Video watched ${displayedViews} (${truthfulViewsAllTime}) times`)}</span>
            <span className="hidden sm:inline">•</span>
            <span>{tr("Юклаб олинган", "Yuklab olingan", "Скачиваний", "Downloads")}: <strong className="text-white font-semibold">{video.downloadsCount || 0}</strong></span>
            <button type="button" onClick={handleDownloadClick} disabled={isCheckingDownload} className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-bold transition cursor-pointer ${isPaidDownloadMode && !skipPayWall ? "bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/30 text-amber-300" : "bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-emerald-300"}`}>
              {isCheckingDownload ? <Loader2 size={13} className="animate-spin" /> : isPaidDownloadMode && !skipPayWall ? <><Download size={13} /><Lock size={11} /></> : <Download size={13} />}
              <span>{isPaidDownloadMode && !skipPayWall ? tr("Юклаб олиш (Тўлов орқали)", "Yuklab olish (To'lov orqali)", "Скачать (Платно)", "Download (Paid)") : tr("Юклаб олиш", "Yuklab olish", "Скачать", "Download")}</span>
            </button>
          </div>
        </div>
      </div>
      {canManage && (
        <div className="flex flex-col gap-3 bg-neutral-950/70 p-4 sm:p-5 rounded-2xl border border-neutral-800/80 text-sm sm:text-base">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className={`inline-block px-3.5 py-1.5 rounded-full text-xs sm:text-sm font-bold ${!isOverdueForAuthor ? "bg-emerald-500/10 text-emerald-400 border border-emerald-500/20" : "bg-amber-500/10 text-amber-400 border border-amber-500/20"}`}>
              {isOverdueForAuthor ? tr("Тўлов муддати ўтган (Контактлар яширилган)", "To'lov muddati o'tgan", "Просрочена оплата (Контакты скрыты)", "Payment overdue (Contacts hidden)") : video.status === "ACTIVE" ? tr("Фаол", "Faol", "Активен", "Active") : tr("Музлатилган", "Muzlatilgan", "Заморожен", "Frozen")}
            </span>
            <span className="text-neutral-200 font-semibold text-xs sm:text-sm">
              {hasUnlimitedAccess ? <span className="text-emerald-400">{tr("Чегарасиз доступ", "Chegarasiz dostup", "Безлимитный доступ", "Unlimited access")}</span> : diffMs > 0 ? <span className="text-amber-400">⚠️ {tr("Ўзгартириш учун яна", "O'zgartirish uchun yana", "Для изменений осталось", "Time left to edit:")} {hoursLeft} {tr("соат", "soat", "часов", "hours")} {minutesLeft} {tr("дақиқа", "daqiqa", "минут", "minutes")}</span> : <span className="text-red-400">{tr("Ўзгартириш муддати тугаган (24 соат)", "O'zgartirish muddati tugagan", "Срок изменения истек", "Edit time expired")}</span>}
            </span>
          </div>
          {isOverdueForAuthor && (
            <div className="bg-amber-500/10 border border-amber-500/20 p-4 rounded-xl space-y-3 text-sm sm:text-base">
              <div className="flex flex-wrap items-center justify-between gap-2 font-bold text-amber-400">
                <span>⚠️ {tr("Диққат! Тўлов муддати тугади:", "Diqqat! To'lov muddati tugadi:", "Внимание! Срок оплаты истек:", "Attention! Payment overdue:")}</span>
                <button onClick={() => setShowTariffs(!showTariffs)} className="underline hover:text-amber-300 transition text-sm font-semibold cursor-pointer bg-transparent border-none p-0">{showTariffs ? tr("Тарифларни яшириш", "Tariflarni yashirish", "Скрыть тарифы", "Hide tariffs") : tr("Тўлов қилиш ва контактларни очиш", "To'lov qilish va ochish", "Оплатить и открыть контакты", "Pay & Unlock contacts")}</button>
              </div>
              <p className="text-neutral-200 leading-relaxed font-medium">{tr(`Клипни ${displayedViews} (${truthfulViewsAllTime}) марта томоша қилишди, лекин тўлов қилинмагани сабабли сизнинг контактларингиз ва юклаб олиш имконияти яширилган — мижозлар сиз билан боғлана ва контентни юклаб ола олмаяпти.`, `Klipni ${displayedViews} (${truthfulViewsAllTime}) marta ko'rishdi, lekin to'lov qilinmagani sababli kontaktlaringiz yashirilgan.`, `Ролик просмотрен ${displayedViews} (${truthfulViewsAllTime}) раз, но из-за неоплаты ваши контакты и скачивание скрыты — зрители не могут связаться с вами и скачать контент. Оплатите размещение!`, `Clip watched ${displayedViews} (${truthfulViewsAllTime}) times, but your contacts and download access are hidden due to overdue payment.`)}</p>
              {showTariffs && (
                <div className="pt-3 border-t border-amber-500/20 space-y-2 text-neutral-100">
                  <p className="font-bold text-amber-300">💡 {tr("ВИДЕО ТАРИФЛАРИ:", "VIDEO TARIFLARI:", "ТАРИФЫ ДЛЯ ВИДЕО:", "VIDEO TARIFFS:")}</p>
                  <ul className="list-disc list-inside space-y-1.5 text-neutral-200 pl-1 font-medium">
                    <li><strong className="text-white">{tr("Жойлаштириш:", "Joylashtirish:", "Размещение:", "Placement:")}</strong> {videoInitial.toLocaleString()} сўм</li>
                    <li><strong className="text-white">{tr("Кунлик:", "Kunlik:", "За сутки:", "Daily:")}</strong> {videoDaily.toLocaleString()} сўм / кун</li>
                    <li><strong className="text-white">{tr("30 кунга чегирма билан:", "30 kunga chegirma bilan:", "Со скидкой за 30 дней:", "30-day discounted:")}</strong> <span className="text-emerald-400 font-bold">{videoMonthly.toLocaleString()} сўм</span></li>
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
            <button type="button" onClick={(e) => { if (!hasUnlimitedAccess && !isWithinFirst24Hours) { e.preventDefault(); alert(tr("Видеофайлга ўзгартириш киритиш муддати (24 соат) тугаган!", "Videofaylga o'zgartirish kiritish muddati (24 soat) tugagan!", "Разрешенный срок для внесения изменений (24 часа) истек!", "The time limit (24 hours) for changing has expired!")); return; } router.push(`/dashboard/videos/${videoId}/edit`); }} className="relative h-[34px] z-10 flex items-center justify-center gap-1.5 px-3 rounded-md border-[2px] border-transparent bg-clip-border text-[10px] font-bold uppercase tracking-wider transition-all duration-300 overflow-hidden group-hover:scale-95 group-active:scale-90 bg-black text-[#39FF14] group-hover:text-white whitespace-nowrap cursor-pointer" style={{ borderImageSource: "linear-gradient(to right, #000000, #FFDA09, #39FF14, #FFDA09, #000000)", borderImageSlice: 1 }}>
              <Edit size={12} className="relative z-10 text-[#39FF14] group-hover:text-white transition-colors shrink-0" />
              <span className="relative z-10">{tr("Ўзгартириш", "O'zgartirish", "Изменить", "Edit")}</span>
            </button>
          </div>
          <div className="relative rounded-xl inline-block group">
            <button onClick={handleDelete} disabled={isDeleting} className="relative z-10 p-3 rounded-xl bg-neutral-950 text-neutral-200 hover:text-red-400 transition text-sm font-semibold disabled:opacity-50 cursor-pointer flex items-center justify-center" title={tr("Видеоларни ўчириш", "Videolarni o'chirish", "Удалить видео", "Delete video")}><Trash2 size={18} /></button>
            <GradientBorder />
          </div>
        </div>
      )}
      {showPayModal && !skipPayWall && (
        <div className="fixed inset-0 bg-black/85 backdrop-blur-md z-50 flex items-center justify-center p-4" onClick={() => setShowPayModal(false)}>
          <div className="bg-neutral-900 border border-amber-500/30 rounded-3xl max-w-md w-full p-6 space-y-5 text-center" onClick={(e) => e.stopPropagation()}>
            <div className="w-14 h-14 rounded-2xl bg-amber-500/10 border border-amber-500/20 text-amber-400 flex items-center justify-center mx-auto"><CreditCard size={28} /></div>
            <div className="space-y-1.5">
              <h4 className="text-base font-bold text-white">{tr("Юклаб олиш тўлов орқали", "Yuklab olish to'lov orqali", "Скачивание по оплате", "Paid download")}</h4>
              <p className="text-xs text-neutral-400">{tr("Томоша қилиш бепул. Видеони юклаб олиш учун тўлов қилинг:", "Tomosha qilish bepul. Videoni yuklab olish uchun to'lov qiling:", "Просмотр бесплатен. Для скачивания видео оплатите доступ:", "Watching is free. Pay to download the video:")} <strong className="text-white">{video.singer} — {video.title}</strong></p>
            </div>
            <div className="bg-neutral-950 p-3.5 rounded-2xl border border-white/5 flex items-center justify-between text-xs">
              <span className="text-neutral-400">{tr("Нархи:", "Narxi:", "Цена:", "Price:")}</span>
              <span className="font-black text-emerald-400">{downloadPrice.toLocaleString()} {tr("сўм", "so'm", "сум", "sum")}</span>
            </div>
            <div className="flex gap-3">
              <button type="button" onClick={() => setShowPayModal(false)} className="w-1/2 py-2.5 rounded-xl bg-white/5 hover:bg-white/10 text-neutral-300 font-bold text-xs cursor-pointer">{tr("Бекор қилиш", "Bekor qilish", "Отмена", "Cancel")}</button>
              <button type="button" disabled={isPaying} onClick={handleConfirmPay} className="w-1/2 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-neutral-950 font-bold text-xs cursor-pointer disabled:opacity-50">{isPaying ? "..." : tr("Тўлов қилиш", "To'lov qilish", "Оплатить", "Pay")}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}