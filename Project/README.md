# Sentinel Bank security prototype

Local, real-time demo of account-login protection and human review workflows. All people, balances, account IDs, mock identity IDs, passwords, OTPs, and alerts are synthetic.

## Run it

```powershell
npm start
```

Open http://localhost:3000. Use any seeded account with password `Demo@123`. The mock OTP is `123456`. The development notification outbox routes every alert to `demo@example.invalid`; it displays alerts in the dashboard and sends no external email.

## Security rules

- Five failed attempts for one account and device within 15 minutes block the device, create a review case, and generate an alert.
- Five distinct account attempts from one device within 30 minutes hold the login and send it to human review.
- A third distinct account successfully used from one device within 30 days requires mock OTP or face verification.
- An analyst can approve or reject review cases. Approval releases the related blocked device.

The app stores state in `data/security-demo.json`; the Reset button restores the synthetic seed data. This is a local educational prototype: it has no external email, Aadhaar lookup, OTP delivery, face recognition, or production controls. Do not enter real data.
