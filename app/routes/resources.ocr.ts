import type { ActionFunctionArgs } from "@remix-run/node";
import { json } from "@remix-run/node";
import { requireAdminId } from "~/server/auth.server";
import { analyzeImage } from "~/server/vision.server";

export const action = async ({ request }: ActionFunctionArgs) => {
  await requireAdminId(request);
  const form = await request.formData();
  const url = form.get("url") as string | null;
  if (!url) return json({ error: "no url" }, 400);

  console.log("Received url for OCR:", url);

  const response = await fetch(url);
  const buffer = Buffer.from(await response.arrayBuffer());
  const result = await analyzeImage(buffer);

  console.log("OCR result:", result);
  return json(result);
};
