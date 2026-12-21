FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY tsconfig.json ./
COPY src/ src/
COPY admin/ admin/
RUN npm run build && npm run typecheck:admin && npm prune --omit=dev --no-audit --no-fund

# Only the read-only Graph pilot runs here. No demo users or browser worker.
FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production SOPPIYA_MODE=graph PORT=4317
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/public ./public
USER node
EXPOSE 4317
HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD ["node","dist/health.js"]
CMD ["node","dist/index.js"]
