FROM node:24-bookworm-slim
WORKDIR /app
RUN npm install --global pnpm@12.6.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/canvas-api/package.json apps/canvas-api/
COPY packages/shared/package.json packages/shared/
COPY packages/model-runtime/package.json packages/model-runtime/
RUN --mount=type=cache,target=/pnpm/store pnpm --filter @infinite-canvas/canvas-api... install --prod --frozen-lockfile --ignore-scripts --store-dir=/pnpm/store
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
COPY packages/shared/src packages/shared/src
COPY packages/model-runtime/src packages/model-runtime/src
COPY apps/canvas-api/src apps/canvas-api/src
WORKDIR /app/apps/canvas-api
RUN install -d -m 0700 -o node -g node /var/lib/wayvia/pending-media
USER node
CMD ["node", "--import", "tsx", "src/main.ts"]
