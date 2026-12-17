# FieldDesk

FieldDesk is a free, open-source scoring desk for RECF Engage and Achieve robotics matches. Use it to score practice runs, schedule a competition, or share results and rankings with teams.

[Star the repository on GitHub](https://github.com/chahatesh/RECF-scoring).

## Run locally

Install Node.js 22 or later, then clone and start the app.

```sh
git clone https://github.com/chahatesh/RECF-scoring.git
cd RECF-scoring
npm ci
npm start
```

Open [http://localhost:8080](http://localhost:8080). For a local test of phone pairing or participant links, set `FIELDDESK_DEV=1` before starting the app. This keeps sharing sessions in memory until the server restarts. In PowerShell, run the following commands.

```powershell
$env:FIELDDESK_DEV = '1'
npm start
```

## Firebase cloud events and admin visits

Use **Sign in** in the top bar to create a free account or sign in. Competitions save to your account and can be opened on another device. Regular accounts can own up to three competitions; competitions shared with them do not count. In **My events**, delete an owned cloud competition to free a space. Existing local events remain on the device if they cannot all be saved.

To collaborate, the owner opens their competition, chooses **Account**, and creates a competition code. A signed-in person can enter that code to request access. The owner approves the request in their account panel; the collaborator can then open the event under **Shared with me**. The owner can disable the code or remove access. A removed person may still have an earlier local copy. Two devices editing the same copy are asked to open the latest version before uploading again; simultaneous changes are not merged automatically. The **Staff events** list is shared by verified accounts with the FieldDesk admin role.

Click the FieldDesk logo three times in quick succession, then sign in with your admin account email and password to see daily and seven-day visits. Google sign-in works for cloud events. Admin statistics require a fresh password sign-in.

### Connect the Firebase project

1. Sign in with `npx -y firebase-tools@latest login`. Use the existing `recf-feld-desk` project. List its web apps with `npx -y firebase-tools@latest apps:list WEB --project recf-feld-desk` and register **FieldDesk** with `npx -y firebase-tools@latest apps:create WEB FieldDesk --project recf-feld-desk` if needed.
2. Run `npx -y firebase-tools@latest apps:sdkconfig WEB <app-id> --project recf-feld-desk`. Set `FIELDDESK_FIREBASE_API_KEY` and `FIELDDESK_FIREBASE_APP_ID` on the web server from the returned public web configuration.
3. In Firebase Authentication, enable **Email/Password** and **Google**. Add the hostname hosting FieldDesk to **Authorized domains**. Set the password policy to require at least 12 characters and use a password reset link to set a private admin password.
4. Make sure the project's default Firestore database exists. Review any existing production rules before deploying `firestore.rules` with `npx -y firebase-tools@latest deploy --only firestore:rules --project recf-feld-desk`.
5. Have each intended admin create a Firebase account and verify the email. From an environment with Firebase Auth admin access, run `node scripts/firebase-admin.mjs grant <account-email>` for the verified accounts you want to authorize. The script uses Application Default Credentials or `FIELDDESK_FIREBASE_CREDENTIALS` from a private environment variable.
6. To count visits, set `FIELDDESK_FIREBASE_METRICS=1` and give the server a Firebase service identity that can write Firestore data. Use Application Default Credentials where available. On hosting that requires a service account key, add its JSON as the private `FIELDDESK_FIREBASE_CREDENTIALS` secret. Keep it out of Git and separate from the admin provisioning credentials.

For local Firebase testing, start `npx -y firebase-tools@latest emulators:start --only auth,firestore --project demo-fielddesk` with Java 25 or newer. In the app server environment, set `FIELDDESK_DEV=1`, `FIELDDESK_FIREBASE_EMULATORS=1`, `FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:9099`, and `FIRESTORE_EMULATOR_HOST=127.0.0.1:8180`. Set `FIELDDESK_FIREBASE_METRICS=1` to test visit counting in the emulator. Use test accounts there. With the emulators running, `node test/firebase-rules-emulator.mjs` checks that the account limit cannot be bypassed with direct database writes.

## Contribute

Follow the [contribution guide](CONTRIBUTING.md) to fork the repo, check your changes, and open a pull request against `main`.

## License

The original FieldDesk code is released under the [MIT License](LICENSE). The bundled Barlow font is under the [SIL Open Font License](dist/assets/barlow-ofl.txt). Competition names, marks, and field images remain subject to their rights holders’ terms.
