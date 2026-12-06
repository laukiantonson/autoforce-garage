# Deploy AutoForce Garage to Google Cloud Run

Takes about 5 minutes. You need a Google Cloud project with billing on, the `gcloud` CLI, and a Gemini API key from https://aistudio.google.com/apikey.

All commands run from the repo folder (where `Dockerfile` is). They work the same in PowerShell, Terminal or Cloud Shell, except step 3 which has a PowerShell variant.

## 1. Pick the project

```bash
gcloud auth login
gcloud config set project YOUR_PROJECT_ID
```

## 2. Turn on the services

```bash
gcloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com secretmanager.googleapis.com
```

## 3. Store the Gemini key in Secret Manager

Bash / Cloud Shell:

```bash
printf "%s" "PASTE_YOUR_GEMINI_KEY" | gcloud secrets create gemini-api-key --data-file=-
```

PowerShell (writes the key without a trailing newline, then deletes the temp file):

```powershell
[IO.File]::WriteAllText("$PWD\k.txt", "PASTE_YOUR_GEMINI_KEY")
gcloud secrets create gemini-api-key --data-file=k.txt
Remove-Item k.txt
```

Let Cloud Run read it (replace PROJECT_NUMBER, shown by `gcloud projects describe YOUR_PROJECT_ID --format="value(projectNumber)"`):

```bash
gcloud secrets add-iam-policy-binding gemini-api-key --member="serviceAccount:PROJECT_NUMBER-compute@developer.gserviceaccount.com" --role="roles/secretmanager.secretAccessor"
```

## 4. Deploy

```bash
gcloud run deploy autoforce-garage --source . --region asia-south1 --allow-unauthenticated --set-secrets GEMINI_API_KEY=gemini-api-key:latest --min-instances 1 --max-instances 1 --memory 512Mi
```

When it finishes it prints the service URL, e.g. `https://autoforce-garage-xxxxx.asia-south1.run.app`. Open it: the service bay should load and `/api/health` should show `"gemini":true`.

`--min-instances 1 --max-instances 1` keeps the demo floor in one warm instance, so job cards are shared by the bay, customer and manager views. For data that survives restarts, use step 5.

## 5. Optional: keep job cards in Firestore

```bash
gcloud services enable firestore.googleapis.com
gcloud firestore databases create --location=asia-south1
gcloud projects add-iam-policy-binding YOUR_PROJECT_ID --member="serviceAccount:PROJECT_NUMBER-compute@developer.gserviceaccount.com" --role="roles/datastore.user"
gcloud run services update autoforce-garage --region asia-south1 --set-env-vars FIRESTORE=1,GOOGLE_CLOUD_PROJECT=YOUR_PROJECT_ID
```

## Settings

| Variable | Default | What it does |
|---|---|---|
| `GEMINI_API_KEY` | (required) | Gemini API key, from Secret Manager |
| `GEMINI_MODEL` | `gemini-3.5-flash` | model for job cards, photos, notes, Q&A |
| `GEMINI_TTS_MODEL` | `gemini-2.5-flash-preview-tts` | voice for the customer note |
| `RATE_PER_HOUR` | `120` | Gemini calls per device per hour |
| `RATE_PER_DAY` | `3000` | Gemini calls per day, whole service |
| `FIRESTORE` | off | `1` stores state in Firestore |

## Run locally instead

```bash
export GEMINI_API_KEY=PASTE_YOUR_GEMINI_KEY      # PowerShell: $env:GEMINI_API_KEY="..."
npm start                                        # http://localhost:8080
```

Microphone and camera need `https` or `localhost`.
