import { DOMAINS } from "~~/server/core/domains";
import { getProjectFiles } from "~~/server/core/project/service";
import { browserDemo } from "~~/server/core/project/browserDemo";
import { computePolicy } from "~~/app/utils/computePolicy";

export default defineEventHandler(async (event) => {
  const userId = event.context?.auth?.userId;

  if (!userId) {
    throw createError({ statusCode: 401, message: "Unauthorized" });
  }

  const slug = getRouterParam(event, "slug");
  if (slug === browserDemo.slug && computePolicy(useRuntimeConfig(event).public).browserOnly) {
    return { ...browserDemo, files: [] };
  }

  return await getProjectFiles(DOMAINS.bin, userId, slug);
});
