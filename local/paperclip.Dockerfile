# Paperclip for DevAI: the base image (docker/paperclip) plus the agent commands.
# The build context is server/ only, so no secrets or other repository files reach the image.
ARG BASE
FROM ${BASE}
COPY --chown=root:root --chmod=755 websearch.mjs /usr/local/bin/websearch
COPY --chown=root:root --chmod=755 devai.mjs /usr/local/bin/devai
COPY --chown=root:root --chmod=755 docs.mjs /usr/local/bin/docs
COPY --chown=root:root --chmod=755 photos.mjs /usr/local/bin/photos
COPY --chown=root:root --chmod=755 rss.mjs /usr/local/bin/rss
COPY --chown=root:root --chmod=755 webread.mjs /usr/local/bin/webread
