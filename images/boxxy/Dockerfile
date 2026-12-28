# The boxxy server image: the server install from deploy/boxxy, run by Bun from source with its
# node_modules, on the Debian Bun base that images/boxxy/versions.env pins, as uid 65532. It
# carries noslop, whose `post` and `check` the server runs on each review an imp finishes, and
# bubblewrap, which sandboxes each evaluator. It carries no git: `noslop post` and
# `noslop check --read-only`, the forms the server runs, read GitHub through its API, while a
# `noslop check` without `--read-only` runs git. The build context comes from
# scripts/write-boxxy-image-context.ts; only the CA certificates and bubblewrap install inside the
# build.
ARG BASE_IMAGE
FROM ${BASE_IMAGE}
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates bubblewrap \
 && rm -rf /var/lib/apt/lists/*
COPY --chmod=a=rX noslop/ /opt/noslop/
COPY --chmod=0555 noslop.sh /usr/local/bin/noslop
COPY --chmod=a=rX server/ /opt/boxxy/
# The pod mounts the volume at /data, which holds the store, the JSONL files and noslop's home. The
# root is read-only, so Bun keeps no transpiler cache, and the server's own HOME is the writable /tmp.
ENV BOXXY_DATA=/data \
    BOXXY_PORT=8090 \
    HOME=/tmp \
    BUN_RUNTIME_TRANSPILER_CACHE_PATH=0
USER 65532:65532
WORKDIR /opt/boxxy
EXPOSE 8090
ENTRYPOINT ["bun", "/opt/boxxy/server.ts"]
