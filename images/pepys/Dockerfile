# The cloud-pepys image: the pepys host binary, ingest and the API compiled to one binary each, the
# consumer modules, and the model of search by meaning with the runtime it needs, on the distroless
# base that images/atc-gateway/versions.env pins, as the nonroot user.
# scripts/write-pepys-image-context.ts writes the build context; nothing is downloaded or compiled
# inside the build. Each container names its own command.
ARG BASE_IMAGE
FROM ${BASE_IMAGE}
COPY --chmod=0555 pepys-host /usr/local/bin/pepys-host
COPY --chmod=0555 pepys-ingest /usr/local/bin/pepys-ingest
COPY --chmod=0555 pepys-api /usr/local/bin/pepys-api
# the ONNX runtime, which pepys-api loads from its own folder
COPY --chmod=0444 onnxruntime_binding.node libonnxruntime.so.1 /usr/local/bin/
# consumers.json and <consumer>/<hash>.wasm, as `pepys build` wrote them; rX keeps the folders
# searchable, which a plain 0444 would not
COPY --chmod=a=rX modules/ /modules/
# Search by meaning is on when the API has the model's folder. The setting sits beside the model, so
# no pod gets one without the other. The runtime reads its telemetry switch from the environment
# that the process starts with.
COPY --chmod=a=rX search-model/ /search-model/
ENV PEPYS_SEARCH_MODEL_DIR=/search-model ORT_DISABLE_TELEMETRY=1
USER nonroot
