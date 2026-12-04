# DreamsTelecom

A mobile-first web app for mobile recharge and reselling in Bangladesh — recharge any operator, buy regular offers and drive packs, pay bills, and keep a shop tally (khata), all from one simple app.

**Live app:** https://rasel620.github.io/dreams-telecom/

## How it works
- Create an account with your mobile number and a password. Every money request also asks for your 4-digit transaction PIN, so only you can spend from your account.
- Add balance to your Main or Drive wallet using popular mobile banking methods (bKash, Nagad, Rocket, Upay and more).
- Send a recharge, offer, drive pack, bill payment or balance transfer as a **request**. It shows as **Pending** in your History, and once it is processed the status changes to **Success** or **Rejected** — your balance is adjusted only when a request succeeds.
- You get a notification in the app whenever a request is completed or rejected.

## Features
- Mobile recharge for GP, Banglalink, Robi, Airtel, Teletalk and more — the operator is detected automatically from the number
- Regular offers and Drive packs, organised by category (Internet, Minutes, Bundles, Call Rate, Combo), with discounts on selected packs
- Bill pay for electricity, gas, water, internet and other billers
- Add Balance with step-by-step payment instructions for each method
- Transfer between your own Main and Drive balances
- Shop / Tally (khata) book that stays saved with your account
- History with status chips and filters, plus one-tap repeat recharge
- Notices, Helpline with one-tap call/WhatsApp, saved contacts and a contact picker
- Bangla-first interface, designed for phones

## Run locally
```bash
npm install
npm run dev
```
Build for production:
```bash
npm run build
npm run preview
```

## Tech
React + Vite + Tailwind CSS, with Firebase (Authentication and Firestore) for accounts and data. Mobile layout centred at max-width 430px.
