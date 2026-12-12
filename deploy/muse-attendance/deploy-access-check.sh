#!/usr/bin/env bash
set -euo pipefail

project=store-b8644
region=asia-southeast1
repository=attendance-sync
job=attendance-sync-access-check
account="attendance-sync@${project}.iam.gserviceaccount.com"
root=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
commit=$(git -C "$root" rev-parse --short=12 HEAD)
image="${region}-docker.pkg.dev/${project}/${repository}/worker:${commit}"
context=$(mktemp -d)
trap 'rm -rf -- "$context"' EXIT

cp "$root"/deploy/muse-attendance/{Dockerfile,package.json,package-lock.json} \
   "$root"/scripts/{sync-muse-attendance.mjs,attendance-outbox.mjs} "$context/"

gcloud services enable artifactregistry.googleapis.com cloudbuild.googleapis.com run.googleapis.com \
  --project="$project"
if ! gcloud artifacts repositories describe "$repository" --project="$project" --location="$region"; then
  gcloud artifacts repositories create "$repository" --project="$project" --location="$region" \
    --repository-format=docker
fi
gcloud builds submit "$context" --project="$project" --tag="$image"
gcloud run jobs deploy "$job" --project="$project" --region="$region" --image="$image" \
  --service-account="$account" --args=ecommerce-f2834,store-b8644,--check-access \
  --tasks=1 --max-retries=0 --task-timeout=120s

if ! gcloud run jobs execute "$job" --project="$project" --region="$region" --wait; then
  gcloud run jobs logs read "$job" --project="$project" --region="$region" --limit=20
  exit 1
fi
gcloud run jobs logs read "$job" --project="$project" --region="$region" --limit=20
