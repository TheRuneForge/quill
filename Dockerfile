# Self-hosted copy: the Worker runs in wrangler's local runtime and keeps its
# data in /data. No Cloudflare account is needed.
# The latest Ubuntu LTS by digest; Dependabot moves the digest. Node and npm come from
# the Ubuntu archive, pinned to major.minor as in the workflows: the patch part and
# the Ubuntu revision float. A new release with other versions fails the build, which
# is the signal to change the pins (see docs/agents/ubuntu-baseline.md).
FROM ubuntu:latest@sha256:d66b366dac61b575bee2aef07e9c26e8070096fbe84a3d4d3eb0da069b5d76db
# apt-get upgrade applies the maintenance and security fixes Ubuntu has published
# since the base image digest was built.
RUN apt-get update && apt-get upgrade -y && apt-get install -y --no-install-recommends ca-certificates 'nodejs=22.22.*' 'npm=9.2.*' && rm -rf /var/lib/apt/lists/*
WORKDIR /opt/app/app
COPY app/package.json app/package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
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
