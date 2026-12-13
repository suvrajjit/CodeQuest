# GatePass — Student Instruction Manual

Welcome to **GatePass**. This guide walks you through signing up, enrolling your face once, checking in to class sessions, and managing your biometric privacy.

---

## 1. Sign Up & Sign In

1. Open the GatePass web app:
   - **Hosted (recommended for mobile phones):** `https://main.d1vu3m47nwftp5.amplifyapp.com`
   - **Local testing:** `http://127.0.0.1:5173`
2. Click **Create Account** and register with your **email**, **password**, and **full name**.
3. Enter the verification code sent to your email to confirm your account, then sign in.
4. New accounts are automatically placed in the **`students`** role.

---

## 2. Privacy Consent & First-Time Teacher Approval

1. In the **Face Privacy & One-Time Enrolment** card, read the privacy notice:
   - GatePass **never stores your face photos**.
   - Only an opaque Amazon Rekognition **`faceId`** (a mathematical identifier) is stored, and you can delete it at any time.
2. Check the consent box and click **Accept Privacy Consent**.
3. For your **first-time enrolment**, click **Request Teacher Approval**.
4. Wait for your teacher to approve your request (the page checks automatically every 5 seconds, or click **Check Approval Status**).

---

## 3. Enrol Your Face (One-Time Setup)

1. Once approved, click **Enrol Face Now**.
2. Allow **Camera permission** when your browser prompts you.
3. Follow the on-screen live challenge (for example: *"Look straight at the camera with both eyes open"*) in clear, even lighting without sunglasses or face obstructions.
4. Click **Capture Live Photo & Verify**.
5. When successful, your badge updates to **Face Enrolled**.

> **Important Anti-Proxy Rule (20-Minute Cooldown):**
> If you later click **Re-enrol Face** (or delete your face data and enrol again), **QR code scanning and check-in are locked for 20 minutes** on both the app and server to prevent proxy enrolment.

---

## 4. Check In to an Active Class Session

### Step 1: Scan Session QR
1. Tap **Scan Session QR** and point your rear camera at the teacher's screen.
   - Note: The QR code rotates every **15 seconds**, so scan a current code.
   - *Desktop testing option:* Paste the JSON QR payload into the text box and click **Apply**.
2. Confirm the **Session** title (and **Class Headcount** if capped) appears below.

### Step 2: Share GPS Location
1. Unless your teacher enabled **Demo Mode** (which displays a **DEMO MODE: Location Skipped** banner), tap **Share My Location** and allow browser **Location permission**.
2. Wait for coordinates and GPS accuracy (`±... m`) to appear.
   - Readings with poor GPS accuracy (worse than the session's limit, default `50 m`) or outside the session radius (default `50 m`) will be rejected.

### Step 3: Live Face Check & Submit
1. Tap **Verify Face Liveness & Check In**.
   - Any active QR scanner camera stream closes automatically before your front camera opens.
2. Read the live challenge prompt (for example, **Smile clearly** or **Look straight**), then tap **Capture Live Photo & Verify**.
3. View the **Verification Breakdown**:
   - If accepted, your attendance is recorded and appears under **My Attendance History**.
   - If rejected, the checklist highlights the exact rule that failed (expired QR, outside radius, poor GPS accuracy, headcount full, 20-minute re-enrolment cooldown, failed challenge, face mismatch, or already checked in).

---

## 5. View History & Delete Face Data

- **My Attendance History:** Scroll to the bottom card (or click **Refresh**) to see all biometric and manual check-ins.
- **Delete Face Data:** In the **Face Privacy** card, click **Delete Face Data** to permanently delete your `faceId` from Amazon Rekognition and DynamoDB.

---

## Troubleshooting

- **"Camera error: Could not start video source"**: Close any other browser tab or app currently using your webcam, refresh the page, and retry.
- **High GPS uncertainty (e.g., `±200 m`) on a laptop**: Laptops use Wi-Fi/IP positioning instead of GPS. Switch to your smartphone with GPS enabled, or ask the teacher if **Demo Mode** is active for a remote demo.
- **"QR token has expired"**: QR codes rotate every 15 seconds. Scan or copy the latest QR code and complete the face check right away.
