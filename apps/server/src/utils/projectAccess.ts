import type { FastifyReply, FastifyRequest } from "fastify";
import { prisma, type Project, type ProjectRole } from "@orbit/db";

// What a role may do inside a project.
//   view    – read everything
//   write   – create/edit tickets & test cases, execute runs, raise bugs, comment
//   qa      – manage suites, plans, cycles, gates, assign testers, delete QA items
//   manage  – project settings, members & roles, delete project, approve releases
export type ProjectAction = "view" | "write" | "qa" | "manage";

const ALLOWED: Record<ProjectAction, ProjectRole[]> = {
  view: ["MANAGER", "QA_LEAD", "TESTER", "DEVELOPER", "VIEWER"],
  write: ["MANAGER", "QA_LEAD", "TESTER", "DEVELOPER"],
  qa: ["MANAGER", "QA_LEAD"],
  manage: ["MANAGER"],
};

export const roleCan = (role: ProjectRole | null, action: ProjectAction) =>
  !!role && ALLOWED[action].includes(role);

export interface ProjectAccess {
  project: Project;
  userId: string;
  role: ProjectRole | null;
  isWorkspaceAdmin: boolean;
}

// Legacy membership lives in Project.assignedEmployees / selectedManagers JSON,
// matched by uid or (for imported data) name. Kept as a fallback so nobody
// loses access before every project is moved to ProjectMemberRole.
function legacyRole(
  project: Pick<Project, "assignedEmployees" | "selectedManagers">,
  userId: string,
  userName: string,
): ProjectRole | null {
  const matches = (list: unknown) =>
    Array.isArray(list) &&
    list.some((e: any) => {
      if (!e) return false;
      if (typeof e === "string") return e.toLowerCase() === userName;
      if (e.uid && e.uid === userId) return true;
      return !!e.name && e.name.toLowerCase() === userName;
    });
  if (matches(project.selectedManagers)) return "MANAGER";
  if (matches(project.assignedEmployees)) return "DEVELOPER";
  return null;
}

// Effective role of a user in a project, or null when they have no access.
// Workspace owners/admins and the project creator act as MANAGER.
export async function getProjectAccess(
  projectOrId: string | Project,
  userId: string,
): Promise<ProjectAccess | { error: string; status: number }> {
  const project =
    typeof projectOrId === "string"
      ? await prisma.project.findUnique({ where: { id: projectOrId } })
      : projectOrId;
  if (!project) return { status: 404, error: "Project not found" };

  const [membership, memberRole] = await Promise.all([
    prisma.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId: project.workspaceId, userId } },
      select: {
        role: true,
        user: { select: { systemRole: true, displayName: true, username: true } },
      },
    }),
    prisma.projectMemberRole.findUnique({
      where: { projectId_userId: { projectId: project.id, userId } },
      select: { role: true },
    }),
  ]);
  if (!membership) {
    return { status: 403, error: "You are not a member of this workspace" };
  }

  const isWorkspaceAdmin =
    membership.role === "OWNER" ||
    membership.role === "ADMIN" ||
    membership.user.systemRole === "SUPER_ADMIN" ||
    membership.user.systemRole === "WORKSPACE_ADMIN";

  let role: ProjectRole | null = memberRole?.role ?? null;
  if (isWorkspaceAdmin || project.createdById === userId) role = "MANAGER";
  if (!role) {
    const name = (membership.user.displayName || membership.user.username || "").toLowerCase();
    role = legacyRole(project, userId, name);
  }

  return { project, userId, role, isWorkspaceAdmin };
}

// Route guard: sends 403/404 and returns null when the user may not perform
// `action` on the project in the :projectId param (or the given id).
export async function requireProject(
  request: FastifyRequest,
  reply: FastifyReply,
  action: ProjectAction,
  projectId?: string,
): Promise<ProjectAccess | null> {
  const userId = (request.user as { id: string }).id;
  const id = projectId ?? (request.params as { projectId: string }).projectId;
  const access = await getProjectAccess(id, userId);
  if ("error" in access) {
    reply.status(access.status).send({ error: access.error });
    return null;
  }
  if (!access.role) {
    reply.status(403).send({ error: "You are not assigned to this project" });
    return null;
  }
  if (!roleCan(access.role, action)) {
    reply.status(403).send({ error: "Your project role does not allow this action" });
    return null;
  }
  return access;
}

// Project ids the user can see without loading each project's access.
export async function visibleProjectIds(userId: string): Promise<Set<string>> {
  const rows = await prisma.projectMemberRole.findMany({
    where: { userId },
    select: { projectId: true },
  });
  return new Set(rows.map((r) => r.projectId));
}

export { legacyRole };
