# No-Agent Radar worker for Cloud Run Jobs. Build context = repository root (see cloudbuild.yaml).
FROM node:22-slim AS build
WORKDIR /src/mgsr-web
COPY mgsr-web/package.json mgsr-web/package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY mgsr-web/ ./
# One self-contained file. The three packages below stay external: native binary / data files / credentials.
RUN npx --yes esbuild@0.24.2 _no_agent_worker.ts --bundle --platform=node --format=cjs --target=node22 \
    --external:firebase-admin --external:impit --external:header-generator --outfile=/out/worker.js

FROM node:22-slim
WORKDIR /app
RUN echo '{"name":"no-agent-worker","private":true}' > package.json \
 && npm i --omit=dev --no-audit --no-fund firebase-admin@^13.6.1 impit@^0.13.1 header-generator@^2.1.82
COPY --from=build /out/worker.js ./worker.js
ENV NODE_ENV=production
# ENTRYPOINT + CMD so that `--args` on the Cloud Run job replaces only the arguments (deploy.sh sets them).
ENTRYPOINT ["node", "worker.js"]
CMD ["sweep", "--profiles=400", "--searches=60", "--minutes=45"]
