# Version comes from release-please (.github/workflows/release.yml), which stamps package.json.
# Node runs the TypeScript sources directly (built-in type stripping) — there is no build step.
# Pinned by digest (multi-arch index); Dependabot keeps it current.
FROM docker.io/node:24-slim@sha256:d6aa754f16b3197301076f047b5def2f02ea1dbbc2ca920407d46d7ec7f87b20

WORKDIR /app
COPY package.json package-lock.json /app/
RUN npm ci --omit=dev --ignore-scripts && rm -rf /root/.npm
COPY LICENSE /app/
COPY src /app/src

# Stateless serving builds a server per request, so memory swings with load. The heap cap keeps V8
# collecting before the container limit; keep that limit about 1.5× the cap (e.g. 512 MiB).
ENV NODE_ENV=production \
    NODE_OPTIONS=--max-old-space-size=320 \
    PORT=8000

# The Node base image ships a `node` user at UID/GID 1000 with a real passwd entry.
USER 1000:1000
EXPOSE 8000
ENTRYPOINT ["node", "/app/src/main.ts"]
