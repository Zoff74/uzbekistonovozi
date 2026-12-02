import { NextResponse } from "next/server";
import { dbConnect } from "@/lib/mongoose";
import Category, { slugifyCategory } from "@/models/Category";
export const dynamic = "force-dynamic";
export async function GET() {
  try {
    await dbConnect();
    const categories = await Category.find({}).lean();
    const formattedCategories = categories.map((cat: any) => ({
      _id: cat._id.toString(),
      name: cat.name,
      slug: cat.slug || slugifyCategory(cat.name),
      icon: cat.icon || "Music",
    }));
    return NextResponse.json(formattedCategories);
  } catch (error) {
    console.error("Категориялар рўйхатини олишда хатолик:", error);
    return NextResponse.json({ error: "Сервер хатолиги" }, { status: 500 });
  }
}