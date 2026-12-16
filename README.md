# dong — Smart Video Doorbell

**dong** turns an Android smartphone into an outdoor smart video doorbell kiosk paired directly with a browser-based dashboard. Live video, two-way intercom audio, motion detection, push ring alerts, and MP4 event recordings all work peer-to-peer—with recorded footage stored locally on the phone rather than in the cloud.

---

## Architecture

```mermaid
flowchart LR
  Phone["Android Doorbell App (Expo + DoorbellEngine)"]
  Web["Web Viewer Dashboard (Vite + React)"]
  MQTT["MQTT over WSS Broker (Signaling & Presence)"]
  Ntfy["ntfy Server (Push Ring Alerts)"]

  Phone <-- "HMAC-SHA256 Signed Signaling" --> MQTT
  Web <-- "HMAC-SHA256 Signed Signaling" --> MQTT
  Phone -- "Priority-5 Alert + Live View Link" --> Ntfy
  Ntfy -. "Notification Tap (?view=live)" .-> Web
  Phone <-- "WebRTC Video/Audio + dong-control DataChannel" --> Web
```

### How It Works

1. **Always-Ready Doorbell Unit (`application/`):** Runs full-screen on an Android phone with an integrated native WebRTC frame/audio pipeline (`modules/doorbell-engine/`). It captures portrait video (`1280×720` @ `24 fps` ideal), runs on-device luma-grid motion detection, and records H.264/AAC MP4 clips locally whenever someone rings, motion is detected (optional), or you trigger manual recording.
2. **Private MQTT Signaling:** Both sides derive a 32-character topic hash from `SHA-256("dong:v1:<doorbellId>:<pairingSecret>")` and exchange presence and WebRTC handshake messages over `dong/v1/<hash>/presence` and `dong/v1/<hash>/signal`. Every signaling envelope is signed with HMAC-SHA256 and verified against a 120-second timestamp window.
3. **Push Notifications via `ntfy`:** Pressing the doorbell plays a local chime, triggers haptics, records an MP4 clip, publishes an MQTT `ring_alert`, and posts a priority-5 alert to `ntfy` with an **Open Live View** action button.
4. **Peer-to-Peer Web Dashboard (`website/`):** Connects directly to the phone over WebRTC for live portrait video, Hold-to-Talk or Hands-Free two-way audio, live snapshot capture, remote rule updates, and chunked MP4 clip streaming/downloading over the `dong-control` DataChannel.

---

## Key Features

### Outdoor Doorbell App (`application/`)
- **Kiosk Doorbell Screen:** Tactile ring button with animated pulse halo, live camera preview during rings/calls, local chime playback, and ring cooldown timer.
- **Screen Idle & Motion Wake:** Choose between `blackout_motion` (screen blacks out after timeout and wakes on tap, ring, or camera motion) or `dim_always_on` (dims screen to low brightness).
- **On-Device MP4 Recording:** Hardware-encoded H.264 video (`1.2 Mbps`, `20 fps`) + AAC audio (`64 kbps`) with `360px` JPEG thumbnails saved locally on the device.
- **Auto-Cleanup Quota:** Configurable local storage cap (`4 GB` default; `4 GB`, `32 GB`, `64 GB`, `128 GB` options). When exceeded, oldest `motion` clips are purged first to preserve `ring` and `manual` recordings.
- **Android Kiosk Lock:** Immersive system-bar hiding and hardware Back button blocking, Screen Pinning (`startLockTask`), or full zero-prompt **Device Owner Lock Task** mode via ADB.
- **PIN-Protected Admin Console:** Long-press the `[DONG]` badge (`1.8s`) and enter the numeric PIN (default `1234`) to view telemetry, run diagnostics (`ntfy`, chime, 15s test clip), display/share the pairing QR code, configure rules, and play local recordings.

### Web Viewer Dashboard (`website/`)
- **Live CCTV View & Two-Way Intercom:** Adaptive portrait/landscape viewport (`Fit`/`Fill` toggle), incoming ring alert banner, speaker mute/unmute, **Hold to Talk**, **Hands-Free** mic mode, manual clip recording, and PNG frame snapshots.
- **Phone Footage Archive:** Filter saved clips (`all`, `ring`, `motion`, `manual`), inspect thumbnails, stream MP4s directly from the phone over WebRTC DataChannel (`16 KB` chunks), play in-browser, download MP4s, or delete clips remotely.
- **Remote Rules Sync & Easy Pairing:** Press and hold **Settings** for **3 seconds** to edit browser pairing (supports pasting the full pairing URL, manual credentials, and optional TURN relay) or push updated doorbell rules live to the phone.

---

## Repository Structure

```text
dong/
├── AGENTS.md
├── application/                        # Expo / React Native doorbell app (Android target)
│   ├── app.json                        # Expo config (com.dong.doorbell, scheme: dong)
│   ├── eas.json                        # EAS Build profiles (preview APK / production)
│   ├── assets/sounds/chime.wav         # Doorbell chime audio
│   ├── modules/doorbell-engine/        # Local Expo Android native module
│   │   ├── src/index.ts                # TypeScript bridge to DoorbellEngine
│   │   └── android/src/main/java/expo/modules/doorbellengine/
│   │       ├── DoorbellEngineModule.kt       # Expo Module API & telemetry
│   │       ├── DoorbellEnginePackage.kt      # WebRTC audio/video hooks & lifecycle
│   │       ├── DoorbellFrameCoordinator.kt   # WebRTC VideoFrameProcessor ("dong_doorbell")
│   │       ├── DoorbellMotionDetector.kt     # 16x12 Y-plane luma motion detection
│   │       ├── DoorbellMp4Recorder.kt        # MediaCodec + MediaMuxer H.264/AAC recorder
│   │       ├── DoorbellAudioBridge.kt        # WebRTC audio tap + AudioRecord fallback
│   │       ├── DoorbellKioskManager.kt       # Immersive mode, Screen Pinning & Lock Task
│   │       └── DoorbellDeviceAdminReceiver.kt
│   └── src/
│       ├── app/
│       │   ├── _layout.tsx             # Permissions, keep-awake, BackHandler & init
│       │   ├── index.tsx               # Outdoor doorbell kiosk screen
│       │   └── admin.tsx               # PIN-protected admin console
│       ├── components/                 # BlackoutOverlay, PinModal, QrCodeSvg
│       ├── hooks/useDoorbellState.ts   # Runtime state subscription hook
│       ├── services/                   # Controller, MQTT signaling, crypto, ntfy, storage
│       └── types/doorbell.ts           # Shared protocol & state types
└── website/                            # Vite + React + Tailwind CSS v4 web dashboard
    ├── vercel.json                     # Vercel SPA rewrite configuration
    └── src/
        ├── App.tsx                     # Dashboard layout & auto-connect on ?view=live
        ├── components/                 # TopNav, LiveViewStage, RecordingsDrawer, SettingsModal
        ├── services/                   # configStore, Web Crypto HMAC, DongWebRtcViewer
        └── types/doorbell.ts
```

---

## Getting Started

### Prerequisites

- **Node.js** (LTS) and **npm**
- **Android SDK / Android Studio** (for local native builds) or an **Expo EAS** account (`eas-cli`)
- A dedicated **Android phone** for the doorbell unit (the native `doorbell-engine` module targets Android and uses `react-native-webrtc`, so **Expo Go is not supported**)

### 1. Build & Run the Android Doorbell App (`application/`)

```bash
cd application
npm install
```

Because `application/` includes custom native Kotlin code (`modules/doorbell-engine`) and `react-native-webrtc`, build and run a native Android development or APK build:

```bash
# Local Android development build (connected device or emulator)
npx expo run:android

# Or build a standalone Android APK in the cloud via EAS
npx eas-cli@latest build --platform android --profile preview
```

Useful development checks in `application/`:

```bash
npm start            # Start Metro dev server for an existing dev build
npm run lint         # Run Expo ESLint checks
npx tsc --noEmit     # TypeScript typecheck
npx expo-doctor      # Validate Expo SDK dependencies & config
```

### 2. Run & Deploy the Web Dashboard (`website/`)

```bash
cd website
npm install
npm run dev
```

Build and verify for production:

```bash
npm run build        # Typecheck (tsc -b) and build static bundle into dist/
npm run lint         # Run ESLint
npm run preview      # Preview production build locally
```

#### Optional Environment Variables (`website/`)

The dashboard can be pre-configured at build time via Vite environment variables (stored in `website/.env.local`, for example), though pairing via QR code / URL or the Settings modal is usually simpler:

| Variable | Description | Default |
| --- | --- | --- |
| `VITE_DONG_DOORBELL_ID` | Doorbell identifier | `""` |
| `VITE_DONG_PAIRING_SECRET` | Shared HMAC pairing secret | `""` |
| `VITE_DONG_NAME` | Display name | `"Front Door"` |
| `VITE_DONG_BROKER_URL` | MQTT over WSS broker URL | `"wss://broker.emqx.io:8084/mqtt"` |
| `VITE_DONG_TURN_URL` | Optional TURN relay URL | `""` |
| `VITE_DONG_TURN_USER` | Optional TURN username | `""` |
| `VITE_DONG_TURN_CREDENTIAL` | Optional TURN credential | `""` |

#### Deploying to Vercel

`website/vercel.json` already rewrites all routes to `/`. Point a Vercel project at the `website` root directory (build command `npm run build`, output directory `dist`), then set the resulting URL as **Vercel Website URL** inside the phone's Admin Console so `ntfy` notifications open your deployment.

---

## Pairing & Usage

1. **Open Admin Console on the Phone:** On the doorbell screen, press and hold the top-left **`DONG / FRONT DOOR`** pill for ~1.8 seconds and enter the Admin PIN (default: `1234` — change this in **Rules & Setup**).
2. **Set Your Website URL & Notifications:**
   - Under **Rules & Setup**, set **Vercel Website URL** to your hosted web dashboard URL (defaults to `https://dong-doorbell.vercel.app`).
   - Note the auto-generated **ntfy Topic** (e.g., `dong-alerts-...`) and subscribe to that topic in the [ntfy](https://ntfy.sh) mobile or desktop app to receive ring notifications.
   - Tap **Save** in the top-right corner.
3. **Pair Your Browser:**
   - In the Admin **Overview** tab, scan the QR code or use **Share Pairing Link** to open the URL (`?d=<doorbellId>&k=<pairingSecret>&b=<brokerUrl>&name=<doorbellName>`).
   - The web dashboard automatically saves the credentials to `localStorage` and strips the secret query parameters from the browser address bar.
   - Alternatively, press and hold **Settings** in the web dashboard header for **3 seconds**, open the **Pairing** tab, and paste the pairing URL or enter the credentials manually.
4. **Optional TURN Server (Strict NATs / Cellular):** WebRTC uses Google and Cloudflare STUN servers by default. If your phone or viewer sits behind symmetric NAT or restrictive firewalls, configure a TURN server (`turn:...`) in both the phone Admin **Rules & Setup** tab and the web **Settings → Pairing** tab.

---

## Dedicated Android Kiosk Lock (Optional ADB Setup)

When **Lock App in Kiosk Mode** is enabled, `dong` hides Android system bars and blocks the hardware Back button. Without elevated privileges, Android prompts the user to confirm Screen Pinning (`startLockTask()`).

For silent, zero-prompt **Device Owner Lock Task** mode (disabling Home, Recents, notifications, and Back until unlocked from the PIN-protected Admin Console):

1. Ensure the device has **no Google/work accounts** added yet (Android requirement for `set-device-owner`, or factory-reset first).
2. Install the app on the phone and connect via USB with ADB debugging enabled.
3. Run once:
   ```bash
   adb shell dpm set-device-owner com.dong.doorbell/expo.modules.doorbellengine.DoorbellDeviceAdminReceiver
   ```
4. Use **Exit Kiosk Mode** or **Lock Kiosk Now** in the Admin **Overview** tab whenever you need to exit temporarily for maintenance.

---

## Default Settings & Protocol Reference

| Setting | Default | Notes |
| --- | --- | --- |
| Admin PIN | `1234` | Numeric, 4–8 digits |
| MQTT Broker | `wss://broker.emqx.io:8084/mqtt` | Presence published every `12s` (stale after `45s`) |
| `ntfy` Server | `https://ntfy.sh` | Supports optional Bearer token (`ntfyToken`) |
| Ring Clip Duration | `45s` | Options: `20s`, `45s`, `60s`, `90s` (extends up to +90s during live call) |
| Ring Cooldown | `15s` | Options: `10s`, `15s`, `30s` (min `5s`) |
| Motion Loop Recording | `false` (off) | Clip options: `15s`, `20s`, `30s`; default sensitivity `62` |
| Auto-Cleanup Storage Cap | `4 GB` (`4096 MB`) | Options: `4 GB`, `32 GB`, `64 GB`, `128 GB` |
| Screen Idle Mode | `blackout_motion` | `blackout_motion` (brightness `0` + tap/motion wake) or `dim_always_on` (`0.18`) |
| Idle Timeout | `20s` | Options: `12s`, `20s`, `30s`, `45s` (min `8s`) |

### Signaling & DataChannel

- **MQTT Topics:** `dong/v1/<hash>/presence` (retained JSON + MQTT Last Will offline payload) and `dong/v1/<hash>/signal` (`qos: 1`), where `<hash>` is the first 32 hex characters of `SHA-256("dong:v1:<doorbellId>:<pairingSecret>")`.
- **Envelope Signing:** `{ v: 1, id, from, sessionId, ts, type, payload, sig }` signed with HMAC-SHA256 over `v|id|from|sessionId|ts|type|JSON(payload)`. Signal types: `ring_alert`, `connect_request`, `offer`, `answer`, `ice`, `hangup`, `ping`.
- **WebRTC DataChannel (`dong-control`):** JSON commands (`get_state`, `list_clips`, `get_thumbnails`, `stream_clip`, `cancel_stream`, `delete_clip`, `start_manual_record`, `stop_manual_record`, `update_settings`, `speaker_state`) and binary MP4 streaming in `16 KB` chunks.

---

## License

The `application/` package includes an MIT License file at [`application/LICENSE`](application/LICENSE).
