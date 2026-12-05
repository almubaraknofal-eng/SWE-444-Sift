# syntax=docker/dockerfile:1
#
# Ingestion worker image (SFT-52, SFT-53). Railway builds this; so does the `worker-image` CI job.
# The build context is the REPOSITORY ROOT, because the worker imports packages/db and
# packages/schema:
#
#   docker build -f apps/ingest/Dockerfile -t sift-ingest .
#   docker run --rm sift-ingest node dist/browser-check.js
#
# The base image ships Chromium, Firefox and WebKit for Playwright 1.65.1 in /ms-playwright
# (PLAYWRIGHT_BROWSERS_PATH), plus every system library they need. Nothing is downloaded when the
# worker starts. The tag MUST equal the exact "playwright" version in apps/ingest/package.json;
# bump both together, or Playwright will look for a browser build the image does not contain.
FROM mcr.microsoft.com/playwright:v1.65.1-noble

# tini as PID 1: it forwards SIGTERM to node and reaps orphaned Chromium processes, which a bare
# `node` as PID 1 does not (Playwright's Docker guide recommends an init process for this reason).
RUN apt-get update \
  && apt-get install -y --no-install-recommends tini \
  && rm -rf /var/lib/apt/lists/*

# The image's Node (26) no longer bundles corepack, so install the pnpm version that
# package.json#packageManager pins directly.
RUN npm install -g pnpm@10.28.0 && npm cache clean --force

# Playwright never downloads browsers on install (it has no install script, and pnpm 10 would block
# one anyway); this makes that explicit. The browsers come from the base image.
ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 \
  PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
  CI=true

WORKDIR /app

# 1. Dependencies, from manifests only, so this layer is cached until a manifest or the lockfile
#    changes. Every workspace manifest is copied so the frozen lockfile matches the workspace, but
#    only the worker, its workspace packages (@sift/db, @sift/schema) and the root tooling
#    (TypeScript, @types/node) are installed. The web app's dependencies are not. The pnpm store
#    and Prisma's engine download cache are deleted afterwards: node_modules no longer needs them.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json apps/web/
COPY apps/ingest/package.json apps/ingest/
COPY packages/db/package.json packages/db/
COPY packages/schema/package.json packages/schema/
RUN pnpm install --frozen-lockfile --filter "@sift/ingest..." --filter sift \
  && rm -rf "$(pnpm store path)" /root/.cache

# 2. Source, then build in dependency order: @sift/schema, @sift/db (runs `prisma generate`, which
#    picks the engine for this image's OS, debian-openssl-3.0.x, as "native"), then @sift/ingest.
COPY tsconfig.base.json ./
COPY packages/schema packages/schema
COPY packages/db packages/db
COPY apps/ingest apps/ingest
RUN pnpm --filter "@sift/ingest..." run build && rm -rf /root/.cache

ENV NODE_ENV=production
# Non-root user created by the Playwright image. /ms-playwright is world-readable.
USER pwuser
WORKDIR /app/apps/ingest

# Start node directly, not through pnpm, so SIGTERM reaches the worker (Railway's Node.js SIGTERM
# guide). The worker never runs migrations: the web deploy does (docs/deploy.md).
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "dist/main.js"]
