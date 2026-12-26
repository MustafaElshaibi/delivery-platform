# Toolchain images for the Woodpecker pipelines in .woodpecker/. Built on the CI machine, never pushed:
#   docker build --target backend -t delivery-platform-ci-backend:1 infrastructure/docker/ci
#   docker build --target mobile  -t delivery-platform-ci-mobile:1  infrastructure/docker/ci
# Keep in step with .node-version, packageManager, @playwright/test and the Flutter version in ci.yml.
# After a change, raise the tag here and in .woodpecker/, and rebuild.
FROM node:24.22.3-trixie@sha256:770709aad57b8fdddbad76e76ce88139b9f8411eff7339bb0d923558498550b4 AS backend
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0 COREPACK_HOME=/opt/corepack PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright
RUN corepack enable && corepack prepare pnpm@12.30.1 --activate \
  && apt-get update && apt-get install -y --no-install-recommends postgresql-client \
  && npx --yes playwright@1.65.1 install --with-deps chromium \
  && rm -rf /var/lib/apt/lists/* /root/.npm

FROM debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0 AS mobile
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl git unzip xz-utils \
  && rm -rf /var/lib/apt/lists/* \
  && curl -fsSL -o /tmp/flutter.tar.xz https://storage.googleapis.com/flutter_infra_release/releases/stable/linux/flutter_linux_3.50.1-stable.tar.xz \
  && echo "4ad17fc8462fbcef2ba19ff4a78c0a16b7147fde1add8578e267ea62cdb92678  /tmp/flutter.tar.xz" | sha256sum -c - \
  && tar -xJf /tmp/flutter.tar.xz -C /opt && rm /tmp/flutter.tar.xz \
  && git config --system --add safe.directory /opt/flutter
ENV PATH=/opt/flutter/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
RUN flutter config --no-analytics >/dev/null && flutter --version
