FROM node:24-bookworm-slim AS build
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY apps ./apps
RUN pnpm build:web && pnpm prune --prod

FROM node:24-bookworm-slim
WORKDIR /app
COPY --chown=node:node package.json LICENSE ./
COPY --chown=node:node --from=build /app/node_modules ./node_modules
COPY --chown=node:node --from=build /app/apps ./apps
COPY --chown=node:node fixtures ./fixtures
COPY --chown=node:node packages ./packages
RUN mkdir /data && chown node:node /data
ENV NODE_ENV=production REDPOLL_PORT=4173 REDPOLL_DATA_DIR=/data REDPOLL_PUBLIC_ORIGIN=http://127.0.0.1:4173
USER node
EXPOSE 4173
CMD ["node", "apps/runtime/server.ts"]
