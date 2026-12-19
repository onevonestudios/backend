# Stage 1: Dependencies (full install for nest/prisma build)
FROM oven/bun:1-alpine AS deps
WORKDIR /app

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

# Stage 2: Build
FROM oven/bun:1-alpine AS builder
WORKDIR /app

COPY --from=deps /app/node_modules ./node_modules
COPY . .

RUN bun prisma generate
RUN bun run build

# Stage 3: Production-only node_modules (keeps the runtime image off the full
# jest/eslint/typescript tree that filled the builder layer).
FROM oven/bun:1-alpine AS prod-deps
WORKDIR /app

COPY package.json bun.lock ./
COPY prisma ./prisma
RUN bun install --production --frozen-lockfile \
  && bunx prisma generate

# Stage 4: Production
FROM oven/bun:1-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production
# Default matches config.schema FFMPEG_PATH; override in compose if needed.
ENV FFMPEG_PATH=/usr/local/bin/ffmpeg

# Static ffmpeg (~one binary). The Alpine ffmpeg package pulls OpenEXR
# and other codec libs and often fills small Docker hosts on export.
COPY --from=mwader/static-ffmpeg:7.1 /ffmpeg /usr/local/bin/ffmpeg
RUN apk add --no-cache yt-dlp

RUN addgroup --system --gid 1001 nodejs \
  && adduser --system --uid 1001 nestjs

COPY --from=prod-deps --chown=nestjs:nodejs /app/node_modules ./node_modules
COPY --from=builder --chown=nestjs:nodejs /app/dist ./dist
COPY --from=builder --chown=nestjs:nodejs /app/package.json ./package.json
COPY --from=builder --chown=nestjs:nodejs /app/prisma ./prisma
COPY --from=builder --chown=nestjs:nodejs /app/src/common/email/templates ./dist/common/email/templates

COPY --chown=nestjs:nodejs docker-entrypoint.sh /app/docker-entrypoint.sh
RUN chmod +x /app/docker-entrypoint.sh

USER nestjs

EXPOSE 3000

ENTRYPOINT ["/app/docker-entrypoint.sh"]
CMD ["bun", "dist/main.js"]
