"use client";
//src\components\Player.tsx
import { usePlayer } from "@/context/PlayerContext";
import { Play, Pause, Volume2, VolumeX, X, SkipBack, SkipForward, Minimize2, Film, Music, RotateCcw, HardDrive } from "lucide-react";
import { useRef, useEffect, useState, useCallback, memo } from "react";
import { tr } from "@/utils/translate";
import { usePathname } from "next/navigation";
import { useSession } from "next-auth/react";
import Discussion from "@/components/Discussion";
import { downloadVideoBeforePlayback, revokeLocalVideoUrl } from "@/utils/videoDeviceCache";

const MemoDiscussion = memo(Discussion);

function formatDownloadPercent(value: number): string {
  return `${Math.max(0, Math.min(100, value)).toFixed(4).replace(".", ",")}%`;
}

export default function Player() {
  const pathname = usePathname();
  const { data: session, status } = useSession();
  const { currentTrack, isPlaying, togglePlay, closePlayer, nextTrack, prevTrack } = usePlayer();
  const mediaRef = useRef<HTMLAudioElement | HTMLVideoElement | null>(null);
  const lastTimeUpdateRef = useRef<number>(0);
  const countedTrackKeysRef = useRef<Set<string>>(new Set());

  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(1);
  const [isMuted, setIsMuted] = useState(false);
  const [isMinimizedVideo, setIsMinimizedVideo] = useState(false);
  const [streamError, setStreamError] = useState<boolean>(false);
  const [retryTrigger, setRetryTrigger] = useState<number>(0);
  const [isBuffering, setIsBuffering] = useState<boolean>(false);
  const [isAudioLoading, setIsAudioLoading] = useState<boolean>(false);
  const [isReadingFromDevice, setIsReadingFromDevice] = useState<boolean>(false);
  const [deviceDownloadPercent, setDeviceDownloadPercent] = useState<number>(0);
  const [chatReady, setChatReady] = useState<boolean>(false);
  const [resolvedVideoSrc, setResolvedVideoSrc] = useState<string>("");

  const isAuthenticated = status === "authenticated" && Boolean(session?.user);
  const trackId = String(currentTrack?._id || currentTrack?.id || "").trim();
  const hasVideo = Boolean(currentTrack?.videoUrl || (currentTrack as any)?.telegramUrl || (currentTrack as any)?.videoFileId);
  const isVideoActive = Boolean(hasVideo && currentTrack && (!isAuthenticated && pathname === "/" ? false : true));

  useEffect(() => {
    if (typeof document === "undefined") return;
    if (isVideoActive && (isPlaying || isReadingFromDevice || isBuffering)) {
      document.body.setAttribute("data-video-playing", "true");
    } else {
      document.body.removeAttribute("data-video-playing");
    }
    window.dispatchEvent(new CustomEvent("bg-fireworks-state-change"));
    return () => {
      document.body.removeAttribute("data-video-playing");
      window.dispatchEvent(new CustomEvent("bg-fireworks-state-change"));
    };
  }, [isVideoActive, isPlaying, isReadingFromDevice, isBuffering]);

  const syncAudioState = useCallback(() => {
    const el = mediaRef.current;
    if (!el) return;
    const effectiveVolume = isMuted ? 0 : Math.max(0, Math.min(1, volume));
    el.muted = isMuted || effectiveVolume === 0;
    el.volume = effectiveVolume;
  }, [volume, isMuted]);

  const handleChatReady = useCallback(() => {
    console.log("💬 [PLAYER] Чат готов (onReady):", { trackId });
    setChatReady(true);
  }, [trackId]);

  const emitPlaybackStartedOnce = useCallback(() => {
    if (!trackId) return;
    if (hasVideo) {
      const sessionKey = `video:${trackId}`;
      if (countedTrackKeysRef.current.has(sessionKey)) return;
      countedTrackKeysRef.current.add(sessionKey);
    }
    window.dispatchEvent(
      new CustomEvent("media-playback-started", {
        detail: { id: trackId, type: hasVideo ? "video" : "track" },
      })
    );
  }, [trackId, hasVideo]);

  useEffect(() => {
    let active = true;
    let createdBlobUrl: string | null = null;
    const abortController = new AbortController();

    lastTimeUpdateRef.current = 0;
    setIsMinimizedVideo(false);
    setStreamError(false);
    setCurrentTime(0);
    setDuration(0);
    setDeviceDownloadPercent(0);
    setIsBuffering(Boolean(trackId && hasVideo));
    setIsAudioLoading(Boolean(trackId && !hasVideo && isPlaying));
    setIsReadingFromDevice(Boolean(trackId && hasVideo));
    setChatReady(!hasVideo || !trackId);
    setResolvedVideoSrc("");

    if (!hasVideo || !trackId) {
      return () => {
        active = false;
        abortController.abort();
      };
    }

    console.log("🎬 [PLAYER] Старт эффекта загрузки видео:", { trackId, hasVideo, retryTrigger });

    (async () => {
      try {
        console.log("⬇️ [PLAYER] Проверка локального кэша / загрузка на устройство перед показом:", trackId);
        const downloadResult = await downloadVideoBeforePlayback(
          trackId,
          abortController.signal,
          (percent) => {
            if (!active) return;
            setDeviceDownloadPercent(Math.max(0, Math.min(100, Number(percent) || 0)));
          }
        );
        if (!active) {
          console.log("⏹️ [PLAYER] Отмена эффекта после downloadVideoBeforePlayback:", trackId);
          revokeLocalVideoUrl(downloadResult.src);
          return;
        }
        createdBlobUrl = downloadResult.src;
        setDeviceDownloadPercent(100);
        console.log("✅ [PLAYER] Видео готово с устройства (ждём готовность чата перед стартом):", {
          trackId,
          src: downloadResult.src,
          fromCache: downloadResult.fromCache,
        });
        setResolvedVideoSrc(downloadResult.src);
        setIsReadingFromDevice(false);
      } catch (err: any) {
        if (err?.name === "AbortError" || !active) return;
        console.error("🔥 [PLAYER] Ошибка при скачивании/чтении видео на устройство:", { trackId, err });
        if (!active) return;
        setIsReadingFromDevice(false);
        setIsBuffering(false);
        setResolvedVideoSrc("");
        setStreamError(true);
      }
    })();

    return () => {
      active = false;
      abortController.abort();
      revokeLocalVideoUrl(createdBlobUrl);
    };
  }, [trackId, hasVideo, retryTrigger]);

  useEffect(() => {
    syncAudioState();
  }, [syncAudioState, resolvedVideoSrc, streamError, retryTrigger]);

  useEffect(() => {
    const media = mediaRef.current;
    if (!media || !currentTrack) return;
    syncAudioState();
    if (!hasVideo) {
      if (isPlaying) {
        if (media.readyState < 3) setIsAudioLoading(true);
        media.play().catch((err) => {
          if (err.name !== "AbortError") {
            console.error("🔥 [PLAYER] Ошибка play() аудио:", err.name, err.message);
            setIsAudioLoading(false);
          }
        });
      } else {
        setIsAudioLoading(false);
        media.pause();
      }
      return;
    }
    if (!resolvedVideoSrc || !chatReady || streamError) {
      console.log("⏸️ [PLAYER] Пауза до готовности видео с устройства и чата:", {
        trackId,
        hasSrc: Boolean(resolvedVideoSrc),
        chatReady,
        streamError,
      });
      media.pause();
      return;
    }
    if (isPlaying && !streamError) {
      const startPlay = () => {
        syncAudioState();
        console.log("▶️ [PLAYER] Чат загружен, декодер подготовил запас кадров — запуск media.play():", {
          trackId,
          src: resolvedVideoSrc,
          readyState: media.readyState,
        });
        media.play().catch((err) => {
          if (err.name !== "AbortError") console.error("🔥 [PLAYER] Ошибка play():", err.name, err.message);
        });
      };
      if (media.readyState >= 2) {
        startPlay();
      } else {
        media.addEventListener("canplay", startPlay, { once: true });
        return () => media.removeEventListener("canplay", startPlay);
      }
    } else {
      media.pause();
    }
  }, [isPlaying, trackId, hasVideo, streamError, retryTrigger, resolvedVideoSrc, chatReady, syncAudioState]);

  const handleWaiting = useCallback(() => {
    if (!hasVideo) {
      if (isPlaying) setIsAudioLoading(true);
      return;
    }
    if (!resolvedVideoSrc) setIsBuffering(true);
  }, [hasVideo, isPlaying, resolvedVideoSrc]);

  const handlePlaying = useCallback(() => {
    syncAudioState();
    setIsBuffering(false);
    setIsAudioLoading(false);
    emitPlaybackStartedOnce();
  }, [syncAudioState, emitPlaybackStartedOnce]);

  const handleCanPlay = useCallback(() => {
    syncAudioState();
    setIsBuffering(false);
    if (mediaRef.current) setDuration(mediaRef.current.duration || 0);
    if (!hasVideo && isPlaying && mediaRef.current) {
      mediaRef.current.play().catch(() => {});
    }
  }, [syncAudioState, hasVideo, isPlaying]);

  const handleVideoError = useCallback(() => {
    const videoEl = mediaRef.current as HTMLVideoElement | null;
    console.error("🔥 [PLAYER] Ошибка воспроизведения <video>:", {
      trackId,
      src: videoEl?.currentSrc || resolvedVideoSrc,
      errorCode: videoEl?.error?.code,
      errorMessage: videoEl?.error?.message,
    });
    setIsBuffering(false);
    setIsReadingFromDevice(false);
    setResolvedVideoSrc("");
    setStreamError(true);
  }, [trackId, resolvedVideoSrc]);

  if (!currentTrack || (!isAuthenticated && pathname === "/")) return null;

  const mediaSrc = hasVideo
    ? (streamError ? "" : resolvedVideoSrc)
    : (trackId ? `/api/tracks/stream/${trackId}` : currentTrack.audioUrl);

  const formatTime = (time: number) => {
    if (isNaN(time) || time === 0) return "0:00";
    const minutes = Math.floor(time / 60);
    const seconds = Math.floor(time % 60);
    return `${minutes}:${seconds < 10 ? "0" : ""}${seconds}`;
  };

  const handleTimeUpdate = () => {
    if (!mediaRef.current) return;
    const now = performance.now();
    if (now - lastTimeUpdateRef.current < 300) return;
    lastTimeUpdateRef.current = now;
    setCurrentTime(mediaRef.current.currentTime);
  };

  const handleProgressClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!mediaRef.current || !duration) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const newTime = ((e.clientX - rect.left) / rect.width) * duration;
    mediaRef.current.currentTime = newTime;
    setCurrentTime(newTime);
  };

  const handleVolumeClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const nextVol = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    setVolume(nextVol);
    if (isMuted && nextVol > 0) setIsMuted(false);
  };

  const progressPercent = duration ? (currentTime / duration) * 100 : 0;
  const volumePercent = isMuted ? 0 : volume * 100;
  const showVideoSurface = hasVideo && !streamError && Boolean(resolvedVideoSrc);
  const waitingForChat = hasVideo && !streamError && showVideoSurface && !chatReady;
  const formattedDownloadPercent = formatDownloadPercent(deviceDownloadPercent);
  const showAudioLoader = !hasVideo && isPlaying && isAudioLoading;

  return (
    <>
      {hasVideo ? (
        <div className={isMinimizedVideo ? "fixed bottom-6 right-6 z-50 w-80 bg-neutral-900 border border-neutral-700 rounded-2xl overflow-hidden shadow-[0_10px_30px_rgba(0,0,0,0.8)]" : "fixed inset-0 z-50 flex items-center justify-center bg-black/95 p-2 sm:p-6"}>
          <div className={isMinimizedVideo ? "flex flex-col w-full bg-neutral-900" : "relative w-full max-w-6xl h-[90vh] bg-neutral-900 border border-neutral-800 rounded-3xl overflow-hidden shadow-2xl flex flex-col lg:flex-row"}>
            <div className={isMinimizedVideo ? "flex flex-col w-full" : "flex-1 flex flex-col h-full bg-black/50 border-r border-neutral-800"}>
              <div className="flex items-center justify-between px-4 py-2.5 border-b border-neutral-800 bg-neutral-950">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="w-8 h-8 rounded-lg bg-emerald-500/10 flex items-center justify-center text-emerald-400 overflow-hidden shrink-0">
                    {currentTrack?.cover ? <img src={currentTrack.cover} alt={currentTrack.title} className="w-full h-full object-cover" /> : <Film size={18} />}
                  </div>
                  <div className="truncate">
                    <h3 className="font-bold text-xs sm:text-sm text-white truncate">{currentTrack.title}</h3>
                    <p className="text-[11px] sm:text-xs text-neutral-400 truncate">{currentTrack.singer}</p>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {!isMinimizedVideo && (
                    <button onClick={() => setIsMinimizedVideo(true)} aria-label={tr("Кичрайтириш", "Kichraytirish", "Свернуть", "Minimize")} className="p-2 rounded-xl bg-neutral-800 hover:bg-neutral-700 text-neutral-300 transition cursor-pointer border-none flex items-center gap-1 text-xs font-medium"><Minimize2 size={16} /></button>
                  )}
                  <button onClick={closePlayer} aria-label={tr("Ёпиш", "Yopish", "Закрыть", "Close")} className="p-2 rounded-xl bg-neutral-800 hover:bg-red-500/20 text-neutral-400 hover:text-red-400 transition cursor-pointer border-none"><X size={isMinimizedVideo ? 14 : 18} /></button>
                </div>
              </div>
              <div className={isMinimizedVideo ? "relative aspect-video bg-black flex items-center justify-center overflow-hidden cursor-pointer" : "relative flex-1 bg-black flex items-center justify-center overflow-hidden"} onClick={() => { if (isMinimizedVideo && !streamError) setIsMinimizedVideo(false); }}>
                {streamError && (
                  <div className="flex flex-col items-center justify-center gap-3 p-4 text-center z-20">
                    <span className="text-xs sm:text-sm font-semibold text-red-400">{tr("Видеони ўқишда хатолик юз берди", "Videoni o'qishda xatolik yuz berdi", "Ошибка чтения видео", "Error reading video")}</span>
                    <button onClick={(e) => { e.stopPropagation(); setRetryTrigger((n) => n + 1); }} className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-neutral-950 text-xs font-bold transition cursor-pointer border-none">
                      <RotateCcw size={14} />
                      <span>{tr("Қайта уриниш", "Qayta urinish", "Повторить", "Retry")}</span>
                    </button>
                  </div>
                )}
                <video
                  ref={mediaRef as React.RefObject<HTMLVideoElement>}
                  src={showVideoSurface && mediaSrc ? mediaSrc : undefined}
                  poster={currentTrack?.cover || undefined}
                  preload="auto"
                  playsInline
                  controlsList="nodownload"
                  onClick={() => { if (!isMinimizedVideo && showVideoSurface && chatReady) togglePlay(); }}
                  onContextMenu={(e) => e.preventDefault()}
                  onTimeUpdate={handleTimeUpdate}
                  onLoadedMetadata={() => {
                    syncAudioState();
                    if (mediaRef.current) setDuration(mediaRef.current.duration || 0);
                  }}
                  onCanPlay={handleCanPlay}
                  onWaiting={handleWaiting}
                  onPlaying={handlePlaying}
                  onError={handleVideoError}
                  onEnded={() => nextTrack()}
                  className={showVideoSurface ? (isMinimizedVideo ? "w-full h-full object-cover" : "w-full h-full object-contain cursor-pointer") : "hidden"}
                />
                {isReadingFromDevice && !streamError && (
                  <div className="absolute inset-0 bg-black/85 flex flex-col items-center justify-center gap-3 p-4 text-center z-10 pointer-events-none">
                    <div className="w-8 h-8 border-2 border-emerald-400 border-t-transparent rounded-full animate-spin" />
                    <div className="flex flex-col items-center gap-1">
                      <span className="text-xs sm:text-sm font-medium text-emerald-300 flex items-center gap-1.5">
                        <HardDrive size={15} className="text-emerald-400 shrink-0" />
                        <span>{tr("ВИДЕО Кўрсатишга таёрланмоқда...", "VIDEO Ko'rsatishga tayorlanmoqda...", "Идёт подготовка к показу ВИДЕО...", "Downloading for playback VIDEO...")}</span>
                      </span>
                      <span className="text-sm sm:text-base font-bold text-emerald-400 tabular-nums">{formattedDownloadPercent}</span>
                    </div>
                    <div className="w-56 sm:w-64 h-2 bg-neutral-800 rounded-full overflow-hidden border border-neutral-700/70">
                      <div className="h-full bg-emerald-400 transition-all duration-150" style={{ width: `${deviceDownloadPercent}%` }} />
                    </div>
                  </div>
                )}
                {waitingForChat && !isReadingFromDevice && (
                  <div className="absolute inset-0 bg-black/75 flex flex-col items-center justify-center gap-2.5 p-4 text-center z-10 pointer-events-none">
                    <div className="w-8 h-8 border-2 border-emerald-400 border-t-transparent rounded-full animate-spin" />
                    <span className="text-xs sm:text-sm font-medium text-emerald-300">
                      {tr("Сабр қилинг, ижро бошланмоқда...", "Sabr qiling, ijro boshlanmoqda...", "Загрузка чата, видео запустится после формирования чата...", "Loading chat, video will start after chat is ready...")}
                    </span>
                  </div>
                )}
              </div>
              {isMinimizedVideo ? (
                <div className="p-3 bg-neutral-900 flex items-center justify-between border-t border-neutral-800">
                  <div className="truncate pr-2">
                    <h4 className="font-semibold text-xs text-white truncate">{currentTrack.title}</h4>
                    <p className="text-[10px] text-neutral-400 truncate">{currentTrack.singer}</p>
                  </div>
                  <div className="flex items-center gap-1.5 flex-shrink-0">
                    <button onClick={togglePlay} disabled={!showVideoSurface || !chatReady} aria-label={isPlaying ? tr("Пауза", "Pauza", "Пауза", "Pause") : tr("Ижро этиш", "Ijro etish", "Воспроизвести", "Play")} className="p-1.5 rounded-full bg-emerald-500 text-neutral-950 hover:bg-emerald-400 transition cursor-pointer border-none disabled:opacity-50">
                      {isPlaying ? <Pause size={14} fill="currentColor" /> : <Play size={14} fill="currentColor" />}
                    </button>
                    <button onClick={closePlayer} aria-label={tr("Ёпиш", "Yopish", "Закрыть", "Close")} className="p-1.5 rounded-lg bg-neutral-800 text-neutral-400 hover:text-red-400 transition cursor-pointer border-none"><X size={14} /></button>
                  </div>
                </div>
              ) : (
                <div className="p-4 bg-neutral-950 border-t border-neutral-800 flex flex-col gap-3">
                  <div className="flex items-center gap-3">
                    <span className="text-xs text-neutral-400 w-10 text-right">{formatTime(currentTime)}</span>
                    <div onClick={handleProgressClick} className="w-full h-2 bg-neutral-800 rounded-full overflow-hidden relative cursor-pointer">
                      <div className="absolute top-0 left-0 bottom-0 bg-emerald-500" style={{ width: `${progressPercent}%` }} />
                    </div>
                    <span className="text-xs text-neutral-400 w-10">{formatTime(duration)}</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-3">
                      <button onClick={prevTrack} aria-label={tr("Олдинги", "Oldingi", "Предыдущий", "Previous")} className="text-neutral-400 hover:text-white transition cursor-pointer bg-transparent border-none"><SkipBack size={20} /></button>
                      <button onClick={togglePlay} disabled={!showVideoSurface || !chatReady} aria-label={isPlaying ? tr("Пауза", "Pauza", "Пауза", "Pause") : tr("Ижро этиш", "Ijro etish", "Воспроизвести", "Play")} className="p-2.5 rounded-full bg-emerald-500 hover:bg-emerald-600 text-neutral-950 cursor-pointer transition border-none shadow-[0_0_15px_rgba(16,185,129,0.3)] disabled:opacity-50">
                        {isPlaying ? <Pause size={18} fill="currentColor" /> : <Play size={18} fill="currentColor" />}
                      </button>
                      <button onClick={nextTrack} aria-label={tr("Кейинги", "Keyingi", "Следующий", "Next")} className="text-neutral-400 hover:text-white transition cursor-pointer bg-transparent border-none"><SkipForward size={20} /></button>
                    </div>
                    <div className="flex items-center gap-3">
                      <button onClick={() => setIsMuted(!isMuted)} aria-label={isMuted || volume === 0 ? tr("Овозни ёқиш", "Ovozni yoqish", "Включить звук", "Unmute") : tr("Овозни ўчириш", "Ovozni o'chirish", "Выключить звук", "Mute")} className="text-neutral-400 hover:text-white transition cursor-pointer bg-transparent border-none">
                        {isMuted || volume === 0 ? <VolumeX size={18} /> : <Volume2 size={18} />}
                      </button>
                      <div onClick={handleVolumeClick} className="w-20 h-2 bg-neutral-800 rounded-full overflow-hidden relative cursor-pointer">
                        <div className="absolute top-0 left-0 bottom-0 bg-emerald-500" style={{ width: `${volumePercent}%` }} />
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </div>
            {!isMinimizedVideo && (
              <div className="w-full lg:w-96 flex flex-col h-72 lg:h-full p-3 bg-neutral-950">
                <MemoDiscussion targetId={trackId} targetType="video" onReady={handleChatReady} />
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/95 p-2 sm:p-6">
          <div className="relative w-full max-w-6xl h-[90vh] bg-neutral-900 border border-neutral-800 rounded-3xl overflow-hidden shadow-2xl flex flex-col lg:flex-row">
            <div className="flex-1 flex flex-col h-full bg-black/50 border-r border-neutral-800">
              <div className="flex items-center justify-between px-4 py-2.5 border-b border-neutral-800 bg-neutral-950">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="w-8 h-8 rounded-lg bg-emerald-500/10 flex items-center justify-center text-emerald-400 overflow-hidden shrink-0">
                    {currentTrack?.cover ? <img src={currentTrack.cover} alt={currentTrack.title} className="w-full h-full object-cover" /> : <Music size={18} />}
                  </div>
                  <div className="truncate">
                    <h3 className="font-bold text-xs sm:text-sm text-white truncate">{currentTrack.title}</h3>
                    <p className="text-[11px] sm:text-xs text-neutral-400 truncate">{currentTrack.singer}</p>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button onClick={closePlayer} aria-label={tr("Ёпиш", "Yopish", "Закрыть", "Close")} className="p-2 rounded-xl bg-neutral-800 hover:bg-red-500/20 text-neutral-400 hover:text-red-400 transition cursor-pointer border-none"><X size={18} /></button>
                </div>
              </div>
              <div className="relative flex-1 bg-black flex items-center justify-center overflow-hidden">
                {mediaSrc && (
                  <audio
                    ref={mediaRef as React.RefObject<HTMLAudioElement>}
                    src={mediaSrc}
                    autoPlay={isPlaying}
                    preload="auto"
                    controlsList="nodownload"
                    onLoadStart={() => {
                      if (isPlaying) setIsAudioLoading(true);
                    }}
                    onLoadedMetadata={() => {
                      syncAudioState();
                      if (mediaRef.current) setDuration(mediaRef.current.duration || 0);
                    }}
                    onCanPlay={handleCanPlay}
                    onWaiting={handleWaiting}
                    onPlaying={handlePlaying}
                    onTimeUpdate={handleTimeUpdate}
                    onEnded={() => nextTrack()}
                  />
                )}
                {currentTrack?.cover ? (
                  <img src={currentTrack.cover} alt={currentTrack.title} className="w-full h-full object-cover" />
                ) : (
                  <div className="w-full h-full flex items-center justify-center bg-neutral-900">
                    <Music size={64} className="text-emerald-400" />
                  </div>
                )}
                {showAudioLoader && (
                  <div className="absolute inset-0 bg-black/75 flex flex-col items-center justify-center gap-3 p-4 text-center z-10 pointer-events-none">
                    <div className="w-10 h-10 border-2 border-emerald-400 border-t-transparent rounded-full animate-spin" />
                    <span className="text-xs sm:text-sm font-medium text-emerald-300">
                      {tr("Сабр қилинг, ижро бошланмоқда...", "Sabr qiling, ijro boshlanmoqda...", "Загрузка трека, подождите...", "Loading track, please wait...")}
                    </span>
                  </div>
                )}
              </div>
              <div className="p-4 bg-neutral-950 border-t border-neutral-800 flex flex-col gap-3">
                <div className="flex items-center gap-3">
                  <span className="text-xs text-neutral-400 w-10 text-right">{formatTime(currentTime)}</span>
                  <div onClick={handleProgressClick} className="w-full h-2 bg-neutral-800 rounded-full overflow-hidden relative cursor-pointer">
                    <div className="absolute top-0 left-0 bottom-0 bg-emerald-500" style={{ width: `${progressPercent}%` }} />
                  </div>
                  <span className="text-xs text-neutral-400 w-10">{formatTime(duration)}</span>
                </div>
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <button onClick={prevTrack} aria-label={tr("Олдинги", "Oldingi", "Предыдущий", "Previous")} className="text-neutral-400 hover:text-white transition cursor-pointer bg-transparent border-none"><SkipBack size={20} /></button>
                    <button onClick={togglePlay} aria-label={isPlaying ? tr("Пауза", "Pauza", "Пауза", "Pause") : tr("Ижро этиш", "Ijro etish", "Воспроизвести", "Play")} className="p-2.5 rounded-full bg-emerald-500 hover:bg-emerald-600 text-neutral-950 cursor-pointer transition border-none shadow-[0_0_15px_rgba(16,185,129,0.3)]">
                      {isPlaying ? <Pause size={18} fill="currentColor" /> : <Play size={18} fill="currentColor" />}
                    </button>
                    <button onClick={nextTrack} aria-label={tr("Кейинги", "Keyingi", "Следующий", "Next")} className="text-neutral-400 hover:text-white transition cursor-pointer bg-transparent border-none"><SkipForward size={20} /></button>
                  </div>
                  <div className="flex items-center gap-3">
                    <button onClick={() => setIsMuted(!isMuted)} aria-label={isMuted || volume === 0 ? tr("Овозни ёқиш", "Ovozni yoqish", "Включить звук", "Unmute") : tr("Овозни ўчириш", "Ovozni o'chirish", "Выключить звук", "Mute")} className="text-neutral-400 hover:text-white transition cursor-pointer bg-transparent border-none">
                      {isMuted || volume === 0 ? <VolumeX size={18} /> : <Volume2 size={18} />}
                    </button>
                    <div onClick={handleVolumeClick} className="w-20 h-2 bg-neutral-800 rounded-full overflow-hidden relative cursor-pointer">
                      <div className="absolute top-0 left-0 bottom-0 bg-emerald-500" style={{ width: `${volumePercent}%` }} />
                    </div>
                  </div>
                </div>
              </div>
            </div>
            <div className="w-full lg:w-96 flex flex-col h-72 lg:h-full p-3 bg-neutral-950">
              <MemoDiscussion targetId={trackId} targetType="track" />
            </div>
          </div>
        </div>
      )}
    </>
  );
}