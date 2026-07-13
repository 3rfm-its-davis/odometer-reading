import type { ActionFunctionArgs } from "@remix-run/node";
import { json } from "@remix-run/node";
import { requireAdminId } from "~/server/auth.server";
import { prisma } from "~/server/prisma.server";

export const action = async ({ request }: ActionFunctionArgs) => {
  await requireAdminId(request);
  const form = await request.formData();
  const id = form.get("id") as string | null;
  const notes = form.get("notes") as string | null;
  if (!id) return json({ error: "no id" }, 400);
  if (!notes) return json({ error: "no notes" }, 400);

  await prisma.post.update({
    where: { id },
    data: { notes: notes },
  });

  console.log("Updated notes for post ID:", id);

  return json({ success: true });
};
