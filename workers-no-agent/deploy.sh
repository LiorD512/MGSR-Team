#!/bin/bash
# Deploy the No-Agent Radar worker as a Cloud Run Job + Cloud Scheduler.
# Run from the REPOSITORY ROOT:  ./workers-no-agent/deploy.sh
#
# Before you deploy, check that Transfermarkt lets Cloud Run in (takes 1 minute, no Firestore needed):
#   ./workers-no-agent/deploy.sh probe
set -e
PROJECT_ID="${PROJECT_ID:-mgsr-64e4b}"
REGION="${REGION:-us-central1}"
IMAGE="gcr.io/$PROJECT_ID/mgsr-no-agent-worker"
JOB="no-agent-job"
PROBE_JOB="no-agent-probe"
# Twice a day, Israel time. Each run is ~50 minutes, so runs never overlap (and a lease in Firestore prevents it anyway).
SCHEDULE="${SCHEDULE:-0 4,16 * * *}"
# Per run: profile pages, search pages, minutes. 800 + 120 fits the 1 hour task timeout at ~3 s per request.
RUN_ARGS="sweep,--profiles=650,--searches=100,--minutes=55"
# Transfermarkt blocks Google Cloud IPs (probe: HTTP 202), so every request goes through the site's html-proxy,
# like the other workers. The proxy pauses 1.5-4 s per request itself, so the worker adds only a short gap.
ENV_VARS="FIREBASE_PROJECT_ID=$PROJECT_ID,TM_TRANSPORT=proxy,TM_HTML_PROXY_URL=https://management.britsportgroup.com/api/transfermarkt/html-proxy,TM_GAP_MIN_MS=300,TM_GAP_MAX_MS=800"

echo "=== Step 1: building the image ==="
gcloud builds submit . --project "$PROJECT_ID" \
  --config workers-no-agent/cloudbuild.yaml \
  --ignore-file workers-no-agent/.gcloudignore

upsert_job() { # name, args, timeout
  local name="$1" args="$2" timeout="$3"
  if gcloud run jobs describe "$name" --region "$REGION" --project "$PROJECT_ID" >/dev/null 2>&1; then verb=update; else verb=create; fi
  gcloud run jobs "$verb" "$name" \
    --image "$IMAGE" --region "$REGION" --project "$PROJECT_ID" \
    --task-timeout "$timeout" --memory 512Mi --cpu 1 --max-retries 0 \
    --args "$args" --set-env-vars "$ENV_VARS"
}

if [ "$1" = "probe" ]; then
  echo "=== Probe: can Cloud Run read Transfermarkt? ==="
  upsert_job "$PROBE_JOB" "probe" 5m
  gcloud run jobs execute "$PROBE_JOB" --region "$REGION" --project "$PROJECT_ID" --wait
  echo "Read the result with:"
  echo "  gcloud logging read 'resource.type=cloud_run_job AND resource.labels.job_name=$PROBE_JOB' --project $PROJECT_ID --limit 20 --format='value(textPayload)'"
  exit 0
fi

echo "=== Step 2: creating / updating the job ==="
upsert_job "$JOB" "$RUN_ARGS" 1h

PROJECT_NUMBER=$(gcloud projects describe "$PROJECT_ID" --format="value(projectNumber)")
SA="${PROJECT_NUMBER}-compute@developer.gserviceaccount.com"

echo "=== Step 3: letting the scheduler start the job ==="
gcloud run jobs add-iam-policy-binding "$JOB" --region "$REGION" --project "$PROJECT_ID" \
  --member="serviceAccount:$SA" --role="roles/run.invoker" >/dev/null

echo "=== Step 4: Cloud Scheduler ($SCHEDULE Asia/Jerusalem) ==="
gcloud scheduler jobs delete no-agent-scan --location "$REGION" --project "$PROJECT_ID" --quiet 2>/dev/null || true
gcloud scheduler jobs create http no-agent-scan \
  --location "$REGION" --project "$PROJECT_ID" \
  --schedule "$SCHEDULE" --time-zone "Asia/Jerusalem" \
  --uri "https://run.googleapis.com/v2/projects/$PROJECT_ID/locations/$REGION/jobs/$JOB:run" \
  --http-method POST --oauth-service-account-email "$SA"

echo ""
echo "Done. Run it now:  gcloud run jobs execute $JOB --region $REGION --project $PROJECT_ID"
echo "The job uses the service account $SA. It needs the 'Cloud Datastore User' role (roles/datastore.user) to write Firestore."
echo "If the GitHub Action no-agent-worker.yml still has its schedule, disable it:  gh workflow disable 'No-Agent Radar worker'"
