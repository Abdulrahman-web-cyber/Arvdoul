# Native mobile delivery decision and status (Android/iOS)

Status: **Android and iOS Capacitor shells are scaffolded. The Android debug
workflow has produced a debug APK artifact in CI (signed with the generated
debug key, not a release key); no release APK/AAB/IPA was built or device-tested
in this workspace.** This document records the decision,
what is committed, and what an operator must supply before a release claim is
valid.

## Decision

Capacitor is the appropriate wrapper for the existing React + Vite SPA because:

- it keeps one web codebase and one navigation/auth model instead of a second
  native product;
- the repository already has a PWA shell, service worker and deep-link routes;
- it does not replace Firebase Auth, Firestore or Supabase with a second backend;
- native plugins are added only for capabilities the web layer cannot provide.

A full native rewrite is not justified by the current product or the available
engineering budget.

## What is in the repository

- `capacitor.config.json` — app id `com.arvdoul.app`, `webDir: dist`, HTTPS
  WebView scheme, mixed content disabled, WebView debugging disabled.
- `android/` — Capacitor 9 Android project (debug and release build types,
  Gradle wrapper, launcher resources).
- `ios/` — Capacitor 9 Xcode project with an SPM plugin package, iOS privacy
  usage descriptions for camera/microphone/photo library, and no signing
  identity committed.
- `android/app/src/main/AndroidManifest.xml` — internet, camera, microphone and
  notification permissions (declared; runtime grant is unverified); Android backup
  disabled so auth tokens/WebView data are not copied to device backups;
  cleartext HTTP disabled.
- `MainActivity.java` — Android back button maps to WebView history before the
  activity closes.
- `npm run android:sync` / `android:build:debug`,
  `.github/workflows/android-debug-build.yml` and
  `.github/workflows/ios-debug-build.yml` — reproducible unsigned debug-build
  paths. `android/app/gradle.lockfile`, `android/buildscript-gradle.lockfile`
  and the shared `ios/App/App.xcodeproj/xcshareddata/xcschemes/App.xcscheme`
  pin the native build graph. The iOS build needs a macOS runner and Xcode; it
  cannot run here.
- `usesCleartextTraffic="false"` intentionally means live-reload over plain HTTP
  is not supported; use a USB/HTTPS dev path or a debug-only override.

## What is not proved

- No JDK, Android SDK, emulator, macOS/Xcode or physical device exists in this
  workspace, so neither `assembleDebug` nor `xcodebuild` was executed here. The
  GitHub Actions workflows are compile/build checks only; the Android artifact
  is unsigned and untested on a device.
- No signing keystore, Apple signing identity, Play Console/App Store Connect
  upload, AAB/IPA, versioning policy or store listing exists. A debug artifact
  is not a production release. Launcher icons and splash assets are Capacitor
  defaults; store-quality assets and screenshots are not produced here.
- Android backup is disabled. iOS has no equivalent manifest switch; excluding
  WebKit/auth data from iCloud backup requires native `isExcludedFromBackup`
  handling and has not been implemented or tested.
- `google-services.json` and `GoogleService-Info.plist` are not committed. Push
  notifications therefore cannot be delivered natively until both Firebase
  apps are registered and the files are supplied by the operator.
- Google/Apple sign-in inside a WebView can be rejected by providers. Native
  credential providers (or an approved browser-based OAuth flow) are required;
  do not assume the web popup works in the Android shell. Apple review
  guideline 4.2 also treats a thin WebView-only app as minimum functionality;
  store approval is not assumed.
- Capacitor's `BridgeWebChromeClient` grants camera/microphone WebRTC
  permission only for trusted origins (the bundled `https://localhost` shell),
  and the WebView file picker is provided by the same bridge. That path exists
  in the dependency but has not been exercised on a device here. Calls remain
  default-off and are not production-ready.
- App Links/Universal Links need the canonical domain,
  `/.well-known/assetlinks.json` (Android) and an Apple App Site Association
  file (iOS). The domain and Apple team id are operator decisions; no fabricated
  domain is added.
- Background messaging/call notifications need FCM + a native plugin and a
  tested token refresh path. The web service worker does not run as an Android
  background service.

## Build pipeline requirements

The Android debug workflow installs Node 24 and Temurin JDK 21, uses the hosted
runner's Android SDK, runs `npm ci --ignore-scripts`, `npm run build`, the
lockfile-installed Capacitor CLI, then `./gradlew assembleDebug`. The iOS debug
workflow runs on macOS with Xcode, syncs the iOS project and invokes
`xcodebuild` for the shared `App` scheme on a simulator with code signing
disabled. Both upload only short-lived debug artifacts. Neither is a release
pipeline.

## Acceptance criteria before calling Android supported

1. Operator supplies `google-services.json` and `GoogleService-Info.plist` for
   the two Firebase apps.
2. A debug build runs on at least one low-end and one current Android device,
   and on an iPhone/simulator.
3. Camera, microphone, file picker, back/navigation, deep links, auth
   restoration, offline queue replay and notification permission are each
   exercised on both platforms.
4. Release credentials are stored outside VCS and a signed AAB/IPA is installed
   from the store test track.
5. A rollback/version policy and crash/symbol upload path are documented and
   tested for both stores.
