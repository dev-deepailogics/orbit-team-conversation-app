import type { FastifyInstance } from "fastify";
import { prisma, type NotificationType } from "@orbit/db";
import { SOCKET_EVENTS, type QaChangedEvent } from "@orbit/types";

// Tell every client in the workspace that a QA entity changed; open views
// refetch what they show. One generic event keeps the socket surface small.
export function emitQaChanged(
  fastify: FastifyInstance,
  workspaceId: string,
  event: QaChangedEvent,
) {
  fastify.io?.to(`workspace:${workspaceId}`).emit(SOCKET_EVENTS.QA_CHANGED, event);
}

// In-app notifications for QA events. Never throws.
export async function notifyUsers(
  fastify: FastifyInstance,
  args: {
    workspaceId: string;
    userIds: (string | null | undefined)[];
    exceptUserId?: string;
    type: NotificationType;
    title: string;
    body: string;
    linkUrl?: string;
  },
) {
  try {
    const ids = [...new Set(args.userIds.filter((id): id is string => !!id && id !== args.exceptUserId))];
    if (!ids.length) return;
    const created = await prisma.$transaction(
      ids.map((userId) =>
        prisma.notification.create({
          data: {
            userId,
            workspaceId: args.workspaceId,
            type: args.type,
            title: args.title,
            body: args.body,
            linkUrl: args.linkUrl,
          },
        }),
      ),
    );
    for (const n of created) {
      fastify.io?.to(`user:${n.userId}`).emit(SOCKET_EVENTS.NOTIFICATION_NEW, n);
    }
  } catch (err) {
    console.error("Failed to send QA notification:", err);
  }
}

// Users holding one of `roles` on the project (for approval requests etc.).
export async function projectUsersWithRoles(projectId: string, roles: ("MANAGER" | "QA_LEAD")[]) {
  const rows = await prisma.projectMemberRole.findMany({
    where: { projectId, role: { in: roles } },
    select: { userId: true },
  });
  return rows.map((r) => r.userId);
}
