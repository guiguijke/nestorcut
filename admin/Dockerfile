# NestorCut Admin panel — separate Nuxt app sharing the same DB as the main app.
#
# Same multi-stage layout as the main app's Dockerfile, but builds from the
# admin sources and the common metrics module. The built image is published as
# ghcr.io/guiguijke/nest2d-admin:latest by the CI workflow.

ARG NODE_VERSION=24.11.0

FROM node:${NODE_VERSION}-slim AS base

RUN apt-get update && apt-get install -y --no-install-recommends curl \
    && rm -rf /var/lib/apt/lists/*

ARG PORT=3000

WORKDIR /src

FROM base AS build

WORKDIR /src/admin
COPY --link admin/package.json admin/package-lock.json ./
RUN npm ci

COPY --link admin/nuxt.config.ts admin/tailwind.config.js admin/tsconfig.json ./
COPY --link admin/app/ ./app/
COPY --link admin/public/ ./public/
COPY --link admin/server/ ./server/
COPY --link shared/metrics/queueTimes.js /src/shared/metrics/queueTimes.js
COPY --link shared/constants/demo.constants.js /src/shared/constants/demo.constants.js

RUN npm run build

FROM base

ENV PORT=$PORT
ENV NODE_ENV=production
ENV HOST=0.0.0.0

COPY --from=build /src/admin/.output /src/.output

EXPOSE 3000
CMD ["node", ".output/server/index.mjs"]
