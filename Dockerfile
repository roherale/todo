FROM node:26-trixie-slim@sha256:abe7e5a82b61a8ef67b315b85497c9e65173387ccf2f4a029248184b8e020be5 AS build
RUN npm i -g pnpm@10.34.9
WORKDIR /repo
COPY . .
RUN pnpm install --frozen-lockfile \
 && pnpm -r build \
 && pnpm --filter @todo/api deploy --legacy --prod /out \
 && rm -rf /out/src /out/test /out/tsconfig*.json /out/pnpm-lock.yaml \
 && cp -r packages/web/dist/web/browser /out/public

FROM gcr.io/distroless/nodejs26-debian13:nonroot@sha256:98f3e55809fbef854a14bbcfc7a83e70906ff818643b60ff1c997a1c9ff49ac9
ARG SOURCE_REPO=""
ARG REVISION=""
LABEL org.opencontainers.image.source=$SOURCE_REPO \
      org.opencontainers.image.revision=$REVISION
WORKDIR /app
COPY --from=build --chown=65532:65532 /out /app
ENV NODE_ENV=production \
    WEB_DIST_DIR=/app/public
CMD ["dist/main.js"]
