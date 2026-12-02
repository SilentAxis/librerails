# SPDX-License-Identifier: AGPL-3.0-or-later
# ---- build stage ------------------------------------------------------------
FROM node:20-alpine AS build
WORKDIR /app

# Install deps first (better layer caching).
COPY package.json package-lock.json* ./
COPY tsconfig.base.json tsconfig.json ./
COPY packages ./packages
RUN npm install

# Build the TS libraries + the web client.
RUN npm run build

# Place the built web client where the server serves static files from.
RUN mkdir -p packages/server/dist/public \
 && cp -r packages/web/dist/* packages/server/dist/public/

# ---- runtime stage ----------------------------------------------------------
FROM node:20-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=8080

COPY --from=build /app/package.json ./package.json
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/packages ./packages

EXPOSE 8080
CMD ["node", "packages/server/dist/index.js"]
