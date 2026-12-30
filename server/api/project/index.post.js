import { defineEventHandler, createError } from "h3";
import { computePolicy } from "~~/app/utils/computePolicy";
import { assertServerProcessingAllowed } from "~~/server/utils/browserOnly";
import { assertExpectedProjectOwner } from "~~/server/utils/projectOwner";

import { DOMAINS } from "~~/server/core/domains";
import { createLocalProject, createProjectWithFiles } from "~~/server/core/project/service";

export default defineEventHandler(async (event) => {
  assertExpectedProjectOwner(event);
  const userId = event.context?.auth?.userId;
  if (!userId) {
    throw createError({ statusCode: 401, message: "Unauthorized" });
  }

  // J-090 : création d'un projet « 100 % privé » (JSON, SANS fichiers —
  // l'import se fait côté navigateur ensuite). Flag-gated : tant que
  // l'import client n'est pas vérifié en prod, la voie reste fermée.
  const contentType = getHeader(event, "content-type") || "";
  if (contentType.includes("application/json")) {
    const body = await readBody(event);
    if (body?.local === true) {
      const config = useRuntimeConfig(event);
      if (!computePolicy(config.public).localImport) {
        throw createError({ statusCode: 404, message: "Not found" });
      }
      // Lot E4-d : plus d'interrupteur « Import avancé » — le dépôt est
      // l'import ordinaire, l'échelle et l'éclatement se demandent sur la
      // fiche après import (PATCH /api/files/:slug/scale, POST …/explode).
      if (body.copyFrom !== undefined) {
        if (!computePolicy(config.public).browserOnly || typeof body.copyFrom !== 'string') {
          throw createError({ statusCode: 404, message: "Not found" });
        }
        return await createLocalProject(DOMAINS.bin, userId, body.copyFrom);
      }
      return await createLocalProject(DOMAINS.bin, userId);
    }
  }

  assertServerProcessingAllowed(event);
  return await createProjectWithFiles(DOMAINS.bin, event, userId);
});
