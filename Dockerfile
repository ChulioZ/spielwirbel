# syntax=docker/dockerfile:1

# Production container for Spieleabend — a small, host-agnostic runtime configured
# entirely via env (PORT, DATA_DIR, DATABASE_URL, S3_*, AUTH_*, …; see .env.example).
# TLS is NOT handled here: it terminates at the reverse proxy / platform in front
# of this container (set TRUST_PROXY there so the rate limiter keys on the real
# client IP) — see issue #156. Persistence and uploads live on a mounted /data
# volume unless DATABASE_URL / S3_BUCKET point them elsewhere.

# Both stages pin an EXACT patch, not a floating `node:26-slim`: a floating tag
# reaches production only if the builder happens to re-pull it, so a Node security
# release may or may not arrive, silently. On this line the floor is 26.15.0
# (2026-12-07, a security release). Before it, 26.13.1 (2026-11-10), and 26.12.1 (2026-10-21), whose four high CVEs include CVE-2026-111497 — an out-of-bounds
# write in the Brotli decoder, reachable unauthenticated here because body-parser
# (`express.json()` in lib/app.js) inflates `Content-Encoding: br` request bodies
# by default. The previous floor, 26.5.1 (2026-07-28), carried CVE-2026-58044
# (HTTP header truncation, #977). Dependabot's `docker` ecosystem
# bumps this as a reviewable, CI-tested PR instead — MAJORS included (#994), so a
# held major never sits in front of the patch channel.
#
# v26 enters Active LTS on 2026-10-28 and is supported to 2029-04-30; `engines`
# stays `>=22` and the CI matrix still runs 22.x, so the app is not made to
# require this runtime. See .claude/rules/pin-images-and-actions-by-digest.md.

# ---- build stage: install all deps and produce the content-hashed assets ----
# The optional cache-busting build (`npm run build`, issue #141) mirrors public/
# into dist/ with hashed, minified JS/CSS, so a production deploy serves
# self-invalidating assets. It needs the devDependency esbuild, which stays in this
# throwaway stage and never reaches the final image.
FROM node:26.15.0-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build

# ---- runtime stage: production deps + source + built assets, nothing else ----
FROM node:26.15.0-slim
ENV NODE_ENV=production
# Serve data from a stable, mountable path (a volume / managed disk), not the
# in-image working directory, so user data survives container restarts and
# redeploys. Overridable, like every other setting, via env.
ENV DATA_DIR=/data
WORKDIR /app

# Only production dependencies in the final image (no esbuild / eslint / supertest).
COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force

# App source, then the built assets from the build stage. NODE_ENV=production makes
# lib/app.js serve dist/ when dist/index.html exists (issue #141), else public/.
COPY . .
COPY --from=build /app/dist ./dist

# Run as the unprivileged built-in `node` user; pre-create the data directory it
# writes rounds/uploads to, so whatever gets mounted at /data (a Railway Volume, a
# compose/`-v` volume) — or the container fs itself — is owned by `node`.
# NOTE: intentionally no Dockerfile `VOLUME /data` — Railway's Metal builder
# rejects the VOLUME instruction ("use Railway Volumes"). Persistence is attached
# at the platform level instead; the instruction was only a hint and isn't needed.
RUN mkdir -p /data && chown -R node:node /data
USER node

EXPOSE 3000
# Liveness/readiness: hit the unauthenticated, un-rate-limited /healthz (lib/app.js).
# PORT is read at runtime so a custom port is still probed correctly.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server.js"]
