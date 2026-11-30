# Self-hosted copy: the Worker runs in wrangler's local runtime and keeps its
# data in /data. No Cloudflare account is needed.
# The latest Ubuntu LTS by digest; Dependabot moves the digest. Node comes from the
# Ubuntu archive as the unversioned package, so the image gets the series the
# release ships (22 on 26.04) and the next release's series on its own.
FROM ubuntu:latest@sha256:d66b366dac61b575bee2aef07e9c26e8070096fbe84a3d4d3eb0da069b5d76db
# apt-get upgrade applies the maintenance and security fixes Ubuntu has published
# since the base image digest was built.
RUN apt-get update && apt-get upgrade -y && apt-get install -y --no-install-recommends ca-certificates nodejs npm && rm -rf /var/lib/apt/lists/*
WORKDIR /opt/app/app
COPY app/package.json app/package-lock.json ./
RUN npm ci --no-audit --no-fund
WORKDIR /opt/app
COPY . .
RUN mkdir -p /data && chown ubuntu:ubuntu /data /srv
USER ubuntu
VOLUME /data
EXPOSE 8787
# Node asks the app (the image has no curl); the script reads the port the entrypoint wrote
# and probes /.
# The start period covers the D1 migrations and wrangler's first start.
HEALTHCHECK --interval=30s --timeout=5s --start-period=90s --retries=3 \
  CMD ["node", "docker/healthcheck.mjs"]
ENTRYPOINT ["sh", "docker/entrypoint.sh"]
