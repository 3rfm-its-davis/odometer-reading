import type { ActionFunctionArgs } from "@remix-run/node";
import { json } from "@remix-run/node";
import { requireAdminId } from "~/server/auth.server";
import { prisma } from "~/server/prisma.server";

export const action = async ({ request }: ActionFunctionArgs) => {
  await requireAdminId(request);
  const form = await request.formData();
  const downloadType = form.get("downloadType") as string | null;

  if (!downloadType) {
    return new Response("Download type is required", { status: 400 });
  }

  switch (downloadType) {
    case "posts":
      return getAllPosts();
    case "users":
      return getAllUsers();
    case "admins":
      return getAllAdmins();
    case "incentiveTables":
      return getAllIncentiveTables();
    case "invitations":
      return getAllInvitations();
    case "lastQualtricsResponseRetrievals":
      return getAllLastQualtricsResponseRetrievals();
    case "messages":
      return getAllMessages();
    case "participations":
      return getAllParticipations();
    case "postStatuses":
      return getAllPostStatuses();
    case "rejectionReasons":
      return getAllRejectionReasons();
    case "userStatuses":
      return getAllUserStatuses();
    default:
      return new Response("Invalid download type", { status: 400 });
  }
};

const getAllPosts = async () => {
  const posts = await prisma.post.findMany();
  return json(posts);
};

const getAllUsers = async () => {
  const users = await prisma.user.findMany();
  return json(users);
};

const getAllAdmins = async () => {
  const admins = await prisma.admin.findMany({
    select: {
      id: true,
      email: true,
    },
  });
  return json(admins);
};

const getAllIncentiveTables = async () => {
  const incentiveTables = await prisma.incentiveTable.findMany();
  return json(incentiveTables);
};

const getAllInvitations = async () => {
  const invitations = await prisma.invitation.findMany();
  return json(invitations);
};

const getAllLastQualtricsResponseRetrievals = async () => {
  const lastResponses = await prisma.lastQualtricsResponseRetrieval.findMany();
  return json(lastResponses);
};

const getAllMessages = async () => {
  const messages = await prisma.message.findMany();
  return json(messages);
};

const getAllParticipations = async () => {
  const participations = await prisma.participation.findMany();
  return json(participations);
};

const getAllPostStatuses = async () => {
  const postStatuses = await prisma.postStatus.findMany();
  return json(postStatuses);
};

const getAllRejectionReasons = async () => {
  const rejectionReasons = await prisma.rejectionReason.findMany();
  return json(rejectionReasons);
};

const getAllUserStatuses = async () => {
  const userStatuses = await prisma.userStatus.findMany();
  return json(userStatuses);
};
