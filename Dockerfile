# syntax=docker/dockerfile:1
# One image: Go server + static SvelteKit build. No ROMs or game assets are ever included.

FROM node:22-alpine AS web
WORKDIR /src
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json apps/web/
COPY packages/mgba-wasm/package.json packages/mgba-wasm/
RUN pnpm install --frozen-lockfile --filter web...
COPY packages/mgba-wasm/dist packages/mgba-wasm/dist
COPY apps/web apps/web
RUN pnpm --filter web build

FROM golang:1.26-alpine AS server
WORKDIR /src
COPY apps/server/go.mod ./
COPY apps/server ./
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/server ./cmd/server

FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=server /out/server /app/server
COPY --from=web /src/apps/web/build /app/web
ENV WEB_DIR=/app/web PORT=8080
EXPOSE 8080
USER nonroot
ENTRYPOINT ["/app/server"]
