//src\lib\envConfig.ts
export type MediaKind = "track" | "video";

export interface MediaEnvTariffs {
  initialPrice: number;
  dailyPrice: number;
  monthlyPrice: number;
  downloadPrice: number;
}

export interface PaymentCardConfig {
  cardNumber: string;
  cardHolder: string;
  bankName: string;
}

export interface UploadLimitsConfig {
  maxTrackSizeMb: number;
  maxVideoSizeMb: number;
  videoDirectMp4MaxMb: number;
  ffmpegPreset: string;
  ffmpegThreads: string;
}

export interface PlatformEnvConfig {
  track: MediaEnvTariffs;
  video: MediaEnvTariffs;
  paymentCard: PaymentCardConfig;
  limits: UploadLimitsConfig;
  unlimitedUserIds: string[];
  adminUserIds: string[];
  adminReceiverId: string;
  adminTelegramChatId: string;
}

const TARIFF_KEYS: Record<MediaKind, Record<keyof MediaEnvTariffs, string>> = {
  track: {
    initialPrice: "NEXT_PUBLIC_TRACK_PRICE_INITIAL",
    dailyPrice: "NEXT_PUBLIC_TRACK_PRICE_DAILY",
    monthlyPrice: "NEXT_PUBLIC_TRACK_PRICE_MONTHLY",
    downloadPrice: "NEXT_PUBLIC_TRACK_DOWNLOAD_PRICE",
  },
  video: {
    initialPrice: "NEXT_PUBLIC_VIDEO_PRICE_INITIAL",
    dailyPrice: "NEXT_PUBLIC_VIDEO_PRICE_DAILY",
    monthlyPrice: "NEXT_PUBLIC_VIDEO_PRICE_MONTHLY",
    downloadPrice: "NEXT_PUBLIC_VIDEO_DOWNLOAD_PRICE",
  },
};

function readEnvString(key: string): string {
  return String(process.env[key] ?? "").trim();
}

function parseStrictNonNegativeInt(raw: string, key: string): number {
  if (!raw) {
    throw new Error(`[ENV_CONFIG] Missing required numeric env variable: ${key}`);
  }
  const normalized = raw.replace(/\s+/g, "");
  const num = Number(normalized);
  if (!Number.isFinite(num) || num < 0) {
    throw new Error(`[ENV_CONFIG] Invalid numeric env variable ${key}: "${raw}"`);
  }
  return Math.round(num);
}

function parseStrictPositiveInt(raw: string, key: string): number {
  const value = parseStrictNonNegativeInt(raw, key);
  if (value <= 0) {
    throw new Error(`[ENV_CONFIG] Env variable ${key} must be greater than 0, got: "${raw}"`);
  }
  return value;
}

function parseCsvIds(raw: string): string[] {
  if (!raw) return [];
  return Array.from(
    new Set(
      raw
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean)
    )
  );
}

export function getMediaEnvTariffs(mediaType: MediaKind): MediaEnvTariffs {
  const keys = TARIFF_KEYS[mediaType];
  return {
    initialPrice: parseStrictNonNegativeInt(readEnvString(keys.initialPrice), keys.initialPrice),
    dailyPrice: parseStrictNonNegativeInt(readEnvString(keys.dailyPrice), keys.dailyPrice),
    monthlyPrice: parseStrictNonNegativeInt(readEnvString(keys.monthlyPrice), keys.monthlyPrice),
    downloadPrice: parseStrictNonNegativeInt(readEnvString(keys.downloadPrice), keys.downloadPrice),
  };
}

export function getPaymentCardConfig(): PaymentCardConfig {
  const cardNumber = readEnvString("NEXT_PUBLIC_PAYMENT_CARD_NUMBER");
  const cardHolder = readEnvString("NEXT_PUBLIC_PAYMENT_CARD_HOLDER");
  const bankName = readEnvString("NEXT_PUBLIC_PAYMENT_BANK_NAME");

  if (!cardNumber) {
    throw new Error("[ENV_CONFIG] Missing NEXT_PUBLIC_PAYMENT_CARD_NUMBER");
  }
  if (!cardHolder) {
    throw new Error("[ENV_CONFIG] Missing NEXT_PUBLIC_PAYMENT_CARD_HOLDER");
  }

  return {
    cardNumber,
    cardHolder,
    bankName,
  };
}

export function getUploadLimitsConfig(): UploadLimitsConfig {
  const maxTrackRaw = readEnvString("MAX_TRACK_SIZE_MB");
  const maxVideoRaw = readEnvString("MAX_VIDEO_SIZE_MB");
  const directMp4Raw =
    readEnvString("VIDEO_DIRECT_MP4_MAX_MB") ||
    readEnvString("NEXT_PUBLIC_VIDEO_DIRECT_MP4_MAX_MB");

  const ffmpegPreset = readEnvString("FFMPEG_PRESET");
  const ffmpegThreads = readEnvString("FFMPEG_THREADS");

  if (!ffmpegPreset) {
    throw new Error("[ENV_CONFIG] Missing FFMPEG_PRESET");
  }
  if (!ffmpegThreads) {
    throw new Error("[ENV_CONFIG] Missing FFMPEG_THREADS");
  }

  return {
    maxTrackSizeMb: parseStrictPositiveInt(maxTrackRaw, "MAX_TRACK_SIZE_MB"),
    maxVideoSizeMb: parseStrictPositiveInt(maxVideoRaw, "MAX_VIDEO_SIZE_MB"),
    videoDirectMp4MaxMb: parseStrictPositiveInt(
      directMp4Raw,
      "VIDEO_DIRECT_MP4_MAX_MB"
    ),
    ffmpegPreset,
    ffmpegThreads,
  };
}

export function getUnlimitedUserIds(): string[] {
  return parseCsvIds(readEnvString("UNLIMITED_USER_IDS"));
}

export function getUnlimitedUserIdSet(): Set<string> {
  return new Set(getUnlimitedUserIds());
}

export function getAdminUserIds(): string[] {
  return parseCsvIds(readEnvString("ADMIN_USER_IDS"));
}

export function getPlatformEnvConfig(): PlatformEnvConfig {
  return {
    track: getMediaEnvTariffs("track"),
    video: getMediaEnvTariffs("video"),
    paymentCard: getPaymentCardConfig(),
    limits: getUploadLimitsConfig(),
    unlimitedUserIds: getUnlimitedUserIds(),
    adminUserIds: getAdminUserIds(),
    adminReceiverId: readEnvString("ADMIN_RECEIVER_ID"),
    adminTelegramChatId: readEnvString("ADMIN_TELEGRAM_CHAT_ID"),
  };
}

export function getPublicTariffsSnapshot() {
  return {
    track: getMediaEnvTariffs("track"),
    video: getMediaEnvTariffs("video"),
    paymentCard: getPaymentCardConfig(),
    videoDirectMp4MaxMb: parseStrictPositiveInt(
      readEnvString("NEXT_PUBLIC_VIDEO_DIRECT_MP4_MAX_MB") ||
        readEnvString("VIDEO_DIRECT_MP4_MAX_MB"),
      "NEXT_PUBLIC_VIDEO_DIRECT_MP4_MAX_MB"
    ),
  };
}