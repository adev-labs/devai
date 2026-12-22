# Paperclip plus a browser for agents (QA, Engineer): Playwright with Chromium and its system libraries.
# The base is the official image pinned by digest (update it together with docker-compose.yml).
FROM ghcr.io/paperclipai/paperclip@sha256:1661b3dd3fdf7a9b59542d1ced464c3faf9dc8309798b4d15a9923ed32795307

ARG PLAYWRIGHT_VERSION=1.64.1
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright \
    PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1

# Global CLI (`playwright screenshot ...`) and Chromium in a shared path readable by the node user.
# Projects add the same PLAYWRIGHT_VERSION as a devDependency, so the browser is already there and nothing is downloaded.
RUN npm install --global --omit=dev playwright@${PLAYWRIGHT_VERSION} \
 && PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=0 playwright install --with-deps chromium \
 && chmod -R a+rX ${PLAYWRIGHT_BROWSERS_PATH} \
 && rm -rf /var/lib/apt/lists/* /root/.npm /root/.cache /paperclip/.npm

# ---------- Agent tools (free, no keys) ----------
# Images: ImageMagick (crop, compress, convert), ffmpeg (video, posters), Pillow for Python scripts.
# Documents: Pandoc (Markdown → DOCX/PDF/HTML). Site audits: Lighthouse (speed, SEO, accessibility)
# on the same Chromium as Playwright; `chromium` is a short name for that browser.
ARG LIGHTHOUSE_VERSION=13.5.0
RUN apt-get update && apt-get install -y --no-install-recommends imagemagick ffmpeg pandoc python3-pil sqlite3 \
 && rm -rf /var/lib/apt/lists/* \
 && ln -sf "$(ls -d ${PLAYWRIGHT_BROWSERS_PATH}/chromium-*/chrome-linux*/chrome | head -1)" /usr/local/bin/chromium \
 && /usr/local/bin/chromium --version \
 && npm install --global --omit=dev lighthouse@${LIGHTHOUSE_VERSION} \
 && rm -rf /root/.npm /root/.cache /paperclip/.npm
ENV CHROME_PATH=/usr/local/bin/chromium

# ---------- Agent isolation (docker/paperclip/agent-isolation) ----------
# Agents, their git and preview services run as the `agent` user without platform secrets:
# claude/codex/opencode/git on PATH are replaced by shims that call as-agent (sudo → agent).
RUN apt-get update && apt-get install -y --no-install-recommends sudo acl \
 && rm -rf /var/lib/apt/lists/* \
 && useradd --uid 1100 --gid node --home-dir /paperclip/.agent-home --no-create-home --shell /bin/bash agent \
 && git config --system --add safe.directory '*'
COPY agent-isolation/as-agent agent-isolation/entrypoint.sh /opt/agent-isolation/
RUN chmod 755 /opt/agent-isolation/as-agent /opt/agent-isolation/entrypoint.sh \
 && mkdir -p /opt/agent-shims \
 && for bin in claude codex opencode git; do \
      real="$(command -v "$bin")"; \
      printf '#!/bin/sh\nexec /opt/agent-isolation/as-agent %s "$@"\n' "$real" > /opt/agent-shims/$bin; \
      chmod 755 /opt/agent-shims/$bin; \
    done \
 && printf '%s\n' \
      'Defaults:node !env_reset, !secure_path, !use_pty, !syslog, !lecture, closefrom_override, umask_override, umask=0002' \
      'node ALL=(agent) NOPASSWD:SETENV: ALL' > /etc/sudoers.d/agent-isolation \
 && chmod 440 /etc/sudoers.d/agent-isolation && visudo -cf /etc/sudoers.d/agent-isolation
ENV PATH=/opt/agent-shims:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
ENTRYPOINT ["/usr/bin/tini", "--", "/opt/agent-isolation/entrypoint.sh"]
CMD ["node", "--import", "./server/node_modules/tsx/dist/loader.mjs", "server/dist/index.js"]
