# 3rfm-its-davis/odometer-reading

This repository is for research-level data-collection system for studies that measure vehicle miles traveled (VMT). Study participants are expected to register and submit photographs of their vehicle odometers through various types of communication tools (for now, WhatsApp is implemented as the platform). The system enables storing the binary data of each submitted image, and provides researchers with an administrative interface to manually review, transcribe, and manage the data. An experimental OCR-based tool is also included for auditing the accuracy of automated readings against already-approved submissions.

## Background

Accurate VMT measurement is important for transportation research, planning, and the evaluation of policies intended to reduce travel-related emissions. Existing methods involve tradeoffs: self-reported travel surveys can be inexpensive and collect rich participant characteristics, but are vulnerable to recall and rounding errors; GPS-based methods can be more precise, but may be intrusive and costly to scale; and passively collected data can be accurate but often lack information about travelers and their trips.

This project was started to investigate whether repeated odometer photographs can help address this gap. Collecting odometer readings at multiple points in time can lead to computing the change in an individual vehicle's odometer and estimate VMT over the intervening period. For now, we selected WhatsApp to provide a familiar, low-burden channel for submitting images without requiring a dedicated study app or continuous location tracking, but the system implemented here can be applied to other communication channels as well.

## Related Research

The present framework was developed and evaluated in a pilot-study project as a potential complement to travel surveys or as a standalone approach for VMT data collection. The pilot demonstrated that participants could submit usable odometer images through WhatsApp, while also identifying challenges for future deployments, including recruitment, participant retention, and consistent timing of image submissions.

The details of the project is documented in the National Center for Sustainable Transportation research report, [_Data Collection of Odometer Images via WhatsApp to Measure Vehicle Miles Traveled_](https://escholarship.org/uc/item/201603jv) (June 2025).

An anonymized pilot-study dataset is available through Dryad under a [CC0 public-domain dedication](https://doi.org/10.5061/dryad.g79cnp62m). The public dataset excludes email addresses, phone numbers, and image binaries.

## Research Workflow

1. Researchers create a batch of participant records in advance, each with a unique, pre-generated access code, via a separate GraphQL admin API (`apollo.ts`, run via `npm run apollo`). These records start as empty slots with placeholder email/phone values and a status of "initialized".
2. Participants complete a dedicated Qualtrics survey providing their individual attributes (e.g., income, gender, employment status) and their email address. A cronjob polls Qualtrics every 10 minutes and matches each new response's email address to one of the pre-created empty slots, filling in that field. It does **not** create new records or generate access codes. The matched participant is then automatically sent an invitation email containing their access code.
3. Participants register their phone number by sending their access code to the study's WhatsApp number.
4. Participants submit odometer photographs through WhatsApp.
5. The system stores the image in Azure Blob Storage and creates a submission record with an initial reading of 0.
6. Researchers manually view the image, enter or correct the odometer reading, and approve, correct, or reject the submission through the web dashboard.
7. On approval, the system sends a confirmation message to the participant. Researchers can also send reminder messages to selected participants from the web dashboard.
8. Once a participant has an approved submission on 3 distinct days, the system automatically marks the participant as "completed" and sends a WhatsApp completion message. Completed participants become eligible for the incentive export described under Capabilities.
9. (Experimental) For submissions that have already been approved, researchers may separately run an OCR-based accuracy check that compares an automated Azure AI Vision reading against the reading a researcher already entered. This is an audit/evaluation tool: the result is logged in the submission's notes for comparison and does **not** change the stored reading.
10. Accounts that remain in "activated" status for 14 days are automatically closed by a scheduled job, regardless of participant activity.

Participants can also request several types of message queries such as help or deletion of submitted images through WhatsApp commands.

## Capabilities

- Participant registration and messaging (for queries and image submission) through WhatsApp
- Odometer-image collection and storage in Azure Blob Storage
- Manual reading entry, correction, approval, rejection, and status tracking for submissions through the web dashboard
- Automatic participant "completed" status and WhatsApp notification once a participant has approved submissions on 3 distinct days
- (Experimental) Azure AI Vision-based accuracy audit for already-approved submissions; results are logged for comparison only and do not modify the stored reading
- Data exports of participant, submission, and invitation tables
- Sending template-based confirmation and reminder messages to participants through WhatsApp
- Optional Qualtrics polling (every 10 minutes) to match survey respondents to pre-created participant records; a matched participant is sent an invitation email automatically, with no admin action required
- A separate admin-triggered email-invitation page for manually (re-)sending the same invitation email to selected participants
- Scheduled automatic account closure 14 days after activation
- Manual CSV/JSON export of completed participants' emails to support incentive fulfillment outside the system (e.g., via Giftbit's own dashboard); this repository does not include a direct payment/gift-card API integration

## System Components

```mermaid
flowchart TD
    subgraph GQL["🔧 Separate GraphQL admin API<br/>(apollo.ts, run via npm run apollo)"]
        IMPORT["Bulk create / import<br/>participant records<br/>(Pothos-generated CRUD)"]
    end

    subgraph RES["👩‍🔬 Remix admin dashboard<br/>(home.$accessCode.tsx)"]
        R4["View image, type in reading"]
        R5{Approve / Reject}
        R6{"3rd distinct<br/>approved-post day?"}
    end

    subgraph WA["💬 WhatsApp Cloud API"]
        P1[Send access code to register]
        P2[Submit odometer photo]
        P3[DELETE / STOP commands]
        P4[Confirmation message on approval]
        P5["Reminder template<br/>(admin-selected recipients)"]
        P6["'make_user_completed' template<br/>(auto, on 3rd day)"]
    end

    subgraph APP["🖥️ Web App - Remix + Express"]
        S1["whatsappMessageReceiver<br/>(webhook)"]
        S2["postImage handler<br/>(no OCR call here)"]
    end

    subgraph AZBLOB["☁️ Azure Blob Storage"]
        BLOB[(images)]
    end

    subgraph PG["🗄️ PostgreSQL - Prisma"]
        T1[(User)]
        T2["(Post: image + reading,<br/>default reading = 0)"]
        T3[(Invitation)]
    end

    subgraph QA["🧪 Experimental accuracy audit<br/>/images (admin-only)"]
        AUDIT["Loads already-APPROVED<br/>posts only"]
        VISION["Azure AI Vision Read API<br/>+ heuristic parser<br/>(vision.server.ts)"]
        NOTE["Writes result to notes field only<br/>(reading is NOT changed)"]
    end

    subgraph OFFLINE["🧪 Offline research script<br/>(not wired to live DB)"]
        AUTOREADER["test/auto-reader.ts<br/>Claude via Azure AI Foundry<br/>(test images/labels not in repo)"]
    end

    subgraph OPT["🔌 Scheduled / Admin-triggered"]
        QUAL["Qualtrics polling cron,<br/>every 10 min"]
        MAILPAGE["Admin email-invitation page<br/>(manual send / resend)"]
        MAIL["sendEmail: invitation<br/>(skips if already sent once)"]
        GIFTEXPORT["Export 'completed' users' emails<br/>as CSV/JSON for manual<br/>Giftbit processing"]
        CRON["Daily cron: auto-close<br/>after 14 days activated"]
    end

    IMPORT --> T1
    P1 --> S1 --> T1
    P2 --> S1 --> S2
    P3 --> S1
    S1 -->|DELETE| T2
    S1 -->|STOP / STOP AND DELETE| T1
    S2 --> BLOB
    S2 -->|reading = 0, status = submitted| T2
    T2 --> R4 --> R5
    R5 -->|update reading & status| T2
    R5 -->|approved only| P4
    R5 -->|on approval| R6
    R6 -->|yes: userStatusId = completed| T1
    R6 -->|yes| P6
    T1 --> P5
    T2 -->|approved posts only| AUDIT --> VISION --> NOTE --> T2
    QUAL -->|fills existing empty slots| T1
    QUAL --> MAIL
    MAILPAGE --> MAIL
    MAIL -->|creates record| T3
    T1 -->|"userStatusId = completed"| GIFTEXPORT
    CRON --> T1
    T2 -.->|separately exported test data, offline only| AUTOREADER
```

- Web application: Remix, React, Express, Vite, and Tailwind CSS
- Admin GraphQL API: Apollo Server + Pothos-generated CRUD (`apollo.ts`, run separately via `npm run apollo`), used for bulk creation/import of participant records
- Database: PostgreSQL
- ORM: Prisma
- Image storage: Azure Blob Storage
- (Experimental) OCR: Azure AI Vision, used only for retrospective accuracy auditing, not for populating readings
- Participant communication: WhatsApp Cloud API
- Hosting: Azure App Service

## Data and Privacy Considerations

The application will process participants' contact details and images of the odometer. Researchers should configure access controls, data retention practices, consent materials, and deletion procedures in accordance with their study protocol and applicable privacy requirements.

The application supports image-level deletion and account-level deletion requests. Account-level deletion removes stored participant images and marks the participant record as deleted. Accounts are also closed automatically 14 days after activation regardless of participant action; see Research Workflow above.

## Local Setup

### Requirements

- Node.js 20 or later
- PostgreSQL
- Azure Blob Storage credentials
- WhatsApp Cloud API credentials
- (Optional, experimental) Azure AI Vision credentials — only required for the accuracy-audit feature at `/images`; the core registration/submission/review flow does not call this service

Qualtrics synchronization and email delivery are both optional and require their respective service credentials. Note that the Qualtrics polling cronjob always starts at server boot; if left unconfigured it will fail repeatedly (every 10 minutes) rather than being skipped.

### Install Dependencies

```sh
npm ci
npx prisma generate
```

### Configure Environment Variables

Create a `.env` file in the project root. Do not commit credentials, API keys, or other secrets.

```dotenv
# Database
DATABASE_URL=
SHADOW_DATABASE_URL=

# Session and administrative operations
SESSION_SECRET=
SUSPEND_KEY=

# WhatsApp Cloud API
OUR_PHONE_NUMBER=
WHATSAPP_API_KEY=
WHATSAPP_WEBHOOK_SECRET=

# Azure Blob Storage
AZURE_STORAGE_CONNECTION_STRING=
AZURE_STORAGE_CONTAINER_NAME=

# Azure AI Vision (optional; used only by the experimental
# accuracy-audit feature at /images)
VISION_ENDPOINT=
VISION_KEY=

# Participant email encryption (optional; only used by the Qualtrics
# sync's encrypt path and the admin "decipher email" UI on the
# Giftcard/Email-invitation pages. Not used by the core
# registration/submission/review flow.)
SECRET_EMAIL=
IV_EMAIL=

# Qualtrics synchronization (optional). Note: the polling cronjob
# starts unconditionally on server boot regardless of whether these
# are set — it is not skipped automatically. Leaving these blank
# will cause the cron to fail on every 10-minute tick rather than
# doing nothing.
QUALTRICS_SERVER=
QUALTRICS_SURVEY=
QUALTRICS_API_KEY=

# Email delivery (optional)
EMAIL_USER=
EMAIL_PASS=

# Giftbit incentives (optional; not currently called from any code
# path in this repository. Reserved for a future integration.
# Incentive fulfillment today is manual, using the CSV/JSON export
# of completed participants' emails on the Giftcard page.)
GIFTBIT_API_KEY=

# Auto-reader evaluation script (optional)
# Requires a local ./test/actual_images/ directory and a labeled
# ./test/posts_*.json file. Neither is included in this repository
# (see .gitignore) and must be supplied separately.
AZURE_EXISTING_AIPROJECT_ENDPOINT=
AZURE_EXISTING_AIPROJECT_KEY=
```

### Prepare the Database

Apply the Prisma schema to the configured PostgreSQL database:

```sh
npx prisma db push
```

To load development seed data, run:

```sh
npm run seed
```

The seed command deletes existing participants, submissions, invitations, and status records before inserting development data. Do not run it against a database containing study data.

## Running the Application

Start the local development server at `http://localhost:3000`:

```sh
npm run dev
```

Useful maintenance commands:

```sh
npm run lint
npm run typecheck
npm run auto-reader
```

`auto-reader` runs `test/auto-reader.ts`, a standalone research/evaluation script that scores an LLM's (Claude, via Azure AI Foundry) accuracy at reading odometer values from a batch of images. It is independent of the live database — it reads and writes local JSON files only. It requires the optional `AZURE_EXISTING_AIPROJECT_*` environment variables above, plus a local `./test/actual_images/` directory and a labeled `./test/posts_*.json` file that are not included in this repository.

## Fixed VMT Analysis

The offline TypeScript analysis in `analysis/` implements `analysis/docs/analysis-spec.md`. It is isolated from the deployed application and never connects to the live database.

### Private Inputs

Place these read-only exports under `./test/`:

| Path                                          | Use                                                                               |
| --------------------------------------------- | --------------------------------------------------------------------------------- |
| `test/posts_7_28_2025.json`                   | Post export                                                                       |
| `test/users_7_28_2025_non_initialized.json`   | User export                                                                       |
| `test/survey_email_encrypted.json`            | Qualtrics responses (the JSON equivalent of the CSV named in the specification)   |
| `test/odometer-readings-claude-opus-4-5.json` | Automated-reading accuracy data; retained locally but not read by this comparison |

These files, `test/images/`, and `test/actual_images/` are ignored by Git because they contain private study data. The VMT comparison does not inspect either image directory.

The survey reader uses a streaming field whitelist. The longitude is accessed only inside the deidentification boundary to derive `tz_flag`; the source value is then discarded. IP address and latitude values are skipped without being decoded into JavaScript values. The boundary writes `analysis/out/survey_deidentified.json`, with coordinates and the encrypted join key removed. Every later survey-analysis step reads this intermediate file rather than the raw survey export.

### Run

Install the Node.js dependencies and run the dedicated analysis checks:

```sh
npm ci
npm run analysis:test
npm run analysis:typecheck
npm run analysis
```

The run first stages all files in a temporary directory. Validation failures leave an existing `analysis/out/` unchanged. Publication uses a marked backup; if the process is interrupted during the directory swap, the next run restores or removes that backup safely.

Generated files include the outputs required by the specification, the exploratory `attrition.csv`, the deidentified intermediate dataset, and participant/interval comparison and Bland-Altman SVG figures. `participants.csv` and `intervals.csv` contain the paired plotting values and use `User.id`, never an email or access code, as the participant identifier.

Only `analysis/out/public/` is intended for version control. It contains byte-identical copies of the four aggregate CSV outputs, a participant-safe filtered run log, the two titleless interval comparison figures used in the manuscript, and its own disclosure README. Participant-, interval-, and respondent-level files, the full run log, all other figures, and all inputs remain ignored and private.

For the covariate requirement, `covariates.csv` reports OLS models of odometer-derived window VMT on Q11-predicted window VMT, both without and with the prespecified covariates. It also labels the post-specification reverse regressions separately and reports their slopes beside the corresponding forward slopes and inverse reverse slopes. Participant models use ordinary OLS standard errors; interval models use participant-clustered standard errors. Every design matrix must have full column rank. Categorical covariates use treatment coding, missing covariates use complete-case analysis, and both models are repeated for the `Q6_1 == 1` stratum. These choices and each model's analyzed sample size are also recorded in `run_log.txt`.

## Deployment

The included GitHub Actions workflow builds the application when changes are pushed to `main` and deploys it to the `dev` slot of an Azure App Service. Configure the required environment variables in Azure App Service application settings.

For a production build outside the workflow:

```sh
npm run build
npm start
```

The server listens on port `3000` unless `PORT` is set.
