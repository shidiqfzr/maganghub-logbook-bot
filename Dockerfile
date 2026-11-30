# Stage 1: Build TypeScript
FROM node:22-bookworm-slim AS builder

WORKDIR /app

COPY package.json package-lock.json tsconfig.json ./
RUN npm ci

COPY src ./src
RUN npm run build

# Stage 2: Minimal production runtime with ONLY Chromium (no Firefox/WebKit)
FROM node:22-bookworm-slim AS runner

WORKDIR /app

ENV NODE_ENV=production \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    BROWSER_CHANNEL=chromium \
    HEADLESS=true \
    REQUIRE_TELEGRAM_LOCATION=true

COPY package.json package-lock.json ./
RUN npm ci --omit=dev \
    && npx playwright install --with-deps chromium \
    && rm -rf /var/lib/apt/lists/* /root/.npm /tmp/*

COPY --from=builder /app/dist ./dist

# Run as non-root user for container security on shared VPS
RUN mkdir -p /app/data \
    && chown -R node:node /app /ms-playwright

USER node

CMD ["node", "dist/index.js"]
