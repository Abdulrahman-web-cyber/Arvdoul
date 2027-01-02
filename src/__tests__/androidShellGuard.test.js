/**
 * The native shell is not a release claim, but its security and delivery
 * invariants must not regress silently. No APK is built by this suite.
 */
import { describe, expect, it } from '@jest/globals';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('Native shell invariants', () => {
  it('uses the declared app identity and a production WebView scheme', () => {
    const config = JSON.parse(read('capacitor.config.json'));
    expect(config.appId).toBe('com.arvdoul.app');
    expect(config.webDir).toBe('dist');
    expect(config.server.androidScheme).toBe('https');
    expect(config.android.allowMixedContent).toBe(false);
    expect(config.android.webContentsDebuggingEnabled).toBe(false);
  });

  it('does not back up auth/WebView data or allow cleartext traffic', () => {
    const manifest = read('android/app/src/main/AndroidManifest.xml');
    expect(manifest).toContain('android:allowBackup="false"');
    expect(manifest).toContain('android:usesCleartextTraffic="false"');
    expect(manifest).toContain('android.permission.INTERNET');
  });

  it('maps the Android back button to WebView history through the modern dispatcher', () => {
    const activity = read('android/app/src/main/java/com/arvdoul/app/MainActivity.java');
    expect(activity).toContain('webView.canGoBack()');
    expect(activity).toContain('webView.goBack()');
    expect(activity).toContain('OnBackPressedCallback');
    expect(activity).not.toMatch(/public\s+void\s+onBackPressed\s*\(/);
    expect(read('android/app/src/main/AndroidManifest.xml'))
      .toContain('android:enableOnBackInvokedCallback="true"');
  });

  it('keeps the keyboard from covering the composer and exposes versioned release identity', () => {
    expect(read('android/app/src/main/AndroidManifest.xml'))
      .toContain('android:windowSoftInputMode="adjustResize"');
    const gradle = read('android/app/build.gradle');
    expect(gradle).toContain("findProperty('arvdoulVersionCode')");
    expect(gradle).toContain("findProperty('arvdoulVersionName')");
    expect(read('android/gradle.properties')).toMatch(/arvdoulVersionCode=\d+/);
    expect(read('android/gradle.properties')).toMatch(/arvdoulVersionName=\d+\.\d+\.\d+/);
  });


  it('declares iOS privacy usage strings and a simulator build path', () => {
    const plist = read('ios/App/App/Info.plist');
    expect(plist).toContain('NSCameraUsageDescription');
    expect(plist).toContain('NSMicrophoneUsageDescription');
    expect(plist).toContain('NSPhotoLibraryUsageDescription');
    const workflow = read('.github/workflows/ios-debug-build.yml');
    expect(workflow).toContain('xcodebuild');
    expect(workflow).toContain('CODE_SIGNING_ALLOWED=NO');
    expect(workflow).toContain('macos-15');
  });

  it('has a reproducible debug build path without claiming a release', () => {
    const workflow = read('.github/workflows/android-debug-build.yml');
    expect(workflow).toContain('assembleDebug');
    expect(workflow).toContain('actions/setup-java');
    expect(read('docs/MOBILE.md')).toContain('No signing keystore');
  });
});
