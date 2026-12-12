//src/components/PurchasedMediaSection.tsx
"use client";
import React, { useState } from "react";
import { Download, Loader2, ShoppingBag } from "lucide-react";
import { tr } from "@/utils/translate";
export interface PurchasedMediaItem {
  id: string;
  type: "track" | "video";
  title: string;
  singer?: string;
  coverUrl?: string;
  downloadsCount?: number;
}
interface PurchasedMediaSectionProps {
  tracks: PurchasedMediaItem[];
  videos: PurchasedMediaItem[];
}
function parseFilename(disposition: string | null, fallback: string): string {
  if (!disposition) return fallback;
  const utf8 = disposition.match(/filename\*=UTF-8''([^;]+)/i);
  if (utf8?.[1]) {
    try { return decodeURIComponent(utf8[1]); } catch { return utf8[1]; }
  }
  const plain = disposition.match(/filename="?([^";]+)"?/i);
  return plain?.[1] || fallback;
}
export default function PurchasedMediaSection({ tracks, videos }: PurchasedMediaSectionProps) {
  const [downloadingKey, setDownloadingKey] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [counts, setCounts] = useState<Record<string, number>>(() => {
    const map: Record<string, number> = {};
    for (const t of tracks) map[`track:${t.id}`] = Number(t.downloadsCount ?? 0);
    for (const v of videos) map[`video:${v.id}`] = Number(v.downloadsCount ?? 0);
    return map;
  });
  async function handleDownload(item: PurchasedMediaItem) {
    const key = `${item.type}:${item.id}`;
    setErrorMsg(null);
    setDownloadingKey(key);
    try {
      const res = await fetch(`/api/download/${item.type}/${item.id}`, { method: "GET", cache: "no-store" });
      if (!res.ok) {
        let msg = tr("Юклаб олишда хатолик", "Yuklab olishda xatolik", "Ошибка скачивания", "Download error");
        try {
          const data = await res.json();
          if (data?.message) msg = data.message;
        } catch {}
        setErrorMsg(msg);
        return;
      }
      const blob = await res.blob();
      const ext = item.type === "video" ? "mp4" : "mp3";
      const baseTitle = item.singer ? `${item.singer} - ${item.title}` : item.title;
      const filename = parseFilename(res.headers.get("Content-Disposition"), `${baseTitle || "media_file"}.${ext}`);
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);
      setCounts((prev) => ({ ...prev, [key]: Number(prev[key] ?? item.downloadsCount ?? 0) + 1 }));
    } catch {
      setErrorMsg(tr("Тармоқ хатолиги", "Tarmoq xatoligi", "Ошибка сети при скачивании", "Network download error"));
    } finally {
      setDownloadingKey(null);
    }
  }
  const renderRow = (item: PurchasedMediaItem, mediaLabel: string) => {
    const key = `${item.type}:${item.id}`;
    const busy = downloadingKey === key;
    const dlCount = counts[key] ?? Number(item.downloadsCount ?? 0);
    return (
      <div key={key} className="bg-neutral-950 border border-neutral-800 rounded-xl px-4 py-3 flex items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-medium text-white truncate">
            {item.singer ? `${item.singer} — ${item.title}` : item.title}
          </p>
          <p className="text-xs text-neutral-400">
            {mediaLabel} · {tr("Юкланган:", "Yuklangan:", "Скачиваний:", "Downloads:")} {dlCount}
          </p>
        </div>
        <button
          type="button"
          disabled={busy}
          onClick={() => void handleDownload(item)}
          className="shrink-0 inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/40 text-emerald-300 text-xs font-semibold disabled:opacity-50 cursor-pointer"
        >
          {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
          {tr("Юклаб олиш", "Yuklab olish", "Скачать", "Download")}
        </button>
      </div>
    );
  };
  return (
    <div className="bg-neutral-900 border border-neutral-800 rounded-2xl p-6 space-y-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ShoppingBag className="w-4 h-4 text-emerald-400" />
          <h2 className="text-sm sm:text-base text-emerald-400 font-medium">
            {tr("Сотиб олинган материаллар", "Sotib olingan materiallar", "Купленные треки и клипы", "Purchased tracks and clips")}
          </h2>
        </div>
        <span className="text-xs text-neutral-400">
          {tracks.length + videos.length}
        </span>
      </div>
      {errorMsg && (
        <div className="bg-red-950/40 border border-red-500/40 text-red-200 rounded-xl px-4 py-3 text-xs">
          {errorMsg}
        </div>
      )}
      {tracks.length === 0 && videos.length === 0 ? (
        <p className="text-xs text-neutral-400">
          {tr("Сизда ҳали сотиб олинган материаллар йўқ.", "Sizda hali sotib olingan materiallar yo'q.", "У вас пока нет купленных материалов.", "You have no purchased items yet.")}
        </p>
      ) : (
        <div className="space-y-2.5">
          {tracks.map((t) => renderRow(t, tr("Аудио", "Audio", "Аудио", "Audio")))}
          {videos.map((v) => renderRow(v, tr("Видео MP4", "Video MP4", "Видео MP4", "Video MP4")))}
        </div>
      )}
    </div>
  );
}