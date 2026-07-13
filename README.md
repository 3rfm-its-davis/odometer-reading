# Odometer Reading

Odometer Reading is a research data-collection system for studies that measure vehicle miles traveled (VMT). Participants register and submit photographs of their vehicle odometers through WhatsApp. The system stores each submission, estimates the vehicle mileage with OCR, and provides researchers with an administrative interface to review and manage the data.

## Background

Accurate VMT measurement is important for transportation research, planning, and the evaluation of policies intended to reduce travel-related emissions. Existing methods involve tradeoffs: self-reported travel surveys can be inexpensive and collect rich participant characteristics, but are vulnerable to recall and rounding errors; GPS-based methods can be more precise, but may be intrusive and costly to scale; and passively collected data can be accurate but often lack information about travelers and their trips.

This project investigates whether repeated odometer photographs can help address this gap. By collecting readings at multiple points in time, researchers can calculate the change in an individual vehicle's odometer and estimate VMT over the intervening period. WhatsApp provides a familiar, low-burden channel for submitting images without requiring a dedicated study app or continuous location tracking.

The system was developed and evaluated in a pilot study as a potential complement to travel surveys or as a standalone approach for VMT data collection. The pilot demonstrated that participants could submit usable odometer images through WhatsApp, while also identifying challenges for future deployments, including recruitment, participant retention, and consistent timing of image submissions.

## Related Research

The project is documented in the National Center for Sustainable Transportation research report, [*Data Collection of Odometer Images via WhatsApp to Measure Vehicle Miles Traveled*](https://escholarship.org/uc/item/201603jv) (June 2025).

An anonymized pilot-study dataset is available through Dryad under a [CC0 public-domain dedication](https://doi.org/10.5061/dryad.g79cnp62m). The public dataset excludes email addresses, phone numbers, and image binaries.

## Research Workflow

1. Researchers create or import participant records, including unique access codes.
2. Participants register their phone number by sending their access code to the study's WhatsApp number.
3. Participants submit odometer photographs through WhatsApp.
4. The system stores the image, extracts a candidate mileage reading using OCR, and creates a submission record.
5. Researchers review the image and reading, then approve, correct, or reject the submission.
6. The system can send confirmation messages, reminders, and incentives through connected services.

Participants can also request help, delete an individual image, close their account, or request deletion of their account data through WhatsApp commands.

## Capabilities

- Participant registration and messaging through WhatsApp
- Odometer-image collection and storage in Azure Blob Storage
- Automated mileage extraction with Azure AI Vision OCR
- Researcher review of submitted images and mileage values
- Approval, rejection, correction, and status tracking for submissions
- Participant, submission, and invitation tables with JSON and CSV exports
- WhatsApp template messages for confirmations and reminders
- Optional Qualtrics synchronization to create participant records from survey responses
- Support for participant data-deletion requests

## System Components

- Web application: Remix, React, Express, Vite, and Tailwind CSS
- Data store: PostgreSQL with Prisma
- Image storage: Azure Blob Storage
- OCR: Azure AI Vision
- Participant communication: WhatsApp Cloud API
- Hosting: Azure App Service

## Data and Privacy Considerations

The application processes participant contact details and odometer photographs. Researchers should configure access controls, data retention practices, consent materials, and deletion procedures in accordance with their study protocol and applicable privacy requirements.

The application supports image-level deletion and account-level deletion requests. Account-level deletion removes stored participant images and marks the participant record as deleted.

## Local Setup

### Requirements

- Node.js 20 or later
- PostgreSQL
- Azure Blob Storage and Azure AI Vision credentials
- WhatsApp Cloud API credentials

Qualtrics synchronization, email delivery, and Giftbit incentives require their respective service credentials.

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

# Azure AI Vision
VISION_ENDPOINT=
VISION_KEY=

# Participant email encryption
SECRET_EMAIL=
IV_EMAIL=

# Qualtrics synchronization (optional)
QUALTRICS_SERVER=
QUALTRICS_SURVEY=
QUALTRICS_API_KEY=

# Email delivery (optional)
EMAIL_USER=
EMAIL_PASS=

# Giftbit incentives (optional)
GIFTBIT_API_KEY=

# Auto-reader test (optional)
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

`auto-reader` requires the optional Azure AI Foundry environment variables and test images.

## Deployment

The included GitHub Actions workflow builds the application when changes are pushed to `main` and deploys it to the `dev` slot of an Azure App Service. Configure the required environment variables in Azure App Service application settings.

For a production build outside the workflow:

```sh
npm run build
npm start
```

The server listens on port `3000` unless `PORT` is set.
