import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { prisma, type AuditEntity } from "@orbit/db";
import type { QaEntity } from "@orbit/types";
import { requireProject, type ProjectAccess, type ProjectAction } from "./projectAccess.js";
import { audit, diffFields } from "../services/auditService.js";
import { emitQaChanged } from "../services/qaNotify.js";

// ---- shared zod helpers ----
export const id = z.string().min(1).max(128);
export const optionalDate = z
  .preprocess((v) => (v === "" ? null : v), z.coerce.date().nullable())
  .optional();
export const optionalText = (max = 10000) => z.string().max(max).nullable().optional();

export function parse<T extends z.ZodTypeAny>(schema: T, body: unknown):
  | { data: z.infer<T> }
  | { error: string } {
  const r = schema.safeParse(body ?? {});
  return r.success ? { data: r.data } : { error: `${r.error.errors[0].path.join(".")}: ${r.error.errors[0].message}`.replace(/^: /, "") };
}

export const userId = (request: any) => (request.user as { id: string }).id;
export const auth = (fastify: FastifyInstance) => ({ preHandler: [fastify.authenticate] });

type CrudModel = "sprint" | "release" | "testFolder" | "testSuite";

interface CrudConfig<C extends z.ZodTypeAny, U extends z.ZodTypeAny> {
  path: string; // e.g. "/:projectId/sprints"
  model: CrudModel;
  entity: AuditEntity;
  qaEntity: QaEntity;
  write: ProjectAction; // create/update
  remove?: ProjectAction; // delete (default: same as write)
  create: C;
  update: U;
  orderBy?: unknown;
  include?: unknown;
  // Extra validation; return an error message to reject with 400.
  validate?: (data: any, access: ProjectAccess, existing?: any) => Promise<string | null>;
  // Fields added on create (e.g. createdById).
  createExtra?: (access: ProjectAccess) => Record<string, unknown>;
}

// List / create / update / delete for project-scoped QA records. Every write
// is access-checked, audited and broadcast, so each entity gets that for free.
export function registerCrud<C extends z.ZodTypeAny, U extends z.ZodTypeAny>(
  fastify: FastifyInstance,
  cfg: CrudConfig<C, U>,
) {
  const delegate = () => (prisma as any)[cfg.model];
  const changed = (access: ProjectAccess, recordId: string) =>
    emitQaChanged(fastify, access.project.workspaceId, {
      projectId: access.project.id,
      entity: cfg.qaEntity,
      id: recordId,
    });

  fastify.get(cfg.path, auth(fastify), async (request, reply) => {
    const access = await requireProject(request, reply, "view");
    if (!access) return;
    return delegate().findMany({
      where: { projectId: access.project.id },
      orderBy: cfg.orderBy ?? { createdAt: "desc" },
      include: cfg.include,
    });
  });

  fastify.post(cfg.path, auth(fastify), async (request, reply) => {
    const access = await requireProject(request, reply, cfg.write);
    if (!access) return;
    const parsed = parse(cfg.create, request.body);
    if ("error" in parsed) return reply.status(400).send({ error: parsed.error });
    const err = await cfg.validate?.(parsed.data, access);
    if (err) return reply.status(400).send({ error: err });

    const record = await delegate().create({
      data: { ...parsed.data, ...cfg.createExtra?.(access), projectId: access.project.id },
      include: cfg.include,
    });
    await audit({ projectId: access.project.id, entityType: cfg.entity, entityId: record.id, actorId: access.userId, action: "CREATED" });
    changed(access, record.id);
    return reply.status(201).send(record);
  });

  fastify.patch(`${cfg.path}/:id`, auth(fastify), async (request, reply) => {
    const access = await requireProject(request, reply, cfg.write);
    if (!access) return;
    const { id: recordId } = request.params as { id: string };
    const existing = await delegate().findFirst({ where: { id: recordId, projectId: access.project.id } });
    if (!existing) return reply.status(404).send({ error: "Not found" });
    const parsed = parse(cfg.update, request.body);
    if ("error" in parsed) return reply.status(400).send({ error: parsed.error });
    const err = await cfg.validate?.(parsed.data, access, existing);
    if (err) return reply.status(400).send({ error: err });

    const record = await delegate().update({ where: { id: recordId }, data: parsed.data, include: cfg.include });
    const changes = diffFields(existing, parsed.data as Record<string, unknown>);
    if (changes) {
      await audit({
        projectId: access.project.id,
        entityType: cfg.entity,
        entityId: recordId,
        actorId: access.userId,
        action: "status" in changes ? "STATUS_CHANGED" : "UPDATED",
        changes,
      });
    }
    changed(access, recordId);
    return record;
  });

  fastify.delete(`${cfg.path}/:id`, auth(fastify), async (request, reply) => {
    const access = await requireProject(request, reply, cfg.remove ?? cfg.write);
    if (!access) return;
    const { id: recordId } = request.params as { id: string };
    const { count } = await delegate().deleteMany({ where: { id: recordId, projectId: access.project.id } });
    if (!count) return reply.status(404).send({ error: "Not found" });
    await audit({ projectId: access.project.id, entityType: cfg.entity, entityId: recordId, actorId: access.userId, action: "DELETED" });
    changed(access, recordId);
    return { success: true };
  });
}
