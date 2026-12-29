"use client";
//src\components\Player.tsx
import { usePlayer } from "@/context/PlayerContext";
import { Play, Pause, Volume2, VolumeX, X, SkipBack, SkipForward, Minimize2, Film, Music, RotateCcw, HardDrive } from "lucide-react";
import { useRef, useEffect, useState, useCallback, memo } from "react";
import { tr } from "@/utils/translate";
import { usePathname } from "next/navigation";
import { useSession } from "next-auth/react";
import Discussion from "@/components/Discussion";
import { revokeLocalVideoUrl } from "@/utils/videoDeviceCache";
import { checkTrackDownloadAccessAction } from "@/actions/trackActions";
import { checkVideoDownloadAccessAction } from "@/actions/videoActions";
const MemoDiscussion = memo(Discussion);
const MAX_AUTO_TOKEN_RETRIES = 2;
function formatDownloadPercent(value: number): string { return `${Math.max(0, Math.min(100, value)).toFixed(4).replace(".", ",")}%`; }
function smoothStepPercent(current: number, target: number, dtSec: number): number {
  const clampedTarget = Math.max(0, Math.min(100, target));
  if (clampedTarget <= 0) return 0;
  if (clampedTarget >= 100 && current >= 99.999) return 100;
  if (current >= clampedTarget) return clampedTarget;
  const diff = clampedTarget - current;
  const followRate = clampedTarget >= 100 ? 7.0 : 3.6;
  const minSpeed = clampedTarget >= 100 ? 20 : 0.1;
  const next = current + Math.max(minSpeed * dtSec, diff * Math.min(1, followRate * dtSec));
  if (clampedTarget - next <= 0.0001) return clampedTarget;
  return Number(next.toFixed(4));
}
async function fetchStreamToken(kind: "track" | "video", fileId: string, signal?: AbortSignal): Promise<string> {
  const res = await fetch(`/api/stream-token?kind=${encodeURIComponent(kind)}&fileId=${encodeURIComponent(fileId)}`, { cache: "no-store", signal });
  if (!res.ok) throw new Error(`STREAM_TOKEN_${res.status}`);
  const data = await res.json();
  if (!data?.token || typeof data.token !== "string") throw new Error("EMPTY_TOKEN");
  return data.token;
}
export default function Player() {
  const pathname = usePathname();
  const { data: session, status } = useSession();
  const { currentTrack, isPlaying, togglePlay, closePlayer, nextTrack, prevTrack } = usePlayer();
  const mediaRef = useRef<HTMLAudioElement | HTMLVideoElement | null>(null);
  const lastTimeUiUpdateRef = useRef<number>(0);
  const countedTrackKeysRef = useRef<Set<string>>(new Set());
  const targetDownloadRef = useRef<number>(0);
  const activeVideoSrcRef = useRef<string>("");
  const autoRetryCountRef = useRef<number>(0);
  const lastTrackIdRef = useRef<string>("");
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
  const [displayDownloadPercent, setDisplayDownloadPercent] = useState<number>(0);
  const [chatReady, setChatReady] = useState<boolean>(false);
  const [resolvedVideoSrc, setResolvedVideoSrc] = useState<string>("");
  const [resolvedAudioSrc, setResolvedAudioSrc] = useState<string>("");
  const [isPreviewStream, setIsPreviewStream] = useState<boolean>(false);
  const [accessCheckedKey, setAccessCheckedKey] = useState<string>("");
  const isAuthenticated = status === "authenticated" && Boolean(session?.user);
  const trackId = String(currentTrack?._id || currentTrack?.id || "").trim();
  const hasVideo = Boolean(currentTrack?.videoUrl || (currentTrack as any)?.telegramUrl || (currentTrack as any)?.videoFileId);
  const accessMode = (currentTrack as any)?.accessMode || "promo";
  const hasPreviewSource = Boolean((currentTrack as any)?.previewFileId || (currentTrack as any)?.previewMessageId);
  const syncAudioState = useCallback(() => {
    const el = mediaRef.current;
    if (!el) return;
    const effectiveVolume = isMuted ? 0 : Math.max(0, Math.min(1, volume));
    el.muted = isMuted || effectiveVolume === 0;
    el.volume = effectiveVolume;
  }, [volume, isMuted]);
  const handleChatReady = useCallback(() => { setChatReady(true); }, []);
  const emitPlaybackStartedOnce = useCallback(() => {
    if (!trackId) return;
    if (hasVideo) { const sessionKey = `video:${trackId}`; if (countedTrackKeysRef.current.has(sessionKey)) return; countedTrackKeysRef.current.add(sessionKey); }
    window.dispatchEvent(new CustomEvent("media-playback-started", { detail: { id: trackId, type: hasVideo ? "video" : "track" } }));
  }, [trackId, hasVideo]);
  useEffect(() => {
    if (!isReadingFromDevice) { targetDownloadRef.current = 0; setDisplayDownloadPercent(0); return; }
    targetDownloadRef.current = Math.max(0, Math.min(100, deviceDownloadPercent));
  }, [deviceDownloadPercent, isReadingFromDevice]);
  useEffect(() => {
    if (!isReadingFromDevice) return;
    let rafId = 0;
    let lastTime = performance.now();
    const animate = (now: number) => {
      const dtSec = Math.min(0.1, Math.max(0.001, (now - lastTime) / 1000));
      lastTime = now;
      setDisplayDownloadPercent((prev) => smoothStepPercent(prev, targetDownloadRef.current, dtSec));
      rafId = requestAnimationFrame(animate);
    };
    rafId = requestAnimationFrame(animate);
    return () => cancelAnimationFrame(rafId);
  }, [isReadingFromDevice]);
  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    if (lastTrackIdRef.current !== trackId) { lastTrackIdRef.current = trackId; autoRetryCountRef.current = 0; setChatReady(false); }
    lastTimeUiUpdateRef.current = 0; targetDownloadRef.current = 0;
    setIsMinimizedVideo(false); setStreamError(false); setCurrentTime(0); setDuration(0); setDeviceDownloadPercent(0); setDisplayDownloadPercent(0); setIsReadingFromDevice(false);
    if (activeVideoSrcRef.current) { revokeLocalVideoUrl(activeVideoSrcRef.current); activeVideoSrcRef.current = ""; }
    if (!trackId) { setResolvedVideoSrc(""); setResolvedAudioSrc(""); setIsPreviewStream(false); setAccessCheckedKey(""); setIsBuffering(false); setIsAudioLoading(false); setChatReady(true); return () => { active = false; controller.abort(); }; }
    const kind: "track" | "video" = hasVideo ? "video" : "track";
    const checkKey = `${kind}:${trackId}:${accessMode}:${status}:${String((session?.user as any)?.id || "")}`;
    const resolveAccessAndStream = async () => {
      let usePreview = false;
      if (accessMode === "paid_download") {
        try {
          const res = hasVideo ? await checkVideoDownloadAccessAction(trackId) : await checkTrackDownloadAccessAction(trackId);
          usePreview = !res?.allowed;
        } catch {
          usePreview = true;
        }
      }
      if (!active || controller.signal.aborted) return;
      setIsPreviewStream(usePreview);
      setAccessCheckedKey(checkKey);
      if (hasVideo) {
        setResolvedAudioSrc(""); setIsBuffering(true); setIsAudioLoading(false);
        try {
          const token = await fetchStreamToken("video", trackId, controller.signal);
          if (!active) return;
          const previewQuery = usePreview && hasPreviewSource ? "&preview=1" : "";
          const url = `/api/videos/stream/${encodeURIComponent(trackId)}?t=${encodeURIComponent(token)}${previewQuery}`;
          activeVideoSrcRef.current = url; setResolvedVideoSrc(url); setIsBuffering(false);
          requestAnimationFrame(() => { const el = mediaRef.current as HTMLVideoElement | null; if (el && el.tagName === "VIDEO") el.load(); });
        } catch (err) {
          if (!active || controller.signal.aborted) return;
          console.error("Ошибка токена видео:", err); setResolvedVideoSrc(""); setStreamError(true); setIsBuffering(false);
        }
      } else {
        setResolvedVideoSrc(""); setChatReady(true); setIsBuffering(false); setIsAudioLoading(Boolean(isPlaying));
        try {
          const token = await fetchStreamToken("track", trackId, controller.signal);
          if (!active) return;
          const previewQuery = usePreview && hasPreviewSource ? "&preview=1" : "";
          const url = `/api/tracks/stream/${encodeURIComponent(trackId)}?t=${encodeURIComponent(token)}${previewQuery}`;
          setResolvedAudioSrc(url);
          requestAnimationFrame(() => { const el = mediaRef.current as HTMLAudioElement | null; if (el && el.tagName === "AUDIO") el.load(); });
        } catch (err) {
          if (!active || controller.signal.aborted) return;
          console.error("Ошибка токена трека:", err); setResolvedAudioSrc(currentTrack?.audioUrl || ""); setIsAudioLoading(false);
        }
      }
    };
    void resolveAccessAndStream();
    return () => { active = false; controller.abort(); };
  }, [trackId, hasVideo, accessMode, hasPreviewSource, retryTrigger, currentTrack?.audioUrl, isPlaying, status, session]);
  useEffect(() => { syncAudioState(); }, [syncAudioState, resolvedVideoSrc, resolvedAudioSrc, streamError, retryTrigger]);
  useEffect(() => {
    const media = mediaRef.current;
    if (!media || !currentTrack) return;
    syncAudioState();
    if (!hasVideo) {
      if (!resolvedAudioSrc) { media.pause(); return; }
      if (isPlaying) { if (media.readyState < 3) setIsAudioLoading(true); media.play().catch((err) => { if (err.name !== "AbortError") setIsAudioLoading(false); }); }
      else { setIsAudioLoading(false); media.pause(); }
      return;
    }
    if (!resolvedVideoSrc || !chatReady || streamError) { media.pause(); return; }
    if (isPlaying && !streamError) {
      if (media.paused) {
        const startPlay = () => { syncAudioState(); media.play().catch(() => {}); };
        const onCanPlay = () => { if (media.readyState >= 3 && media.paused) startPlay(); };
        if (media.readyState >= 3) startPlay(); else media.addEventListener("canplay", onCanPlay, { once: true });
        return () => { media.removeEventListener("canplay", onCanPlay); };
      }
    } else if (!media.paused) { media.pause(); }
  }, [isPlaying, trackId, hasVideo, streamError, retryTrigger, resolvedVideoSrc, resolvedAudioSrc, chatReady, syncAudioState]);
  const handleWaiting = useCallback(() => { if (!hasVideo) { if (isPlaying) setIsAudioLoading(true); return; } if (!resolvedVideoSrc) setIsBuffering(true); }, [hasVideo, isPlaying, resolvedVideoSrc]);
  const handlePlaying = useCallback(() => { autoRetryCountRef.current = 0; setStreamError(false); syncAudioState(); setIsBuffering(false); setIsAudioLoading(false); emitPlaybackStartedOnce(); }, [syncAudioState, emitPlaybackStartedOnce]);
  const handleCanPlay = useCallback(() => { setStreamError(false); setIsBuffering(false); syncAudioState(); if (!hasVideo && isPlaying && mediaRef.current && mediaRef.current.paused) mediaRef.current.play().catch(() => {}); }, [syncAudioState, hasVideo, isPlaying]);
  const handleVideoError = useCallback(() => {
    setIsReadingFromDevice(false);
    if (activeVideoSrcRef.current) { revokeLocalVideoUrl(activeVideoSrcRef.current); activeVideoSrcRef.current = ""; }
    setResolvedVideoSrc("");
    if (autoRetryCountRef.current < MAX_AUTO_TOKEN_RETRIES) { autoRetryCountRef.current += 1; setStreamError(false); setIsBuffering(true); setRetryTrigger((n) => n + 1); return; }
    setIsBuffering(false); setStreamError(true);
  }, []);
  const handleAudioError = useCallback(() => {
    if (autoRetryCountRef.current < MAX_AUTO_TOKEN_RETRIES) { autoRetryCountRef.current += 1; setIsAudioLoading(true); setRetryTrigger((n) => n + 1); return; }
    setIsAudioLoading(false);
  }, []);
  const handleTimeUpdate = useCallback(() => {
    const el = mediaRef.current;
    if (!el) return;
    const now = performance.now();
    if (now - lastTimeUiUpdateRef.current < 500) return;
    lastTimeUiUpdateRef.current = now;
    setCurrentTime(el.currentTime);
  }, []);
  if (!currentTrack || (!isAuthenticated && pathname === "/")) return null;
  const mediaSrc = hasVideo ? (streamError ? "" : resolvedVideoSrc) : resolvedAudioSrc;
  const previewPct = Number((currentTrack as any)?.previewPercent || 75);
  const previewBadge = isPreviewStream && accessCheckedKey ? tr(`Превью ${previewPct}%`, `Preview ${previewPct}%`, `Превью ${previewPct}%`, `Preview ${previewPct}%`) : "";
  const formatTime = (time: number) => {
    if (isNaN(time) || time === 0) return "0:00";
    const minutes = Math.floor(time / 60);
    const seconds = Math.floor(time % 60);
    return `${minutes}:${seconds < 10 ? "0" : ""}${seconds}`;
  };
  const handleProgressClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!mediaRef.current || !duration) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const newTime = ((e.clientX - rect.left) / rect.width) * duration;
    mediaRef.current.currentTime = newTime;
    lastTimeUiUpdateRef.current = performance.now();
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
  const waitingForToken = hasVideo && !streamError && !resolvedVideoSrc && isBuffering;
  const formattedDownloadPercent = formatDownloadPercent(displayDownloadPercent);
  const showAudioLoader = !hasVideo && isPlaying && isAudioLoading;
  return (
    <>
      {hasVideo ? (
        <div onContextMenu={(e) => e.preventDefault()} className={isMinimizedVideo ? "fixed bottom-6 right-6 z-50 w-80 bg-neutral-900 border border-neutral-700 rounded-2xl overflow-hidden shadow-lg" : "fixed inset-0 z-50 flex items-center justify-center bg-black/95 p-2 sm:p-6"}>
          <div className={isMinimizedVideo ? "flex flex-col w-full bg-neutral-900" : "relative w-full max-w-6xl h-[90vh] bg-neutral-900 border border-neutral-800 rounded-3xl overflow-hidden flex flex-col lg:flex-row"}>
            <div className={isMinimizedVideo ? "flex flex-col w-full" : "flex-1 flex flex-col h-full bg-black/50 border-r border-neutral-800"}>
              <div className="flex items-center justify-between px-4 py-2.5 border-b border-neutral-800 bg-neutral-950">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="w-8 h-8 rounded-lg bg-emerald-500/10 flex items-center justify-center text-emerald-400 overflow-hidden shrink-0">
                    {currentTrack?.cover ? <img src={currentTrack.cover} alt={currentTrack.title} className="w-full h-full object-cover pointer-events-none" draggable={false} /> : <Film size={18} />}
                  </div>
                  <div className="truncate">
                    <div className="flex items-center gap-2 min-w-0"><h3 className="font-bold text-xs sm:text-sm text-white truncate">{currentTrack.title}</h3>{previewBadge && <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 text-[10px] font-semibold shrink-0">{previewBadge}</span>}</div>
                    <p className="text-[11px] sm:text-xs text-neutral-400 truncate">{currentTrack.singer}</p>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {!isMinimizedVideo && (<button onClick={() => setIsMinimizedVideo(true)} aria-label={tr("Кичрайтириш", "Kichraytirish", "Свернуть", "Minimize")} className="p-2 rounded-xl bg-neutral-800 hover:bg-neutral-700 text-neutral-300 transition cursor-pointer border-none flex items-center gap-1 text-xs font-medium"><Minimize2 size={16} /></button>)}
                  <button onClick={closePlayer} aria-label={tr("Ёпиш", "Yopish", "Закрыть", "Close")} className="p-2 rounded-xl bg-neutral-800 hover:bg-red-500/20 text-neutral-400 hover:text-red-400 transition cursor-pointer border-none"><X size={isMinimizedVideo ? 14 : 18} /></button>
                </div>
              </div>
              <div className={isMinimizedVideo ? "relative aspect-video bg-black flex items-center justify-center overflow-hidden cursor-pointer" : "relative flex-1 bg-black flex items-center justify-center overflow-hidden"} onClick={() => { if (isMinimizedVideo && !streamError) setIsMinimizedVideo(false); }}>
                {streamError && (
                  <div className="flex flex-col items-center justify-center gap-3 p-4 text-center z-20">
                    <span className="text-xs sm:text-sm font-semibold text-red-400">{tr("Видеони ўқишда хатолик юз берди", "Videoni o'qishda xatolik yuz berdi", "Ошибка чтения видео", "Error reading video")}</span>
                    <button onClick={(e) => { e.stopPropagation(); autoRetryCountRef.current = 0; setStreamError(false); setIsBuffering(true); setRetryTrigger((n) => n + 1); }} className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-neutral-950 text-xs font-bold transition cursor-pointer border-none">
                      <RotateCcw size={14} /><span>{tr("Қайта уриниш", "Qayta urinish", "Повторить", "Retry")}</span>
                    </button>
                  </div>
                )}
                <video ref={mediaRef as React.RefObject<HTMLVideoElement>} src={showVideoSurface && mediaSrc ? mediaSrc : undefined} poster={currentTrack?.cover || undefined} preload="auto" playsInline disablePictureInPicture controlsList="nodownload noplaybackrate" onClick={() => { if (!isMinimizedVideo && showVideoSurface && chatReady) togglePlay(); }} onContextMenu={(e) => e.preventDefault()} onTimeUpdate={handleTimeUpdate} onLoadedMetadata={() => { syncAudioState(); if (mediaRef.current) setDuration(mediaRef.current.duration || 0); }} onCanPlay={handleCanPlay} onWaiting={handleWaiting} onPlaying={handlePlaying} onError={handleVideoError} onEnded={() => nextTrack()} className={showVideoSurface ? "w-full h-full object-contain cursor-pointer" : "hidden"} />
                {waitingForToken && !isReadingFromDevice && (
                  <div className="absolute inset-0 bg-black/75 flex flex-col items-center justify-center gap-2.5 p-4 text-center z-10 pointer-events-none">
                    <div className="w-8 h-8 border-2 border-emerald-400 border-t-transparent rounded-full animate-spin" />
                    <span className="text-xs sm:text-sm font-medium text-emerald-300">{tr("Видео оқим янгиланмоқда...", "Video oqim yangilanmoqda...", "Обновление видеопотока...", "Refreshing video stream...")}</span>
                  </div>
                )}
                {isReadingFromDevice && !streamError && (
                  <div className="absolute inset-0 bg-black/85 flex flex-col items-center justify-center gap-3 p-4 text-center z-10 pointer-events-none">
                    <div className="w-8 h-8 border-2 border-emerald-400 border-t-transparent rounded-full animate-spin" />
                    <div className="flex flex-col items-center gap-1">
                      <span className="text-xs sm:text-sm font-medium text-emerald-300 flex items-center gap-1.5"><HardDrive size={15} className="text-emerald-400 shrink-0" /><span>{tr("ВИДЕО КЛИП Кўрсатувга Тайёрланмоқда...", "VIDEO CLIP Ko'rsatyvga Tayorlanmoqda...", "Идёт подготовка к показу ВИДЕО КЛИПА...", "Downloading for playback VIDEO CLIP...")}</span></span>
                      <span className="text-sm sm:text-base font-bold text-emerald-400 tabular-nums">{formattedDownloadPercent}</span>
                    </div>
                    <div className="w-56 sm:w-64 h-2 bg-neutral-800 rounded-full overflow-hidden border border-neutral-700/70"><div className="h-full bg-emerald-400" style={{ width: `${displayDownloadPercent}%` }} /></div>
                  </div>
                )}
                {waitingForChat && !isReadingFromDevice && (
                  <div className="absolute inset-0 bg-black/75 flex flex-col items-center justify-center gap-2.5 p-4 text-center z-10 pointer-events-none">
                    <div className="w-8 h-8 border-2 border-emerald-400 border-t-transparent rounded-full animate-spin" />
                    <span className="text-xs sm:text-sm font-medium text-emerald-300">{tr("Чат Юкланмоқда... Видео, чат яратилгандан сўнг бошланади. ", "Chat Yuklanmoqda... Video, chat yaratilgandan so'ng boshlanadi. ", "Загрузка чата... Видео запустится после формирования чата. ", "Loading chat... Video will start after chat is ready. ")}</span>
                  </div>
                )}
              </div>
              {isMinimizedVideo ? (
                <div className="p-3 bg-neutral-900 flex items-center justify-between border-t border-neutral-800">
                  <div className="truncate pr-2"><h4 className="font-semibold text-xs text-white truncate">{currentTrack.title}</h4><p className="text-[10px] text-neutral-400 truncate">{currentTrack.singer}</p></div>
                  <div className="flex items-center gap-1.5 flex-shrink-0">
                    <button onClick={togglePlay} disabled={!showVideoSurface || !chatReady} aria-label={isPlaying ? tr("Пауза", "Pauza", "Пауза", "Pause") : tr("Ижро этиш", "Ijro etish", "Воспроизвести", "Play")} className="p-1.5 rounded-full bg-emerald-500 text-neutral-950 hover:bg-emerald-400 transition cursor-pointer border-none disabled:opacity-50">{isPlaying ? <Pause size={14} fill="currentColor" /> : <Play size={14} fill="currentColor" />}</button>
                    <button onClick={closePlayer} aria-label={tr("Ёпиш", "Yopish", "Закрыть", "Close")} className="p-1.5 rounded-lg bg-neutral-800 text-neutral-400 hover:text-red-400 transition cursor-pointer border-none"><X size={14} /></button>
                  </div>
                </div>
              ) : (
                <div className="p-4 bg-neutral-950 border-t border-neutral-800 flex flex-col gap-3">
                  <div className="flex items-center gap-3">
                    <span className="text-xs text-neutral-400 w-10 text-right">{formatTime(currentTime)}</span>
                    <div onClick={handleProgressClick} className="w-full h-2 bg-neutral-800 rounded-full overflow-hidden relative cursor-pointer"><div className="absolute top-0 left-0 bottom-0 bg-emerald-500" style={{ width: `${progressPercent}%` }} /></div>
                    <span className="text-xs text-neutral-400 w-10">{formatTime(duration)}</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-3">
                      <button onClick={prevTrack} aria-label={tr("Олдинги", "Oldingi", "Предыдущий", "Previous")} className="text-neutral-400 hover:text-white transition cursor-pointer bg-transparent border-none"><SkipBack size={20} /></button>
                      <button onClick={togglePlay} disabled={!showVideoSurface || !chatReady} aria-label={isPlaying ? tr("Пауза", "Pauza", "Пауза", "Pause") : tr("Ижро этиш", "Ijro etish", "Воспроизвести", "Play")} className="p-2.5 rounded-full bg-emerald-500 hover:bg-emerald-600 text-neutral-950 cursor-pointer transition border-none disabled:opacity-50">{isPlaying ? <Pause size={18} fill="currentColor" /> : <Play size={18} fill="currentColor" />}</button>
                      <button onClick={nextTrack} aria-label={tr("Кейинги", "Keyingi", "Следующий", "Next")} className="text-neutral-400 hover:text-white transition cursor-pointer bg-transparent border-none"><SkipForward size={20} /></button>
                    </div>
                    <div className="flex items-center gap-3">
                      <button onClick={() => setIsMuted(!isMuted)} aria-label={isMuted || volume === 0 ? tr("Овозни ёқиш", "Ovozni yoqish", "Включить звук", "Unmute") : tr("Овозни ўчириш", "Ovozni o'chirish", "Выключить звук", "Mute")} className="text-neutral-400 hover:text-white transition cursor-pointer bg-transparent border-none">{isMuted || volume === 0 ? <VolumeX size={18} /> : <Volume2 size={18} />}</button>
                      <div onClick={handleVolumeClick} className="w-20 h-2 bg-neutral-800 rounded-full overflow-hidden relative cursor-pointer"><div className="absolute top-0 left-0 bottom-0 bg-emerald-500" style={{ width: `${volumePercent}%` }} /></div>
                    </div>
                  </div>
                </div>
              )}
            </div>
            {!isMinimizedVideo && (<div className="w-full lg:w-96 flex flex-col h-72 lg:h-full p-3 bg-neutral-950"><MemoDiscussion targetId={trackId} targetType="video" onReady={handleChatReady} /></div>)}
          </div>
        </div>
      ) : (
        <div onContextMenu={(e) => e.preventDefault()} className="fixed inset-0 z-50 flex items-center justify-center bg-black/95 p-2 sm:p-6">
          <div className="relative w-full max-w-6xl h-[90vh] bg-neutral-900 border border-neutral-800 rounded-3xl overflow-hidden flex flex-col lg:flex-row">
            <div className="flex-1 flex flex-col h-full bg-black/50 border-r border-neutral-800">
              <div className="flex items-center justify-between px-4 py-2.5 border-b border-neutral-800 bg-neutral-950">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="w-8 h-8 rounded-lg bg-emerald-500/10 flex items-center justify-center text-emerald-400 overflow-hidden shrink-0">{currentTrack?.cover ? <img src={currentTrack.cover} alt={currentTrack.title} className="w-full h-full object-cover pointer-events-none" draggable={false} /> : <Music size={18} />}</div>
                  <div className="truncate"><div className="flex items-center gap-2 min-w-0"><h3 className="font-bold text-xs sm:text-sm text-white truncate">{currentTrack.title}</h3>{previewBadge && <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 text-[10px] font-semibold shrink-0">{previewBadge}</span>}</div><p className="text-[11px] sm:text-xs text-neutral-400 truncate">{currentTrack.singer}</p></div>
                </div>
                <div className="flex items-center gap-2 shrink-0"><button onClick={closePlayer} aria-label={tr("Ёпиш", "Yopish", "Закрыть", "Close")} className="p-2 rounded-xl bg-neutral-800 hover:bg-red-500/20 text-neutral-400 hover:text-red-400 transition cursor-pointer border-none"><X size={18} /></button></div>
              </div>
              <div className="relative flex-1 bg-black flex items-center justify-center overflow-hidden">
                {mediaSrc && (<audio ref={mediaRef as React.RefObject<HTMLAudioElement>} src={mediaSrc} autoPlay={isPlaying} preload="auto" controlsList="nodownload noplaybackrate" onContextMenu={(e) => e.preventDefault()} onLoadStart={() => { if (isPlaying) setIsAudioLoading(true); }} onLoadedMetadata={() => { syncAudioState(); if (mediaRef.current) setDuration(mediaRef.current.duration || 0); }} onCanPlay={handleCanPlay} onWaiting={handleWaiting} onPlaying={handlePlaying} onError={handleAudioError} onTimeUpdate={handleTimeUpdate} onEnded={() => nextTrack()} />)}
                {currentTrack?.cover ? (<img src={currentTrack.cover} alt={currentTrack.title} className="w-full h-full object-cover pointer-events-none" draggable={false} />) : (<div className="w-full h-full flex items-center justify-center bg-neutral-900"><Music size={64} className="text-emerald-400" /></div>)}
                {showAudioLoader && (
                  <div className="absolute inset-0 bg-black/75 flex flex-col items-center justify-center gap-3 p-4 text-center z-10 pointer-events-none">
                    <div className="w-10 h-10 border-2 border-emerald-400 border-t-transparent rounded-full animate-spin" />
                    <span className="text-xs sm:text-sm font-medium text-emerald-300">{tr("Сабр қилинг, ҳозир ажойиб қўшиқ ижроси бошланади...", "Sabr qiling, hozir ajoyib qo'shiq ijrosi boshlanadi...", "Загрузка трека, подождите. Сейчас прозвучит ВЕЛИКОЛЕПНАЯ песня...", "Loading track, please wait... It's going to be a GREAT song...")}</span>
                  </div>
                )}
              </div>
              <div className="p-4 bg-neutral-950 border-t border-neutral-800 flex flex-col gap-3">
                <div className="flex items-center gap-3">
                  <span className="text-xs text-neutral-400 w-10 text-right">{formatTime(currentTime)}</span>
                  <div onClick={handleProgressClick} className="w-full h-2 bg-neutral-800 rounded-full overflow-hidden relative cursor-pointer"><div className="absolute top-0 left-0 bottom-0 bg-emerald-500" style={{ width: `${progressPercent}%` }} /></div>
                  <span className="text-xs text-neutral-400 w-10">{formatTime(duration)}</span>
                </div>
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <button onClick={prevTrack} aria-label={tr("Олдинги", "Oldingi", "Предыдущий", "Previous")} className="text-neutral-400 hover:text-white transition cursor-pointer bg-transparent border-none"><SkipBack size={20} /></button>
                    <button onClick={togglePlay} aria-label={isPlaying ? tr("Пауза", "Pauza", "Пауза", "Pause") : tr("Ижро этиш", "Ijro etish", "Воспроизвести", "Play")} className="p-2.5 rounded-full bg-emerald-500 hover:bg-emerald-600 text-neutral-950 cursor-pointer transition border-none">{isPlaying ? <Pause size={18} fill="currentColor" /> : <Play size={18} fill="currentColor" />}</button>
                    <button onClick={nextTrack} aria-label={tr("Кейинги", "Keyingi", "Следующий", "Next")} className="text-neutral-400 hover:text-white transition cursor-pointer bg-transparent border-none"><SkipForward size={20} /></button>
                  </div>
                  <div className="flex items-center gap-3">
                    <button onClick={() => setIsMuted(!isMuted)} aria-label={isMuted || volume === 0 ? tr("Овозни ёқиш", "Ovozni yoqish", "Включить звук", "Unmute") : tr("Овозни ўчириш", "Ovozni o'chirish", "Выключить звук", "Mute")} className="text-neutral-400 hover:text-white transition cursor-pointer bg-transparent border-none">{isMuted || volume === 0 ? <VolumeX size={18} /> : <Volume2 size={18} />}</button>
                    <div onClick={handleVolumeClick} className="w-20 h-2 bg-neutral-800 rounded-full overflow-hidden relative cursor-pointer"><div className="absolute top-0 left-0 bottom-0 bg-emerald-500" style={{ width: `${volumePercent}%` }} /></div>
                  </div>
                </div>
              </div>
            </div>
            <div className="w-full lg:w-96 flex flex-col h-72 lg:h-full p-3 bg-neutral-950"><MemoDiscussion targetId={trackId} targetType="track" /></div>
          </div>
        </div>
      )}
    </>
  );
}