"use client";
//src\components\VideoUploadForm.tsx
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { createVideoAction } from "@/actions/videoActions";

interface VideoUploadFormProps { authorId: string; defaultSinger?: string; onSuccess?: (videoId?: string) => void; config?: { defaultDownloadPrice?: number; initialPaymentAmount?: number; cardNumber?: string; cardHolder?: string }; }

export default function VideoUploadForm({ authorId, defaultSinger = "", onSuccess, config }: VideoUploadFormProps) {
  const router = useRouter();
  const [file, setFile] = useState<File | null>(null);
  const [coverFile, setCoverFile] = useState<File | null>(null);
  const [receiptFile, setReceiptFile] = useState<File | null>(null);
  const [title, setTitle] = useState<string>("");
  const [singer, setSinger] = useState<string>(defaultSinger);
  const [genre, setGenre] = useState<string>("Clip");
  const [duration, setDuration] = useState<string>("");
  const [accessMode, setAccessMode] = useState<"promo" | "paid_download">("promo");
  const [previewPercent, setPreviewPercent] = useState<number>(75);
  const defaultDownloadPrice = config?.defaultDownloadPrice ?? Number(process.env.NEXT_PUBLIC_VIDEO_DOWNLOAD_PRICE || 0);
  const [downloadPrice, setDownloadPrice] = useState<number>(defaultDownloadPrice);
  const [status, setStatus] = useState<string>("");
  const [progressPercent, setProgressPercent] = useState<number>(0);
  const [isProcessing, setIsProcessing] = useState<boolean>(false);
  const [activeUploadId, setActiveUploadId] = useState<string | null>(null);
  const [needsPayment, setNeedsPayment] = useState<boolean>(false);

  const paymentAmount = config?.initialPaymentAmount ?? (process.env.NEXT_PUBLIC_VIDEO_PRICE_INITIAL || 0);
  const cardNumber = config?.cardNumber ?? (process.env.NEXT_PUBLIC_PAYMENT_CARD_NUMBER || "");
  const cardHolder = config?.cardHolder ?? (process.env.NEXT_PUBLIC_PAYMENT_CARD_HOLDER || "");

  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  function stopPolling() { if (pollTimerRef.current) { clearInterval(pollTimerRef.current); pollTimerRef.current = null; } }
  useEffect(() => () => stopPolling(), []);

  function pollUploadProgress(uploadId: string): Promise<{ url: string; fileId: string; messageId?: number }> {
    return new Promise((resolve, reject) => {
      stopPolling();
      pollTimerRef.current = setInterval(async () => {
        try {
          const res = await fetch(`/api/upload/progress/${encodeURIComponent(uploadId)}`, { cache: "no-store" });
          if (!res.ok) return;
          const data = await res.json();
          if (typeof data.percent === "number") setProgressPercent(Math.round(data.percent));
          if (data.stage === "converting") setStatus(`Конвертация видео в MP4... ${Math.round(data.percent || 0)}%`);
          else if (data.stage === "preparing_telegram") setStatus("Подготовка файла для Telegram...");
          else if (data.stage === "sending_telegram") setStatus(`Отправка видео в Telegram... ${Math.round(data.percent || 0)}%`);
          else if (data.stage === "done" && data.result) { stopPolling(); resolve({ url: data.result.url, fileId: data.result.fileId || data.result.url, messageId: data.result.telegramMessageId ?? data.result.messageId }); }
          else if (data.stage === "error") { stopPolling(); reject(new Error(data.detail || "Ошибка обработки видео на сервере")); }
        } catch {}
      }, 1200);
    });
  }

  async function handleCancelUpload() {
    stopPolling();
    if (activeUploadId) { try { await fetch(`/api/upload?uploadId=${encodeURIComponent(activeUploadId)}`, { method: "DELETE" }); } catch {} }
    setActiveUploadId(null); setIsProcessing(false); setProgressPercent(0); setStatus("Загрузка видео отменена.");
  }

  async function handleUpload(e: React.FormEvent, isPaidOverride = false) {
    e.preventDefault();
    if (!file || !title || !singer || !authorId) return;
    const uploadId = `vid_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    setActiveUploadId(uploadId);
    try {
      setIsProcessing(true); setProgressPercent(1); setStatus("Загрузка видеофайла на сервер...");
      const uploadFormData = new FormData();
      uploadFormData.append("file", file); uploadFormData.append("type", "video");
      if (coverFile) uploadFormData.append("cover", coverFile);

      const uploadRes = await fetch("/api/upload", { method: "POST", headers: { "x-upload-id": uploadId, "x-upload-type": "video", "x-file-name": encodeURIComponent(file.name) }, body: uploadFormData });
      const uploadText = await uploadRes.text();
      let uploadData: any;
      try { uploadData = uploadText ? JSON.parse(uploadText) : {}; } catch { throw new Error(`Ошибка ответа сервера загрузки: ${uploadText || uploadRes.status}`); }
      if (!uploadRes.ok || !uploadData.success) throw new Error(uploadData.error || "Не удалось загрузить видеофайл");

      let finalTelegramUrl = uploadData.url || "";
      if (uploadData.queued) { setStatus("Видео поставлено в очередь обработки..."); const doneResult = await pollUploadProgress(uploadId); finalTelegramUrl = doneResult.url; }
      if (!finalTelegramUrl) throw new Error("Не получен telegramUrl загруженного видео");

      let coverUrl = "/default-cover.webp";
      let coverFileId = "";
      if (coverFile) {
        setStatus("Загрузка обложки видео...");
        const coverFormData = new FormData();
        coverFormData.append("file", coverFile); coverFormData.append("type", "cover");
        const coverRes = await fetch("/api/upload", { method: "POST", body: coverFormData });
        const coverText = await coverRes.text();
        let coverData: any;
        try { coverData = coverText ? JSON.parse(coverText) : {}; } catch { throw new Error(`Ошибка ответа сервера при загрузке обложки: ${coverText || coverRes.status}`); }
        if (!coverRes.ok || !coverData.success) throw new Error(coverData.error || "Не удалось загрузить обложку");
        coverUrl = coverData.url || "/default-cover.webp";
        coverFileId = coverData.fileId || "";
      }

      setStatus("Сохранение видео в базу данных...");
      const createRes: any = await (createVideoAction as any)({ title, singer, genre, duration: duration.trim() || "3:45", accessMode, previewPercent, downloadPrice: accessMode === "promo" ? 0 : downloadPrice, cover: coverUrl, coverFileId, authorId, telegramUrl: finalTelegramUrl });
      if (!createRes.success) throw new Error(createRes.errorCode || "Ошибка при сохранении видео");

      setProgressPercent(100);
      setStatus(isPaidOverride ? "Оплата отправлена на проверку! Видео опубликовано." : "Видео успешно опубликовано.");
      setFile(null); setCoverFile(null); setReceiptFile(null); setTitle(""); setDuration(""); setDownloadPrice(defaultDownloadPrice); setNeedsPayment(false); setActiveUploadId(null);
      router.refresh();
      if (onSuccess) onSuccess(createRes.videoId);
    } catch (err: any) {
      stopPolling(); console.error(err); setStatus(`Ошибка: ${err?.message || "Не удалось обработать видео"}`);
    } finally { setIsProcessing(false); }
  }

  const handleConfirmP2PPayment = (e: React.FormEvent) => {
    e.preventDefault();
    if (!receiptFile) { alert("Пожалуйста, прикрепите фото или скриншот чека перевода!"); return; }
    handleUpload(e, true);
  };

  return (
    <div className="p-6 max-w-lg mx-auto bg-white rounded-xl shadow-md space-y-4">
      <h2 className="text-xl font-bold text-gray-800">Загрузка видео на платформу</h2>

      {!needsPayment ? (
        <form onSubmit={(e) => handleUpload(e, false)} className="space-y-4">
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Название видео / клипа</label>
            <input type="text" required disabled={isProcessing} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Введите название..." className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-violet-500" />
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Исполнитель</label>
            <input type="text" required disabled={isProcessing} value={singer} onChange={(e) => setSinger(e.target.value)} placeholder="Имя исполнителя..." className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-violet-500" />
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Жанр / Категория</label>
              <select disabled={isProcessing} value={genre} onChange={(e) => setGenre(e.target.value)} className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-violet-500">
                <option value="Clip">Clip</option><option value="Pop">Pop</option><option value="Estrada">Estrada</option><option value="Traditional">Traditional</option><option value="Concert">Concert</option>
              </select>
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Режим доступа</label>
              <select disabled={isProcessing} value={accessMode} onChange={(e) => setAccessMode(e.target.value === "paid_download" ? "paid_download" : "promo")} className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-violet-500">
                <option value="promo">Для популярности (бесплатно)</option><option value="paid_download">Платное скачивание</option>
              </select>
            </div>
          </div>
          {accessMode === "paid_download" && (
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Цена скачивания (сум)</label>
                <input type="number" min={defaultDownloadPrice} step="1000" required disabled={isProcessing} value={downloadPrice} onChange={(e) => setDownloadPrice(Number(e.target.value))} className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-violet-500 font-semibold text-violet-700" />
                <span className="text-[11px] text-gray-500 mt-0.5 block">Скачивание видео: {defaultDownloadPrice.toLocaleString()} сум (100% автору)</span>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Превью (%): {previewPercent}%</label>
                <input type="range" min={50} max={90} step={5} disabled={isProcessing} value={previewPercent} onChange={(e) => setPreviewPercent(Number(e.target.value))} className="w-full accent-violet-600 mt-2" />
                <span className="text-[11px] text-gray-500 mt-0.5 block">До покупки играет {previewPercent}% видео</span>
              </div>
            </div>
          )}
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Длительность (необязательно)</label>
            <input type="text" disabled={isProcessing} value={duration} onChange={(e) => setDuration(e.target.value)} placeholder="Например, 3:45" className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-violet-500" />
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Обложка видео</label>
            <input type="file" accept="image/*" disabled={isProcessing} onChange={(e) => setCoverFile(e.target.files?.[0] || null)} className="block w-full text-sm text-gray-500 file:mr-4 file:py-2 file:px-4 file:rounded-full file:border-0 file:text-sm file:font-semibold file:bg-violet-50 file:text-violet-700 hover:file:bg-violet-100" />
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Видеофайл (MP4, MOV, MKV, WEBM)</label>
            <input type="file" accept="video/*" required disabled={isProcessing} onChange={(e) => setFile(e.target.files?.[0] || null)} className="block w-full text-sm text-gray-500 file:mr-4 file:py-2 file:px-4 file:rounded-full file:border-0 file:text-sm file:font-semibold file:bg-violet-50 file:text-violet-700 hover:file:bg-violet-100" />
          </div>
          {isProcessing && progressPercent > 0 && (
            <div className="w-full bg-gray-200 rounded-full h-2 overflow-hidden">
              <div className="bg-violet-600 h-2 transition-all duration-300" style={{ width: `${Math.min(100, Math.max(2, progressPercent))}%` }} />
            </div>
          )}
          <div className="flex gap-2">
            <button type="submit" disabled={!file || !title || !singer || isProcessing} className="flex-1 py-2.5 px-4 bg-violet-600 text-white font-semibold rounded-lg shadow-md hover:bg-violet-700 disabled:opacity-50 cursor-pointer">
              {isProcessing ? "Обработка видео..." : "Опубликовать видео"}
            </button>
            {isProcessing && <button type="button" onClick={handleCancelUpload} className="py-2.5 px-4 bg-red-100 text-red-700 font-semibold rounded-lg hover:bg-red-200 cursor-pointer text-sm">Отмена</button>}
          </div>
        </form>
      ) : (
        <div className="p-5 bg-gradient-to-br from-amber-50 to-orange-50 border border-amber-200 rounded-xl space-y-4">
          <div className="text-amber-900 font-bold text-lg text-center">💳 Оплата размещения видео</div>
          <div className="bg-white p-4 rounded-lg shadow-inner text-sm space-y-2 border border-amber-100">
            <div className="flex justify-between text-gray-600"><span>Сумма к оплате:</span><span className="font-bold text-violet-700 text-base">{Number(paymentAmount).toLocaleString()} сум</span></div>
            <div className="flex justify-between text-gray-600"><span>Карта Humo / Uzcard:</span><span className="font-mono font-bold text-gray-900">{cardNumber}</span></div>
            <div className="flex justify-between text-gray-600"><span>Получатель:</span><span className="font-semibold text-gray-800">{cardHolder}</span></div>
          </div>
          <form onSubmit={handleConfirmP2PPayment} className="space-y-3">
            <div>
              <label className="block text-xs font-semibold text-gray-700 uppercase mb-1">Прикрепите скриншот / фото чека</label>
              <input type="file" accept="image/*" required disabled={isProcessing} onChange={(e) => setReceiptFile(e.target.files?.[0] || null)} className="block w-full text-xs text-gray-500 file:mr-3 file:py-2 file:px-3 file:rounded-lg file:border-0 file:text-xs file:font-semibold file:bg-amber-100 file:text-amber-800 hover:file:bg-amber-200" />
            </div>
            <div className="flex gap-2 pt-2">
              <button type="submit" disabled={!receiptFile || isProcessing} className="flex-1 py-2.5 px-4 bg-emerald-600 text-white font-semibold rounded-lg shadow hover:bg-emerald-700 disabled:opacity-50 cursor-pointer text-sm">
                {isProcessing ? "Загрузка..." : "Подтвердить оплату и отправить"}
              </button>
              <button type="button" onClick={() => setNeedsPayment(false)} className="py-2.5 px-4 bg-gray-200 text-gray-700 font-medium rounded-lg hover:bg-gray-300 text-sm">Отмена</button>
            </div>
          </form>
        </div>
      )}

      {status && <p className={`text-sm text-center font-medium ${needsPayment ? "text-amber-700" : "text-gray-600"}`}>{status}</p>}
    </div>
  );
}