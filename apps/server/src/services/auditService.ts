import { prisma, Prisma, type AuditAction, type AuditEntity } from "@orbit/db";

const toJson = (v: unknown): unknown =>
  v instanceof Date ? v.toISOString() : v === undefined ? null : v;

// Field-level diff of the keys present in `patch` against `before`.
export function diffFields(
  before: Record<string, any>,
  patch: Record<string, any>,
): Record<string, { from: unknown; to: unknown }> | null {
  const changes: Record<string, { from: unknown; to: unknown }> = {};
  for (const [key, to] of Object.entries(patch)) {
    if (to === undefined) continue;
    const from = before[key];
    if (JSON.stringify(toJson(from)) !== JSON.stringify(toJson(to))) {
      changes[key] = { from: toJson(from), to: toJson(to) };
    }
  }
  return Object.keys(changes).length ? changes : null;
}

// Append-only audit entry. Never throws: history must not fail the action.
// Call after the change is committed (not inside a transaction: a failed
// insert there would abort the whole transaction).
export async function audit(entry: {
  projectId: string;
  entityType: AuditEntity;
  entityId: string;
  actorId: string | null;
  action: AuditAction;
  changes?: Record<string, unknown> | null;
}) {
  try {
    await prisma.qaAuditLog.create({
      data: {
        ...entry,
        changes: (entry.changes ?? undefined) as Prisma.InputJsonValue | undefined,
      },
    });
  } catch (err) {
    console.error("Failed to write audit log:", err);
  }
}
