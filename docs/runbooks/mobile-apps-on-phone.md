# Runbook: build the mobile apps and test them on an Android phone

How to build the customer app (`apps/customer-mobile`) and the courier app
(`apps/courier-mobile`) and run them on a real Android phone against the API on your PC. Written
from the first phone test (session 29, Samsung Galaxy S21 FE, Windows 11).

Start the PC side first: [`local-development.md`](local-development.md), section "Start
everything". At least PostgreSQL, Redis, storage, the API and the worker must be running.

## What you need

### On the PC (once)

| Tool | Where it is on the session-29 PC | Notes |
|---|---|---|
| Flutter (stable, 3.50 or newer) | on `PATH` | `flutter doctor` must show the Android toolchain as ✓ |
| Android SDK | `D:\Android\Sdk` | `flutter config --android-sdk D:\Android\Sdk` if Flutter cannot find it |
| `adb` (Android Debug Bridge) | `D:\Android\Sdk\platform-tools\adb.exe` | not on `PATH` there; use the full path, or add the folder to `PATH` |
| A JDK for Gradle | JDK 26 installed | **JDK 21 is recommended.** With JDK 26 the build needs a workaround: see [Build the apps](#build-the-apps) |
| A USB cable that carries data | | some charge-only cables do not work |
| **Free disk space** on the project drive | D: had 6 GB free in session 29 and builds failed | keep **at least 10 GB free**: each app's build folder grows to about 2 GB, and Gradle needs room for temporary files on top |

Dart packages, once after cloning (from the repository root):

```powershell
pnpm mobile:get
```

```powershell
pnpm mobile:generate
```

`mobile:generate` creates the Dart API client from `packages/api-spec/openapi.json`; run it again
after every API change.

### On the phone (once)

1. **Turn on Developer options:** Settings → About phone → Software information → tap **Build
   number** seven times (enter the PIN when asked). On other brands the build number is under
   About phone directly.
2. **Turn on USB debugging:** Settings → Developer options → **USB debugging** on.
3. Plug the phone into the PC with the USB cable. If the phone asks for the USB mode, choose
   **File transfer** (some phones refuse debugging in charge-only mode).
4. The phone shows **"Allow USB debugging?"** with the PC's key fingerprint: tick **Always allow
   from this computer** and tap **Allow**.
5. Some brands need extra switches: Xiaomi **Install via USB**, Oppo/Realme **Disable permission
   monitoring**. Samsung needs nothing more.

Check the PC sees the phone:

```powershell
D:\Android\Sdk\platform-tools\adb.exe devices -l
```

Expected: one line ending in `device` (for example `R5CW80XLDYD device … model:SM_G990U2`).
`unauthorized` means step 4 was missed: unplug, plug in again and allow. An empty list means the
cable, the USB mode or USB debugging.

## Connect the phone to the API

The apps call the API at the address built into them (`API_BASE_URL`). There are two ways to
reach the PC.

### Option A (recommended): through the USB cable

`adb reverse` makes the phone's own `127.0.0.1` ports lead to the PC over the cable. No Wi-Fi or
firewall setup is needed, and product pictures load too, because the file storage port is
forwarded as well:

```powershell
D:\Android\Sdk\platform-tools\adb.exe reverse tcp:3000 tcp:3000
```

```powershell
D:\Android\Sdk\platform-tools\adb.exe reverse tcp:8333 tcp:8333
```

Check:

```powershell
D:\Android\Sdk\platform-tools\adb.exe reverse --list
```

```powershell
D:\Android\Sdk\platform-tools\adb.exe shell curl -s http://127.0.0.1:3000/api/v1/health/live
```

Expected: `{"success":true,"data":{"status":"ok"},…}`.

The forwarding lasts until the phone is unplugged or the PC or `adb` restarts. **Run the two
`reverse` commands again after reconnecting.** Build the apps with
`API_BASE_URL=http://127.0.0.1:3000` for this option.

### Option B: over Wi-Fi

The phone and the PC must be on the same Wi-Fi. Find the PC's address with `ipconfig` (the
"Wi-Fi" adapter's IPv4 address, for example `192.168.1.94`) and build the apps with
`API_BASE_URL=http://192.168.1.94:3000`.

Windows Firewall blocks incoming connections to port 3000 by default; in session 29 the phone
could not reach the API until it went through USB instead. To use Wi-Fi, allow Node.js on
**private** networks when Windows asks, or add an inbound rule for TCP port 3000 on private
networks yourself. Also make sure the Wi-Fi is marked as a private network, and that a VPN on the
PC (NordVPN, UrbanVPN…) is not routing the traffic elsewhere. Product pictures do not load in this
option: storage listens on `127.0.0.1` only.

Check from the phone:

```powershell
D:\Android\Sdk\platform-tools\adb.exe shell curl -s http://192.168.1.94:3000/api/v1/health/live
```

## Build the apps

From the app's folder. Debug builds may use plain `http://` addresses; release builds refuse to
start without an `https://` `API_BASE_URL`.

**JDK 26 workaround.** With JDK 26 every Gradle build fails with
`java.io.IOException: Unable to establish loopback connection` (Java cannot create its local
socket in the default temporary folder). Set this in the same PowerShell window before building:

```powershell
New-Item -ItemType Directory -Force D:\tmp\uds | Out-Null; $env:JAVA_TOOL_OPTIONS='-Djdk.net.unixdomain.tmpdir=D:\tmp\uds'
```

It lasts until the window is closed. With JDK 21 it is not needed.

Customer app (Option A address):

```powershell
cd apps\customer-mobile; flutter build apk --debug --dart-define=API_BASE_URL=http://127.0.0.1:3000; cd ..\..
```

Courier app:

```powershell
cd apps\courier-mobile; flutter build apk --debug --dart-define=API_BASE_URL=http://127.0.0.1:3000; cd ..\..
```

Each build ends with `√ Built build\app\outputs\flutter-apk\app-debug.apk`. The first build
downloads Gradle and the Android libraries and takes several minutes; later builds take about
one to two minutes. A debug APK is about 170 MB.

Check the free space first (it should show 10 GB or more):

```powershell
'{0:N1} GB free on D:' -f ((Get-PSDrive D).Free / 1GB)
```

To free space, remove the build output of an app you are not building now (it is rebuilt on the
next build), for example:

```powershell
cd apps\customer-mobile; flutter clean; cd ..\..
```

## Install on the phone

```powershell
D:\Android\Sdk\platform-tools\adb.exe install -r apps\customer-mobile\build\app\outputs\flutter-apk\app-debug.apk
```

```powershell
D:\Android\Sdk\platform-tools\adb.exe install -r apps\courier-mobile\build\app\outputs\flutter-apk\app-debug.apk
```

Each prints `Success`. `-r` replaces an installed version and keeps its data (the signed-in
session and cached branding). The apps appear as **Wassel** and **Wassel Courier** (Arabic
**وصّل** and **مندوب وصّل** when the phone is in Arabic).

**Without a cable:** copy the APK to the phone (USB file transfer, Google Drive…), open it in the
phone's Files app and allow installing from that app when Android asks.

### Faster loop while changing code

`flutter run` builds, installs and starts the app, then reloads it on every save (press `r` for
hot reload, `R` for restart, `q` to quit). The `JAVA_TOOL_OPTIONS` setting and the `reverse`
commands still apply:

```powershell
cd apps\customer-mobile; flutter run --dart-define=API_BASE_URL=http://127.0.0.1:3000
```

## Push notifications (optional)

Without these settings the apps build and run as before: no push and no new permission question.

### Build settings

Each app takes four values from the Firebase console (Project settings → General → your Android app). Never put them, or a `google-services.json`, into git. The application id registered there must be the app's: `com.deliveryplatform.placeholder.dp_customer` or `com.deliveryplatform.placeholder.dp_courier`.

| Build setting | Where to find it | Same for both apps? |
|---|---|---|
| `FIREBASE_API_KEY` | Web API key (`current_key` in the app's configuration) | usually yes |
| `FIREBASE_APP_ID` | App ID (`1:…:android:…`) | **no, one per app** |
| `FIREBASE_SENDER_ID` | Cloud Messaging sender ID (project number) | yes |
| `FIREBASE_PROJECT_ID` | Project ID | yes |

All four or none: with one missing, push stays off. Set them in the PowerShell window first:

```powershell
$env:FB_API_KEY='…'; $env:FB_SENDER_ID='…'; $env:FB_PROJECT_ID='…'; $env:FB_CUSTOMER_APP_ID='…'; $env:FB_COURIER_APP_ID='…'
```

Customer app:

```powershell
cd apps\customer-mobile; flutter build apk --debug --dart-define=API_BASE_URL=http://127.0.0.1:3000 --dart-define=FIREBASE_API_KEY=$env:FB_API_KEY --dart-define=FIREBASE_APP_ID=$env:FB_CUSTOMER_APP_ID --dart-define=FIREBASE_SENDER_ID=$env:FB_SENDER_ID --dart-define=FIREBASE_PROJECT_ID=$env:FB_PROJECT_ID; cd ..\..
```

Courier app:

```powershell
cd apps\courier-mobile; flutter build apk --debug --dart-define=API_BASE_URL=http://127.0.0.1:3000 --dart-define=FIREBASE_API_KEY=$env:FB_API_KEY --dart-define=FIREBASE_APP_ID=$env:FB_COURIER_APP_ID --dart-define=FIREBASE_SENDER_ID=$env:FB_SENDER_ID --dart-define=FIREBASE_PROJECT_ID=$env:FB_PROJECT_ID; cd ..\..
```

A release build takes the same `--dart-define` values.

### Server setting

`FIREBASE_SERVICE_ACCOUNT_JSON`: the service-account key of the **same** Firebase project, as JSON on one line (Project settings → Service accounts → Generate new private key). The worker sends the pushes. On the PC put it in `.env`; on a server in `deploy/env/api.env`, then restart the API and the worker. It is a secret. Empty: push is "not configured" and nothing is sent.

### What to check on the phone (not yet done)

1. Sign in; in the customer app place an order (or open the notifications) and allow notifications.
2. Close the app, change the order in the merchant portal: the push arrives, and a tap opens the order.
3. Courier: go online, close the app, dispatch an order: "New delivery offer" rings and disappears when the offer ends.
4. Sign out and sign in as someone else: nothing for the first person arrives.

## Test

### Customer app

1. Open **Wassel**. It starts in Arabic, or English when the phone's language is English.
2. **Register** with a phone number and a password.
3. The app asks for the verification code. There is no SMS in development: read the code on the
   PC as described in [`local-development.md`](local-development.md#verification-codes-in-development).
4. Add a delivery address: tap **Use my location** and allow the location permission. The
   address must be inside the Aden development zone to see the demo restaurant.
5. The demo restaurant **Aden Demo Kitchen (dev)** appears (after `pnpm --filter @dp/api demo:store`).
   Open it, add a dish, and order with cash.
6. Follow the order on the merchant portal (`http://localhost:3001`): accept, prepare, mark ready.

### Courier app

1. Make an account a courier: register it in the customer app first (verified phone), then on
   the PC:

   ```powershell
   pnpm --filter @dp/api demo:courier -- --phone 771234567
   ```

2. Open **Wassel Courier**, sign in with the same phone and password, and go online. Allow the
   location permission: dispatch uses the phone's position.
3. When a ready order is dispatched, the offer appears on the phone.

### Pictures and branding

- A product picture uploaded in the merchant portal shows in the customer app's menu (Option A
  only). The app keeps the menu it loaded: close the app completely and open the store again.
- The app names and colours come from the Branding page of the admin console
  (`http://localhost:3002`). The apps read them once per launch: close the app completely and
  open it again to see a change.

### See what the phone shows, from the PC

```powershell
D:\Android\Sdk\platform-tools\adb.exe exec-out screencap -p > phone.png
```

App logs (Flutter errors included):

```powershell
D:\Android\Sdk\platform-tools\adb.exe logcat -s flutter
```

## Common problems

| Symptom | Fix |
|---|---|
| `adb devices` lists nothing | Data cable, USB mode **File transfer**, USB debugging on. Try another USB port. |
| `unauthorized` | Accept "Allow USB debugging?" on the phone; if it does not appear, Developer options → **Revoke USB debugging authorizations**, then plug in again. |
| `Unable to establish loopback connection` during the build | The JDK 26 workaround above, or install JDK 21. |
| The app cannot reach the server, or loads forever | Option A: run the two `adb reverse` commands again (they end when the cable is unplugged). Option B: the Windows Firewall, the Wi-Fi being a public network, or a VPN. Check with the `adb shell curl …/health/live` command. Check the API runs on the PC. |
| The app was built for one option and you use the other | `API_BASE_URL` is fixed at build time: rebuild with the right address. |
| `There is not enough space on the disk`, or `failed to write resources.arsc to archive: Invalid entry name` | The project drive is full (both messages mean that). Free at least 10 GB: `flutter clean` in an app folder removes its rebuildable build output (about 2 GB each); also empty the Recycle Bin. Then build again. |
| After a full disk: `Gradle could not start your build … ReservedFileSystemLocationRegistry` or `Could not add entry … executionHistory.bin` | The full disk left Gradle's project cache half-written. Stop Gradle and delete the app's `android\.gradle` folder (only a cache), then build again: `cd apps\courier-mobile\android; .\gradlew --stop; cd ..; Remove-Item -Recurse -Force android\.gradle; flutter clean` (if Windows says the file is in use, wait a few seconds for Gradle to stop and run the `Remove-Item` again). |
| `INSTALL_FAILED_UPDATE_INCOMPATIBLE` | An app with the same ID signed differently is installed: uninstall it on the phone, then install again. |
| `adb install` says `failed to stat` | The APK path is wrong; run the command from the repository root, as written. |
| `Shell does not have permission to access user 150` | The phone has a second profile (Samsung Secure Folder). Add `--user 0` to `adb shell pm` commands; `adb install` itself is not affected. |
| No verification code | The worker is not running on the PC (`pnpm dev:worker`), or the code expired (10 minutes). |
| Product pictures are blank | Option B cannot load them; use Option A with the `tcp:8333` forwarding. |
| Courier app refuses to sign in | The account is not an approved courier yet: run `demo:courier` with its phone number. |

## Not covered yet

- **Release builds** for the stores: they need final application IDs (still
  `com.deliveryplatform.placeholder.*`), signing keys, icons and an HTTPS API (T-BRAND-003, owner
  decisions).
- **iPhone:** building for iOS needs a Mac with Xcode.
- **Push notifications:** built (above) but never tried with real Firebase or on a phone. Android only.
