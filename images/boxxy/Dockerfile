# The boxxy server image: the server install from deploy/boxxy, run by Bun from source with its
# node_modules, on the Debian Bun base that images/boxxy/versions.env pins, as uid 65532. It
# carries git, which the process worker fetches its mirrors with, noslop for the review process,
# Codex and Claude Code, which noslop reviews with, and bubblewrap, which can sandbox a process in
# its own namespaces. Claude Code is the agent SDK's own binary. The build context comes from
# scripts/write-boxxy-image-context.sh; only git, its certificates and bubblewrap install inside the
# build.
ARG BASE_IMAGE
FROM ${BASE_IMAGE}
RUN apt-get update \
 && apt-get install -y --no-install-recommends git ca-certificates bubblewrap \
 && rm -rf /var/lib/apt/lists/*
COPY --chmod=a=rX codex/ /opt/codex/
RUN ln -s /opt/codex/bin/codex /usr/local/bin/codex
COPY --chmod=a=rX noslop/ /opt/noslop/
COPY --chmod=0555 noslop.sh /usr/local/bin/noslop
COPY --chmod=a=rX server/ /opt/boxxy/
# Claude Code is the agent SDK's own binary, which the process worker installs as its dependency.
# Follow the worker's own links to it, because a plug-in can install a second SDK version.
RUN worker="$(readlink -f /opt/boxxy/node_modules/@boxxy/worker-process/../worker-agent-sdk)" \
 && sdk="$(readlink -f "$worker/../../@anthropic-ai/claude-agent-sdk")" \
 && claude="$(readlink -f "$sdk/../claude-agent-sdk-linux-x64/claude")" \
 && test -x "$claude" \
 && ln -s "$claude" /usr/local/bin/claude
# The pod mounts the volume at /data, which holds the store, the JSONL files, the process worker's
# folder and each tool's home. The root is read-only, so Bun keeps no transpiler cache, and the server's
# own HOME is the writable /tmp.
ENV BOXXY_DATA=/data \
    BOXXY_PORT=8090 \
    HOME=/tmp \
    BUN_RUNTIME_TRANSPILER_CACHE_PATH=0
USER 65532:65532
WORKDIR /opt/boxxy
EXPOSE 8090
ENTRYPOINT ["bun", "/opt/boxxy/server.ts"]
