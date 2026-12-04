# DreamsTelecom — Android Studio Codebase

এই ZIP-এ DreamsTelecom user app-এর পুরো source code আছে — web app (React + Vite)
আর তার Android project (Capacitor) সহ। Android Studio দিয়ে খুলে সরাসরি
build / run করা যাবে।

This ZIP contains the complete DreamsTelecom source: the web app
(React + Vite + Capacitor) and the full Android project.

## যা যা লাগবে (Requirements)

- **Android Studio** (latest stable)
- **Node.js 18+** and npm (for the web part)
- Android SDK (Android Studio installs it; project targets SDK 37, min SDK 26)

## কিভাবে চালাবেন (How to run)

1. ZIP unzip করুন / Unzip this ZIP.
2. Terminal-এ project folder-এ গিয়ে web dependencies বসান:
   `npm install`
3. Web build করে Android project-এ sync করুন:
   `npm run build:apk` তারপর `npx cap sync`
   (APK-এর জন্য সবসময় `build:apk` ব্যবহার করুন — এটা relative path দিয়ে
   build করে; plain `npm run build` হলো GitHub Pages website-এর জন্য।)
4. Android Studio-তে **`android` folder-টা** open করুন (root folder না).
5. Gradle sync শেষ হলে **Run ▶** চাপলেই emulator / phone-এ app চলবে।
   Release APK বানাতে: **Build → Build App Bundle(s) / APK(s) → Build APK(s)**.

## Version বদলানো (Changing the version)

`android/app/build.gradle` ফাইলে:

- `versionCode` — প্রতিবার নতুন update-এ আগের চেয়ে বড় number দিতে হয়
  (এখন 3). ছোট দিলে পুরনো app-এর ওপর install হবে না।
- `versionName` — user যা দেখে, যেমন `"1.1.0"`.

## Release signing (খুব জরুরি)

Play Store / সরাসরি APK update দিতে হলে app টা **একই keystore দিয়ে sign**
করতে হবে, নাহলে পুরনো app-এর ওপর update install হবে না।

- Keystore file: `dreamstelecom-release.keystore` (এটা Rasel-এর কাছে আলাদা
  করে দেওয়া আছে — এই ZIP-এ ইচ্ছা করে রাখা হয়নি, কারণ এটা গোপন জিনিস)।
- Keystore password আছে `KEYSTORES-KEEP-SAFE.txt` ফাইলে (Rasel-এর কাছে)।
- Android Studio-তে: **Build → Generate Signed App Bundle / APK** →
  keystore file টা বেছে দিন, alias `dreamstelecom`, password দিন।
- Keystore হারিয়ে গেলে পুরনো app-এর ওপর আর কখনো update দেওয়া যাবে না —
  তাই এটা নিরাপদ জায়গায় backup রাখুন।

## Notes

- App-এর সব data Firebase-এ থাকে; এই code-এ কোনো secret key নেই।
- `node_modules` আর `dist` ZIP-এ নেই — `npm install` আর build করলেই তৈরি হবে।
