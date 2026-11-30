# Spot Me

An AI-powered personal lifting coach that tracks your weightlifting sessions.

## Overview

SpotMe is a workout mobile/website application designed to help users create personalized workout routines and improve their exercise techniques. The user will enter information like their height, weight, fitness goals, equipment access, and experience level to generate a workout plan.
Users can also ask SpotMe to modify their current plan or give workout advice.
The overall goal of Spot Me is to provide users with accessible and personalized workout guidance without requiring a personal trainer.

**Course:** AIT-670

**Team:** Paulo Manalo, Ben Kirch, Charles Obiri-Yeboah

**Semester:** [Fall 2026]

## Project Structure

```
ait-670-project/
├── index.html      
├── styles.css      
├── script.js       
├── server.js       # Node server: Jev classification + Claude Haiku 5.5 generation
├── package.json    # Anthropic SDK dependency
└── README.md
```

## Usage

1. Install Node.js 22 or later and run `npm ci` to install the Anthropic SDK.
2. Copy `.env.example` to `.env` and fill in `TYPESAFE_API_KEY` for Jev
   classification and `ANTHROPIC_API_KEY` for Claude generation. Both keys and
   `TYPESAFE_MODEL` can also be supplied as process environment variables; those
   take precedence over `.env`.
3. Run `node server.js` (or `npm start`) and open http://localhost:5173.

Workout creation, modification and advice use Claude Haiku 5.5
(`claude-haiku-5-5`) through the official `@anthropic-ai/sdk`, billed to the
Anthropic API key. Requests use structured outputs (a JSON schema), low effort
and at most 16,000 output tokens. Each call is a single attempt with a 90-second
timeout and no automatic retries, with at most two generations running at once.
Missing configuration returns `503`; rejected keys, rate limits or exhausted
credits, refusals, timeouts and invalid model output return `502` with a short
message and without provider diagnostics. The Codex CLI and ChatGPT login are no
longer used. Keep `ANTHROPIC_API_KEY` server-side and never commit it.

Static serving is restricted to an explicit `PUBLIC_FILES` allowlist in
`server.js`: the page, stylesheet, browser script, profile JSON, and workout
JSON. Add new public assets there explicitly; keep credentials, Git metadata,
and raw session files outside that list.

In Profile, use **+** beside Goals, Equipment Access, or Preferred Muscle Groups
to add a text entry, and **−** on an entry to remove it. Changes and the workout
reminders toggle save immediately to `data/user.json` through `PATCH /api/profile`
and survive reloads. Entries are trimmed, limited to 120 characters, and checked
for duplicates within their category. This remains the app's single shared profile.

Use the pencil buttons beside Height, Weight, BMI, or either tag beneath your
name to edit measurements, experience level, or units. Measurements display and accept cm/kg
or inches/lb according to the selected units, and are stored as cm/kg. BMI is
calculated from height and weight; saving a BMI updates weight using the saved
height. All edits persist through the same profile endpoint. The Create Workout
suggestion requests one workout based on the profile.

Workout creation and modification both read the latest saved profile for each
request and include it in the model's input. Creation explicitly instructs the
model to respect goals, experience, equipment access, and preferred muscles.
Modification includes the full profile alongside the current workout and request,
but its prompt does not explicitly repeat those preference rules. The app validates
catalog membership and workout structure, rather than enforcing preferences after
generation. The profile editor does not change the AI prompts or generation logic.

The Node server binds only to `127.0.0.1`. Public deployments must go through
the authenticated HTTPS proxy in [deploy/nginx/spotme.conf](deploy/nginx/spotme.conf).
See [deployment instructions](deploy/README.md) for the private login, rate
limits, and password changes. Local access on the server itself is trusted.

Run the regression tests with `npm test` (after `npm ci`). They cover
TypeSafe classification, Claude generation, conversation history, output validation,
provider failures, static-file restrictions and malformed request URLs/Host headers,
including checking that the server keeps responding after rejecting invalid input.
They use disposable servers, mocked provider APIs and dummy secrets, without
reading your `.env` or calling an AI provider.

With Nginx and OpenSSL installed, run all checks, including the isolated
HTTPS/authentication integration tests:

```sh
NGINX_BIN=/usr/sbin/nginx node --test tests/*.test.js
```

The Nginx tests use temporary ports and disposable credentials. AI-budget
checks run the real app with dummy data and mocked providers; they never spend
AI credits or read/change the system Nginx configuration. Without `NGINX_BIN`,
those integration tests are explicitly skipped.

Messages sent in the Coach view are classified directly by TypeSafe Jev into
one of: Create Workout, Modify Workout, or Give Workout Advice,
and the label is shown in the chat. One server-side request to
`https://api.typesafe.ai/v1/systemone` asks both whether the message is relevant
(a Noul probability, with the existing 0.5 threshold) and which category fits
(a Choice). When relevance is below 0.5, `/api/classify` returns
`{ "relevant": false }` so the chat can ask for a supported request.

The default model is pinned to `jev-1.13.0`, matching the previous Jev release.
Set `TYPESAFE_MODEL` to another supported model ID or `jev-latest` to follow
TypeSafe's stable releases. The old classification `OPENCODE_API_KEY` and
`jev-1.13-free` fallback are no longer used. See the official
[TypeSafe API reference](https://docs.typesafe.ai/api/system-one) and
[model list](https://docs.typesafe.ai/models).

The TypeSafe account needs API access and prepaid credits. Missing configuration
returns `503`; rejected keys, exhausted credits, rate limits, timeouts (15 seconds),
and invalid provider answers return `502` from `/api/classify`, with no fallback
or automatic paid retries. After setting the key on a deployment, restart the
Node service. Keys stay server-side in `.env` or the service environment and
must never be committed.

"Create Workout" prompts generate `data/workout.json` via Claude Haiku 5.5.
"Modify Workout" prompts propose a plan in `data/workout.pending.json` for
confirmation. "Give Workout Advice" prompts get concise advice from Claude using
the whole session context; once a session is classified as advice, every later
prompt in that session stays in advice mode.
