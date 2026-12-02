import { NextRequest, NextResponse } from "next/server";
import { toFile } from "@imagekit/nodejs";
import { dbConnect } from "@/lib/mongoose";
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/auth.config";
import MarketplaceItem from "@/models/MarketplaceItem";
import User from "@/models/User";
import { getImageKitInstance } from "@/lib/imagekit";
export const dynamic = "force-dynamic";
export async function GET() {
  try {
    await dbConnect();
    const products = await MarketplaceItem.find({}).sort({ createdAt: -1 }).lean();
    return NextResponse.json({ success: true, products });
  } catch (error) {
    console.error("Error fetching marketplace items:", error);
    return NextResponse.json({ success: false, error: "Internal Server Error" }, { status: 500 });
  }
}
export async function POST(req: NextRequest) {
  try {
    await dbConnect();
    const session = await getServerSession(authOptions);
    if (!session || !session.user || !(session.user as any).id) {
      return NextResponse.json(
        { success: false, error: "Эълон бериш учун тизимга киришингиз керак." },
        { status: 401 }
      );
    }
    const userId = (session.user as any).id;
    const contentType = req.headers.get("content-type") || "";
    let title = "";
    let price = "";
    let currency = "сўм";
    let imageUrl = "";
    let category = "Мусиқа асбоблари";
    let city = "";
    let description = "";
    let phone = "";
    let telegram = "";
    if (contentType.includes("multipart/form-data")) {
      const formData = await req.formData();
      title = String(formData.get("title") || "").trim();
      price = String(formData.get("price") || "").trim();
      currency = String(formData.get("currency") || "сўм").trim();
      category = String(formData.get("category") || "Мусиқа асбоблари").trim();
      city = String(formData.get("city") || "").trim();
      description = String(formData.get("description") || "").trim();
      phone = String(formData.get("phone") || "").trim();
      telegram = String(formData.get("telegram") || "").trim();
      const imageEntry = formData.get("image");
      if (typeof imageEntry === "string") {
        imageUrl = imageEntry.trim();
      } else if (imageEntry && typeof imageEntry === "object" && "arrayBuffer" in imageEntry) {
        const fileObj = imageEntry as File;
        const arrayBuffer = await fileObj.arrayBuffer();
        const buffer = Buffer.from(arrayBuffer);
        const ik = getImageKitInstance();
        const uploadFile = await toFile(buffer, fileObj.name || "marketplace-item.webp");
        const uploaded: any = await ik.files.upload({
          file: uploadFile,
          fileName: fileObj.name || "marketplace-item.webp",
          folder: "/marketplace",
        });
        imageUrl = uploaded?.url || "";
      }
    } else {
      const body = await req.json();
      title = String(body.title || "").trim();
      price = String(body.price ?? "").trim();
      currency = String(body.currency || "сўм").trim();
      category = String(body.category || "Мусиқа асбоблари").trim();
      city = String(body.city || "").trim();
      description = String(body.description || "").trim();
      phone = String(body.phone || "").trim();
      telegram = String(body.telegram || "").trim();
      imageUrl = String(body.image || "").trim();
    }
    if (!title || !price || !imageUrl) {
      return NextResponse.json(
        { success: false, error: "Илтимос, сифатли сарлавҳа, нарх ва расмни киритинг." },
        { status: 400 }
      );
    }
    const user: any = await User.findById(userId).lean();
    const newProduct = await MarketplaceItem.create({
      title,
      price: Number(price),
      currency: currency || "сўм",
      image: imageUrl,
      category: category || "Мусиқа асбоблари",
      city: city || "Тошкент",
      description: description || "",
      seller: user?.username || session.user.name || "Фойдаланувчи",
      sellerId: userId,
      phone: phone || user?.phoneNumber || "",
      telegram: telegram || user?.telegram || "",
      createdAt: new Date(),
    });
    return NextResponse.json({ success: true, product: newProduct });
  } catch (error) {
    console.error("Error posting marketplace item:", error);
    return NextResponse.json({ success: false, error: "Internal Server Error" }, { status: 500 });
  }
}