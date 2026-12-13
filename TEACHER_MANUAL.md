# GatePass — Teacher Instruction Manual

Welcome to **GatePass**. This guide explains how teachers get access, approve first-time student enrolments, run secure attendance sessions, prevent proxy check-ins, and manage attendance records.

---

## 1. Getting Teacher Access

1. Create an account in the GatePass web app (`https://main.d1vu3m47nwftp5.amplifyapp.com` or `http://127.0.0.1:5173`) and confirm your email.
2. By default, all new accounts start in the `students` group. Ask your administrator to promote your email to **`teachers`** via AWS Cognito:
   ```powershell
   aws cognito-idp admin-add-user-to-group `
     --user-pool-id "<USER_POOL_ID>" `
     --username "<YOUR_EMAIL>" `
     --group-name teachers `
     --profile suvrajit
   ```
3. **Sign out and sign back in** so your badge in the top bar switches to **`TEACHER`**.

---

## 2. Approve First-Time Student Enrolments

New students cannot enrol their face until a teacher approves them:

1. Check the **First-Time Enrolment Approvals** card at the top of the Teacher Dashboard (auto-refreshes every 5 seconds, or click **Refresh**).
2. Verify the student's **name** and **email** against your roster or physical presence.
3. Click **Approve** to unlock their first-time face enrolment, or **Reject** to deny it.

---

## 3. Start an Attendance Session

In the **Start Attendance Session** card:

1. Enter a **Session / Class Title** (e.g., `CS401 — Lecture 5`).
2. Click **Use My Location as Centre** and allow browser Location access (unless starting directly in Demo Mode).
3. Configure thresholds (defaults shown):
   - **Radius (m):** `50` (maximum allowed distance from your classroom centre)
   - **Max GPS Accuracy (m):** `50` (rejects unreliable Wi-Fi/poor GPS readings)
   - **Liveness Threshold (%):** `80` (minimum server `DetectFaces` confidence)
   - **Face Match Threshold (%):** `90` (minimum `SearchFacesByImage` similarity)
   - **Class Headcount Limit (optional):** Count the students physically present in class and enter that number (e.g., `42`). Leave blank for unlimited.
4. Optionally check **Demo Mode (Skip Location Check)** for remote/desktop demos where students are not physically co-located.
5. Click **Start Session & Generate 15s QR**.

---

## 4. Manage the Active Session & Rotating QR

In the **Session QR & Controls** card:

- **15-Second Rotating QR:** Project the QR code on screen. A fresh cryptographic token is issued every **15 seconds** (with a 5-second scan-latency grace window).
  - For single-device or desktop testing, click **Copy QR Payload for Desktop Demo** and paste it on the student view.
- **Headcount Cap (`Headcount: X / Y`):**
  - Stops buddy attendance once `Y` students have checked in.
  - Use **Set Cap** or **Clear Cap** at any time while the session is `ACTIVE` (cannot be set lower than the number of students already checked in).
- **Demo Mode Toggle:** Click **Enable Demo Mode** / **Disable Demo Mode** on an active session. When active, an orange **DEMO MODE ENABLED** banner is shown on both Teacher and Student screens.
- **End Session:** Click **End Session** when attendance closes so no further check-ins or QR tokens are accepted.

---

## 5. Monitor, Revoke, Mark Manually & Export CSV

In the **Check-Ins** card (auto-refreshes every 5 seconds while active):

- **Live Verification Details:** View each student's check-in type (`BIOMETRIC` or `MANUAL`), timestamp, distance/GPS accuracy (or `Demo Mode`), `DetectFaces` confidence, and face match similarity.
- **Revoke Attendance:** If a proxy check-in or error occurred, click **Revoke** on that student's row and confirm. Revoking removes their attendance record and frees up **1 slot** in the session's headcount cap.
- **Mark Attendance Manually:** For students with hardware issues, enter their **Student email**, optional **Student name**, and a **Required reason** (3–300 chars), then click **Mark Present**. *(Respects the headcount cap if one is set.)*
- **Export CSV:** Click **Export CSV** to download `gatepass-<sessionId>.csv` containing all attendance records and verification details.
