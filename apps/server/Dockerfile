FROM node:24.24-alpine3.24 AS builder
# Prisma needs OpenSSL to pick and run its engine
RUN apk add --no-cache openssl

WORKDIR /app

# Copy package manifests
COPY package.json package-lock.json ./
COPY packages/types/package.json ./packages/types/
COPY packages/db/package.json ./packages/db/
COPY apps/server/package.json ./apps/server/

# Explicitly set NODE_ENV=development for the install step so devDependencies are never omitted
ENV NODE_ENV=development
RUN npm install --include=dev

# Copy source files
COPY packages/types ./packages/types
COPY packages/db ./packages/db
COPY apps/server ./apps/server

# Build packages
RUN npm run build --workspace=@orbit/types
RUN npm run generate --workspace=@orbit/db
RUN npm run build --workspace=@orbit/db
RUN npm run build --workspace=@orbit/server

FROM node:24.24-alpine3.24 AS runner
# su-exec: the entrypoint fixes upload-volume ownership as root, then runs the app as the unprivileged "node" user.
# apk upgrade applies Alpine security fixes newer than the base image (musl, zlib, openssl). Node 24 already ships
# npm 11 with current bundled tools (tar etc.), so npm is no longer pinned to 10.x here.
RUN apk upgrade --no-cache \
 && apk add --no-cache openssl su-exec ffmpeg \
 && npm cache clean --force
WORKDIR /app
ENV NODE_ENV=production
ENV UPLOAD_DIR=/data/uploads

COPY --from=builder /app ./
COPY apps/server/docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod +x /usr/local/bin/docker-entrypoint.sh \
 && mkdir -p /data/uploads \
 && chown -R node:node /data/uploads

EXPOSE 4000
# Lets Docker / the hosting platform detect a stuck server (SAST-010). /api/health is exempt from rate limiting.
# start-period covers the schema sync that runs on boot.
HEALTHCHECK --interval=30s --timeout=5s --start-period=90s --retries=3 \
  CMD wget -q -O /dev/null "http://127.0.0.1:${PORT:-4000}/api/health" || exit 1
# No USER here on purpose (SAST-FP-04): the entrypoint starts as root only to fix ownership of the uploads volume, then
# runs the app as the unprivileged "node" user via su-exec (see docker-entrypoint.sh).
# nosemgrep: dockerfile.security.missing-user-entrypoint.missing-user-entrypoint
ENTRYPOINT ["docker-entrypoint.sh"]
# Sync schema on boot; prisma refuses data-losing changes, so a destructive schema edit stops startup instead of dropping data
# nosemgrep: dockerfile.security.missing-user.missing-user
CMD ["sh", "-c", "npm run push --workspace=@orbit/db && npm run start --workspace=@orbit/server"]
