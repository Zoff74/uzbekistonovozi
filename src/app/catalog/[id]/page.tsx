"use client";
//src\app\catalog\[id]\page.tsx
import React, { useState, useEffect } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import { Loader2, Music, Film, Users, Play } from "lucide-react";
import { tr } from "@/utils/translate";
import { usePlayer } from "@/context/PlayerContext";
import VideoCard from "@/components/VideoCard";

interface ICategoryTrack {
  _id: string;
  title: string;
  singer: string;
  artistId?: string;
  genre?: string;
  duration?: string;
  cover?: string;
  audioUrl?: string;
}

interface ICategorySinger {
  _id: string;
  name: string;
  avatar?: string;
  role?: string;
  occupation?: string;
}

interface ICategoryVideo {
  _id: string;
  id?: string;
  title: string;
  singer: string;
  duration?: string;
  videoUrl?: string;
  telegramUrl?: string;
  cover?: string;
  views?: number;
  status?: string;
  expiresAt?: string;
  createdAt?: string;
  genre?: string;
  downloadsCount?: number;
  isPaidActive?: boolean;
  isExpired?: boolean;
  authorId?: any;
}

export default function CategoryCatalogPage() {
  const params = useParams<{ id: string }>();
  const id = String(params?.id || "");
  const { playTrack } = usePlayer();
  const [categoryName, setCategoryName] = useState<string>("");
  const [singers, setSingers] = useState<ICategorySinger[]>([]);
  const [tracks, setTracks] = useState<ICategoryTrack[]>([]);
  const [videos, setVideos] = useState<ICategoryVideo[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [notFoundError, setNotFoundError] = useState<string | null>(null);

  useEffect(() => {
    if (!id) return;
    let active = true;
    setLoading(true);
    setNotFoundError(null);
    (async () => {
      try {
        const res = await fetch(`/api/categories/${id}`, { cache: "no-store" });
        if (!active) return;
        if (!res.ok) {
          const errData = await res.json().catch(() => ({}));
          setNotFoundError(errData.error || tr("Категория топилмади", "Kategoriya topilmadi", "Категория не найдена", "Category not found"));
          setLoading(false);
          return;
        }
        const data = await res.json();
        setCategoryName(data.name || "");
        setSingers(Array.isArray(data.singers) ? data.singers : []);
        setTracks(Array.isArray(data.tracks) ? data.tracks : []);
        if (Array.isArray(data.videos)) {
          setVideos(data.videos);
        } else if (data.name) {
          const vRes = await fetch("/api/videos", { cache: "no-store" });
          if (vRes.ok && active) {
            const vData = await vRes.json();
            const allVideos = Array.isArray(vData?.videos) ? vData.videos : Array.isArray(vData) ? vData : [];
            const targetGenre = String(data.name).trim().toLowerCase();
            const filtered = allVideos.filter((v: any) => String(v?.genre || "").trim().toLowerCase() === targetGenre);
            setVideos(filtered);
          }
        }
      } catch (err) {
        if (!active) return;
        console.error("Категорияни юклашда хатолик:", err);
        setNotFoundError(tr("Сервер хатолиги", "Server xatoligi", "Ошибка сервера", "Server error"));
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [id]);

  return (
    <div className="min-h-screen bg-[#030712] text-white flex flex-col font-sans overflow-x-hidden relative">
      <header className="border-b border-white/5 bg-[#030712]/80 backdrop-blur-xl sticky top-0 z-40">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between">
          <Link href="/" className="text-sm text-slate-400 hover:text-white transition">
            ← {tr("Бош саҳифага қайтиш", "Bosh sahifaga qaytish", "Вернуться на главную", "Back to home")}
          </Link>
          <span className="text-xs text-emerald-400 font-bold uppercase tracking-wider">
            {categoryName || tr("Категория", "Kategoriya", "Категория", "Category")}
          </span>
        </div>
      </header>
      <main className="flex-1 max-w-7xl mx-auto px-4 sm:px-6 py-10 w-full space-y-12 relative z-10">
        {loading ? (
          <div className="flex justify-center items-center py-24">
            <Loader2 className="w-9 h-9 text-emerald-400 animate-spin" />
          </div>
        ) : notFoundError ? (
          <div className="text-center py-20 text-slate-400 border border-white/10 rounded-2xl bg-neutral-950/60">
            {notFoundError}
          </div>
        ) : (
          <>
            <div className="border-b border-white/10 pb-4">
              <h1 className="text-2xl sm:text-3xl font-black text-white">{categoryName}</h1>
            </div>
            {singers.length > 0 && (
              <section className="space-y-4">
                <h2 className="text-lg font-bold flex items-center gap-2 text-emerald-400">
                  <Users className="w-5 h-5" />
                  <span>{tr("Ижрочилар", "Ijrochilar", "Исполнители", "Artists")}</span>
                </h2>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                  {singers.map((singer) => (
                    <div key={`${singer._id}_${singer.name}`} className="p-4 rounded-2xl bg-neutral-900 border border-white/10 flex items-center gap-3">
                      <div className="w-11 h-11 rounded-full bg-neutral-800 overflow-hidden flex items-center justify-center shrink-0">
                        {singer.avatar ? (
                          <img src={singer.avatar} alt={singer.name} className="w-full h-full object-cover" />
                        ) : (
                          <Music className="w-5 h-5 text-emerald-400" />
                        )}
                      </div>
                      <div className="min-w-0">
                        <p className="font-bold text-sm text-white truncate">{singer.name}</p>
                        <p className="text-xs text-slate-400 truncate">{singer.occupation || singer.role || ""}</p>
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}
            <section className="space-y-4">
              <h2 className="text-lg font-bold flex items-center gap-2 text-amber-400">
                <Music className="w-5 h-5" />
                <span>{tr("Треклар", "Treklar", "Треки", "Tracks")}</span>
              </h2>
              {tracks.length === 0 ? (
                <p className="text-sm text-slate-500">{tr("Треклар топилмади", "Treklar topilmadi", "Треки не найдены", "No tracks found")}</p>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {tracks.map((track) => (
                    <div
                      key={track._id}
                      onClick={() => playTrack(track as any)}
                      className="p-4 rounded-2xl bg-neutral-900 hover:bg-neutral-800/90 border border-white/10 flex items-center justify-between gap-4 cursor-pointer transition"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="w-12 h-12 rounded-xl bg-neutral-800 overflow-hidden flex items-center justify-center shrink-0">
                          {track.cover ? <img src={track.cover} alt={track.title} className="w-full h-full object-cover" /> : <Music className="w-5 h-5 text-amber-400" />}
                        </div>
                        <div className="min-w-0">
                          <h3 className="font-bold text-sm text-white truncate">{track.title}</h3>
                          <p className="text-xs text-slate-400 truncate">{track.singer}</p>
                        </div>
                      </div>
                      <span className="p-2 rounded-full bg-amber-500 text-neutral-950 shrink-0">
                        <Play className="w-4 h-4 fill-current" />
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </section>
            <section className="space-y-4">
              <h2 className="text-lg font-bold flex items-center gap-2 text-emerald-400">
                <Film className="w-5 h-5" />
                <span>{tr("Видеоклиплар", "Videokliplar", "Видеоклипы", "Video clips")}</span>
              </h2>
              {videos.length === 0 ? (
                <p className="text-sm text-slate-500">{tr("Видеоклиплар топилмади", "Videokliplar topilmadi", "Видеоклипы не найдены", "No video clips found")}</p>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                  {videos.map((video) => {
                    const videoId = String(video._id || video.id || "");
                    return (
                      <VideoCard
                        key={videoId}
                        video={video as any}
                        onDelete={(deletedId) => {
                          setVideos((prev) => prev.filter((v) => String(v._id || v.id) !== String(deletedId)));
                        }}
                      />
                    );
                  })}
                </div>
              )}
            </section>
          </>
        )}
      </main>
    </div>
  );
}