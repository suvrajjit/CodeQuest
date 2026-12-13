# GatePass — Verified Biometric & Geofenced Attendance

GatePass is a mobile-friendly hackathon attendance web app built with **React + TypeScript + Vite**, **AWS Amplify Gen 2**, **Amazon Cognito**, **Amazon API Gateway (HTTP API v2)**, **AWS Lambda (TypeScript)**, **Amazon DynamoDB**, and **Amazon Rekognition** (Face Liveness + Face Collections).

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
- **Single-Use Liveness Sessions**
  - Every liveness session is stored in DynamoDB (`LivenessSessions` with TTL) bound to `{ userId, purpose, sessionId }` and atomically marked `used = true` via `ConditionExpression` on first verification.
- **Check-In Rules (All Evaluated in Lambda)**
  1. Session is `ACTIVE`.
  2. Rotating QR token is current and unexpired (**15-second rotation** with a 5-second scan-latency grace window).
  3. Student GPS distance is within the configurable radius (**default 50 m**) and GPS accuracy meets the threshold (default **≤ 50 m**), unless the teacher explicitly enabled **Demo Mode** on that session.
  4. Server-side Face Liveness score meets the configurable threshold (default **≥ 80%**).
  5. `SearchFacesByImage` matches the logged-in student's enrolled `faceId` (default **≥ 90%**).
  6. Only **one check-in per student per session** (composite key `(sessionId, studentId)` + `attribute_not_exists(studentId)` conditional write).

---

## Prerequisites

- **Node.js** `>= 20.6` (tested with Node 22) and **npm**
- **AWS CLI v2** signed into your AWS project (`aws login`)
- Confirm your project's selected Region in **AWS Settings → View all projects → Overview → Additional Info → Region** (or `~/.aws/config`).
  > **Note on Amazon Rekognition Face Liveness Regions:** Per AWS documentation, standard Rekognition collection APIs (`CreateCollection`, `IndexFaces`, `SearchFacesByImage`, `DeleteFaces`) are supported in `ap-southeast-2` and `ap-south-1`, while Rekognition Face Liveness streaming (`StartFaceLivenessSession`) endpoints are listed for `ap-south-1`, `ap-northeast-1`, `ap-southeast-5`, `ap-southeast-7`, `us-east-1`, `us-west-2`, `eu-west-1`, and `sa-east-1`. Ensure your selected project Region supports all services you deploy.

---

## 1. Local Setup & Verification

```bash
npm install
npm test
npm run build
```

- `npm test` runs the Vitest suite covering Step 1 (auth & roles), Step 2 (sessions & 15s rotating QR), Step 3 (50 m Haversine geofence & GPS accuracy), and Steps 4–5 (consent, single-use liveness, face enrolment/deletion, check-in Rules 1–6, manual attendance, and CSV export).

---

## 2. Deploy the Amplify Gen 2 Sandbox

Sign in to AWS CLI first:

```bash
aws login --profile suvrajit
aws sts get-caller-identity --profile suvrajit
```

Deploy the sandbox backend (this creates Cognito, DynamoDB tables, Lambdas, HTTP API v2, and generates `amplify_outputs.json`):

```bash
npx ampx sandbox --profile suvrajit --once
```

Start the local Vite dev server:

```bash
npm run dev
```

Open `http://localhost:5173` (note: camera/GPS permissions work on `localhost` or HTTPS).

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

## 4. Production Deployment (AWS Amplify Hosting)

1. Push this repository to GitHub (verify `amplify_outputs.json` is **not** committed — it is gitignored and generated during the Amplify build via `amplify.yml`).
2. Create the Amplify Hosting app, least-privilege service role, and branch:

```bash
APP_ID=$(aws amplify create-app \
  --name gatepass \
  --repository "https://github.com/<OWNER>/<REPO>" \
  --access-token "<GITHUB_TOKEN>" \
  --query 'app.appId' --output text \
  --profile suvrajit)

ACCOUNT=$(aws sts get-caller-identity --query Account --output text --profile suvrajit)
APP_ARN=$(aws amplify get-app --app-id "$APP_ID" --query 'app.appArn' --output text --profile suvrajit)
ROLE_NAME="AmplifyBackendRole-${APP_ID}"

aws iam create-role \
  --role-name "$ROLE_NAME" \
  --assume-role-policy-document "{
    \"Version\": \"2012-10-17\",
    \"Statement\": [{
      \"Effect\": \"Allow\",
      \"Principal\": {\"Service\": \"amplify.amazonaws.com\"},
      \"Action\": \"sts:AssumeRole\",
      \"Condition\": {
        \"StringEquals\": {\"aws:SourceAccount\": \"${ACCOUNT}\"},
        \"ArnLike\": {\"aws:SourceArn\": \"${APP_ARN}/branches/*\"}
      }
    }]
  }" --profile suvrajit

aws iam attach-role-policy \
  --role-name "$ROLE_NAME" \
  --policy-arn arn:aws:iam::aws:policy/service-role/AmplifyBackendDeployFullAccess \
  --profile suvrajit

ROLE_ARN=$(aws iam get-role --role-name "$ROLE_NAME" --query 'Role.Arn' --output text --profile suvrajit)
aws amplify update-app --app-id "$APP_ID" --iam-service-role-arn "$ROLE_ARN" --profile suvrajit

aws amplify create-branch --app-id "$APP_ID" --branch-name main --profile suvrajit
aws amplify start-job --app-id "$APP_ID" --branch-name main --job-type RELEASE --profile suvrajit
```

---

## 5. Hackathon Demo Walkthrough

1. **Teacher:** Sign in → click **Use My Location as Centre** (or toggle **Demo Mode** if presenting remotely) → **Start Session & Generate 15s QR**.
2. **Student (on phone or second browser):** Sign in → **Accept Privacy Consent** → **Enrol Face Now** (completes Face Liveness + `IndexFaces`).
3. **Check In:** Student scans the rotating 15s QR (or pastes the QR payload in desktop demo mode), shares GPS location, and completes Face Liveness.
   - If any check fails (expired QR, poor GPS accuracy, outside 50 m radius, low liveness score, face mismatch, or duplicate check-in), the UI shows the exact rule-by-rule failure reason.
4. **Teacher Dashboard:** Watch check-ins auto-refresh every 5 seconds, optionally test **Mark Attendance Manually** (requires a reason), click **Export CSV**, and **End Session**.
5. **Privacy Check:** Student clicks **Delete Face Data** to remove their `faceId` from Amazon Rekognition and DynamoDB.

---

## 6. Cleanup (Delete All AWS Resources)

To avoid ongoing charges after the hackathon:

1. **Delete the Amplify Gen 2 sandbox stack:**
   ```bash
   npx ampx sandbox delete --profile suvrajit -y
   ```
2. **Delete the Amazon Rekognition face collection** (created dynamically at runtime on first enrolment):
   ```bash
   aws rekognition delete-collection --collection-id gatepass-faces --profile suvrajit
   ```
3. **If deployed to Amplify Hosting**, delete the app and its IAM service role:
   ```bash
   aws amplify delete-app --app-id "<APP_ID>" --profile suvrajit
   aws iam detach-role-policy --role-name "AmplifyBackendRole-${APP_ID}" --policy-arn arn:aws:iam::aws:policy/service-role/AmplifyBackendDeployFullAccess --profile suvrajit
   aws iam delete-role --role-name "AmplifyBackendRole-${APP_ID}" --profile suvrajit
   ```
