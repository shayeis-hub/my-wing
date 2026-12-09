# Android / iOS against staging (never ship these builds)
The shells load a live URL, so a staging build only needs a different server URL.
Prereq: the staging preview is behind Vercel SSO; the webview cannot sign in to Vercel. Either (a) generate a protection-bypass secret in Vercel > Settings > Deployment Protection and use
`CAP_SERVER_URL="https://<preview>.vercel.app/dashboard?x-vercel-protection-bypass=<secret>&x-vercel-set-bypass-cookie=true"`, or (b) temporarily test in mobile Safari/Chrome (same site, same backend).
Android (debug APK, side-load; Play-signed apps block local installs so use the debug build, package differs only if you change applicationIdSuffix):
1. `$env:CAP_SERVER_URL="<url above>"; npx cap sync android`
2. `cd android; $env:JAVA_HOME="C:\Program Files\Microsoft\jdk-21.0.12.8-hotspot"; .\gradlew assembleDebug`
3. `adb install -r app\build\outputs\apk\debug\app-debug.apk` (Xiaomi: `adb shell pm install`), then `npx cap sync android` again WITHOUT the env var before any release build.
iOS: no Mac here; use the existing CI workflow with a one-off TestFlight "internal only" build with CAP_SERVER_URL set as a workflow env. Do not submit for review. Or test the web flow in iOS Safari.
Note: Google/Apple sign-in are not enabled on staging; use email/password test accounts (create via the app's sign-up form; use @stg.test addresses).
After testing: `git diff capacitor.config.ts` must show no URL change and `npx cap sync` re-run without CAP_SERVER_URL.
