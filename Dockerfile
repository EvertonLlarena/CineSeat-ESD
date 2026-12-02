# Shared image for every service. Select one with: --build-arg SERVICE=<name>
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages ./packages
COPY services ./services
COPY apps ./apps
RUN npm ci
RUN npm run build
RUN npm prune --omit=dev

FROM node:22-alpine
ARG SERVICE
ENV NODE_ENV=production SERVICE=${SERVICE}
WORKDIR /app
# Apply Alpine security fixes released after the base image was built, then drop the
# package managers: services only need the Node runtime.
RUN apk upgrade --no-cache \
  && rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /opt/yarn-*
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/packages ./packages
COPY --from=build /app/services ./services
# The gateway serves the web app's static build; no other service reads it.
COPY --from=build /app/apps/web/dist ./apps/web/dist
USER node
HEALTHCHECK --interval=5s --timeout=3s --start-period=10s --retries=10 \
  CMD wget -qO- "http://127.0.0.1:${PORT}/health" > /dev/null || exit 1
# The tracing bootstrap loads first; it stays idle unless OTEL_EXPORTER_OTLP_ENDPOINT is set.
CMD ["sh", "-c", "exec node --import @cineseat/service-kit/otel services/${SERVICE}/dist/index.js"]
