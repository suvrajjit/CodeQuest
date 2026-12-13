# GatePass — Verified Biometric & Geofenced Attendance

GatePass is a mobile-friendly attendance web app built with **React + TypeScript + Vite**, **AWS Amplify Gen 2**, **Amazon Cognito**, **Amazon API Gateway (HTTP API v2)**, **AWS Lambda (TypeScript)**, **Amazon DynamoDB**, and **Amazon Rekognition**.

- **Student Guide:** See [STUDENT_MANUAL.md](./STUDENT_MANUAL.md)
- **Teacher Guide:** See [TEACHER_MANUAL.md](./TEACHER_MANUAL.md)
- **Hosted Demo URL:** `https://main.d1vu3m47nwftp5.amplifyapp.com`

---

## Architecture & Security Highlights

- **Single App, Two Server-Verified Roles (`teachers` and `students`)**
  - A Cognito `PostConfirmation` trigger (`amplify/auth/post-confirmation/handler.ts`) automatically assigns new sign-ups to the `students` group.
  - Users cannot self-assign `teachers`; an admin must add teachers via Cognito (`admin-add-user-to-group`).
  - Every API Gateway route uses a Cognito User Pool JWT authorizer, and every Lambda verifies `cognito:groups` from the verified JWT claims.
- **Privacy by Design (No Face Photos Stored)**
  - `POST /students/me/liveness` issues a single-use live camera challenge (`LOOK_STRAIGHT` or `SMILE`) stored in DynamoDB (`LivenessSessions` with TTL) and bound to `{ userId, purpose, sessionId }`.
  - The browser captures a live webcam frame (`getUserMedia`) and sends it transiently over HTTPS to Lambda.
  - Lambda verifies the challenge, eyes open, sunglasses/occlusion, pose, and confidence via Amazon Rekognition **`DetectFaces`** (`Attributes: ['ALL']`), then passes the in-memory bytes directly to **`IndexFaces`** (enrolment) or **`SearchFacesByImage`** (check-in) and immediately discards the image bytes.
  - DynamoDB stores only the Rekognition `faceId`. Students can permanently delete their `faceId` (`DELETE /students/me/face` → Rekognition `DeleteFaces`).
- **Anti-Proxy & Governance Controls**
  - **First-Time Enrolment Approval:** New students must request and receive teacher approval (`GET /students/pending-enrolments`, `POST /students/{studentId}/approval`) before completing their initial face enrolment.
  - **20-Minute Re-Enrolment QR Cooldown:** Re-enrolling a face (including deleting face data and enrolling again) locks QR scanning and check-in for 20 minutes on both server and client.
  - **Class Headcount Cap:** Teachers can set or adjust a headcount limit per session (`PATCH /sessions/{sessionId}/headcount`), enforced atomically via DynamoDB `TransactWriteCommand`.
  - **Attendance Revocation:** Teachers can revoke an attendance record (`POST /sessions/{sessionId}/revoke`), atomically deleting the check-in and freeing the headcount slot.
- **Check-In Rules (All Evaluated in Lambda)**
  1. Session is `ACTIVE`.
  2. Rotating QR token is current and unexpired (**15-second rotation** with a 5-second scan-latency grace window).
  3. Student GPS distance is within the configurable radius (**default 50 m**) and GPS accuracy meets the threshold (default **≤ 50 m**), unless the teacher explicitly enabled **Demo Mode** on that session.
  4. Only **one check-in per student per session** (composite key `(sessionId, studentId)` + `TransactWriteCommand` condition).
  5. Class **headcount limit** (if set) is not exceeded.
  6. No active **20-minute post-re-enrolment cooldown**.
  7. Server-verified `DetectFaces` challenge & quality score meet the configurable threshold (default **≥ 80%**).
  8. `SearchFacesByImage` matches the logged-in student's enrolled `faceId` (default **≥ 90%**).

---

## Prerequisites

- **Node.js** `>= 20.6` (tested with Node 22) and **npm**
- **AWS CLI v2** signed into your AWS project (`aws login`)
- Confirm your project's selected Region in **AWS Settings → View all projects → Overview → Additional Info → Region** (or `~/.aws/config`).
  > **Note on Amazon Rekognition Regions:** Standard Rekognition face APIs (`CreateCollection`, `DetectFaces`, `IndexFaces`, `SearchFacesByImage`, `DeleteFaces`) are supported in `ap-southeast-2` (Sydney) and `ap-south-1` (Mumbai). Rekognition Face Liveness streaming (`StartFaceLivenessSession`) is not available in `ap-southeast-2`, so GatePass uses server-issued `DetectFaces` live camera challenges paired with `IndexFaces` and `SearchFacesByImage`.

---

## 1. Local Setup & Verification

```bash
npm install
npm test
npx tsc -p amplify/tsconfig.json --noEmit
npm run lint
npm run build
```

- `npm test` runs the Vitest suite covering auth & roles, sessions & 15s rotating QR, 50 m geofence & GPS accuracy, first-time teacher approval, 20-minute re-enrolment cooldown, headcount cap, attendance revocation, manual attendance, and CSV export.

---

## 2. Deploy the Amplify Gen 2 Sandbox

Sign in to AWS CLI first:

```bash
aws login --profile suvrajit
aws sts get-caller-identity --profile suvrajit
```

Deploy the sandbox backend (creates Cognito, DynamoDB tables, Lambdas, HTTP API v2, and generates `amplify_outputs.json`):

```bash
$env:AWS_PROFILE = "suvrajit"
$env:AWS_REGION = "ap-southeast-2"
# Optional if also hosting frontend on Amplify Hosting:
$env:FRONTEND_ORIGIN = "https://main.<APP_ID>.amplifyapp.com"
npx ampx sandbox --profile suvrajit --once
```

Start the local Vite dev server:

```bash
npm run dev -- --host 127.0.0.1 --port 5173
```

Open `http://127.0.0.1:5173` (camera and GPS permissions work on `localhost`/`127.0.0.1` or HTTPS).

---

## 3. Promote a User to the `teachers` Group

New sign-ups are automatically added to `students`. To grant a user teacher access, run this admin command (replace `<USER_POOL_ID>` from `amplify_outputs.json` and `<TEACHER_EMAIL>`):

```bash
aws cognito-idp admin-add-user-to-group \
  --user-pool-id "<USER_POOL_ID>" \
  --username "<TEACHER_EMAIL>" \
  --group-name teachers \
  --profile suvrajit
```

Have the teacher sign out and sign back in so their Cognito ID token includes `cognito:groups: ["teachers"]`.

---

## 4. Deploy Frontend to AWS Amplify Hosting

### Option A: Direct Manual ZIP Deploy (used for `d1vu3m47nwftp5`)

1. Ensure `FRONTEND_ORIGIN` is included in API Gateway CORS (`npx ampx sandbox --profile suvrajit --once`).
2. Build `dist/` locally (`npm run build`), package `dist/` into a forward-slash ZIP (`gatepass-dist.zip`), and deploy via `aws amplify create-deployment` / `start-deployment`:
   ```powershell
   npm run build
   # Package dist/ with '/' path separators (not backslashes) for Linux extraction
   # then upload to zipUploadUrl from `aws amplify create-deployment` and run `aws amplify start-deployment`.
   ```

### Option B: Git-Connected Amplify Gen 2 CI/CD

1. Push this repository to GitHub (`amplify_outputs.json` stays gitignored and is generated during build by `amplify.yml`).
2. Create an Amplify Gen 2 app connected to your repository, attach an IAM service role with `AmplifyBackendDeployFullAccess` (with `aws:SourceAccount` / `aws:SourceArn` trust conditions), create the `main` branch, and trigger a `RELEASE` build.

---

## 5. Hackathon Demo Walkthrough

1. **Teacher:** Sign in → approve pending first-time students → click **Use My Location as Centre** (or enable **Demo Mode** for remote demos), optionally set **Class Headcount Limit**, and click **Start Session & Generate 15s QR**.
2. **Student:** Sign in → **Accept Privacy Consent** → **Request Teacher Approval** → once approved, click **Enrol Face Now** and complete the live camera challenge (`DetectFaces` + `IndexFaces`).
3. **Check In:** Student scans the 15s rotating QR (or pastes the payload on desktop), shares GPS location (unless Demo Mode is active), and completes the live camera challenge (`DetectFaces` + `SearchFacesByImage`). Any failed check displays the exact rule-by-rule reason.
4. **Anti-Proxy & Management:**
   - Re-enrolling a face triggers a **20-minute QR scan cooldown**.
   - Exceeding the **Headcount Limit** blocks further self check-ins.
   - Teacher can **Revoke** any attendance entry, **Mark Attendance Manually** with a reason, **Export CSV**, and **End Session**.
5. **Privacy Check:** Student clicks **Delete Face Data** to remove their `faceId` from Amazon Rekognition and DynamoDB.

---

## 6. Cleanup (Delete All AWS Resources)

To avoid ongoing charges after the hackathon:

1. **Delete the Amplify Hosting app:**
   ```bash
   aws amplify delete-app --app-id "d1vu3m47nwftp5" --profile suvrajit
   ```
2. **Delete the Amplify Gen 2 sandbox stack:**
   ```bash
   npx ampx sandbox delete --profile suvrajit -y
   ```
3. **Delete the Amazon Rekognition face collection** (created dynamically at runtime on first enrolment):
   ```bash
   aws rekognition delete-collection --collection-id gatepass-faces --profile suvrajit
   ```
4. **If you created a Git-connected IAM service role**, detach `AmplifyBackendDeployFullAccess` and delete the role.
