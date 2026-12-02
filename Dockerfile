FROM node:22-bookworm-slim

WORKDIR /app

COPY package.json package-lock.json ./
COPY frontend/package.json frontend/package.json
COPY backend/shared/package.json backend/shared/package.json
COPY backend/api/package.json backend/api/package.json
COPY backend/indexer/package.json backend/indexer/package.json
COPY backend/keepers/package.json backend/keepers/package.json

RUN npm ci

COPY backend/shared backend/shared
COPY backend/api backend/api
COPY backend/indexer backend/indexer
COPY backend/contracts/deployments backend/contracts/deployments
COPY scripts/host.mjs scripts/host.mjs

ENV NODE_ENV=production
ENV HOSTED=1
ENV API_HOST=0.0.0.0
ENV API_PORT=4000

EXPOSE 4000

CMD ["node", "scripts/host.mjs"]
