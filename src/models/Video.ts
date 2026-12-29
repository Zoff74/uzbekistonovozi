import { Schema, model, models, Document, Types } from "mongoose";
import { IUser } from "./User";

export type MediaAccessMode = "promo" | "paid_download";

export interface IVideo extends Document {
  title: string;
  singer: string;
  genre?: string;
  duration?: string;
  durationSec?: number;
  accessMode: MediaAccessMode;
  previewPercent: number;
  previewFileId?: string | null;
  previewMessageId?: number;
  downloadPrice?: number;
  telegramUrl: string;
  telegramFileId?: string;
  telegramMessageId?: number;
  videoUrl?: string;
  cover: string;
  coverFileId?: string;
  fileSize?: number;
  views: number;
  downloadsCount: number;
  likes: Types.ObjectId[] | IUser[];
  authorId: Types.ObjectId | IUser;
  categoryId?: Types.ObjectId | null;
  status: "ACTIVE" | "FROZEN" | "EXPIRED" | "PENDING_PAYMENT";
  expiresAt?: Date | null;
  isPaid: boolean;
  isPaidActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const VideoSchema = new Schema<IVideo>(
  {
    title: { type: String, required: true, trim: true, maxlength: 150 },
    singer: { type: String, required: true, trim: true },
    genre: { type: String, required: false, default: "Clip", trim: true },
    duration: { type: String, required: false, default: "0:00" },
    durationSec: { type: Number, required: false, default: 0, min: 0 },

    accessMode: {
      type: String,
      enum: ["promo", "paid_download"],
      default: "promo",
      required: true,
      index: true,
    },
    previewPercent: {
      type: Number,
      required: true,
      default: 75,
      min: 20,
      max: 90,
    },
    previewFileId: { type: String, required: false, default: null },
    previewMessageId: { type: Number, required: false },

    downloadPrice: { type: Number, required: false, default: 10000, min: 0 },
    telegramUrl: { type: String, required: true, trim: true },
    telegramFileId: { type: String, required: false, default: "" },
    telegramMessageId: { type: Number, required: false },
    videoUrl: { type: String, required: false, default: "" },
    cover: { type: String, required: true, default: "/default-cover.webp" },
    coverFileId: { type: String, required: false },
    fileSize: { type: Number, required: false, default: 0, min: 0 },
    views: { type: Number, default: 0, min: 0, required: true },
    downloadsCount: { type: Number, default: 0, min: 0, required: true },
    likes: [
      {
        type: Schema.Types.ObjectId,
        ref: "User",
      },
    ],
    authorId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    categoryId: {
      type: Schema.Types.ObjectId,
      ref: "Category",
      required: false,
      default: null,
      index: true,
    },
    status: {
      type: String,
      enum: ["ACTIVE", "FROZEN", "EXPIRED", "PENDING_PAYMENT"],
      default: "ACTIVE",
      required: true,
      index: true,
    },
    expiresAt: {
      type: Date,
      required: false,
      default: () => new Date(Date.now() + 24 * 60 * 60 * 1000),
    },
    isPaid: {
      type: Boolean,
      default: false,
      required: true,
    },
    isPaidActive: {
      type: Boolean,
      default: false,
      required: true,
    },
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
  }
);

VideoSchema.index({ createdAt: -1 });
VideoSchema.index({ views: -1 });

VideoSchema.virtual("id").get(function () {
  return this._id.toString();
});

VideoSchema.virtual("author", {
  ref: "User",
  localField: "authorId",
  foreignField: "_id",
  justOne: true,
});

export const Video = models.Video || model<IVideo>("Video", VideoSchema);