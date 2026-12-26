#!/usr/bin/env bash
# The release runs this locally. A host switch sends the same check on SSH's stdin.
set -euo pipefail

client=(kubectl)
if [[ "${1:-}" == k3s ]]; then
  client=(k3s kubectl)
fi

read_field() {
  "${client[@]}" --request-timeout=10s -n nixie get "$1" -o "jsonpath=$2"
}

target="$(read_field pvc/nixie-data '{.metadata.deletionTimestamp}:{.spec.storageClassName}:{.metadata.annotations.kubernetes\.io/change-cause}')"
if [[ "$target" != :local-path-retain:nixie.phase=stopped ]]; then
  echo 'nixie import claim does not record the stop' >&2
  exit 1
fi

# Suspension lets an active Job finish. Ignore the importer on its separate claim.
for attempt in {1..10}; do
  draining=
  for resource in statefulset/nixie deployment/nixie-web; do
    replicas="$(read_field "$resource" '{.spec.replicas}:{.status.replicas}')"
    # Kubernetes omits a zero status count on a Deployment.
    case "$replicas" in
      0:0 | 0:) ;;
      0:*) draining=1 ;;
      *)
        echo "$resource still requests replicas" >&2
        exit 1
        ;;
    esac
  done
  backup="$(read_field cronjob/nixie-backup '{.spec.suspend}:{.status.active[*].name}')"
  if [[ "$backup" != true:* ]]; then
    echo 'nixie backup is not suspended' >&2
    exit 1
  fi
  active=(--field-selector='status.phase!=Succeeded,status.phase!=Failed')
  pods="$("${client[@]}" --request-timeout=10s -n nixie get pods "${active[@]}" -l 'app in (nixie,nixie-web)' -o name)"
  mounts="$("${client[@]}" --request-timeout=10s -n nixie get pods "${active[@]}" -o 'jsonpath={.items[*].spec.volumes[*].persistentVolumeClaim.claimName}')"
  if [[ -z "$draining" && "$backup" == true: && -z "$pods" && " $mounts " != *" data-nixie-0 "* ]]; then
    break
  fi
  if [[ "$attempt" == 10 ]]; then
    echo 'nixie still has an active backup, pod or claim mount' >&2
    exit 1
  fi
  sleep 5
done

claim="$(read_field pvc/data-nixie-0 '{.metadata.deletionTimestamp}:{.status.phase}:{.spec.storageClassName}:{.metadata.uid}:{.spec.volumeName}')"
if [[ "$claim" != :Bound:local-path-retain:?*:?* ]]; then
  echo 'nixie has no bound retained claim' >&2
  exit 1
fi
binding="${claim%:*}"
volume="$(read_field "pv/${claim##*:}" '{.metadata.deletionTimestamp}:{.spec.persistentVolumeReclaimPolicy}:{.spec.claimRef.namespace}:{.spec.claimRef.name}:{.spec.claimRef.uid}')"
if [[ "$volume" != :Retain:nixie:data-nixie-0:"${binding##*:}" ]]; then
  echo 'nixie volume does not retain the original claim' >&2
  exit 1
fi
echo 'nixie stopped, backup suspended and claim retained'
