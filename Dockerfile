# The snapshot server for titaniumsdk.com's Coolify droplet (TI-118). Built and
# checked by .github/workflows/container.yml, which pushes it to
# ghcr.io/tidev/v8-snapshot-www. Nothing builds on the server.
FROM node:26-slim

# bzip2 unpacks V8's release archives. The 32-bit `mksnapshot` binaries, for
# x86 and arm, need the i386 C and C++ runtimes. Coolify's health check runs
# `curl` or `wget` inside the container, and the slim image has neither.
RUN dpkg --add-architecture i386 \
	&& apt-get update \
	&& apt-get install --yes --no-install-recommends bzip2 libc6:i386 libstdc++6:i386 wget \
	&& rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json ./
COPY app ./app
COPY static ./static

# Downloaded V8 builds. Lost with the container, and fetched again on the first
# request for each version, which takes seconds.
RUN mkdir /data && chown node:node /data
ENV DATA_DIR=/data PORT=3000

USER node
EXPOSE 3000
CMD ["node", "app/index.js"]
