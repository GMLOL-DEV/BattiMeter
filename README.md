# BattiMeter — Power Consumption & UPS Runtime Estimator

Team: Syntax Blind
Track: Jugaad 2.0
Live App: https://battimeter.vercel.app/
Demo Video Drive: https://drive.google.com/file/d/15SSKImUdy_ieCzRd_rI8dg0GFiq4W6We/view?usp=drive_link
Demo Video Youtube: https://youtu.be/R3_55E-iTKU

An offline-first Progressive Web App (PWA) built with pure HTML5, CSS3, and Vanilla ES6+ JavaScript to help households monitor appliance-wise electricity consumption, estimate electricity bills, and track UPS battery runtime during power outages—even with zero Wi-Fi or internet connectivity.

Built for Softcom '27 Hackathon (Jugaad 2.0). See BRIEF.md for the technical brief and VIDEO_SCRIPT.md for the demo script.

## The Problem

Across Pakistan, households face two overlapping energy challenges:
1. Unpredictable UPS Backup During Load-Shedding: When grid electricity cuts out, families have no clear way to know how many hours and minutes their UPS or solar battery will last under their active appliance load, often leading to sudden shutdowns.
2. Rising & Unclear Electricity Bills: Without expensive smart meters or sub-metering hardware, households cannot easily see which specific appliances drive up their daily and monthly electricity units (kWh).
3. Connectivity Drops During Outages: When electricity goes out, home Wi-Fi routers turn off too. Any energy-monitoring tool that depends on cloud servers or constant internet becomes useless right when it is needed most.

## Target Users

- Everyday Pakistani Households & Families: Residents managing daily scheduled and unscheduled power cuts who want to stretch their UPS battery backup by seeing which appliances draw the heaviest load.
- Students & Hostel Residents: Individuals tracking personal room appliance usage (fans, laptops, lights, coolers) to avoid unexpected monthly electricity charges.
- Small Shopkeepers & Home Offices: Small business owners running essential lights, fans, or computers on inverter/UPS backup who need an instant, zero-cost way to monitor runtime on a budget smartphone.

## Key Features

- Offline-First PWA (sw.js + manifest.json): Installs on mobile home screens and runs 100% offline after first load with zero backend servers.
- Predefined & Custom Appliances (js/appliances.js): One-tap ON/OFF controls, editable wattage, deactivation/removal without losing historical records, duplicate-session prevention, and wattage snapshots per session.
- Timestamp-Driven Consumption & Midnight Splitting (js/calculator.js): Computes kWh = (Watts * Hours) / 1000 directly from UTC ISO timestamps, splits multi-day sessions accurately across local midnight boundaries, separates Grid vs. UPS usage, and estimates electricity costs.
- Power Outage & UPS Runtime Engine (js/outage.js): Electricity Gone / Restored controls, segmented load-interval Wh tracking when appliances toggle mid-outage, usable battery capacity (V * Ah * DoD * efficiency), overload & low-battery warnings, and 0 W "Standby / No Load" safety.
- Reports & Offline Charts (js/reports.js): Daily, 7-Day Weekly, Monthly, and Custom Date-Range reports across recent and archived data with Chart.js and an inline SVG bar-chart fallback.
- 30-Day Archiving & 365-Day Retention (js/archiver.js): Keeps Days 1–30 in primary stores, archives Days 31–365 with daily/monthly summaries, and permanently deletes records older than 365 days.
- Threshold Alerts & JSON Backup (js/notifications.js, js/storage.js): High consumption, high bill, long-running appliance, low UPS battery, and inverter overload alerts, plus full JSON export/import.

## Project Structure

BattiMeter/
- index.html (Responsive mobile-first PWA shell)
- manifest.json (Web App Manifest)
- sw.js (Cache-first Service Worker)
- BRIEF.md (Hackathon technical brief)
- VIDEO_SCRIPT.md (Demo & video presentation script)
- css/styles.css (Flexbox/Grid layout, light/dark themes)
- assets/icons/ (PWA SVG & PNG icons)
- js/storage.js (Atomic localStorage schema & JSON backup)
- js/appliances.js (Appliance CRUD & UTC ON/OFF session engine)
- js/calculator.js (Timestamp kWh, midnight split, bill estimator)
- js/outage.js (Electricity Gone/Restored & UPS runtime engine)
- js/reports.js (Period/custom reports & Chart.js + SVG charts)
- js/archiver.js (30-day archive / 365-day expiry)
- js/notifications.js (Threshold alerts & toast dispatcher)
- js/app.js (App coordinator & live UI updates)
- tests/verify.mjs (Automated Node verification suite)

## Running Locally

Because ES6 modules and Service Workers require HTTP/HTTPS, serve the folder with any static HTTP server:

python -m http.server 4173

Then open http://localhost:4173.

To run automated verification tests:

node tests/verify.mjs

## Deployment

- Vercel / Netlify: Deploy the repository root directly (no build command or environment variables required).
- GitHub Pages: Enable GitHub Pages from the main branch root (/).

## Disclaimers

- Appliance ON/OFF states and power outage events are manually logged by the user without metering hardware.
- UPS battery percentage and remaining runtime are software estimates.
- Estimated electricity bills exclude utility taxes, fixed meter charges, and progressive tariff slabs.
