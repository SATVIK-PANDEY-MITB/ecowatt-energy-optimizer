# EcoWatt - Smart Home Energy Optimizer

A web app that tracks home electricity use, estimates the bill and shows where to save. Built with Node.js, Express and SQLite.

Live demo: https://ecowatt-a8zp.onrender.com. It runs on a free plan, so the first visit can take up to a minute and saved data is erased when the server restarts.

![EcoWatt dashboard with sample data](docs/screenshots/dashboard.png)

The screenshots use the built-in sample data, which is simulated.

## Overview

You add your appliances with their power in watts and log how many hours they run. EcoWatt turns that into units (kWh), prices it with slab rates, projects the month against your budget and points out unusual days.

EcoWatt works only from the hours you enter. It does not connect to smart meters or smart plugs, take live measurements, or switch devices on and off.

## Features

- Dashboard with the projected bill, budget status, daily usage and a breakdown by appliance or category
- Appliances and usage: add, search, edit and delete, with date filters
- Tips worked out from your own entries and budget, plus one general tip
- Forecast for 7 to 90 days, a what-if slider, a per-appliance simulator and savings estimates
- Monthly reports with PDF and CSV downloads
- Alerts for budget, high use and unusual days, plus scheduled digests and a delivery log
- Accounts, or private guest sessions with optional sample data
- Installable PWA. The app itself opens offline, but your data needs the server
- Light and dark themes, on phone, tablet and desktop

| Usage breakdown and tips | Forecast |
|---|---|
| ![Daily usage, usage by appliance, unusual days and tips](docs/screenshots/tips.png) | ![Forecast page with the next 30-day bill](docs/screenshots/forecast.png) |

| Reports | Alerts |
|---|---|
| ![Monthly report with PDF and CSV downloads](docs/screenshots/reports.png) | ![Budget, unusual day and high use alerts](docs/screenshots/alerts.png) |

The Reports and Alerts pictures use a lower budget of ₹1,500, so that a budget alert appears.

On a phone:

<img src="docs/screenshots/phone.png" alt="Dashboard on a phone" width="260">

## Tech Stack

- **Frontend:** HTML, CSS and JavaScript modules, with no framework or build step
- **Backend:** Node.js, Express 5, Zod validation, JWT sign-in, PDFKit
- **Database:** SQLite
- **Testing:** Node test runner, Supertest, Playwright, axe

## Project Structure

```
├── server.js            # Starts the server, digest scheduler and guest cleanup
├── src/
│   ├── app.js           # Express setup, security headers, errors
│   ├── config.js        # Reads and checks environment variables
│   ├── db.js            # Creates and upgrades the SQLite database
│   ├── energy.js        # Billing, projection, forecast and anomaly rules
│   ├── store.js         # Shared database queries
│   ├── notifications.js # Alerts, digests and deliveries
│   └── routes/          # API endpoints
├── public/              # Frontend and PWA files
├── test/                # Unit, API and browser tests
├── diagrams/            # Architecture, data flow and schema (see diagrams.md)
├── render.yaml          # Deployment blueprint
└── DBS_Lab_Mini_Project_EcoWatt_Report.docx  # Original project report
```

The report describes the first version, so some details in it differ from the current app.

## Installation

### Prerequisites

- Node.js 20.17 or newer
- npm

### Setup

1. Clone the repository:

```bash
git clone https://github.com/SATVIK-PANDEY-MITB/ecowatt-energy-optimizer.git
cd ecowatt-energy-optimizer
```

2. Install dependencies:

```bash
npm install
```

3. Start the application:

```bash
npm start
```

4. Open `http://localhost:3000` and choose **Explore with sample data**, or create an account.

The database is created on the first start. No configuration is needed for local use.

### Environment variables

To change a setting, copy `.env.example` to `.env`.

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | Server port |
| `JWT_SECRET` | Generated in development | Signs login tokens. Required in production, 32 characters or more |
| `DATABASE_PATH` | `database.db` | SQLite file |
| `EPHEMERAL_STORAGE` | `false` | Tells visitors that the host erases data |
| `APP_TIMEZONE` | `Asia/Kolkata` | Decides which day "today" is |
| `GUEST_TTL_HOURS` | `24` | How long a guest session lasts |
| `CORS_ORIGIN` | Empty | Other sites allowed to call the API |
| `TRUST_PROXY` | `0` | Number of reverse proxies in front of the app |
| `ENABLE_WEBHOOK_DELIVERY` | `false` | Turns on the webhook |
| `WEBHOOK_DELIVERY_URL`, `WEBHOOK_DELIVERY_TOKEN`, `WEBHOOK_DELIVERY_TIMEOUT_MS` | Empty, empty, `5000` | Webhook address, optional token and timeout |

## Scripts

| Command | What it does |
|---|---|
| `npm start` | Starts the server |
| `npm run dev` | Starts it and restarts on changes |
| `npm test` | Runs all tests |
| `npm run test:backend` | Unit and API tests |
| `npm run test:frontend` | Browser tests |

## Testing

The browser tests need Chromium once:

```bash
npx playwright install chromium
```

Tests use an in-memory database and never touch your data. They cover the billing and forecast rules, the API, sign-in and data separation, upgrades of first-version databases, the main user journeys, layout at three screen sizes, automated accessibility checks and the offline start. The browser tests run in Chromium only.

## API

The frontend uses a JSON API under `/api/v1`. `GET /api/v1/api-docs` lists every endpoint. Most need the token returned by `/register`, `/login` or `/guest`, sent as `Authorization: Bearer <token>`.

## How the Estimates Work

- **Units:** watts x hours / 1000.
- **Cost:** example slab rates of ₹5 up to 100 units, ₹7 up to 200 and ₹10 above that, per month. This is not an official tariff, and fixed charges and taxes are not included.
- **Projection:** this month's units plus your daily average for the days left. Days without entries are ignored in the average.
- **Forecast:** weekday averages from the last 4 weeks, adjusted by the recent trend. It is a simple rule-based estimate, not a machine learning model.
- **CO₂:** units x 0.82 kg, an assumed factor.

## Limitations

- Accuracy depends on the hours and watts you enter.
- Push and email have no built-in service. They go to a webhook if you set one up, otherwise the log marks them as simulated.
- Browser notifications appear only while the app is open.
- There is no password reset or email verification.
- Digests run inside the server process, so they wait while the server is asleep or stopped.
- SQLite suits a single server. It is not set up for several servers sharing one database.
- `npm audit` reports a `tar` advisory that comes from `sqlite3`. It is used only while installing, not by the running app.

## Deployment

EcoWatt needs a host that runs Node.js. To keep data between restarts, the host also needs a persistent disk, with `DATABASE_PATH` pointing to a file on it.

`render.yaml` sets up a free demo on [Render](https://render.com):

1. In Render, choose **New > Blueprint** and select this repository.
2. Approve the `ecowatt` service. Render generates `JWT_SECRET` for you.
3. Open the service's URL when the build finishes.

Render's free plan has no persistent disk, so accounts and data are erased when the service restarts. The app shows visitors a notice about this. Free services also sleep when idle, so the first visit can be slow.

On any other host, run `npm ci --omit=dev` and `npm start` with `NODE_ENV=production` and a `JWT_SECRET`.

## Contributing

1. Fork the repository
2. Create a feature branch (`git checkout -b feature/your-feature`)
3. Commit changes (`git commit -m 'Add feature'`)
4. Push to branch (`git push origin feature/your-feature`)
5. Open a Pull Request

## License

This project is available under the [MIT License](LICENSE). The Space Grotesk font in `public/fonts` is under the SIL Open Font License.

## Author

**SATVIK PANDEY** - [GitHub](https://github.com/SATVIK-PANDEY-MITB)
