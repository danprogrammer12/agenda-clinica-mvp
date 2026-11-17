# SALUTIS — imagen de la API (sirve también el frontend compilado).
# ESTADO: escrito, NO construido ni probado (no hay Docker en el equipo de desarrollo). Probar en staging.
#
#   docker build -t salutis .
#   docker run --env-file server/.env -p 4000:4000 salutis
#
# Las migraciones NO corren al arrancar: se ejecutan aparte con la credencial del dueño (docs/DESPLIEGUE.md).

FROM node:22-alpine AS web
WORKDIR /app/web
COPY web/package.json web/package-lock.json ./
ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
RUN npm ci
COPY web/ ./
RUN npm run build

FROM node:22-alpine AS api
WORKDIR /app/server
COPY server/package.json server/package-lock.json ./
RUN npm ci --omit=dev
COPY server/src ./src

FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY --from=api /app/server ./server
COPY --from=web /app/web/dist ./web/dist
USER node
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:4000/api/health/ready || exit 1
CMD ["node", "server/src/index.js"]
