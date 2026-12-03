# DreamsTelecom — Firebase Setup (scaffolding, NOT yet active)

This project (user app) and the Dreams Desk admin app share ONE Firebase
project (Spark free plan — 24/7, Firestore). The integration code is already
in place (`src/firebase.ts`, `src/dbLayer.ts`); the app currently still runs
on localStorage because `src/firebaseConfig.ts` is empty. Nothing here is a
secret: Firebase web config values are public identifiers — real access
control lives in the Firestore security rules below.

## Data model (Firestore collections)

| Collection | Doc ID | Fields |
|---|---|---|
| `users` | mobile number (phone) | `name`, `mobile`, `main`, `drive` |
| `requests` | `String(req.id)` (Date.now() number) | all Req fields: `type`, `userPhone`, `title`, `detail`, `amount`, `kind` (`main`/`drive`), `credit?`, `target?`, `operator?`, `method?`, `sender?`, `trxid?`, `account?`, `note?`, `reason?`, `status` (`Pending`/`Success`/`Rejected`), `date`, `ts` |
| `notices` | `String(notice.id)` | `title`, `text`, `date` |
| `adjustments` | `String(adj.id)` | `userPhone`, `amount` (signed), `kind`, `note`, `date`, `ts` — written by the admin app only |

**Balance model (the ONE chosen model, same in both apps):** balances are the
`main` / `drive` numeric **fields on the `users/{phone}` doc**. There is no
separate balances collection. Admin adjustments and request approvals update
those fields (approvals use atomic increments).

## Security rules — DRAFT (deploy at activation, step 4)

These rules assume Firebase Authentication with phone sign-in, and a custom
claim `admin: true` set on Rasel's admin account only. They are a draft to
deploy and test at activation time — not yet deployed anywhere.

```
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {

    function signedIn() { return request.auth != null; }
    function isAdmin()  { return signedIn() && request.auth.token.admin == true; }
    function isSelf(phone) {
      return signedIn() && request.auth.token.phone_number == phone;
    }

    // Users: read your own doc only. Anyone signed in may create their own
    // doc (name/mobile only). Balance fields (main/drive) may ONLY be
    // changed by the admin — a user updating their own doc must not touch them.
    match /users/{phone} {
      allow read:   if isAdmin() || isSelf(phone);
      allow create: if isSelf(phone)
                    && !request.resource.data.keys().hasAny(['main', 'drive'])
                       || isAdmin();
      allow update: if isAdmin()
                    || (isSelf(phone)
                        && !request.resource.data.diff(resource.data)
                             .affectedKeys().hasAny(['main', 'drive']));
      allow delete: if isAdmin();
    }

    // Requests: a user creates a request ONLY for themselves and ONLY as
    // Pending. They can read their own requests. ONLY the admin can change
    // a request afterwards (approve/reject) or delete it.
    match /requests/{id} {
      allow create: if signedIn()
                    && request.resource.data.userPhone == request.auth.token.phone_number
                    && request.resource.data.status == 'Pending';
      allow read:   if isAdmin()
                    || (signedIn() && resource.data.userPhone == request.auth.token.phone_number);
      allow update, delete: if isAdmin();
    }

    // Notices: every signed-in user can read; only the admin can post/delete.
    match /notices/{id} {
      allow read:  if signedIn();
      allow write: if isAdmin();
    }

    // Adjustments log: admin only, nobody else can even read it.
    match /adjustments/{id} {
      allow read, write: if isAdmin();
    }
  }
}
```

## Activation steps (when Rasel provides the Firebase project)

1. **Firebase Console** (Rasel): create/open the project → Build → Firestore
   Database → Create database. Project settings → General → Your apps → Web
   app → copy the `firebaseConfig` values.
2. **Paste the config** into `src/firebaseConfig.ts` in BOTH projects (this
   user app and dreamstelecom-admin) — same values. `isFirebaseReady` in
   `src/firebase.ts` flips to true automatically.
3. **Wire App.tsx to `src/dbLayer.ts`** in both projects (replace the direct
   localStorage load/save state with the dbLayer functions; add Firebase
   phone Auth for sign-in so `request.auth.token.phone_number` exists).
4. **Deploy the security rules** above (Firebase Console → Firestore →
   Rules), after setting the `admin: true` custom claim on Rasel's admin
   account (one-time, via the Firebase Admin SDK / a small script run by
   Muse with Rasel's approval — the claim, never a password, is what makes
   an account "admin").
5. **Build & deploy both apps** (`npm run build`, push, GitHub Pages for the
   user app; the admin site's own hosting), then test end-to-end: user sends
   a request → admin sees it → approve → user's balance + status update.
