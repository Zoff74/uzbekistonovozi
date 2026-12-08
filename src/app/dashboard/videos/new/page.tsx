"use client";
//src\app\dashboard\videos\new\page.tsx
import { useState, useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { useSession } from "next-auth/react";
import { ArrowLeft, Upload, Loader2, Film, Image as ImageIcon, CheckCircle2, AlertCircle, HardDrive } from "lucide-react";
import { tr } from "@/utils/translate";
import { createVideoAction } from "@/actions/videoActions";
import { precacheUploadedVideo, revokeLocalVideoUrl } from "@/utils/videoDeviceCache";

interface CategoryItem {
  _id: string;
  name: string;
  slug?: string;
  icon?: string;
}

const HYPER_LARGE_VIDEO_BYTES = 150 * 1024 * 1024;

function formatPercentComma(value: number): string {
  return Math.max(0, Math.min(100, value)).toFixed(4).replace(".", ",");
}

function isMkvFile(file: File | null): boolean {
  if (!file) return false;
  return file.name.toLowerCase().endsWith(".mkv") || file.type === "video/x-matroska";
}

function evaluateVideoConversionNeed(file: File | null, width: number, height: number): boolean {
  if (!file) return false;
  const exceeds720p = (width > 0 && width > 1280) || (height > 0 && height > 720);
  const isHyperLarge = file.size > HYPER_LARGE_VIDEO_BYTES;
  if (exceeds720p || isHyperLarge) return true;
  const lowerName = file.name.toLowerCase();
  const isMp4File = lowerName.endsWith(".mp4") || file.type === "video/mp4";
  if (isMp4File || isMkvFile(file)) return false;
  return true;
}

function smoothStepPercent(current: number, target: number, dtSec: number): number {
  const clampedTarget = Math.max(0, Math.min(100, target));
  if (clampedTarget <= 0) return 0;
  if (clampedTarget >= 100 && current >= 99.999) return 100;
  if (current >= clampedTarget) return clampedTarget;
  const diff = clampedTarget - current;
  const followRate = clampedTarget >= 100 ? 8.0 : 3.2;
  const minSpeed = clampedTarget >= 100 ? 20 : 0.00015 * 60;
  const step = Math.max(minSpeed * dtSec, diff * Math.min(1, followRate * dtSec));
  const next = current + step;
  if (clampedTarget - next <= 0.00005) return clampedTarget;
  return Number(next.toFixed(6));
}

export default function NewVideoPage() {
  const router = useRouter();
  const { data: session } = useSession();
  const [loading, setLoading] = useState(false);
  const [isServerProcessing, setIsServerProcessing] = useState(false);
  const [serverStage, setServerStage] = useState<"converting" | "sending_telegram">("sending_telegram");
  const [telegramDone, setTelegramDone] = useState(false);
  const [isSavingToDevice, setIsSavingToDevice] = useState(false);
  const [deviceCachePercent, setDeviceCachePercent] = useState<number>(0);
  const [displayDeviceCachePercent, setDisplayDeviceCachePercent] = useState<number>(0);
  const [uploadProgress, setUploadProgress] = useState<number>(0);
  const [displayProgress, setDisplayProgress] = useState<number>(0);
  const [serverPercent, setServerPercent] = useState<number>(0);
  const [displayConversionPercent, setDisplayConversionPercent] = useState<number>(0);
  const [successModal, setSuccessModal] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [categories, setCategories] = useState<CategoryItem[]>([]);
  const [selectedCategoryId, setSelectedCategoryId] = useState<string>("");
  const [isCustomGenre, setIsCustomGenre] = useState<boolean>(false);
  const [formData, setFormData] = useState({ title: "", singer: "", genre: "" });
  const [videoFile, setVideoFile] = useState<File | null>(null);
  const [videoDuration, setVideoDuration] = useState<string>("0:00");
  const [videoWidth, setVideoWidth] = useState<number>(0);
  const [videoHeight, setVideoHeight] = useState<number>(0);
  const [coverFile, setCoverFile] = useState<File | null>(null);
  const [coverPreview, setCoverPreview] = useState<string | null>(null);

  const isMountedRef = useRef<boolean>(true);
  const cleanupActiveRef = useRef<(() => void) | null>(null);
  const redirectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const targetUploadRef = useRef<number>(0);
  const confirmedWholePercentRef = useRef<number>(0);
  const targetConversionRef = useRef<number>(0);
  const targetDeviceRef = useRef<number>(0);

  const needsConversion = evaluateVideoConversionNeed(videoFile, videoWidth, videoHeight);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (cleanupActiveRef.current) {
        cleanupActiveRef.current();
        cleanupActiveRef.current = null;
      }
      if (redirectTimerRef.current) {
        clearTimeout(redirectTimerRef.current);
        redirectTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (loading) return;
    let active = true;
    fetch("/api/categories", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : []))
      .then((data) => {
        if (!active || !isMountedRef.current) return;
        const list = Array.isArray(data) ? data : Array.isArray(data?.categories) ? data.categories : [];
        setCategories(list);
      })
      .catch((err) => console.error("Ошибка загрузки категорий:", err));
    return () => {
      active = false;
    };
  }, [loading]);

  useEffect(() => {
    if (typeof document === "undefined") return;
    if (loading || isServerProcessing || isSavingToDevice) {
      document.body.setAttribute("data-video-busy", "true");
    } else {
      document.body.removeAttribute("data-video-busy");
    }
    window.dispatchEvent(new CustomEvent("bg-fireworks-state-change"));
    return () => {
      document.body.removeAttribute("data-video-busy");
      window.dispatchEvent(new CustomEvent("bg-fireworks-state-change"));
    };
  }, [loading, isServerProcessing, isSavingToDevice]);

  useEffect(() => {
    if (!loading) {
      targetUploadRef.current = 0;
      confirmedWholePercentRef.current = 0;
      targetConversionRef.current = 0;
      targetDeviceRef.current = 0;
      setUploadProgress(0);
      setDisplayProgress(0);
      setServerPercent(0);
      setDisplayConversionPercent(0);
      setServerStage(needsConversion ? "converting" : "sending_telegram");
      setIsServerProcessing(false);
      setTelegramDone(false);
      setIsSavingToDevice(false);
      setDeviceCachePercent(0);
      setDisplayDeviceCachePercent(0);
    }
  }, [loading, needsConversion]);

  useEffect(() => {
    if (!loading) {
      targetUploadRef.current = 0;
      return;
    }
    targetUploadRef.current = isServerProcessing ? 100 : Math.max(0, Math.min(100, uploadProgress));
  }, [uploadProgress, loading, isServerProcessing]);

  useEffect(() => {
    if (!loading || !isServerProcessing) {
      confirmedWholePercentRef.current = 0;
      targetConversionRef.current = 0;
      return;
    }
    if (telegramDone || serverPercent >= 100) {
      confirmedWholePercentRef.current = 100;
      targetConversionRef.current = 100;
      return;
    }
    const clamped = Math.max(0, Math.min(99.9999, serverPercent));
    confirmedWholePercentRef.current = Math.max(confirmedWholePercentRef.current, Math.floor(clamped));
    targetConversionRef.current = clamped;
  }, [serverPercent, loading, isServerProcessing, telegramDone]);

  useEffect(() => {
    if (!loading || (!isSavingToDevice && !telegramDone)) {
      targetDeviceRef.current = 0;
      return;
    }
    targetDeviceRef.current = Math.max(0, Math.min(100, deviceCachePercent));
  }, [deviceCachePercent, loading, isSavingToDevice, telegramDone]);

  useEffect(() => {
    if (!loading) return;
    let rafId = 0;
    let lastTime = performance.now();
    const animate = (now: number) => {
      if (!isMountedRef.current) return;
      const dtSec = Math.min(0.1, Math.max(0.001, (now - lastTime) / 1000));
      lastTime = now;
      setDisplayProgress((prev) => smoothStepPercent(prev, targetUploadRef.current, dtSec));
      setDisplayConversionPercent((prev) => {
        if (targetConversionRef.current >= 100) {
          return smoothStepPercent(prev, 100, dtSec);
        }
        const whole = confirmedWholePercentRef.current;
        const maxWithinWhole = Math.min(99.9999, whole + 0.9999);
        const startVal = Math.max(prev, whole);
        return Number(Math.min(maxWithinWhole, startVal + 0.00015 * dtSec * 60).toFixed(6));
      });
      setDisplayDeviceCachePercent((prev) => smoothStepPercent(prev, targetDeviceRef.current, dtSec));
      rafId = requestAnimationFrame(animate);
    };
    rafId = requestAnimationFrame(animate);
    return () => cancelAnimationFrame(rafId);
  }, [loading]);

  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (loading) {
        e.preventDefault();
      }
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [loading]);

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => setFormData({ ...formData, [e.target.name]: e.target.value });

  const handleCategoryChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const val = e.target.value;
    if (val === "__custom__") {
      setIsCustomGenre(true);
      setSelectedCategoryId("");
      setFormData((prev) => ({ ...prev, genre: "" }));
      return;
    }
    setIsCustomGenre(false);
    setSelectedCategoryId(val);
    const chosen = categories.find((c) => c._id === val);
    setFormData((prev) => ({ ...prev, genre: chosen ? chosen.name : "" }));
  };

  const handleVideoChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setVideoFile(file);
    setVideoDuration("0:00");
    setVideoWidth(0);
    setVideoHeight(0);
    const tempUrl = URL.createObjectURL(file);
    const tempVideo = document.createElement("video");
    tempVideo.preload = "metadata";
    tempVideo.onloadedmetadata = () => {
      const totalSec = Math.floor(tempVideo.duration || 0);
      setVideoWidth(Number(tempVideo.videoWidth || 0));
      setVideoHeight(Number(tempVideo.videoHeight || 0));
      const h = Math.floor(totalSec / 3600), m = Math.floor((totalSec % 3600) / 60), s = totalSec % 60;
      setVideoDuration(h > 0 ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${m}:${String(s).padStart(2, "0")}`);
      revokeLocalVideoUrl(tempUrl);
    };
    tempVideo.onerror = () => {
      setVideoDuration("0:00");
      setVideoWidth(0);
      setVideoHeight(0);
      revokeLocalVideoUrl(tempUrl);
    };
    tempVideo.src = tempUrl;
  };

  const handleCoverChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setCoverFile(file);
    const reader = new FileReader();
    reader.onloadend = () => setCoverPreview(reader.result as string);
    reader.readAsDataURL(file);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!videoFile) {
      setError(tr("Илтимос, видеофайлни танланг", "Iltimos, videofaylni tanlang", "Пожалуйста, выберите видеофайл", "Please select a video file"));
      return;
    }
    const authorId = session?.user?.id;
    if (!authorId) {
      setError(tr("Фойдаланувчи авторизациядан ўтмаган", "Foydalanuvchi avtorizatsiyadan o'tmagan", "Пользователь не авторизован", "User not authorized"));
      return;
    }
    if (cleanupActiveRef.current) {
      cleanupActiveRef.current();
      cleanupActiveRef.current = null;
    }
    const chosenCategory = !isCustomGenre && selectedCategoryId
      ? categories.find((c) => c._id === selectedCategoryId)
      : undefined;
    const resolvedGenre = (chosenCategory?.name || formData.genre || "").trim();
    const uploadId = `up_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const shouldConvertOnSubmit = evaluateVideoConversionNeed(videoFile, videoWidth, videoHeight);

    targetUploadRef.current = 0;
    confirmedWholePercentRef.current = 0;
    targetConversionRef.current = 0;
    targetDeviceRef.current = 0;
    setLoading(true);
    setIsServerProcessing(false);
    setTelegramDone(false);
    setIsSavingToDevice(false);
    setDeviceCachePercent(0);
    setDisplayDeviceCachePercent(0);
    setServerStage(shouldConvertOnSubmit ? "converting" : "sending_telegram");
    setServerPercent(0);
    setDisplayConversionPercent(0);
    setUploadProgress(0);
    setDisplayProgress(0);
    setError(null);

    let pollTimeout: ReturnType<typeof setTimeout> | null = null;
    let pollController: AbortController | null = null;
    let isFinalizing = false;
    let pollStopped = false;

    const stopServerPolling = () => {
      pollStopped = true;
      if (pollTimeout) {
        clearTimeout(pollTimeout);
        pollTimeout = null;
      }
      if (pollController) {
        pollController.abort();
        pollController = null;
      }
    };

    const uploadFormData = new FormData();
    uploadFormData.append("file", videoFile);
    uploadFormData.append("type", "video");
    if (coverFile) uploadFormData.append("cover", coverFile);

    const xhr = new XMLHttpRequest();
    const cleanup = () => {
      stopServerPolling();
      try { xhr.abort(); } catch {}
    };
    cleanupActiveRef.current = cleanup;

    const finalizeVideoCreation = async (uploadResult: { messageId?: number; telegramMessageId?: number; fileId?: string; url?: string; name?: string }) => {
      if (isFinalizing || !isMountedRef.current) return;
      isFinalizing = true;
      stopServerPolling();
      try {
        const msgId = uploadResult.messageId || uploadResult.telegramMessageId;
        if (!msgId) throw new Error("Сервер не вернул messageId загруженного видео");
        setTelegramDone(true);
        confirmedWholePercentRef.current = 100;
        setServerPercent(100);
        setDisplayConversionPercent(100);
        setUploadProgress(100);
        setIsSavingToDevice(true);
        setDeviceCachePercent(0.0001);

        const generatedTelegramUrl = uploadResult.url || `https://t.me/uzbekistonovozi_video/${msgId}`;
        const result = await createVideoAction({
          title: formData.title,
          singer: formData.singer,
          genre: resolvedGenre,
          categoryId: chosenCategory?._id,
          categorySlug: chosenCategory?.slug,
          duration: videoDuration,
          cover: coverPreview || "/default-cover.webp",
          telegramUrl: generatedTelegramUrl,
          authorId,
          fileId: uploadResult.fileId || generatedTelegramUrl,
        } as any);

        if (!result || !result.success) {
          throw new Error(result?.errorCode || "Server error");
        }
        const createdVideoId = String((result as any).videoId || (result as any)._id || (result as any).id || "").trim();
        console.info("🆔 [NEW VIDEO] Итоговый ID записи в БД:", { createdVideoId, result });
        if (!isMountedRef.current) return;
        setDeviceCachePercent(45);

        const lowerOrig = videoFile.name.toLowerCase();
        const isDirectStreamable =
          lowerOrig.endsWith(".mp4") ||
          lowerOrig.endsWith(".mkv") ||
          videoFile.type === "video/mp4" ||
          videoFile.type === "video/x-matroska";

        if (createdVideoId && videoFile && isDirectStreamable) {
          await precacheUploadedVideo(createdVideoId, videoFile);
        } else if (!createdVideoId) {
          console.warn("⚠️ [NEW VIDEO] Не получен createdVideoId — локальное предкэширование пропущено");
        }

        if (!isMountedRef.current) return;
        setDeviceCachePercent(100);
        setDisplayDeviceCachePercent(100);
        await new Promise((r) => setTimeout(r, 250));
        if (!isMountedRef.current) return;
        setLoading(false);
        setSuccessModal(true);
        redirectTimerRef.current = setTimeout(() => {
          router.push("/dashboard");
          router.refresh();
        }, 1500);
      } catch (err: unknown) {
        if (!isMountedRef.current) return;
        setIsSavingToDevice(false);
        setError(err instanceof Error ? err.message : "Произошла ошибка при сохранении видео");
        setLoading(false);
      } finally {
        if (cleanupActiveRef.current === cleanup) cleanupActiveRef.current = null;
      }
    };

    const startServerPolling = () => {
      if (isFinalizing || pollStopped || !isMountedRef.current) return;
      setUploadProgress(100);
      setIsServerProcessing(true);
      setServerStage(shouldConvertOnSubmit ? "converting" : "sending_telegram");
      if (pollTimeout) return;
      const tick = async () => {
        if (isFinalizing || pollStopped || !isMountedRef.current) return;
        if (pollController) pollController.abort();
        pollController = new AbortController();
        try {
          const res = await fetch(`/api/upload/progress/${uploadId}`, { cache: "no-store", signal: pollController.signal });
          if (!isMountedRef.current || pollStopped) return;
          if (res.ok) {
            const data = await res.json();
            if (!isMountedRef.current || pollStopped) return;
            if (data.stage === "error") {
              stopServerPolling();
              setError(data.detail || "Ошибка обработки видео на сервере");
              setLoading(false);
              return;
            }
            if (data.stage === "sending_telegram") setServerStage("sending_telegram");
            else if (data.stage === "converting") setServerStage("converting");
            if (typeof data.percent === "number" && !Number.isNaN(data.percent)) {
              const nextServerPct = Math.max(0, Math.min(100, data.percent));
              setServerPercent((prev) => {
                const updated = Math.max(prev, nextServerPct);
                const nextWhole = updated >= 100 ? 100 : Math.floor(updated);
                if (nextWhole > confirmedWholePercentRef.current) {
                  confirmedWholePercentRef.current = nextWhole;
                  setDisplayConversionPercent((cur) => Math.max(cur, nextWhole));
                }
                return updated;
              });
            }
            if (data.stage === "done" && data.result) {
              await finalizeVideoCreation(data.result);
              return;
            }
          }
        } catch (err: any) {
          if (err?.name === "AbortError") return;
        }
        if (!isFinalizing && !pollStopped && isMountedRef.current) {
          pollTimeout = setTimeout(tick, 1300);
        }
      };
      void tick();
    };

    xhr.open("POST", "/api/upload", true);
    xhr.setRequestHeader("x-upload-id", uploadId);
    xhr.timeout = 0;
    xhr.upload.onprogress = (event) => {
      if (!event.lengthComputable || !isMountedRef.current) return;
      if (event.loaded >= event.total) {
        startServerPolling();
        return;
      }
      setUploadProgress(Number(((event.loaded / event.total) * 100).toFixed(4)));
    };
    xhr.upload.onload = () => {
      if (isMountedRef.current) startServerPolling();
    };
    xhr.onload = async () => {
      if (!isMountedRef.current) return;
      if (xhr.status === 202) {
        startServerPolling();
        return;
      }
      stopServerPolling();
      if (xhr.status === 200) {
        try {
          const uploadData = JSON.parse(xhr.responseText);
          if (!uploadData.success || !uploadData.messageId) throw new Error(uploadData.error || "Ошибка загрузки файла в Telegram");
          await finalizeVideoCreation(uploadData);
        } catch (err: unknown) {
          if (!isMountedRef.current) return;
          setError(err instanceof Error ? err.message : "Произошла ошибка");
          setLoading(false);
        }
      } else {
        try {
          setError(JSON.parse(xhr.responseText).error || "Ошибка загрузки видео");
        } catch {
          setError("Ошибка загрузки видео на сервер");
        }
        setLoading(false);
      }
    };
    xhr.onerror = () => {
      stopServerPolling();
      if (!isMountedRef.current) return;
      setError("Произошла сетевая ошибка при загрузке");
      setLoading(false);
    };
    xhr.send(uploadFormData);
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

  const formattedServerUploadPercent = formatPercentComma(displayProgress);
  const formattedConversionPercent = formatPercentComma(displayConversionPercent);
  const formattedDevicePercent = formatPercentComma(displayDeviceCachePercent);
  const showBottomConversionCounter = Boolean(loading && isServerProcessing);
  const isActuallyConverting = needsConversion || serverStage === "converting";
  const directPassLabel = isMkvFile(videoFile)
    ? tr("Тайёр .mkv файл текширилди. Конвертациясиз Telegram каналга юборилмоқда...", "Tayyor .mkv fayl tekshirildi. Konvertatsiyasiz Telegram kanalga yuborilmoqda...", "Готовый .mkv файл проверен. Отправляется в Telegram-канал без конвертации...", "Ready .mkv file verified. Sending to Telegram channel without conversion...")
    : tr("Тайёр .mp4 файл текширилди. Конвертациясиз Telegram каналга юборилади...", "Tayyor .mp4 fayl tekshirildi. Konvertatsiyasiz Telegram kanalga yuboriladi...", "Готовый .mp4 файл проверен. Файл отправляется в Telegram-канал без конвертации...", "Ready .mp4 file verified. Sending to Telegram channel without conversion...");

  return (
    <div className="min-h-screen bg-neutral-950 text-white p-6 md:p-12 relative font-sans">
      <div className="max-w-3xl mx-auto space-y-6">
        <div>
          <div className="relative rounded-xl inline-block group">
            <Link href="/dashboard" className="relative z-10 inline-flex items-center gap-2 px-4 py-2 rounded-xl text-neutral-400 hover:text-white text-sm bg-neutral-950 transition">
              <ArrowLeft size={16} />
              <span>{tr("Орқага қайтиш", "Orqaga qaytish", "Вернуться назад", "Back to dashboard")}</span>
            </Link>
            <GradientBorder />
          </div>
        </div>
        {error && (
          <div className="bg-red-500/10 border border-red-500/20 text-red-400 p-4 rounded-xl text-sm flex items-center gap-2">
            <AlertCircle size={16} className="shrink-0" />
            <span>{error}</span>
          </div>
        )}
        <form onSubmit={handleSubmit} className="space-y-6 bg-neutral-900 border border-neutral-800 rounded-2xl p-6 md:p-10 shadow-xl">
          <div>
            <h1 className="text-lg sm:text-xl text-amber-400 mb-1">{tr("Янги видео клип қўшиш", "Yangi video klip qo'shish", "Добавить новый видеоклип", "Add new video clip")}</h1>
            <p className="text-sm text-neutral-400 mb-4">{tr("Видеофайлни телефон ёки компютерингиздан танланг.", "Videofaylni telefon yoki kompyuteringizdan tanlang.", "Выберите видеофайл с телефона или компьютера.", "Select a video file from your phone or computer.")}</p>
          </div>
          <div>
            <label className="block text-sm font-medium text-neutral-300 mb-2">{tr("Видео номи", "Video nomi", "Название видео", "Video title")} *</label>
            <input type="text" name="title" required disabled={loading} placeholder={tr("Масалан: Konsert 2026", "Masalan: Konsert 2026", "Например: Концерт 2026", "Example: Concert 2026")} value={formData.title} onChange={handleChange} className="w-full bg-neutral-950 border border-neutral-800 rounded-xl px-4 py-3 text-white text-sm placeholder-neutral-500 focus:outline-none focus:border-amber-400 transition disabled:opacity-50" />
          </div>
          <div>
            <label className="block text-sm font-medium text-neutral-300 mb-2">{tr("Ижрочи / Хонанда", "Ijrochi / Xonanda", "Исполнитель / Певец", "Singer")} *</label>
            <input type="text" name="singer" required disabled={loading} placeholder={tr("Фарруҳ Закиров", "Farruh Zakirov", "Фаррух Закиров", "Farruh Zakirov")} value={formData.singer} onChange={handleChange} className="w-full bg-neutral-950 border border-neutral-800 rounded-xl px-4 py-3 text-white text-sm placeholder-neutral-500 focus:outline-none focus:border-amber-400 transition disabled:opacity-50" />
          </div>
          <div className="space-y-2">
            <label className="block text-sm font-medium text-neutral-300">{tr("Жанр / Категория", "Janr / Kategoriya", "Жанр / Категория", "Genre / Category")}</label>
            {categories.length > 0 && (
              <select
                value={isCustomGenre ? "__custom__" : selectedCategoryId}
                onChange={handleCategoryChange}
                disabled={loading}
                className="w-full bg-neutral-950 border border-neutral-800 rounded-xl px-4 py-3 text-white text-sm focus:outline-none focus:border-amber-400 transition disabled:opacity-50"
              >
                <option value="">{tr("Категорияни танланг", "Kategoriyani tanlang", "Выберите категорию", "Select category")}</option>
                {categories.map((cat) => (
                  <option key={cat._id} value={cat._id}>{cat.name}</option>
                ))}
                <option value="__custom__">{tr("Бошқа жанр...", "Boshqa janr...", "Другой жанр...", "Other genre...")}</option>
              </select>
            )}
            {(isCustomGenre || categories.length === 0) && (
              <input
                type="text"
                name="genre"
                disabled={loading}
                placeholder={tr("Масалан: Live, Clip", "Masalan: Live, Clip", "Например: Live, Clip", "Example: Live, Clip")}
                value={formData.genre}
                onChange={handleChange}
                className="w-full bg-neutral-950 border border-neutral-800 rounded-xl px-4 py-3 text-white text-sm placeholder-neutral-500 focus:outline-none focus:border-amber-400 transition disabled:opacity-50"
              />
            )}
          </div>
          <div>
            <label className="block text-sm font-medium text-neutral-300 mb-2">{tr("Видео муқоваси (расм)", "Video muqovasi (rasm)", "Обложка видео (изображение)", "Video cover (image)")}</label>
            <div className="flex items-center gap-4">
              <div className="w-14 h-14 relative rounded-xl bg-neutral-950 border border-neutral-800 overflow-hidden flex items-center justify-center shrink-0">
                {coverPreview ? <img src={coverPreview} alt="Preview" className="absolute inset-0 w-full h-full object-cover" /> : <ImageIcon className="w-5 h-5 text-neutral-600" />}
              </div>
              <div className={`relative rounded-xl inline-block group ${loading ? "opacity-50 pointer-events-none" : ""}`}>
                <label className="relative z-10 cursor-pointer bg-neutral-950 text-neutral-300 hover:text-white text-xs font-semibold px-4 py-2.5 rounded-xl transition inline-block">
                  <span>{tr("Муқова танлаш", "Muqova tanlash", "Выбрать обложку", "Select cover")}</span>
                  <input type="file" accept="image/*" disabled={loading} className="hidden" onChange={handleCoverChange} />
                </label>
                <GradientBorder />
              </div>
            </div>
          </div>
          <div>
            <label className="block text-sm font-medium text-neutral-300 mb-2 whitespace-pre-line">{tr("Видеофайл тез юкланиши учун, видео .mp4 ва MKV (1280x720) форматида юклаш тавсия қилинади.\nБошқа видео формат, автоматик равишда MP-4 форматига конвертация қилинади.\nДиққат! Конвертация вақт талаб қилади. Конвертация тугамагунча, Саҳифани ёпманг.", "Videofayl tez yuklanishi uchun,video .mp4 va MKV (1280x720) formatida yuklash tafsiya qilinadi. \nBoshqa video format, avtomatik ravishda MP-4 formatiga konvertasiya qilinadi.\nDiqqat! Konvertasiya vaqt talab qiladi. Konvertasiya tugamaguncha, Sahifani yopmang.", "Для быстрой загрузки Видеофайла, рекомендуем загружать своё видео в формате .mp4 и MKV (1280x720). \nПри другом формате будет сделано авто-конвертация в МР-4.\nВнимание! Конвертация требует время. Не закрывайте вкладку во время процесса конвертации.", "For fast video file loading, it must be in .mp4 and MKV (1280x720) format. \nIf it’s in another format, auto‑conversion will be performed.\nDo not close the tab during the process.")} *</label>
            <div className="flex items-center gap-4 bg-neutral-950 border border-neutral-800 rounded-xl p-4">
              <div className="w-10 h-10 rounded-lg bg-neutral-900 border border-neutral-800 flex items-center justify-center text-amber-400 shrink-0"><Film size={20} /></div>
              <div className="flex-1 min-w-0">
                <p className="text-sm text-white truncate">{videoFile ? videoFile.name : tr("Файл танланмаган", "Fayl tanlanmagan", "Файл не выбран", "No file selected")}</p>
                <p className="text-xs text-neutral-500">{videoFile ? `${(videoFile.size / (1024 * 1024)).toFixed(2)} MB • ${videoDuration}` : tr("Ҳажми чекланган (2 ГБ гача)", "Hajmi cheklangan (2 GB gacha)", "Ограничение (до 2 ГБ)", "Limit to 2 GB")}</p>
              </div>
              <label className={`cursor-pointer bg-neutral-900 hover:bg-neutral-800 text-amber-400 text-xs font-semibold px-4 py-2.5 rounded-xl transition inline-block shrink-0 ${loading ? "opacity-50 pointer-events-none" : ""}`}>
                <span>{tr("Видео танлаш", "Video tanlash", "Выбрать видео", "Select video")}</span>
                <input type="file" accept="video/*" required disabled={loading} className="hidden" onChange={handleVideoChange} />
              </label>
            </div>
          </div>
          {loading && (
            <div className="space-y-3 bg-neutral-950 border border-neutral-800 p-4 rounded-xl">
              <div className="space-y-2">
                <div className="flex justify-between text-xs text-neutral-300">
                  <span>
                    {isServerProcessing
                      ? isActuallyConverting
                        ? tr("Файл текширилди. .mp4 форматига Конвертация қилиш керак...", "Fayl tekshirildi. .mp4 formatiga Konvertatsiya qilish kerak...", "Файл проверен. Необходимо Выполнить конвертацию в формат .mp4...", "File verified. Converting to .mp4...")
                        : directPassLabel
                      : tr("Файл текширилмоқда...", "Fayl tekshirilmoqda...", "Проверка файла...", "Checking the file...")}
                  </span>
                  <span className="font-bold text-amber-400 tabular-nums">{formattedServerUploadPercent}%</span>
                </div>
                <div className="w-full bg-neutral-900 rounded-full h-3 overflow-hidden border border-neutral-800">
                  <div className="bg-amber-400 h-full" style={{ width: `${displayProgress}%` }} />
                </div>
              </div>
              {showBottomConversionCounter && (
                <div className="pt-2 border-t border-neutral-800/80 space-y-1.5">
                  <div className="flex items-center justify-between text-xs text-amber-300">
                    <span>
                      {telegramDone
                        ? tr("Telegram каналга юборилди", "Telegram kanalga yuborildi", "Загрузка в Telegram завершена", "Telegram upload finished")
                        : isActuallyConverting
                        ? tr("MP-4 форматига Конвертация қилинмоқда. Конвертация жараёни... ", "MP-4 formatiga Konvertasiya qilinmoda. Konvertatsiya jarayoni... ", "Идёт конвертации... Идет конвертация в .mp4 формат", "Conversion progress...")
                        : tr("Telegram каналга юборилмоқда...", "Telegram kanalga yuborilmoqda...", "Отправка в Telegram-канал...", "Sending to Telegram channel...")}
                    </span>
                    <span className="font-bold text-amber-400 tabular-nums">{formattedConversionPercent}%</span>
                  </div>
                  <div className="w-full bg-neutral-900 rounded-full h-2 overflow-hidden border border-neutral-800">
                    <div className="bg-amber-400 h-full" style={{ width: `${displayConversionPercent}%` }} />
                  </div>
                </div>
              )}
              {(isSavingToDevice || telegramDone) && (
                <div className="pt-2 border-t border-neutral-800/80 space-y-1.5">
                  <div className="flex items-center justify-between text-xs text-emerald-300">
                    <span className="flex items-center gap-1.5">
                      <HardDrive size={14} className="text-emerald-400 shrink-0" />
                      <span>{tr("Қурилма хотирасига сақланмоқда...", "Qurilma xotirasiga saqlanmoqda...", "Сохранение на устройство пользователя...", "Saving to user device...")}</span>
                    </span>
                    <span className="font-bold text-emerald-400 tabular-nums">{formattedDevicePercent}%</span>
                  </div>
                  <div className="w-full bg-neutral-900 rounded-full h-2.5 overflow-hidden border border-neutral-800">
                    <div className="bg-emerald-400 h-full" style={{ width: `${displayDeviceCachePercent}%` }} />
                  </div>
                </div>
              )}
              {isServerProcessing && !telegramDone && (
                <p className="text-[11px] text-amber-300/80 pt-1">{tr("*Диққат! Фақат MP4 ва MKV (1280x720) файл Конвертациясиз тўғридан-тўғри юборилади. Бошқа форматлар - 720p H.264 форматига келтирилади. Саҳифани ёпманг.", "*Diqqat! Faqat MP4 va MKV (1280x720) fayl Konvertasiyasiz to'g'ridan-to'g'ri yuboriladi. Boshqa formatlar - 720p H.264 formatiga keltiriladi. Sahifani yopmang.", "*Внимание! Только MP4 и MKV (1280x720) файл отправляется напрямую без перекодирования. Несовместимый формат приводится к формату 720p H.264. Не закрывайте страницу.", "*Ready MP4 is sent directly without re-encoding. Incompatible formats are converted to 720p H.264. Do not close the page.")}</p>
              )}
            </div>
          )}
          <div className="pt-2 flex justify-end">
            <div className={`relative rounded-xl inline-block group w-full ${loading ? "opacity-50 pointer-events-none" : ""}`}>
              <button type="submit" disabled={loading} className="relative z-10 flex items-center justify-center gap-2 bg-neutral-950 text-amber-400 hover:text-amber-300 font-semibold px-6 py-3.5 rounded-xl transition w-full cursor-pointer">
                {loading ? (
                  <>
                    <Loader2 size={18} className="animate-spin" />
                    <span>
                      {isSavingToDevice
                        ? tr("Қурилмага сақланмоқда...", "Qurilmaga saqlanmoqda...", "Сохранение на устройство...", "Saving to device...")
                        : isServerProcessing
                        ? (isActuallyConverting ? tr("Конвертация қилинмоқда...", "Konvertatsiya qilinmoqda...", "Конвертация...", "Converting...") : tr("Telegram каналга юборилмоқда...", "Telegram kanalga yuborilmoqda...", "Отправка в Telegram-канал...", "Sending to Telegram channel..."))
                        : tr("Юкланмоқда...", "Yuklanmoqda...", "Загрузка...", "Uploading...")}
                    </span>
                  </>
                ) : (
                  <>
                    <Upload size={18} />
                    <span>{tr("Видеони юклаш", "Videoni yuklash", "Загрузить видео", "Upload video")}</span>
                  </>
                )}
              </button>
              <GradientBorder />
            </div>
          </div>
        </form>
      </div>
      {successModal && (
        <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4">
          <div className="bg-neutral-900 border border-emerald-500/30 rounded-2xl p-6 max-w-sm w-full text-center space-y-4">
            <CheckCircle2 className="w-12 h-12 text-emerald-400 mx-auto" />
            <h2 className="text-lg font-bold text-white">{tr("Видео муваффақиятли қўшилди!", "Video muvaffaqiyatli qo'shildi!", "Видео успешно добавлено!", "Video added successfully!")}</h2>
            <p className="text-xs text-neutral-400">{tr("Кабинетга йўналтирилмоқда...", "Kabinetga yo'naltirilmoqda...", "Перенаправление в кабинет...", "Redirecting to dashboard...")}</p>
          </div>
        </div>
      )}
    </div>
  );
}