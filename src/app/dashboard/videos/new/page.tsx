"use client";
//src\app\dashboard\videos\new\page.tsx
import { useState, useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import { ArrowLeft, Upload, Loader2, Film, Image as ImageIcon, CheckCircle2, AlertCircle, HardDrive, Layers, Send } from "lucide-react";
import { tr } from "@/utils/translate";
import { createVideoAction } from "@/actions/videoActions";
import { precacheUploadedVideo, revokeLocalVideoUrl } from "@/utils/videoDeviceCache";

interface CategoryItem { _id: string; name: string; slug?: string; icon?: string; }
type ServerStage = "converting" | "preparing_telegram" | "sending_telegram";
type StageKey = "upload" | "conv" | "prep" | "send" | "dev";

const DIRECT_MP4_MAX_MB = Number(process.env.NEXT_PUBLIC_VIDEO_DIRECT_MP4_MAX_MB) > 0 ? Number(process.env.NEXT_PUBLIC_VIDEO_DIRECT_MP4_MAX_MB) : 150;
const DIRECT_MP4_MAX_BYTES = DIRECT_MP4_MAX_MB * 1024 * 1024;
const EMPTY_PCT: Record<StageKey, number> = { upload: 0, conv: 0, prep: 0, send: 0, dev: 0 };

const clampPct = (v: unknown, fb = 0) => (Number.isFinite(Number(v)) ? Math.max(0, Math.min(100, Number(v))) : fb);
const needsConvFile = (f: File | null) => Boolean(f && !((f.name.toLowerCase().endsWith(".mp4") || f.type === "video/mp4") && f.size <= DIRECT_MP4_MAX_BYTES));
const barWidth = (v: number) => (v >= 100 ? 100 : Math.max(0, Math.min(99.99, Number(v.toFixed(2)))));
const fmtComma = (real: number, tick: number, seed: number) => {
  if (real >= 100) return "100,0000";
  const whole = Math.min(99, Math.max(0, Math.floor(real)));
  const frac = (tick * 3191 + whole * 2971 + ((Date.now() * 37 + seed) % 10000)) % 10000;
  return `${whole},${String(frac).padStart(4, "0")}`;
};

export default function NewVideoPage() {
  const router = useRouter();
  const { data: session } = useSession();
  const [loading, setLoading] = useState(false);
  const [leaveModalOpen, setLeaveModalOpen] = useState(false);
  const [isCancellingLeave, setIsCancellingLeave] = useState(false);
  const [isServerProcessing, setIsServerProcessing] = useState(false);
  const [serverStage, setServerStage] = useState<ServerStage>("preparing_telegram");
  const [telegramDone, setTelegramDone] = useState(false);
  const [isSavingToDevice, setIsSavingToDevice] = useState(false);
  const [realPct, setRealPct] = useState<Record<StageKey, number>>(EMPTY_PCT);
  const [tick, setTick] = useState(0);
  const [successModal, setSuccessModal] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [categories, setCategories] = useState<CategoryItem[]>([]);
  const [selectedCategoryId, setSelectedCategoryId] = useState("");
  const [isCustomGenre, setIsCustomGenre] = useState(false);
  const [formData, setFormData] = useState({ title: "", singer: "", genre: "" });
  const [videoFile, setVideoFile] = useState<File | null>(null);
  const [videoDuration, setVideoDuration] = useState("0:00");
  const [coverFile, setCoverFile] = useState<File | null>(null);
  const [coverPreview, setCoverPreview] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const uploadIdRef = useRef<string | null>(null);
  const cleanupRef = useRef<(() => void) | null>(null);
  const redirectRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const realRef = useRef<Record<StageKey, number>>({ ...EMPTY_PCT });
  const needsConversion = needsConvFile(videoFile);
  const needsConvRef = useRef(needsConversion);
  needsConvRef.current = needsConversion;

  const setStageReal = (patch: Partial<Record<StageKey, number>>) => {
    if (!mountedRef.current) return;
    const next = { ...realRef.current };
    (Object.keys(patch) as StageKey[]).forEach((k) => {
      next[k] = Math.max(next[k] || 0, clampPct(patch[k], next[k] || 0));
    });
    realRef.current = next;
    setRealPct(next);
  };

  const resetAll = () => {
    realRef.current = { ...EMPTY_PCT };
    setRealPct({ ...EMPTY_PCT });
    setTick(0);
    setServerStage(needsConvRef.current ? "converting" : "preparing_telegram");
    setIsServerProcessing(false);
    setTelegramDone(false);
    setIsSavingToDevice(false);
  };

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      cleanupRef.current?.();
      if (redirectRef.current) clearTimeout(redirectRef.current);
    };
  }, []);

  useEffect(() => {
    if (loading) return;
    resetAll();
    fetch("/api/categories", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : []))
      .then((d) => { if (mountedRef.current) setCategories(Array.isArray(d) ? d : Array.isArray(d?.categories) ? d.categories : []); })
      .catch((e) => console.error("Ошибка загрузки категорий:", e));
  }, [loading]);

  useEffect(() => {
    if (!loading || !isServerProcessing || (telegramDone && !isSavingToDevice)) return;
    const id = setInterval(() => { if (mountedRef.current) setTick((t) => t + 1); }, 150);
    return () => clearInterval(id);
  }, [loading, isServerProcessing, telegramDone, isSavingToDevice]);

  useEffect(() => {
    const onUnload = (e: BeforeUnloadEvent) => { if (loading) e.preventDefault(); };
    window.addEventListener("beforeunload", onUnload);
    return () => window.removeEventListener("beforeunload", onUnload);
  }, [loading]);

  const handleConfirmLeave = async () => {
    if (isCancellingLeave) return;
    setIsCancellingLeave(true);
    const uid = uploadIdRef.current;
    uploadIdRef.current = null;
    cleanupRef.current?.();
    cleanupRef.current = null;
    if (uid) { try { await fetch(`/api/upload?uploadId=${encodeURIComponent(uid)}`, { method: "DELETE", cache: "no-store", keepalive: true }); } catch {} }
    if (!mountedRef.current) return;
    setLoading(false); setLeaveModalOpen(false); setIsCancellingLeave(false);
    router.push("/dashboard");
  };

  const handleVideoChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setVideoFile(file); setVideoDuration("0:00");
    const url = URL.createObjectURL(file);
    const vid = document.createElement("video");
    vid.preload = "metadata";
    vid.onloadedmetadata = () => {
      const sec = Math.floor(vid.duration || 0);
      const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
      setVideoDuration(h > 0 ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${m}:${String(s).padStart(2, "0")}`);
      revokeLocalVideoUrl(url);
    };
    vid.onerror = () => { setVideoDuration("0:00"); revokeLocalVideoUrl(url); };
    vid.src = url;
  };

  const handleCoverChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setCoverFile(file);
    const r = new FileReader();
    r.onloadend = () => setCoverPreview(r.result as string);
    r.readAsDataURL(file);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!videoFile) { setError(tr("Илтимос, видеофайлни танланг", "Iltimos, videofaylni tanlang", "Пожалуйста, выберите видеофайл", "Please select a video file")); return; }
    const authorId = session?.user?.id;
    if (!authorId) { setError(tr("Фойдаланувчи авторизациядан ўтмаган", "Foydalanuvchi avtorizatsiyadan o'tmagan", "Пользователь не авторизован", "User not authorized")); return; }
    cleanupRef.current?.();

    const cat = !isCustomGenre && selectedCategoryId ? categories.find((c) => c._id === selectedCategoryId) : undefined;
    const genre = (cat?.name || formData.genre || "").trim();
    const uploadId = `up_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const shouldConv = needsConvFile(videoFile);
    needsConvRef.current = shouldConv;
    uploadIdRef.current = uploadId;
    resetAll();
    setLoading(true); setLeaveModalOpen(false); setError(null);

    let pollTimer: ReturnType<typeof setTimeout> | null = null;
    let pollCtrl: AbortController | null = null;
    let doneFlag = false, stopPoll = false;
    const stopPolling = () => { stopPoll = true; if (pollTimer) clearTimeout(pollTimer); pollCtrl?.abort(); };
    const xhr = new XMLHttpRequest();
    const cleanup = () => { stopPolling(); try { xhr.abort(); } catch {} };
    cleanupRef.current = cleanup;

    const finalize = async (resData: any) => {
      if (doneFlag || !mountedRef.current) return;
      doneFlag = true; stopPolling(); uploadIdRef.current = null;
      try {
        const msgId = resData.messageId || resData.telegramMessageId;
        if (!msgId) throw new Error("Сервер не вернул messageId загруженного видео");
        setStageReal({ upload: 100, ...(shouldConv ? { conv: 100 } : {}), prep: 100, send: 100 });
        setTelegramDone(true); setIsSavingToDevice(true);
        const tgUrl = resData.url || `https://t.me/uzbekistonovozi_video/${msgId}`;
        const created = await createVideoAction({ title: formData.title, singer: formData.singer, genre, categoryId: cat?._id, categorySlug: cat?.slug, duration: videoDuration, cover: coverPreview || "/default-cover.webp", telegramUrl: tgUrl, authorId, fileId: resData.fileId || tgUrl } as any);
        if (!created?.success) throw new Error(created?.errorCode || "Server error");
        const vidId = String((created as any).videoId || (created as any)._id || (created as any).id || "").trim();
        if (mountedRef.current && vidId && (videoFile.name.toLowerCase().endsWith(".mp4") || videoFile.type === "video/mp4")) await precacheUploadedVideo(vidId, videoFile);
        if (!mountedRef.current) return;
        setStageReal({ dev: 100 }); setIsSavingToDevice(false);
        await new Promise((r) => setTimeout(r, 250));
        if (!mountedRef.current) return;
        setLoading(false); setSuccessModal(true);
        redirectRef.current = setTimeout(() => { router.push("/dashboard"); router.refresh(); }, 1500);
      } catch (err: unknown) {
        if (!mountedRef.current) return;
        setIsSavingToDevice(false); setError(err instanceof Error ? err.message : "Ошибка сохранения"); setLoading(false);
      } finally { if (cleanupRef.current === cleanup) cleanupRef.current = null; }
    };

    const applyStage = (stage: string, pctRaw?: unknown) => {
      if (!mountedRef.current) return;
      const pct = typeof pctRaw === "number" || typeof pctRaw === "string" ? clampPct(pctRaw) : undefined;
      if (stage === "converting") { setServerStage("converting"); setStageReal({ upload: 100, ...(pct !== undefined ? { conv: pct } : {}) }); }
      else if (stage === "preparing_telegram") { setServerStage("preparing_telegram"); setStageReal({ upload: 100, ...(shouldConv ? { conv: 100 } : {}), ...(pct !== undefined ? { prep: pct } : {}) }); }
      else if (stage === "sending_telegram") { setServerStage("sending_telegram"); setStageReal({ upload: 100, ...(shouldConv ? { conv: 100 } : {}), prep: 100, ...(pct !== undefined ? { send: pct } : {}) }); }
    };

    const startPolling = () => {
      if (doneFlag || stopPoll || !mountedRef.current) return;
      setStageReal({ upload: 100 }); setIsServerProcessing(true);
      setServerStage((prev) => {
        const next = prev === "preparing_telegram" || prev === "sending_telegram" ? prev : shouldConv ? "converting" : "preparing_telegram";
        applyStage(next); return next;
      });
      if (pollTimer) return;
      const poll = async () => {
        if (doneFlag || stopPoll || !mountedRef.current) return;
        pollCtrl?.abort(); pollCtrl = new AbortController();
        try {
          const r = await fetch(`/api/upload/progress/${uploadId}`, { cache: "no-store", signal: pollCtrl.signal });
          if (r.ok && mountedRef.current && !stopPoll) {
            const d = await r.json();
            if (d.stage === "error") { stopPolling(); uploadIdRef.current = null; setError(d.detail || "Ошибка обработки"); setLoading(false); return; }
            if (d.stage === "done" && d.result) { await finalize(d.result); return; }
            if (typeof d.stage === "string") applyStage(d.stage, d.percent);
          }
        } catch (err: any) { if (err?.name === "AbortError") return; }
        if (!doneFlag && !stopPoll && mountedRef.current) pollTimer = setTimeout(poll, 1200);
      };
      void poll();
    };

    const fd = new FormData();
    fd.append("file", videoFile); fd.append("type", "video");
    if (coverFile) fd.append("cover", coverFile);
    xhr.open("POST", "/api/upload", true);
    xhr.setRequestHeader("x-upload-id", uploadId);
    xhr.timeout = 0;
    xhr.upload.onprogress = (ev) => {
      if (!ev.lengthComputable || !mountedRef.current) return;
      if (ev.loaded >= ev.total) { startPolling(); return; }
      setStageReal({ upload: Math.min(99.9999, (ev.loaded / ev.total) * 100) });
    };
    xhr.upload.onload = () => { if (mountedRef.current) startPolling(); };
    xhr.onload = async () => {
      if (!mountedRef.current) return;
      if (xhr.status === 202) { startPolling(); return; }
      stopPolling(); uploadIdRef.current = null;
      if (xhr.status === 200) {
        try {
          const d = JSON.parse(xhr.responseText);
          if (d.cancelled) { setLoading(false); return; }
          if (!d.success || !d.messageId) throw new Error(d.error || "Ошибка Telegram");
          await finalize(d);
        } catch (err: unknown) { if (mountedRef.current) { setError(err instanceof Error ? err.message : "Ошибка"); setLoading(false); } }
      } else {
        try { setError(JSON.parse(xhr.responseText).error || "Ошибка загрузки"); } catch { setError("Ошибка загрузки видео на сервер"); }
        setLoading(false);
      }
    };
    xhr.onerror = () => { stopPolling(); uploadIdRef.current = null; setError("Произошла сетевая ошибка при загрузке"); setLoading(false); };
    xhr.send(fd);
  };

  const convDone = !needsConversion || realPct.conv >= 100 || serverStage !== "converting" || telegramDone;
  const prepDone = realPct.prep >= 100 || serverStage === "sending_telegram" || telegramDone;
  const upTextVal = isServerProcessing ? 100 : realPct.upload;
  const upBarVal = isServerProcessing ? 100 : barWidth(realPct.upload);

  const Border = () => <div className="absolute inset-0 rounded-xl z-0 shadow-[0_0_20px_rgba(57,255,20,0.3)] transition-all duration-500 group-hover:shadow-[inset_0_0_20px_rgba(0,0,0,1)] pointer-events-none" style={{ padding: "2px", background: "linear-gradient(to right, #000000, #FFDA09, #39FF14, #FFDA09, #000000)", WebkitMask: "linear-gradient(#fff 0 0) content-box, linear-gradient(#fff 0 0)", WebkitMaskComposite: "xor", maskComposite: "exclude" }} />;
  const BarRow = ({ label, pctReal, bar, color, icon }: { label: string; pctReal: number; bar: number; color: string; icon?: any }) => (
    <div className="pt-2 border-t border-neutral-800/80 space-y-1.5">
      <div className="flex items-center justify-between text-xs"><span className="flex items-center gap-1.5">{icon}<span>{label}</span></span><span className="font-bold tabular-nums">{fmtComma(pctReal, tick, bar * 100)}%</span></div>
      <div className="w-full bg-neutral-900 rounded-full h-2.5 overflow-hidden border border-neutral-800"><div className={`${color} h-full transition-all duration-150`} style={{ width: `${bar}%` }} /></div>
    </div>
  );

  return (
    <div className="min-h-screen bg-neutral-950 text-white p-6 md:p-12 relative font-sans">
      <div className="max-w-3xl mx-auto space-y-6">
        <div><div className="relative rounded-xl inline-block group"><button type="button" onClick={() => (loading ? setLeaveModalOpen(true) : router.push("/dashboard"))} className="relative z-10 inline-flex items-center gap-2 px-4 py-2 rounded-xl text-neutral-400 hover:text-white text-sm bg-neutral-950 transition cursor-pointer"><ArrowLeft size={16} /><span>{tr("Орқага қайтиш", "Orqaga qaytish", "Вернуться назад", "Back to dashboard")}</span></button><Border /></div></div>
        {error && <div className="bg-red-500/10 border border-red-500/20 text-red-400 p-4 rounded-xl text-sm flex items-center gap-2"><AlertCircle size={16} className="shrink-0" /><span>{error}</span></div>}
        <form onSubmit={handleSubmit} className="space-y-6 bg-neutral-900 border border-neutral-800 rounded-2xl p-6 md:p-10 shadow-xl">
          <div><h1 className="text-lg sm:text-xl text-amber-400 mb-1">{tr("Янги видео клип қўшиш", "Yangi video klip qo'shish", "Добавить новый видеоклип", "Add new video clip")}</h1><p className="text-sm text-neutral-400 mb-4">{tr("Видеофайлни телефон ёки компютерингиздан танланг.", "Videofaylni telefon yoki kompyuteringizdan tanlang.", "Выберите видеофайл с телефона или компьютера.", "Select a video file from your phone or computer.")}</p></div>
          <div><label className="block text-sm font-medium text-neutral-300 mb-2">{tr("Видео номи", "Video nomi", "Название видео", "Video title")} *</label><input type="text" name="title" required disabled={loading} placeholder={tr("Масалан: Konsert 2026", "Masalan: Konsert 2026", "Например: Концерт 2026", "Example: Concert 2026")} value={formData.title} onChange={(e) => setFormData({ ...formData, title: e.target.value })} className="w-full bg-neutral-950 border border-neutral-800 rounded-xl px-4 py-3 text-white text-sm placeholder-neutral-500 focus:outline-none focus:border-amber-400 transition disabled:opacity-50" /></div>
          <div><label className="block text-sm font-medium text-neutral-300 mb-2">{tr("Ижрочи / Хонанда", "Ijrochi / Xonanda", "Исполнитель / Певец", "Singer")} *</label><input type="text" name="singer" required disabled={loading} placeholder={tr("Фарруҳ Закиров", "Farruh Zakirov", "Фаррух Закиров", "Farruh Zakirov")} value={formData.singer} onChange={(e) => setFormData({ ...formData, singer: e.target.value })} className="w-full bg-neutral-950 border border-neutral-800 rounded-xl px-4 py-3 text-white text-sm placeholder-neutral-500 focus:outline-none focus:border-amber-400 transition disabled:opacity-50" /></div>
          <div className="space-y-2"><label className="block text-sm font-medium text-neutral-300">{tr("Жанр / Категория", "Janr / Kategoriya", "Жанр / Категория", "Genre / Category")}</label>{categories.length > 0 && <select value={isCustomGenre ? "__custom__" : selectedCategoryId} onChange={(e) => { const v = e.target.value; if (v === "__custom__") { setIsCustomGenre(true); setSelectedCategoryId(""); setFormData((p) => ({ ...p, genre: "" })); } else { setIsCustomGenre(false); setSelectedCategoryId(v); const c = categories.find((x) => x._id === v); setFormData((p) => ({ ...p, genre: c ? c.name : "" })); } }} disabled={loading} className="w-full bg-neutral-950 border border-neutral-800 rounded-xl px-4 py-3 text-white text-sm focus:outline-none focus:border-amber-400 transition disabled:opacity-50"><option value="">{tr("Категорияни танланг", "Kategoriyani tanlang", "Выберите категорию", "Select category")}</option>{categories.map((c) => <option key={c._id} value={c._id}>{c.name}</option>)}<option value="__custom__">{tr("Бошқа жанр...", "Boshqa janr...", "Другой жанр...", "Other genre...")}</option></select>}{(isCustomGenre || categories.length === 0) && <input type="text" name="genre" disabled={loading} placeholder={tr("Масалан: Live, Clip", "Masalan: Live, Clip", "Например: Live, Clip", "Example: Live, Clip")} value={formData.genre} onChange={(e) => setFormData({ ...formData, genre: e.target.value })} className="w-full bg-neutral-950 border border-neutral-800 rounded-xl px-4 py-3 text-white text-sm placeholder-neutral-500 focus:outline-none focus:border-amber-400 transition disabled:opacity-50" />}</div>
          <div><label className="block text-sm font-medium text-neutral-300 mb-2">{tr("Видео муқоваси (расм)", "Video muqovasi (rasm)", "Обложка видео (изображение)", "Video cover (image)")}</label><div className="flex items-center gap-4"><div className="w-14 h-14 relative rounded-xl bg-neutral-950 border border-neutral-800 overflow-hidden flex items-center justify-center shrink-0">{coverPreview ? <img src={coverPreview} alt="Preview" className="absolute inset-0 w-full h-full object-cover" /> : <ImageIcon className="w-5 h-5 text-neutral-600" />}</div><div className={`relative rounded-xl inline-block group ${loading ? "opacity-50 pointer-events-none" : ""}`}><label className="relative z-10 cursor-pointer bg-neutral-950 text-neutral-300 hover:text-white text-xs font-semibold px-4 py-2.5 rounded-xl transition inline-block"><span>{tr("Муқова танлаш", "Muqova tanlash", "Выбрать обложку", "Select cover")}</span><input type="file" accept="image/*" disabled={loading} className="hidden" onChange={handleCoverChange} /></label><Border /></div></div></div>
          <div><label className="block text-sm font-medium text-neutral-300 mb-2 whitespace-pre-line">{tr("Видеофайл тез юкланиши учун, видео .mp4 (1280x720) форматида юклаш тавсия қилинади.\nБошқа видео формат автоматик равишда MP-4 форматига конвертация қилинади ва 5 дақиқадан 20 дақиқагача вақт талаб қилиши мумкин.\nДиққат! Конвертация тезлиги, Сизнинг ускунангиз ва интернет тезлигига боғлиқ.\nКонвертация тугамагунча, Саҳифани ёпманг.", "Videofayl tez yuklanishi uchun, video .mp4 (1280x720) formatida yuklash tafsiya qilinadi. \nBoshqa video format avtomatik ravishda MP-4 formatiga konvertasiya qilinadi va 5 daqiqadan 20 daqiqagacha vaqt talab qilishi mumkin.\nDiqqat! Konvertasiya tezligi, Sizning yskynangiz va internet tezligiga bogliq.\nKonvertasiya tugamaguncha, Sahifani yopmang.", "Для быстрой загрузки Видеофайла, рекомендуем загружать своё видео в формате .mp4 (1280x720). \nПри другом формате будет сделано авто-конвертация в МР-4.\nВнимание! Процесс Конвертации может потребовать от 5 до 20 минут времени. Не закрывайте вкладку во время процесса конвертации.", "For fast video file loading, it must be in .mp4 (1280x720) format. \nIf it’s in another format, auto‑conversion will be performed.\nDo not close the tab during the process.")}</label><div className="flex items-center gap-4 bg-neutral-950 border border-neutral-800 rounded-xl p-4"><div className="w-10 h-10 rounded-lg bg-neutral-900 border border-neutral-800 flex items-center justify-center text-amber-400 shrink-0"><Film size={20} /></div><div className="flex-1 min-w-0"><p className="text-sm text-white truncate">{videoFile ? videoFile.name : tr("Файл танланмаган", "Fayl tanlanmagan", "Файл не выбран", "No file selected")}</p><p className="text-xs text-neutral-500">{videoFile ? `${(videoFile.size / (1024 * 1024)).toFixed(2)} MB • ${videoDuration}` : tr("Ҳажми чекланган (2 ГБ гача)", "Hajmi cheklangan (2 GB gacha)", "Ограничение (до 2 ГБ)", "Limit to 2 GB")}</p></div><label className={`cursor-pointer bg-neutral-900 hover:bg-neutral-800 text-amber-400 text-xs font-semibold px-4 py-2.5 rounded-xl transition inline-block shrink-0 ${loading ? "opacity-50 pointer-events-none" : ""}`}><span>{tr("Видео танлаш", "Video tanlash", "Выбрать видео", "Select video")}</span><input type="file" accept="video/*" required disabled={loading} className="hidden" onChange={handleVideoChange} /></label></div></div>

          {loading && (
            <div className="space-y-3 bg-neutral-950 border border-neutral-800 p-4 rounded-xl">
              <div className="space-y-2">
                <div className="flex justify-between text-xs text-neutral-300"><span>{isServerProcessing ? (needsConversion ? tr("Файл текширилди. .mp4 форматига Конвертация қилиш керак...", "Fayl tekshirildi. .mp4 formatiga Konvertatsiya qilish kerak...", "Файл проверен. Необходимо Выполнить конвертацию в формат .mp4...", "File verified. Converting to .mp4...") : tr("Тайёр .mp4 файл текширилди. Конвертациясиз Telegram каналга юборилади...", "Tayyor .mp4 fayl tekshirildi. Konvertatsiyasiz Telegram kanalga yuboriladi...", "Готовый .mp4 файл проверен. Файл отправляется в Telegram-канал без конвертации...", "Ready .mp4 file verified. Sending to Telegram channel without conversion...")) : tr("Файл текширилмоқда...", "Fayl tekshirilmoqda...", "Проверка файла...", "Checking the file...")}</span><span className="font-bold text-amber-400 tabular-nums">{isServerProcessing ? "100,0000" : fmtComma(upTextVal, tick, 11)}%</span></div>
                <div className="w-full bg-neutral-900 rounded-full h-3 overflow-hidden border border-neutral-800"><div className="bg-amber-400 h-full transition-all duration-150" style={{ width: `${upBarVal}%` }} /></div>
              </div>
              {isServerProcessing && needsConversion && <div className="text-amber-300"><BarRow label={convDone ? tr("MP-4 форматига Конвертация тугади", "MP-4 formatiga Konvertatsiya tugadi", "Конвертация в .mp4 завершена", "Conversion to .mp4 finished") : tr("MP-4 форматига Конвертация қилинмоқда. Конвертация жараёни...", "MP-4 formatiga Konvertatsiya qilinmoqda. Konvertatsiya jarayoni...", "Идёт конвертация... Идёт конвертация в .mp4 формат", "Conversion progress...")} pctReal={realPct.conv} bar={barWidth(realPct.conv)} color="bg-amber-400" /></div>}
              {isServerProcessing && convDone && <div className="text-sky-300"><BarRow label={prepDone ? tr("Telegram каналга юборишга тайёрлаш тугади", "Telegram kanalga yuborishga tayyorlash tugadi", "Подготовка перед отправкой в Telegram завершена", "Pre-Telegram preparation finished") : tr("Telegram каналга юборишга тайёрланмоқда...", "Telegram kanalga yuborishga tayyorlanmoqda...", "Подготовка перед отправкой в Telegram...", "Preparing before sending to Telegram...")} pctReal={realPct.prep} bar={barWidth(realPct.prep)} color="bg-sky-400" icon={<Layers size={14} className="text-sky-400 shrink-0" />} /></div>}
              {isServerProcessing && (serverStage === "sending_telegram" || telegramDone) && <div className="text-indigo-300"><BarRow label={telegramDone ? tr("Telegram каналга юборилди", "Telegram kanalga yuborildi", "Отправлено в Telegram-канал", "Sent to Telegram channel") : tr("Telegram каналга юборилмоқда...", "Telegram kanalga yuborilmoqda...", "Отправка в Telegram-канал...", "Sending to Telegram channel...")} pctReal={realPct.send} bar={barWidth(realPct.send)} color="bg-indigo-400" icon={<Send size={14} className="text-indigo-400 shrink-0" />} /></div>}
              {(isSavingToDevice || telegramDone) && <div className="text-emerald-300"><BarRow label={tr("Қурилма хотирасига сақланмоқда...", "Qurilma xotirasiga saqlanmoqda...", "Сохранение на устройство пользователя...", "Saving to user device...")} pctReal={realPct.dev} bar={barWidth(realPct.dev)} color="bg-emerald-400" icon={<HardDrive size={14} className="text-emerald-400 shrink-0" />} /></div>}
              {isServerProcessing && !telegramDone && <p className="text-[11px] text-amber-300/80 pt-1">{tr("*Диққат! Фақат 150 Мб MP4 файл Конвертациясиз тўғридан-тўғри юборилади. Бошқа форматлар - 720p H.264 форматига келтирилади. Саҳифани ёпманг.", "*Diqqat! Faqat 150Mb MP4 fayl Konvertasiyasiz to'g'ridan-to'g'ri yuboriladi. Boshqa formatlar - 720p formatiga keltiriladi. Sahifani yopmang.", "*Внимание! Только MP4 меньше 150 МБ отправляется напрямую. Несовместимые форматы приводятся к стандарту 720p. Не закрывайте страницу.", "*Compatible MP4 within size limit is sent directly; incompatible streams or other formats are standardized with a 720p ceiling and no upscaling. Do not close the page.")}</p>}
            </div>
          )}

          <div className="pt-2 flex justify-end"><div className={`relative rounded-xl inline-block group w-full ${loading ? "opacity-50 pointer-events-none" : ""}`}><button type="submit" disabled={loading} className="relative z-10 flex items-center justify-center gap-2 bg-neutral-950 text-amber-400 hover:text-amber-300 font-semibold px-6 py-3.5 rounded-xl transition w-full cursor-pointer">{loading ? <><Loader2 size={18} /><span>{isSavingToDevice ? tr("Қурилмага сақланмоқда...", "Qurilmaga saqlanmoqda...", "Сохранение на устройство...", "Saving to device...") : isServerProcessing ? (needsConversion && !convDone ? tr("Конвертация қилинмоқда...", "Konvertatsiya qilinmoqda...", "Конвертация...", "Converting...") : tr("Telegram каналга юборилмоқда...", "Telegram kanalga yuborilmoqda...", "Отправка в Telegram-канал...", "Sending to Telegram channel...")) : tr("Юкланмоқда...", "Yuklanmoqda...", "Загрузка...", "Uploading...")}</span></> : <><Upload size={18} /><span>{tr("Видеони юклаш", "Videoni yuklash", "Загрузить видео", "Upload video")}</span></>}</button><Border /></div></div>
        </form>
      </div>

      {leaveModalOpen && <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4"><div className="bg-neutral-900 border border-amber-500/30 rounded-2xl p-6 max-w-md w-full space-y-4"><div className="flex items-center gap-2.5 text-amber-400"><AlertCircle size={22} className="shrink-0" /><h2 className="text-base font-bold">{tr("Конвертация ва юклаш тугалланмаган", "Konvertatsiya va yuklash tugallanmagan", "Конвертация и загрузка не завершены", "Conversion and upload not finished")}</h2></div><p className="text-xs sm:text-sm text-neutral-300 leading-relaxed">{tr("Агар ҳозир чиқсангиз, конвертация/юклаш жараёни тўхтатилади ва маълумотлар сақланмайди. Чиқишни тасдиқлайсизми?", "Agar hozir chiqsangiz, konvertatsiya/yuklash jarayoni to'xtatiladi va ma'lumotlar saqlanmaydi. Chiqishni tasdiqlaysizmi?", "Если выйдете сейчас, процесс конвертации/загрузки будет остановлен, а данные не сохранятся. Подтверждаете выход?", "If you leave now, conversion/upload will be stopped and data will not be saved. Confirm exit?")}</p><div className="flex items-center justify-end gap-3 pt-2"><button type="button" disabled={isCancellingLeave} onClick={() => setLeaveModalOpen(false)} className="px-4 py-2 rounded-xl bg-neutral-800 hover:bg-neutral-700 text-neutral-200 text-xs font-semibold transition cursor-pointer disabled:opacity-50">{tr("Қолиш", "Qolish", "Остаться", "Stay")}</button><button type="button" disabled={isCancellingLeave} onClick={handleConfirmLeave} className="px-4 py-2 rounded-xl bg-red-600 hover:bg-red-500 text-white text-xs font-semibold transition inline-flex items-center gap-2 cursor-pointer disabled:opacity-50">{isCancellingLeave && <Loader2 size={14} className="animate-spin" />}<span>{tr("Тўхтатиш ва чиқиш", "To'xtatish va chiqish", "Остановить и выйти", "Stop and exit")}</span></button></div></div></div>}
      {successModal && <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4"><div className="bg-neutral-900 border border-emerald-500/30 rounded-2xl p-6 max-w-sm w-full text-center space-y-4"><CheckCircle2 className="w-12 h-12 text-emerald-400 mx-auto" /><h2 className="text-lg font-bold text-white">{tr("Видео муваффақиятли қўшилди!", "Video muvaffaqiyatli qo'shildi!", "Видео успешно добавлено!", "Video added successfully!")}</h2><p className="text-xs text-neutral-400">{tr("Кабинетга йўналтирилмоқда...", "Kabinetga yo'naltirilmoqda...", "Перенаправление в кабинет...", "Redirecting to dashboard...")}</p></div></div>}
    </div>
  );
}