import { DOMAINS } from "~~/server/core/domains";
import { listProjects } from "~~/server/core/project/service";
import { browserDemo } from "~~/server/core/project/browserDemo";
import { computePolicy } from "~~/app/utils/computePolicy";
import { assertExpectedProjectOwner } from "~~/server/utils/projectOwner";

export default defineEventHandler(async (event) => {
  assertExpectedProjectOwner(event);
  const userId = event.context?.auth?.userId || "anonymous";

  const list = await listProjects(DOMAINS.bin, userId);
  if (event.context?.auth?.userId && computePolicy(useRuntimeConfig(event).public).browserOnly) {
    const results = list.queueList.filter(job => job.projectSlug === browserDemo.slug).length;
    list.projects = [{ ...browserDemo, results }, ...list.projects.filter(p => !p.isDemo)];
  }
  return list;
});
