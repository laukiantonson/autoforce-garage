# AutoForce Garage

**Speak the job. The card writes itself.**

AutoForce Garage is a hands-free voice agent for Indian vehicle service workshops, built on Google Gemini. A mechanic under a vehicle, hands in grease, next to a running compressor, just talks in Hinglish. Gemini turns his speech into a structured job card; plain code checks stock across branches, prices every line and decides who must approve. If the estimate goes above what the customer pre-approved, she gets a voice note in her own language (Marathi, Hindi, Tamil and more) and answers by voice or a tap. Warranty claims and discounts go to the service manager, who can ask the whole floor questions in plain Hinglish. Every step is on the record.

Live demo: https://autoforce-garage.upsurge.workers.dev

## The problem

In Indian workshops, from authorised dealers to the corner garage, the job card is still written by hand or typed later by an advisor, because mechanics work with oily hands, in noise, and think in Hindi or Marathi, not English forms. Extra work found under the vehicle needs the customer's approval, which means calls, missed calls and verbal yeses with no record, so vehicles sit idle and bills get disputed. Missing parts are found only when the mechanic needs them, and managers see the day's status only at closing.

## What the prototype does

| Step | Who | What happens |
|---|---|---|
| 1. Speak | Mechanic | Taps the mic and speaks: "MH12 AB 4521 Activa, front brake ghis gaya, chain loose, oil change, self start weak hai". Gemini hears the audio and fills the job card: vehicle, model, odometer, work items mapped to the workshop catalogue. |
| 2. Correct | Mechanic | Cuts in: "nahi nahi, front nahi, rear brake shoe". The card is corrected against its current state, the estimate is re-priced and a new revision is created. |
| 3. Show | Mechanic | Photo of the odometer, number plate or a worn part. Gemini vision reads the digits or suggests the matching job. |
| 4. Check stock | System | Each part is checked at this branch; if it is out, it is reserved from the nearest branch that has it, and the delivery time is updated. |
| 5. Price | System | Parts and labour from the catalogue, in integer paise. The model never sets a price. |
| 6. Ask the customer | Agent + customer | Above her limit, Gemini writes a short note in her language with the exact amounts and voices it with Gemini TTS. She replies by voice ("ho, chalel") or a tap; Gemini classifies consent strictly. Her yes is bound to that exact estimate revision. |
| 7. Escalate | Manager | Warranty claims and discounts wait in the manager queue. The manager can never approve on the customer's behalf. |
| 8. Ask the floor | Manager | "aaj kaunsi gaadiyan approval pe atki hain?" Gemini answers only from live floor data. |
| 9. Complete | Mechanic | Blocked until every required approval is current. Completion consumes stock from the branch the part came from. |
| 10. Audit | Everyone | Every action by the mechanic, agent, customer and manager is logged with time and actor. |

## How Gemini is used

- **Audio understanding**: noisy Hinglish speech, spoken digits and vehicle numbers, straight from a 16 kHz WAV recorded in the browser.
- **Structured output**: job cards come back as JSON against a strict response schema with an enum of catalogue codes, so the model cannot invent parts.
- **Stateful corrections**: the current card is sent with each utterance; the model returns the complete updated list.
- **Vision**: odometer, number plate and worn-part photos.
- **Multilingual generation**: the customer note in her language, with an English translation for the workshop.
- **Text to speech**: Gemini TTS voices the customer note.
- **Consent classification**: her spoken reply is classified approve / reject / unclear; anything unclear falls back to buttons.
- **Grounded Q&A**: the manager assistant only sees a compact snapshot of the floor.

Models are configurable: `GEMINI_MODEL` (default `gemini-3.5-flash`) and `GEMINI_TTS_MODEL` (default `gemini-2.5-flash-preview-tts`).

## Guardrails (fixed code, not model judgment)

- Prices, discounts (capped at 50%) and approval limits are computed in integer paise.
- Unknown part codes are dropped; quantities are bounded 1 to 10; vehicle numbers are validated against the Indian format.
- Any change to the estimate creates a new revision and voids earlier approvals.
- A manager decision never substitutes for the customer's consent.
- A job cannot be completed while any approval is pending or after a rejection.
- Per-device and daily rate limits protect the API key; the key never reaches the browser.

## Architecture

```
Browser (bay / customer / manager)          Server (Node on Cloud Run, or edge build)
  mic -> 16 kHz WAV, camera -> JPEG  --->  /api/jobs/:id/voice|text|photo
  polls /api/jobs every 3 s                    -> Gemini (audio/vision -> JSON job card)
                                               -> core.js: validate, stock, price, revision, status
                                               -> Gemini (customer note + TTS) if above limit
                                          /api/jobs/:id/reply|customer|manager|complete
                                          /api/manager/ask -> Gemini over floor snapshot
                                          state: in memory, Firestore (Cloud Run) or Durable Object (edge)
```

```
src/catalog.js   workshop catalogue, branches, starting stock (paise)
src/core.js      deterministic workflow: job cards, stock, pricing, revisions, approvals, log
src/gemini.js    Gemini REST client: job card, photo, customer note, TTS, consent, manager Q&A
src/app.js       HTTP API shared by both runtimes
server.js        Node 20 server for Cloud Run / local (zero dependencies)
src/worker.js    edge build (Durable Object state)
public/          UI: service bay, customer phone page (/c/<job>), manager view
test/            unit tests for the workflow core
```

No npm dependencies. Node 20+ only.

## Run locally

```bash
export GEMINI_API_KEY=your_key_from_aistudio.google.com
npm start            # http://localhost:8080
npm test             # workflow core tests
```

## Deploy to Google Cloud Run

See [DEPLOY.md](DEPLOY.md). One command from the repo folder:

```bash
gcloud run deploy autoforce-garage --source . --region asia-south1 --allow-unauthenticated \
  --set-secrets GEMINI_API_KEY=gemini-api-key:latest --max-instances 1
```

## Demo script (2 minutes)

1. Service bay: tap the mic, say "MH12 AB 4521 Activa, front brake ghis gaya, chain loose, oil change, self start weak hai". The card fills in and the agent reads it back.
2. Say "nahi nahi, front nahi, rear brake shoe". The line is replaced; the rear shoe is out of stock here and reserved from Baner; the new total is still above the Rs 1,500 limit, so a fresh note for this revision goes to the customer.
3. Customer tab: the Marathi note is waiting; play the voice note; reply "ho, chalel" by voice. Stamp: APPROVED.
4. Back in the bay: "customer ne bola 10 percent discount chahiye". The job moves to the manager.
5. Manager tab: ask "aaj kaunsi gaadiyan approval pe atki hain?", approve the discount, show the action log.
6. Bay: mark the job complete; stock drops at Baner.

## Roadmap

- Gemini Live API for continuous, interruptible voice in the bay (barge-in without tapping).
- ADK multi-agent workflow (job card, parts, estimate, approval, exception agents) on Vertex AI Agent Engine, published to Gemini Enterprise for managers.
- Vertex AI Search over labour codes, manuals and warranty rules.
- WhatsApp delivery of the customer voice note; Firestore, Pub/Sub retries, BigQuery metrics.

## Status

Hackathon prototype for **Build with Google Gemini**. Demo data only: no real customers, payments or workshop systems.

## License

MIT
