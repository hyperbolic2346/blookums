#!/usr/bin/env bash
# Print placeholder cluster-secrets Secrets for `flate --supply`.
#
# flate can't read SOPS values, so ${SECRET_DOMAIN} and friends render empty and
# charts that need them fail. The keys and namespaces come from the repository,
# so new ones are picked up without editing this script.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."

secrets=kubernetes/components/common/sops/cluster-secrets.sops.yaml

# Placeholders look like "placeholder-secret-domain": valid as a hostname, an
# image name and a path segment.
data=$(yq '.stringData | keys | .[] | "  " + . + ": placeholder-" + (. | downcase | sub("_", "-"))' "$secrets")

grep -rl --include=kustomization.yaml 'components/common' kubernetes/apps \
  | sort \
  | xargs yq --no-doc 'select(.namespace) | .namespace' \
  | while read -r namespace; do
    printf -- '---\napiVersion: v1\nkind: Secret\nmetadata:\n  name: cluster-secrets\n  namespace: %s\nstringData:\n%s\n' \
      "$namespace" "$data"
  done
