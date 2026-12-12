"use client";
//src\app\dashboard\page.tsx
import React, { useState, useEffect, useCallback, useRef } from "react";
import { useSession } from "next-auth/react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { ArrowLeft, Plus, Film, Music, Settings, Loader2, ShieldCheck, AlertTriangle, Download, ShoppingBag } from "lucide-react";
import TrackCard from "@/components/TrackCard";
import VideoCard from "@/components/VideoCard";
import { tr } from "@/utils/translate";
import { applyPlacementTariffAction, getMediaTariffConfig, type MediaKind, type MediaTariffConfig, type PlacementTariffKind } from "@/lib/placementTariffs";

const DAY_MS = 24 * 60 * 60 * 1000;
const NEON_BORDER = { borderImageSource: "linear-gradient(to right, #000000, #FFDA09, #39FF14, #FFDA09, #000000)", borderImageSlice: 1 };

function isOverdue(item: any, nowMs: number): boolean {
  if (!item || item.isPaidActive === true || item.isPaid === true) return false;
  if (item.isExpired === true) return true;
  const exp = item.expiresAt ? new Date(item.expiresAt).getTime() : 0;
  if (Number.isFinite(exp) && exp > 0 && exp < nowMs) return true;
  const crt = item.createdAt ? new Date(item.createdAt).getTime() : 0;
  return Number.isFinite(crt) && crt > 0 && nowMs - crt > DAY_MS;
}

function parseFilename(disposition: string | null, fallback: string): string {
  if (!disposition) return fallback;
  const utf8 = disposition.match(/filename\*=UTF-8''([^;]+)/i);
  if (utf8?.[1]) try { return decodeURIComponent(utf8[1]); } catch { return utf8[1]; }
  const plain = disposition.match(/filename="?([^";]+)"?/i);
  return plain?.[1] || fallback;
}

function NeonBtn({ href, icon, label, accent = "green" }: { href: string; icon?: React.ReactNode; label: string; accent?: "green" | "yellow" }) {
  const isYellow = accent === "yellow";
  return (
    <div className={`relative h-[42px] w-fit group flex items-center justify-center cursor-pointer`}>
      <div className={`absolute inset-0 bg-gradient-to-r from-black to-gray-600 rounded-lg z-0 ${isYellow ? "shadow-[0_0_15px_rgba(255,218,9,0.15)]" : "shadow-[0_0_15px_rgba(57,255,20,0.15)]"} transition-all duration-500 group-hover:shadow-[inset_0_0_20px_rgba(0,0,0,1)]`} />
      <Link href={href} className={`relative h-[34px] z-10 flex items-center justify-center gap-1 bg-black ${isYellow ? "text-[#FFDA09]" : "text-[#39FF14]"} hover:text-white px-3 rounded-md border-[2px] border-transparent bg-clip-border text-[10px] font-bold uppercase tracking-wider transition-all duration-300 overflow-hidden group-hover:scale-95 group-active:scale-90 whitespace-nowrap`} style={NEON_BORDER}>
        <div className="absolute inset-0 w-full h-full pointer-events-none overflow-hidden">
          <div className={`absolute inset-0 bg-gradient-to-r from-transparent ${isYellow ? "via-[#FFDA09]/40" : "via-[#39FF14]/40"} to-transparent -translate-x-full group-hover:animate-shimmer`} />
        </div>
        {icon}
        <span className="relative z-10">{label}</span>
      </Link>
    </div>
  );
}

function PurchasedRow({ mediaType, item, busy, onDownload }: { mediaType: "track" | "video"; item: any; busy: boolean; onDownload: () => void }) {
  const id = String(item?._id || item?.id || "");
  return (
    <div className="bg-neutral-900 border border-neutral-800 rounded-xl px-4 py-3 flex items-center justify-between gap-3">
      <div className="min-w-0">
        <p className="text-sm font-medium text-white truncate">{item?.singer ? `${item.singer} — ${item.title || id}` : item?.title || id}</p>
        <p className="text-xs text-neutral-400">{mediaType === "video" ? tr("Видео (MP4)", "Video (MP4)", "Видео MP4 · Скачиваний:", "Video MP4 · Downloads:") : tr("Аудио (MP3)", "Audio (MP3)", "Аудио · Скачиваний:", "Audio · Downloads:")} {Number(item?.downloadsCount || 0)}</p>
      </div>
      <button type="button" disabled={busy} onClick={onDownload} className="shrink-0 inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/40 text-emerald-300 text-xs font-semibold disabled:opacity-50 cursor-pointer">
        {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
        {tr("Юклаб олиш", "Yuklab olish", "Скачать", "Download")}
      </button>
    </div>
  );
}

export default function DashboardPage() {
  const { data: session, status } = useSession();
  const router = useRouter();
  const [tracks, setTracks] = useState<any[]>([]);
  const [videos, setVideos] = useState<any[]>([]);
  const [purchasedTracks, setPurchasedTracks] = useState<any[]>([]);
  const [purchasedVideos, setPurchasedVideos] = useState<any[]>([]);
  const [downloadingKey, setDownloadingKey] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [tariffBusyKey, setTariffBusyKey] = useState<string | null>(null);
  const [tariffFeedback, setTariffFeedback] = useState<string | null>(null);
  const [selectedTariffs, setSelectedTariffs] = useState<Record<string, PlacementTariffKind>>({});
  const [tariffConfigs, setTariffConfigs] = useState<Record<MediaKind, MediaTariffConfig>>({
    track: { mediaType: "track", initialPrice: 10000, dailyPrice: 1000, monthlyPrice: 25000, downloadPrice: 5000, dailyDays: 1, monthlyDays: 30, warningDaysBeforeLock: 3, remindersPerDay: 4, reminderHours: [8, 12, 16, 20] },
    video: { mediaType: "video", initialPrice: 15000, dailyPrice: 1500, monthlyPrice: 40000, downloadPrice: 10000, dailyDays: 1, monthlyDays: 30, warningDaysBeforeLock: 3, remindersPerDay: 4, reminderHours: [8, 12, 16, 20] },
  });
  const [loading, setLoading] = useState(true);
  const fetchedForUserRef = useRef<string>("");
  const inFlightRef = useRef<boolean>(false);
  const userId = String((session?.user as any)?.id || "");

  useEffect(() => { if (status === "unauthenticated") router.push("/auth/login"); }, [status, router]);
  useEffect(() => { void Promise.all([getMediaTariffConfig("track"), getMediaTariffConfig("video")]).then(([t, v]) => setTariffConfigs({ track: t, video: v })).catch(() => {}); }, []);

  const loadPurchasedItems = useCallback(async () => {
    try {
      const pRes = await fetch("/api/user/profile", { cache: "no-store" });
      if (!pRes.ok) return;
      const u = (await pRes.json())?.user || {};
      const fetchList = async (ids: any[], route: "tracks" | "videos") => {
        const cleanIds = Array.isArray(ids) ? ids.map((x) => String(x?._id || x || "").trim()).filter(Boolean) : [];
        if (!cleanIds.length) return [];
        const rows = await Promise.all(cleanIds.map(async (id) => {
          const r = await fetch(`/api/${route}/${id}`, { cache: "no-store" }).catch(() => null);
          if (!r?.ok) return null;
          const d = await r.json().catch(() => null);
          return d?.track || d?.video || d?.data || (d?._id ? d : null);
        }));
        return rows.filter(Boolean);
      };
      const [pt, pv] = await Promise.all([fetchList(u.purchasedTracks, "tracks"), fetchList(u.purchasedVideos, "videos")]);
      setPurchasedTracks(pt);
      setPurchasedVideos(pv);
    } catch (err) { console.error("Purchased media load error:", err); }
  }, []);

  const loadData = useCallback(async (targetUserId: string, force = false) => {
    if (!targetUserId || inFlightRef.current || (!force && fetchedForUserRef.current === targetUserId)) return;
    inFlightRef.current = true;
    try {
      const [tRes, vRes] = await Promise.all([fetch(`/api/tracks?author=${targetUserId}`, { cache: "no-store" }), fetch(`/api/videos?author=${targetUserId}`, { cache: "no-store" })]);
      const [tData, vData] = await Promise.all([tRes.json(), vRes.json()]);
      if (tData.success) setTracks(tData.tracks || tData.data || []);
      if (vData.success) setVideos(vData.videos || vData.data || []);
      await loadPurchasedItems();
      fetchedForUserRef.current = targetUserId;
    } catch (err) { console.error("Dashboard load error:", err); }
    finally { inFlightRef.current = false; setLoading(false); }
  }, [loadPurchasedItems]);

  useEffect(() => {
    if (status === "loading") return;
    if (!userId) { if (status !== "unauthenticated") setLoading(false); return; }
    void loadData(userId);
  }, [status, userId, loadData]);

  const handleDownloadPurchased = async (mediaType: "track" | "video", item: any) => {
    const itemId = String(item?._id || item?.id || "").trim();
    if (!itemId) return;
    const key = `${mediaType}:${itemId}`;
    setDownloadError(null);
    setDownloadingKey(key);
    try {
      const res = await fetch(`/api/download/${mediaType}/${itemId}`, { method: "GET", cache: "no-store" });
      if (!res.ok) {
        let message = tr("Юклаб олишда хатолик", "Yuklab olishda xatolik", "Ошибка скачивания", "Download error");
        try { const e = await res.json(); if (e?.message) message = e.message; } catch {}
        setDownloadError(message);
        return;
      }
      const blob = await res.blob();
      const ext = mediaType === "video" ? "mp4" : "mp3";
      const baseTitle = item?.singer ? `${item.singer} - ${item.title || itemId}` : item?.title || itemId;
      const filename = parseFilename(res.headers.get("Content-Disposition"), `${baseTitle}.${ext}`);
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
      window.URL.revokeObjectURL(url);
      const bump = (list: any[]) => list.map((x) => ((x._id || x.id) === itemId ? { ...x, downloadsCount: Number(x.downloadsCount || 0) + 1 } : x));
      if (mediaType === "track") setPurchasedTracks(bump); else setPurchasedVideos(bump);
    } catch { setDownloadError(tr("Тармоқ хатолиги", "Tarmoq xatoligi", "Ошибка сети при скачивании", "Network download error")); }
    finally { setDownloadingKey(null); }
  };

  const handleApplyTariff = async (mediaType: MediaKind, item: any, tariff: PlacementTariffKind) => {
    const itemId = String(item?._id || item?.id || "").trim();
    if (!userId || !itemId) return;
    const key = `${mediaType}:${itemId}`;
    const cfg = tariffConfigs[mediaType];
    const amount = tariff === "daily" ? cfg.dailyPrice : tariff === "monthly" ? cfg.monthlyPrice : cfg.initialPrice;
    setTariffBusyKey(key); setTariffFeedback(null);
    try {
      const res = await applyPlacementTariffAction({ userId, mediaType, mediaId: itemId, tariff, amount, paymentId: `TARIFF_${Date.now()}`, verifiedPayment: true });
      if (!res.success) { setTariffFeedback(tr("Хатолик", "Xatolik", `Ошибка (${res.errorCode || "SERVER_ERROR"})`, "Error")); return; }
      const patch = (row: any) => (String(row?._id || row?.id) === itemId ? { ...row, status: "ACTIVE", isPaid: true, isPaidActive: true, isExpired: false, expiresAt: res.expiresAt } : row);
      if (mediaType === "track") setTracks((p) => p.map(patch)); else setVideos((p) => p.map(patch));
      setTariffFeedback(tr(`+${res.addedDays} кун`, `+${res.addedDays} kun`, `+${res.addedDays} дн. до ${res.expiresAt ? new Date(res.expiresAt).toLocaleDateString("ru-RU") : "—"}`, `+${res.addedDays}d`));
    } finally { setTariffBusyKey(null); }
  };

  if (status === "loading" || loading) return <div className="min-h-screen bg-neutral-950 text-white flex items-center justify-center"><Loader2 className="w-8 h-8 animate-spin text-amber-400" /></div>;

  const isAdmin = (session?.user as any)?.role === "admin" || (session?.user as any)?.isAdmin === true;
  const unlimitedIds = String(process.env.NEXT_PUBLIC_UNLIMITED_USER_IDS || "").split(",").map((s) => s.trim()).filter(Boolean);
  const hasUnlimited = isAdmin || (userId !== "" && unlimitedIds.includes(userId));
  const nowMs = Date.now();
  const allItems = [...tracks, ...videos];
  const overdueCount = hasUnlimited ? 0 : allItems.filter((item) => isOverdue(item, nowMs)).length;
  const activePaidCount = hasUnlimited ? allItems.length : allItems.filter((item) => item?.isPaidActive === true || item?.isPaid === true).length;

  return (
    <div className="min-h-screen bg-neutral-950 text-white p-4 sm:p-6 md:p-12 overflow-x-hidden font-sans">
      <div className="max-w-5xl mx-auto space-y-8">
        <NeonBtn href="/" icon={<ArrowLeft size={13} className="text-[#39FF14] relative z-10 shrink-0" />} label={tr("Бош саҳифага", "Bosh sahifaga", "На главную", "Back to home")} />
        <div className="flex flex-col lg:flex-row justify-between items-start lg:items-center gap-6 pb-6 border-b border-neutral-800">
          <div>
            <h1 className="text-base sm:text-lg text-amber-400 font-semibold">{tr("Ижодкорнинг шахсий кабинети", "Ijodkorning shaxsiy kabineti", "Личный кабинет музыканта", "Musician Dashboard")}</h1>
            <p className="text-base sm:text-lg text-neutral-400 mt-1">{tr("Хуш келибсиз", "Xush kelibsiz", "Добро пожаловать", "Welcome")} {(session?.user as any)?.name || (session?.user as any)?.email}! <br />{tr("Трек ва видеоклипларингизни бошқаринг.", "Trek va videokliplaringizni boshqaring.", "Управляйте своими треками и видеоклипами.", "Manage your tracks and video clips.")}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5 w-full lg:w-auto">
            <NeonBtn href="/dashboard/profile" icon={<Settings size={13} className="text-[#39FF14] relative z-10 shrink-0" />} label={tr("Профил созламаси", "Profil sozlamasi", "Настройки профиля", "Profile settings")} />
            <NeonBtn href="/dashboard/tracks/new" accent="yellow" icon={<Plus size={13} className="text-[#FFDA09] relative z-10 shrink-0" />} label={tr("Трек юклаш", "Trek yuklash", "Загрузить трек", "Upload track")} />
            <NeonBtn href="/dashboard/videos/new" icon={<Film size={13} className="text-[#39FF14] relative z-10 shrink-0" />} label={tr("Клип юклаш", "Klip yuklash", "Загрузить клип", "Upload clip")} />
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-xs">
          {hasUnlimited ? (
            <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 font-semibold"><ShieldCheck className="w-4 h-4 shrink-0" />{tr("Чексиз тариф / Администратор ҳуқуқи фаол", "Cheksiz tarif / Administrator huquqi faol", "Безлимитный доступ / Права администратора активны", "Unlimited access / Administrator privileges active")}</span>
          ) : (
            <>
              <span className="px-3 py-1.5 rounded-xl bg-neutral-900 border border-neutral-800 text-neutral-300">{tr("Тўланган/фаол:", "To'langan/faol:", "Оплачено/активно:", "Paid/active:")} <strong className="text-emerald-400">{activePaidCount}</strong></span>
              {overdueCount > 0 && <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-300 font-semibold"><AlertTriangle className="w-4 h-4 shrink-0" />{tr(`Муддати ўтган: ${overdueCount}`, `Muddati o'tgan: ${overdueCount}`, `Не оплачено / истекло: ${overdueCount} (просмотр/прослушивание открыты, 100% от скачиваний платформе)`, `Unpaid/expired: ${overdueCount}`)}</span>}
            </>
          )}
        </div>
        {!hasUnlimited && allItems.length > 0 && (
          <div className="bg-neutral-900 border border-neutral-800 rounded-xl p-3.5 space-y-2 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-amber-300">{tr("Тарифлар", "Tariflar", "Размещение и продление (+1д / +30д)", "Tariffs")}</span>
              {tariffFeedback && <span className="text-emerald-300">{tariffFeedback}</span>}
            </div>
            {allItems.map((row: any) => {
              const mediaType: MediaKind = row?.audioUrl || row?.contentType ? "track" : "video";
              const id = String(row?._id || row?.id || "");
              const key = `${mediaType}:${id}`;
              const cfg = tariffConfigs[mediaType];
              const chosen: PlacementTariffKind = selectedTariffs[key] || (row?.isPaidActive ? "daily" : "initial");
              const active = Boolean(row?.isPaidActive) && row?.status !== "EXPIRED";
              return (
                <div key={key} className="bg-neutral-950 border border-neutral-800/80 rounded-lg px-3 py-2 flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0 flex items-center gap-2">
                    <span className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${active ? "bg-emerald-500/15 text-emerald-300" : "bg-amber-500/15 text-amber-300"}`}>{active ? "100% автору" : "100% платформе"}</span>
                    <span className="truncate text-white font-medium">{row?.singer ? `${row.singer} — ${row.title || id}` : row?.title || id}</span>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    {(["initial", "daily", "monthly"] as PlacementTariffKind[]).map((t) => {
                      const price = t === "daily" ? cfg.dailyPrice : t === "monthly" ? cfg.monthlyPrice : cfg.initialPrice;
                      const lbl = t === "daily" ? `+1д (${price})` : t === "monthly" ? `+30д (${price})` : `${price}`;
                      return <button key={t} type="button" onClick={() => setSelectedTariffs((s) => ({ ...s, [key]: t }))} className={`px-2 py-1 rounded border text-[11px] cursor-pointer ${chosen === t ? "bg-amber-400 text-black border-amber-400 font-semibold" : "bg-neutral-900 border-neutral-700 text-neutral-300"}`}>{lbl}</button>;
                    })}
                    <button type="button" disabled={tariffBusyKey === key} onClick={() => void handleApplyTariff(mediaType, row, chosen)} className="px-2.5 py-1 rounded bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 font-semibold text-[11px] disabled:opacity-50 cursor-pointer">{tariffBusyKey === key ? "..." : tr("Қўллаш", "Qo'llash", "Применить", "Apply")}</button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
        <div className="space-y-4 pt-2">
          <div className="flex items-center gap-2"><ShoppingBag className="w-4 h-4 text-emerald-400" /><h2 className="text-sm sm:text-base text-emerald-400 tracking-wide font-medium">{tr("Сотиб олинган трек ва клиплар", "Sotib olingan trek va kliplar", "Купленные треки и клипы", "Purchased tracks and clips")}</h2></div>
          {downloadError && <div className="bg-red-950/40 border border-red-500/40 text-red-200 rounded-xl px-4 py-3 text-xs">{downloadError}</div>}
          {purchasedTracks.length === 0 && purchasedVideos.length === 0 ? (
            <div className="bg-neutral-900 border border-neutral-800 rounded-xl p-5 text-xs text-neutral-400">{tr("Сизда ҳали сотиб олинган материаллар йўқ.", "Sizda hali sotib olingan materiallar yo'q.", "У вас пока нет купленных треков или видео для скачивания.", "You have no purchased tracks or videos yet.")}</div>
          ) : (
            <div className="grid grid-cols-1 gap-3">
              {purchasedTracks.map((t: any) => <PurchasedRow key={`track:${t._id || t.id}`} mediaType="track" item={t} busy={downloadingKey === `track:${t._id || t.id}`} onDownload={() => void handleDownloadPurchased("track", t)} />)}
              {purchasedVideos.map((v: any) => <PurchasedRow key={`video:${v._id || v.id}`} mediaType="video" item={v} busy={downloadingKey === `video:${v._id || v.id}`} onDownload={() => void handleDownloadPurchased("video", v)} />)}
            </div>
          )}
        </div>
        <div className="space-y-6">
          <div className="flex items-center gap-2"><Music className="w-4 h-4 text-amber-400" /><h2 className="text-sm sm:text-base text-amber-400 tracking-wide font-medium">{tr("Сизнинг қўшиқларингиз", "Sizning qo'shiqlaringiz", "Ваши треки и релизы", "Your tracks and releases")}</h2></div>
          {tracks.length === 0 ? (
            <div className="bg-neutral-900 border border-neutral-800 rounded-xl p-6 text-center space-y-4"><p className="text-neutral-400 text-xs">{tr("Сизда юкланган қўшиқлар йўқ.", "Sizda yuklangan qo'shiqlar yo'q.", "У вас пока нет загруженных треков.", "You have no uploaded tracks yet.")}</p><div className="w-fit mx-auto"><NeonBtn href="/dashboard/tracks/new" accent="yellow" label={tr("Биринчи қўшиқни юкланг", "Birinchi qo'shiqni yuklang", "Опубликуйте первый трек", "Publish your first track")} /></div></div>
          ) : (
            <div className="grid grid-cols-1 gap-4">{tracks.map((track: any) => <TrackCard key={track._id || track.id} track={track} isOwner={true} onDelete={(id) => setTracks((p) => p.filter((t) => (t._id || t.id) !== id))} />)}</div>
          )}
        </div>
        <div className="space-y-6 pt-6 border-t border-neutral-800">
          <div className="flex items-center gap-2"><Film className="w-4 h-4 text-emerald-400" /><h2 className="text-sm sm:text-base text-emerald-400 tracking-wide font-medium">{tr("Сизнинг видеоклипларингиз", "Sizning videokliplaringiz", "Ваши видеоклипы", "Your video clips")}</h2></div>
          {videos.length === 0 ? (
            <div className="bg-neutral-900 border border-neutral-800 rounded-xl p-6 text-center space-y-4"><p className="text-neutral-400 text-xs">{tr("Сизда юкланган видеоклиплар йўқ.", "Sizda yuklangan videokliplar yo'q.", "У вас пока нет загруженных видеоклипов.", "You have no uploaded video clips yet.")}</p><div className="w-fit mx-auto"><NeonBtn href="/dashboard/videos/new" label={tr("Биринчи клипингизни юкланг", "Birinchi klipingizni yuklang", "Загрузите свой первый клип", "Upload your first clip")} /></div></div>
          ) : (
            <div className="grid grid-cols-1 gap-4">{videos.map((video: any) => <VideoCard key={video._id || video.id} video={video} isOwner={true} onDelete={(id) => setVideos((p) => p.filter((v) => (v._id || v.id) !== id))} />)}</div>
          )}
        </div>
      </div>
    </div>
  );
}