#!/usr/bin/env bash
# Verifies the published images: the keyless Cosign signature must come from this
# repository's CI workflow on main, and each image must carry a signed CycloneDX SBOM.
# Usage: scripts/verify-images.sh [tag]   (default: latest). Needs only Docker.
set -euo pipefail

OWNER=${OWNER:-evertonllarena}
REPO=${REPO:-EvertonLlarena/CineSeat-ESD}
TAG=${1:-latest}
COSIGN=${COSIGN_IMAGE:-ghcr.io/sigstore/cosign/cosign:v3.1.6}
IDENTITY="https://github.com/$REPO/.github/workflows/ci.yml@refs/heads/main"
ISSUER=https://token.actions.githubusercontent.com

cosign() { docker run --rm "$COSIGN" "$@"; }

for service in gateway catalog reservations payment notifications; do
  image="ghcr.io/$OWNER/cineseat-$service:$TAG"
  echo "== $image"
  cosign verify --certificate-identity "$IDENTITY" --certificate-oidc-issuer "$ISSUER" "$image" >/dev/null
  echo "ok: signature by $IDENTITY"
  components=$(cosign verify-attestation --type cyclonedx --certificate-identity "$IDENTITY" --certificate-oidc-issuer "$ISSUER" "$image" 2>/dev/null |
    python3 -c 'import base64, json, sys
statement = json.loads(base64.b64decode(json.loads(sys.stdin.readline())["payload"]))
print(len(statement["predicate"].get("components", [])))')
  echo "ok: signed CycloneDX SBOM with $components components"
done
