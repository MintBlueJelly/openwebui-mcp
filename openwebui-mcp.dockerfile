# Version comes from release-please (.github/workflows/release.yml), which stamps package.json.
# Node runs the TypeScript sources directly (built-in type stripping) — there is no build step.
# Pinned by digest (multi-arch index); Dependabot keeps it current.
FROM docker.io/node:26-slim@sha256:193fe51b64e77981119c98c2002c9e32a70e2f006fb4d25068ce0558998917f0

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

# node:24-slim ships a `node` user at UID/GID 1000 with a real passwd entry.
USER 1000:1000
EXPOSE 8000
ENTRYPOINT ["node", "/app/src/main.ts"]
