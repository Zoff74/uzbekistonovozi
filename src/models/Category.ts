import mongoose, { Schema, Document } from "mongoose";
export interface ICategory extends Document {
  _id: mongoose.Types.ObjectId;
  name: string;
  slug?: string;
  icon?: string;
  createdAt: Date;
}
export function slugifyCategory(value: string): string {
  return String(value || "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9а-яўғқҳҷӯӣқçğşîâû]+/g, "-")
    .replace(/^-+|-+$/g, "");
}
const CategorySchema = new Schema<ICategory>(
  {
    name: { type: String, required: true, unique: true },
    slug: { type: String, index: true },
    icon: { type: String, default: "Music" },
  },
  {
    timestamps: true,
    collection: "categories",
  }
);
CategorySchema.pre("save", function (next) {
  if (!this.slug && this.name) {
    this.slug = slugifyCategory(this.name);
  }
  next();
});
if (mongoose.models.Category) {
  delete mongoose.models.Category;
}
const Category = mongoose.model<ICategory>("Category", CategorySchema);
export default Category;