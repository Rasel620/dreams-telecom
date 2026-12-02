// Firebase initialisation — SCAFFOLDING ONLY.
// While src/firebaseConfig.ts is empty, isFirebaseReady is false, db is null,
// and the app runs exactly as before on localStorage (see src/dbLayer.ts).
// Once Rasel pastes his real Firebase web config, this initialises the app
// and Firestore automatically — no code change needed here.
import { initializeApp, type FirebaseApp } from 'firebase/app'
import { getFirestore, type Firestore } from 'firebase/firestore'
import { firebaseConfig } from './firebaseConfig'

export const isFirebaseReady: boolean = Boolean(firebaseConfig.projectId && firebaseConfig.apiKey)

let app: FirebaseApp | null = null
let db: Firestore | null = null

if (isFirebaseReady) {
  app = initializeApp(firebaseConfig)
  db = getFirestore(app)
}

export { app, db }
