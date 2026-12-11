Content module end-to-end check (local emulators + local API, synthetic users only):

    firebase emulators:exec --only auth,firestore --project demo-wingpact-dev "node tests/e2e/run.mjs"

Needs JDK 21 on PATH and port 3001 free. Never touches Staging or Production.
