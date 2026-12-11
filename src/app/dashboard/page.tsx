"use client";
//src\app\dashboard\page.tsx
import { useState, useEffect, useCallback, useRef } from "react";
import { useSession } from "next-auth/react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { ArrowLeft, Plus, Film, Music, Settings, Loader2, ShieldCheck, AlertTriangle } from "lucide-react";
import TrackCard from "@/components/TrackCard";
import VideoCard from "@/components/VideoCard";
import { tr } from "@/utils/translate";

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

function NeonBtn({ href, icon, label, accent = "green" }: { href: string; icon?: React.ReactNode; label: string; accent?: "green" | "yellow" }) {
  const isYellow = accent === "yellow";
  const textColor = isYellow ? "text-[#FFDA09]" : "text-[#39FF14]";
  const shimmer = isYellow ? "via-[#FFDA09]/40" : "via-[#39FF14]/40";
  const glow = isYellow ? "shadow-[0_0_15px_rgba(255,218,9,0.15)]" : "shadow-[0_0_15px_rgba(57,255,20,0.15)]";
  return (
    <div className="relative h-[42px] w-fit group flex items-center justify-center cursor-pointer">
      <div className={`absolute inset-0 bg-gradient-to-r from-black to-gray-600 rounded-lg z-0 ${glow} transition-all duration-500 group-hover:shadow-[inset_0_0_20px_rgba(0,0,0,1)]`} />
      <Link href={href} className={`relative h-[34px] z-10 flex items-center justify-center gap-1 bg-black ${textColor} hover:text-white px-3 rounded-md border-[2px] border-transparent bg-clip-border text-[10px] font-bold uppercase tracking-wider transition-all duration-300 overflow-hidden group-hover:scale-95 group-active:scale-90 whitespace-nowrap`} style={NEON_BORDER}>
        <div className="absolute inset-0 w-full h-full pointer-events-none overflow-hidden">
          <div className={`absolute inset-0 bg-gradient-to-r from-transparent ${shimmer} to-transparent -translate-x-full group-hover:animate-shimmer`} />
        </div>
        {icon}
        <span className="relative z-10">{label}</span>
      </Link>
    </div>
  );
}

export default function DashboardPage() {
  const { data: session, status } = useSession();
  const router = useRouter();
  const [tracks, setTracks] = useState<any[]>([]);
  const [videos, setVideos] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const fetchedForUserRef = useRef<string>("");
  const inFlightRef = useRef<boolean>(false);
  const userId = String((session?.user as any)?.id || "");

  useEffect(() => {
    if (status === "unauthenticated") router.push("/auth/login");
  }, [status, router]);

  const loadData = useCallback(async (targetUserId: string, force = false) => {
    if (!targetUserId) return;
    if (inFlightRef.current) return;
    if (!force && fetchedForUserRef.current === targetUserId) return;
    inFlightRef.current = true;
    try {
      const [tRes, vRes] = await Promise.all([
        fetch(`/api/tracks?author=${targetUserId}`, { cache: "no-store" }),
        fetch(`/api/videos?author=${targetUserId}`, { cache: "no-store" }),
      ]);
      const [tData, vData] = await Promise.all([tRes.json(), vRes.json()]);
      if (tData.success) setTracks(tData.tracks || tData.data || []);
      if (vData.success) setVideos(vData.videos || vData.data || []);
      fetchedForUserRef.current = targetUserId;
    } catch (err) {
      console.error("Dashboard load error:", err);
    } finally {
      inFlightRef.current = false;
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (status === "loading") return;
    if (!userId) {
      if (status !== "unauthenticated") setLoading(false);
      return;
    }
    void loadData(userId);
  }, [status, userId, loadData]);

  if (status === "loading" || loading) {
    return <div className="min-h-screen bg-neutral-950 text-white flex items-center justify-center"><Loader2 className="w-8 h-8 animate-spin text-amber-400" /></div>;
  }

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
            <p className="text-base sm:text-lg text-neutral-400 mt-1">
              {tr("Хуш келибсиз", "Xush kelibsiz", "Добро пожаловать", "Welcome")} {(session?.user as any)?.name || (session?.user as any)?.email}! <br />
              {tr("Трек ва видеоклипларингизни бошқаринг.", "Trek va videokliplaringizni boshqaring.", "Управляйте своими треками и видеоклипами.", "Manage your tracks and video clips.")}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5 w-full lg:w-auto">
            <NeonBtn href="/dashboard/profile" icon={<Settings size={13} className="text-[#39FF14] relative z-10 shrink-0" />} label={tr("Профил созламаси", "Profil sozlamasi", "Настройки профиля", "Profile settings")} />
            <NeonBtn href="/dashboard/tracks/new" accent="yellow" icon={<Plus size={13} className="text-[#FFDA09] relative z-10 shrink-0" />} label={tr("Трек юклаш", "Trek yuklash", "Загрузить трек", "Upload track")} />
            <NeonBtn href="/dashboard/videos/new" icon={<Film size={13} className="text-[#39FF14] relative z-10 shrink-0" />} label={tr("Клип юклаш", "Klip yuklash", "Загрузить клип", "Upload clip")} />
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-xs">
          {hasUnlimited ? (
            <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 font-semibold">
              <ShieldCheck className="w-4 h-4 shrink-0" />
              {tr("Чексиз тариф / Администратор ҳуқуқи фаол", "Cheksiz tarif / Administrator huquqi faol", "Безлимитный доступ / Права администратора активны", "Unlimited access / Administrator privileges active")}
            </span>
          ) : (
            <>
              <span className="px-3 py-1.5 rounded-xl bg-neutral-900 border border-neutral-800 text-neutral-300">
                {tr("Тўланган/фаол:", "To'langan/faol:", "Оплачено/активно:", "Paid/active:")} <strong className="text-emerald-400">{activePaidCount}</strong>
              </span>
              {overdueCount > 0 && (
                <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-300 font-semibold">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  {tr(`Муддати ўтган: ${overdueCount} (контент сақланади, контакт ва юклаб олиш ёпиқ)`, `Muddati o'tgan: ${overdueCount} (kontent saqlanadi, kontakt va yuklab olish yopiq)`, `Просрочено: ${overdueCount} (контент сохраняется, контакты и скачивание скрыты)`, `Overdue: ${overdueCount} (content kept, contacts and downloads hidden)`)}
                </span>
              )}
            </>
          )}
        </div>
        <div className="space-y-6">
          <div className="flex items-center gap-2">
            <Music className="w-4 h-4 text-amber-400" />
            <h2 className="text-sm sm:text-base text-amber-400 tracking-wide font-medium">{tr("Сизнинг қўшиқларингиз", "Sizning qo'shiqlaringiz", "Ваши треки и релизы", "Your tracks and releases")}</h2>
          </div>
          {tracks.length === 0 ? (
            <div className="bg-neutral-900 border border-neutral-800 rounded-xl p-6 text-center space-y-4">
              <p className="text-neutral-400 text-xs">{tr("Сизда юкланган қўшиқлар йўқ.", "Sizda yuklangan qo'shiqlar yo'q.", "У вас пока нет загруженных треков.", "You have no uploaded tracks yet.")}</p>
              <div className="w-fit mx-auto"><NeonBtn href="/dashboard/tracks/new" accent="yellow" label={tr("Биринчи қўшиқни юкланг", "Birinchi qo'shiqni yuklang", "Опубликуйте первый трек", "Publish your first track")} /></div>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4">
              {tracks.map((track: any) => <TrackCard key={track._id} track={track} isOwner={true} onDelete={(id) => setTracks((p) => p.filter((t) => (t._id || t.id) !== id))} />)}
            </div>
          )}
        </div>
        <div className="space-y-6 pt-6 border-t border-neutral-800">
          <div className="flex items-center gap-2">
            <Film className="w-4 h-4 text-emerald-400" />
            <h2 className="text-sm sm:text-base text-emerald-400 tracking-wide font-medium">{tr("Сизнинг видеоклипларингиз", "Sizning videokliplaringiz", "Ваши видеоклипы", "Your video clips")}</h2>
          </div>
          {videos.length === 0 ? (
            <div className="bg-neutral-900 border border-neutral-800 rounded-xl p-6 text-center space-y-4">
              <p className="text-neutral-400 text-xs">{tr("Сизда юкланган видеоклиплар йўқ.", "Sizda yuklangan videokliplar yo'q.", "У вас пока нет загруженных видеоклипов.", "You have no uploaded video clips yet.")}</p>
              <div className="w-fit mx-auto"><NeonBtn href="/dashboard/videos/new" label={tr("Биринчи клипингизни юкланг", "Birinchi klipingizni yuklang", "Загрузите свой первый клип", "Upload your first clip")} /></div>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4">
              {videos.map((video: any) => <VideoCard key={video._id} video={video} isOwner={true} onDelete={(id) => setVideos((p) => p.filter((v) => (v._id || v.id) !== id))} />)}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}