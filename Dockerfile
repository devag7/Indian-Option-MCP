# Runs the server over stdio. Used by Glama and other registries to build,
# inspect and score the server; also works for `docker run -i`.
FROM node:22-bookworm-slim AS builder
WORKDIR /app
RUN npm install -g pnpm@10.34.9
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY tsconfig.json ./
COPY src/ ./src/
RUN pnpm run build

FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production DATA_PROVIDER=nse LOG_LEVEL=info
COPY --from=builder /app/dist/bundle.mjs ./dist/bundle.mjs
COPY package.json LICENSE README.md ./
USER node
ENTRYPOINT ["node", "dist/bundle.mjs"]
