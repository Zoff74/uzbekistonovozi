// scripts/cleanup-unpaid.js
const mongoose = require('mongoose');
require('dotenv').config({ path: '.env.local' });

const DAY_MS = 24 * 60 * 60 * 1000;
const WARNING_WINDOW_MS = 3 * DAY_MS;
const REMINDERS_PER_DAY = 4;
const REMINDER_START_HOUR = 8;
const REMINDER_END_HOUR = 20;
const REMINDER_STEP_HOURS = (REMINDER_END_HOUR - REMINDER_START_HOUR) / (REMINDERS_PER_DAY - 1);
const TZ = 'Asia/Tashkent';

const getUnlimitedIds = () => String(process.env.UNLIMITED_USER_IDS || process.env.NEXT_PUBLIC_UNLIMITED_USER_IDS || '').split(',').map((s) => s.trim()).filter(Boolean);
const getUnlimitedObjIds = () => getUnlimitedIds().filter((id) => mongoose.Types.ObjectId.isValid(id)).map((id) => new mongoose.Types.ObjectId(id));
const parseIntSafe = (v, fb) => { const n = Number(v); return Number.isFinite(n) && n >= 0 ? Math.round(n) : fb; };
const escHtml = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const getAuthorId = (doc) => { const r = doc?.authorId?._id || doc?.authorId || doc?.author?._id || doc?.author || doc?.userId; return r ? String(r).trim() : ''; };

function getSlotKey(nowMs) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hour12: false }).formatToParts(new Date(nowMs));
  const m = {};
  for (const p of parts) m[p.type] = p.value;
  const hour = Number(m.hour || 0) % 24;
  if (hour < REMINDER_START_HOUR || hour > REMINDER_END_HOUR) return null;
  const slot = Math.min(REMINDERS_PER_DAY - 1, Math.floor((hour - REMINDER_START_HOUR) / REMINDER_STEP_HOURS));
  return `${m.year}-${m.month}-${m.day}:slot_${slot}`;
}

function getTariffs(mediaType) {
  return mediaType === 'video'
    ? { daily: parseIntSafe(process.env.NEXT_PUBLIC_VIDEO_PRICE_DAILY, 1500), monthly: parseIntSafe(process.env.NEXT_PUBLIC_VIDEO_PRICE_MONTHLY, 40000) }
    : { daily: parseIntSafe(process.env.NEXT_PUBLIC_TRACK_PRICE_DAILY, 1000), monthly: parseIntSafe(process.env.NEXT_PUBLIC_TRACK_PRICE_MONTHLY, 25000) };
}

async function sendWarning({ chatId, mediaType, title, singer, expiresAt }) {
  const token = String(process.env.TELEGRAM_BOT_TOKEN || '').trim();
  const cid = String(chatId || '').trim();
  if (!token || !cid || ['null', 'undefined', ''].includes(cid)) return false;
  const isVideo = mediaType === 'video';
  const name = [singer, title].filter(Boolean).join(' — ') || 'Материал';
  const expStr = new Date(expiresAt).toLocaleString('ru-RU', { timeZone: TZ });
  const { daily, monthly } = getTariffs(mediaType);
  const text = [
    '⚠️ <b>Истекает срок оплаченного размещения</b>',
    `📌 Тип: <b>${escHtml(isVideo ? 'видео / клип' : 'трек')}</b>`,
    `🎵 Материал: <b>${escHtml(name)}</b>`,
    `⏳ До: <b>${escHtml(expStr)}</b>`,
    `ℹ️ ${escHtml(isVideo ? 'Просмотр' : 'Прослушивание')} открыто всегда; после истечения контакты скроются, а доход от скачиваний пойдёт платформе.`,
    `💳 Продление: <b>${escHtml(daily.toLocaleString())} сум</b>/сут или <b>${escHtml(monthly.toLocaleString())} сум</b>/мес.`,
  ].join('\n');
  const ac = new AbortController();
  const tid = setTimeout(() => ac.abort(), 5000);
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chat_id: cid, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true } }), signal: ac.signal });
    return Boolean(res && res.ok);
  } catch { return false; }
  finally { clearTimeout(tid); }
}

async function processReminders({ Track, Video, User, nowMs, exemptIds, exemptObjIds }) {
  const slotKey = getSlotKey(nowMs);
  if (!slotKey) return { slotKey: null, tracks: 0, videos: 0 };
  const now = new Date(nowMs);
  const limit = new Date(nowMs + WARNING_WINDOW_MS);
  const query = { expiresAt: { $gt: now, $lte: limit }, expiryReminderSlotKey: { $ne: slotKey }, ...(exemptObjIds.length ? { authorId: { $nin: exemptObjIds }, userId: { $nin: exemptObjIds } } : {}) };
  const [cTracks, cVideos] = await Promise.all([Track.find(query).lean(), Video.find(query).lean()]);
  const uids = Array.from(new Set([...cTracks, ...cVideos].map(getAuthorId).filter((id) => mongoose.Types.ObjectId.isValid(id)))).map((id) => new mongoose.Types.ObjectId(id));
  const users = uids.length ? await User.find({ _id: { $in: uids } }).select('_id telegramChatId role isAdmin').lean() : [];
  const uMap = new Map(users.map((u) => [String(u._id), u]));

  let tracks = 0, videos = 0;
  for (const [list, type, Model] of [[cTracks, 'track', Track], [cVideos, 'video', Video]]) {
    for (const doc of list) {
      const aid = getAuthorId(doc);
      if (aid && exemptIds.has(aid)) continue;
      const u = uMap.get(aid);
      if (!u || u.role === 'admin' || u.isAdmin === true || !u.telegramChatId) continue;
      const ok = await sendWarning({ chatId: u.telegramChatId, mediaType: type, title: doc.title, singer: doc.singer, expiresAt: doc.expiresAt });
      if (ok) { await Model.updateOne({ _id: doc._id }, { $set: { expiryReminderSentAt: now, expiryReminderSlotKey: slotKey }, $inc: { expiryReminderCount: 1 } }); if (type === 'track') tracks += 1; else videos += 1; }
    }
  }
  console.log(`[Reminders ${slotKey}]: tracks=${tracks}, videos=${videos}`);
  return { slotKey, tracks, videos };
}

async function runCleanup() {
  try {
    if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI не найден в .env.local');
    await mongoose.connect(process.env.MONGODB_URI);
    const nowMs = Date.now();
    const now = new Date(nowMs);
    const unlimitedIds = getUnlimitedIds();
    const unlimitedObjIds = getUnlimitedObjIds();
    const getOrCreate = (name) => { try { return mongoose.model(name); } catch { return mongoose.model(name, new mongoose.Schema({}, { strict: false })); } };
    const [User, Track, Video] = [getOrCreate('User'), getOrCreate('Track'), getOrCreate('Video')];
    const admins = await User.find({ $or: [{ role: 'admin' }, { isAdmin: true }] }, { _id: 1 }).lean();
    const exemptObjIds = [...unlimitedObjIds, ...admins.map((u) => u._id).filter(Boolean)];
    const exemptIds = new Set([...unlimitedIds, ...admins.map((u) => String(u._id))]);

    await processReminders({ Track, Video, User, nowMs, exemptIds, exemptObjIds });

    const expiredQuery = {
      expiresAt: { $lte: now },
      status: { $ne: 'EXPIRED' },
      ...(exemptObjIds.length ? { authorId: { $nin: exemptObjIds }, userId: { $nin: exemptObjIds } } : {}),
    };
    const [uTracks, uVideos] = await Promise.all([
      Track.updateMany(expiredQuery, { $set: { status: 'EXPIRED', isPaidActive: false } }),
      Video.updateMany(expiredQuery, { $set: { status: 'EXPIRED', isPaidActive: false } }),
    ]);
    console.log(`[Cleanup EXPIRED]: tracks=${uTracks.modifiedCount}, videos=${uVideos.modifiedCount}`);
    await mongoose.disconnect();
    process.exit(0);
  } catch (err) {
    console.error('[Cleanup Error]:', err);
    process.exit(1);
  }
}

runCleanup();