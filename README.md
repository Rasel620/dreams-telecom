# DreamsTelecom

A mobile-first web app prototype for mobile recharge, offers, drive packs, bill pay and shop tally — recreating a Bangladeshi telecom recharge app UI.

## How it works
- Users do not get instant results: every recharge, offer, drive pack, bill payment and add-balance submission is sent as a **request** and shows as **Pending** in the user's History.
- Requests are reviewed and processed **manually**. When a request is processed, its status changes to **Success** (and the balance is deducted/credited at that moment) or **Rejected**, and the user sees the updated status in History.
- Transfer between a user's own Main and Drive balances is instant, since it is internal.

## Features
- Login / Sign Up / Forgot PIN (demo — any credentials work)
- Home with swipeable Main & Drive balance cards, Quick Links and History with status chips (Pending / Success / Rejected)
- Recharge flow: operator selection → topup → PIN confirm → request sent
- Regular offers, Drive packs and Billpay with sample data — all request-based
- Add Balance via payment-method grid (method + sender number + amount + TrxID submitted as a request; credited after verification)
- Shop / Tally (khata) book, Notice, Helpline, Search and side drawer
- All data is demo data stored only in the browser (localStorage). No real recharge or payment API is connected.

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
React + Vite + Tailwind CSS. Mobile layout centred at max-width 430px.
