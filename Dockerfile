# Una sola imagen para todos los procesos del backend; el frontend compilado
# se sirve desde la API. La etapa "tools" suma el cliente de Docker y el
# frontend con dependencias, para make test, make demo y make chaos.

FROM node:22-alpine AS web
WORKDIR /app/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

FROM node:22-alpine AS app
WORKDIR /app/backend
COPY backend/package.json backend/package-lock.json ./
RUN npm ci
COPY backend/ ./
COPY --from=web /app/frontend/dist /app/frontend/dist
ENV STATIC_DIR=/app/frontend/dist NODE_ENV=production
CMD ["node", "--import", "tsx", "src/api/main.ts"]

FROM app AS tools
RUN apk add --no-cache docker-cli docker-cli-compose
COPY --from=web /app/frontend /app/frontend
