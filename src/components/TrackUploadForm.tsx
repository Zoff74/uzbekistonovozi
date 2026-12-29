"use client";
//src\components\TrackUploadForm.tsx
import { useState } from "react";
import { useRouter } from "next/navigation";

export default function UploadForm({ config }: { config?: { defaultDownloadPrice?: number; initialPaymentAmount?: number; cardNumber?: string; cardHolder?: string } }) {
  const router = useRouter();
  const [file, setFile] = useState<File | null>(null);
  const [coverFile, setCoverFile] = useState<File | null>(null);
  const [receiptFile, setReceiptFile] = useState<File | null>(null);
  const [title, setTitle] = useState<string>("");
  const [singer, setSinger] = useState<string>("");
  const [genre, setGenre] = useState<string>("Pop");
  const [accessMode, setAccessMode] = useState<"promo" | "paid_download">("promo");
  const [previewPercent, setPreviewPercent] = useState<number>(75);
  const defaultDownloadPrice = config?.defaultDownloadPrice ?? Number(process.env.NEXT_PUBLIC_TRACK_DOWNLOAD_PRICE || 0);
  const [downloadPrice, setDownloadPrice] = useState<number>(defaultDownloadPrice);
  const [status, setStatus] = useState<string>("");
  const [isProcessing, setIsProcessing] = useState<boolean>(false);
  const [needsPayment, setNeedsPayment] = useState<boolean>(false);

  const paymentAmount = config?.initialPaymentAmount ?? (process.env.NEXT_PUBLIC_TRACK_PRICE_INITIAL || 0);
  const cardNumber = config?.cardNumber ?? (process.env.NEXT_PUBLIC_PAYMENT_CARD_NUMBER || "");
  const cardHolder = config?.cardHolder ?? (process.env.NEXT_PUBLIC_PAYMENT_CARD_HOLDER || "");

  async function handleUpload(e: React.FormEvent, isPaidOverride = false) {
    e.preventDefault();
    if (!file || !title || !singer) return;
    try {
      setIsProcessing(true);
      setStatus("Отправка аудиофайла в Telegram-канал треков...");
      const uploadFormData = new FormData();
      uploadFormData.append("file", file);
      uploadFormData.append("title", title);
      uploadFormData.append("singer", singer);
      uploadFormData.append("accessMode", accessMode);
      uploadFormData.append("previewPercent", String(previewPercent));
      if (coverFile) uploadFormData.append("cover", coverFile);

      const uploadRes = await fetch("/api/upload/track", { method: "POST", headers: { "x-file-name": encodeURIComponent(file.name) }, body: uploadFormData });
      const uploadText = await uploadRes.text();
      let uploadData: any;
      try { uploadData = uploadText ? JSON.parse(uploadText) : {}; } catch { throw new Error(`Ошибка ответа сервера загрузки трека: ${uploadText || uploadRes.status}`); }
      if (!uploadRes.ok || !uploadData.success) throw new Error(uploadData.error || "Не удалось загрузить аудиофайл");

      const fileId = uploadData.fileId ? String(uploadData.fileId) : "";
      const telegramChatId = uploadData.telegramChatId ? String(uploadData.telegramChatId) : "";
      const resolvedMessageId = uploadData.telegramMessageId !== undefined && uploadData.telegramMessageId !== null ? uploadData.telegramMessageId : uploadData.messageId;
      const audioStreamUrl = uploadData.url || (fileId ? `/api/tracks/stream/${fileId}` : "");

      let coverUrl = "";
      let coverFileId = "";
      if (coverFile) {
        setStatus("Загрузка обложки трека...");
        const coverFormData = new FormData();
        coverFormData.append("file", coverFile);
        coverFormData.append("type", "cover");
        const coverRes = await fetch("/api/upload", { method: "POST", body: coverFormData });
        const coverText = await coverRes.text();
        let coverData: any;
        try { coverData = coverText ? JSON.parse(coverText) : {}; } catch { throw new Error(`Ошибка ответа сервера при загрузке обложки: ${coverText || coverRes.status}`); }
        if (!coverRes.ok || !coverData.success) throw new Error(coverData.error || "Не удалось загрузить обложку трека");
        coverUrl = coverData.url ? String(coverData.url) : "";
        coverFileId = coverData.fileId ? String(coverData.fileId) : "";
      }

      setStatus("Сохранение трека в базу данных...");
      const trackFormData = new FormData();
      trackFormData.append("title", title);
      trackFormData.append("singer", singer);
      trackFormData.append("genre", genre);
      trackFormData.append("accessMode", accessMode);
      trackFormData.append("previewPercent", String(previewPercent));
      if (uploadData.durationSec) trackFormData.append("durationSec", String(uploadData.durationSec));
      if (uploadData.previewFileId) trackFormData.append("previewFileId", String(uploadData.previewFileId));
      if (uploadData.previewMessageId !== undefined && uploadData.previewMessageId !== null) trackFormData.append("previewMessageId", String(uploadData.previewMessageId));
      trackFormData.append("downloadPrice", String(accessMode === "promo" ? 0 : downloadPrice));
      trackFormData.append("audioUrl", audioStreamUrl);
      if (fileId) { trackFormData.append("fileId", fileId); trackFormData.append("audioFileId", fileId); }
      if (telegramChatId) trackFormData.append("telegramChatId", telegramChatId);
      if (resolvedMessageId !== undefined && resolvedMessageId !== null) trackFormData.append("telegramMessageId", String(resolvedMessageId));
      if (coverUrl) trackFormData.append("cover", coverUrl);
      if (coverFileId) trackFormData.append("coverFileId", coverFileId);
      if (isPaidOverride) {
        trackFormData.append("isPaid", "true");
        trackFormData.append("paymentId", `p2p_${Date.now()}`);
        if (receiptFile) trackFormData.append("receipt", receiptFile);
      }

      const trackRes = await fetch("/api/tracks", { method: "POST", body: trackFormData });
      if (trackRes.status === 402) {
        setNeedsPayment(true);
        setStatus("Бесплатный триал исчерпан. Пожалуйста, оплатите размещение.");
        setIsProcessing(false);
        return;
      }
      const trackText = await trackRes.text();
      let trackResult: any;
      try { trackResult = trackText ? JSON.parse(trackText) : {}; } catch { throw new Error(`Ошибка ответа базы треков: ${trackText || trackRes.status}`); }
      if (!trackRes.ok || !trackResult.success) throw new Error(trackResult.message || trackResult.error || "Ошибка при сохранении трека в базу");

      setStatus(isPaidOverride ? "Оплата отправлена на проверку! Трек успешно опубликован." : "Первый релиз опубликован! Вам доступен 24-часовой бесплатный период.");
      setFile(null); setCoverFile(null); setReceiptFile(null); setTitle(""); setSinger(""); setDownloadPrice(defaultDownloadPrice); setNeedsPayment(false);
      router.refresh();
    } catch (err: any) {
      console.error(err);
      setStatus(`Ошибка: ${err?.message || "Не удалось обработать трек"}`);
    } finally {
      if (!needsPayment) setIsProcessing(false);
    }
  }

  const handleConfirmP2PPayment = (e: React.FormEvent) => {
    e.preventDefault();
    if (!receiptFile) { alert("Пожалуйста, прикрепите фото или скриншот чека перевода!"); return; }
    handleUpload(e, true);
  };

  return (
    <div className="p-6 max-w-lg mx-auto bg-white rounded-xl shadow-md space-y-4">
      <h2 className="text-xl font-bold text-gray-800">Загрузка трека на платформу</h2>

      {!needsPayment ? (
        <form onSubmit={(e) => handleUpload(e, false)} className="space-y-4">
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Название трека</label>
            <input type="text" required disabled={isProcessing} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Введите название..." className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-violet-500" />
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Исполнитель</label>
            <input type="text" required disabled={isProcessing} value={singer} onChange={(e) => setSinger(e.target.value)} placeholder="Имя исполнителя..." className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-violet-500" />
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Жанр</label>
              <select disabled={isProcessing} value={genre} onChange={(e) => setGenre(e.target.value)} className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-violet-500">
                <option value="Pop">Pop</option><option value="Estrada">Estrada</option><option value="Traditional">Traditional</option><option value="Instrumental">Instrumental</option><option value="Dance">Dance</option>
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
                <input type="number" min={defaultDownloadPrice} step="500" required disabled={isProcessing} value={downloadPrice} onChange={(e) => setDownloadPrice(Number(e.target.value))} className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-violet-500 font-semibold text-violet-700" />
                <span className="text-[11px] text-gray-500 mt-0.5 block">Скачивание трека: {defaultDownloadPrice.toLocaleString()} сум (100% автору)</span>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Превью (%): {previewPercent}%</label>
                <input type="range" min={50} max={90} step={5} disabled={isProcessing} value={previewPercent} onChange={(e) => setPreviewPercent(Number(e.target.value))} className="w-full accent-violet-600 mt-2" />
                <span className="text-[11px] text-gray-500 mt-0.5 block">До покупки играет {previewPercent}% трека</span>
              </div>
            </div>
          )}
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Обложка трека</label>
            <input type="file" accept="image/*" disabled={isProcessing} onChange={(e) => setCoverFile(e.target.files?.[0] || null)} className="block w-full text-sm text-gray-500 file:mr-4 file:py-2 file:px-4 file:rounded-full file:border-0 file:text-sm file:font-semibold file:bg-violet-50 file:text-violet-700 hover:file:bg-violet-100" />
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Аудиофайл (MP3/WAV)</label>
            <input type="file" accept="audio/*" required disabled={isProcessing} onChange={(e) => setFile(e.target.files?.[0] || null)} className="block w-full text-sm text-gray-500 file:mr-4 file:py-2 file:px-4 file:rounded-full file:border-0 file:text-sm file:font-semibold file:bg-violet-50 file:text-violet-700 hover:file:bg-violet-100" />
          </div>
          <button type="submit" disabled={!file || !title || !singer || isProcessing} className="w-full py-2.5 px-4 bg-violet-600 text-white font-semibold rounded-lg shadow-md hover:bg-violet-700 disabled:opacity-50 cursor-pointer">
            {isProcessing ? "Обработка трека..." : "Опубликовать трек"}
          </button>
        </form>
      ) : (
        <div className="p-5 bg-gradient-to-br from-amber-50 to-orange-50 border border-amber-200 rounded-xl space-y-4">
          <div className="text-amber-900 font-bold text-lg text-center">💳 Оплата размещения трека</div>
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