import type { FastifyPluginAsync } from "fastify";
import { projectQaRoutes } from "./projectQa.js";
import { testCaseRoutes } from "./testCases.js";
import { executionRoutes } from "./execution.js";
import { reportRoutes } from "./reports.js";

// QA / testing module, mounted under /api/projects next to the board routes.
// Every route is scoped to /:projectId and guarded by the project role.
export const qaRoutes: FastifyPluginAsync = async (fastify) => {
  await projectQaRoutes(fastify);
  await testCaseRoutes(fastify);
  await executionRoutes(fastify);
  await reportRoutes(fastify);
};
