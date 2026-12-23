# Student-email verification - demo output

- Date: 2026-12-23
- What ran: the built API (`apps/api/dist/server.js`) on a throw-away PostgreSQL database, driven by this script.
- Database: `getconnected_gverify_mxzevc8e_afe59753` - created with migrations and catalog seed for this run and dropped afterwards.
- Google: stood in for by a local loopback key server (RSA key `demo-key-1`) through the non-production test seams `GOOGLE_JWKS_URL` / `GOOGLE_ISSUER`; `GOOGLE_CLIENT_ID=123456789012-demo.apps.googleusercontent.com` (a placeholder client ID). No request leaves the machine, and no real Google account is involved.
- The API ran the real code paths: RS256 token verification against the key set, issuer/audience/expiry/`email_verified` checks, university lookup, email-domain allow-list, HMAC ticket issue and verification, and the registration transaction.
- Request headers on every call: `content-type: application/json`, `origin: http://localhost:8080`, `x-gc-client: web` (the same trusted-origin gate as the web app).
- The Google ID token is not printed in full; the ticket is printed in full in step 1 only. The recovery codes in step 6 are real codes for the throw-away database that was dropped after the run.

## 1. Google sign-in with an @iub.edu.bd account for IUB, server has GOOGLE_CLIENT_ID set

```http
POST /api/auth/google
HTTP 200
```

```json
{
  "ticket": "eyJ2IjoxLCJlbWFpbCI6InNhZGlhLnJhaG1hbkBpdWIuZWR1LmJkIiwic3ViIjoiMTA5ODc2NTQzMjEwOTg3NjU0MzIxIiwidW5pIjoiaW5kZXBlbmRlbnQtdW5pdmVyc2l0eS1iYW5nbGFkZXNoIiwiaWF0IjoxNzk3OTg2NzIzLCJleHAiOjE3OTc5ODg1MjN9.RDpo5pXHzHe_UA70ImldLSQJPRK-DmNfFhTOmdgknJk",
  "email": "sadia.rahman@iub.edu.bd",
  "university": {
    "slug": "independent-university-bangladesh",
    "name": "Independent University, Bangladesh",
    "shortName": "IUB"
  },
  "expiresAt": "2026-12-23T01:15:23.000Z"
}
```

Response headers: `cache-control: no-store, vary: Cookie`.

The credential sent was an RS256 ID token signed by the mock Google key (`eyJhbGciOiJSUzI1NiIs...7tNAwbEPgQ`); the real body carried the full three-part token.

Ticket payload (decoded from the first part):

```json
{
  "v": 1,
  "email": "sadia.rahman@iub.edu.bd",
  "sub": "109876543210987654321",
  "uni": "independent-university-bangladesh",
  "iat": 1797986723,
  "exp": 1797988523
}
```

The ticket is signed with HMAC-SHA256 (key derived from `APP_SECRET`); the server stores nothing for it. No account exists yet.

## 2. Google account whose email is not verified

```http
POST /api/auth/google
HTTP 401
```

```json
{
  "error": {
    "code": "GOOGLE_TOKEN_INVALID",
    "message": "Google sign-in could not be verified. Please try again.",
    "requestId": "f7854eda-6401-4982-bd4e-cf734b9d4205"
  }
}
```

## 3. @iub.edu.bd account choosing North South University instead of IUB

```http
POST /api/auth/google
HTTP 422
```

```json
{
  "error": {
    "code": "UNIVERSITY_EMAIL_MISMATCH",
    "message": "That Google account is not a North South University email address. Use your university Google account (for example, name@northsouth.edu).",
    "requestId": "f7adf578-bd4d-47ae-a7fa-8b0b5c935856",
    "details": {
      "reason": "mismatch",
      "domains": [
        "northsouth.edu"
      ]
    }
  }
}
```

## 4. University with no recognised email domain yet

```http
POST /api/auth/google
HTTP 422
```

```json
{
  "error": {
    "code": "UNIVERSITY_EMAIL_MISMATCH",
    "message": "We don’t have a recognised student-email domain for Brahmaputra International University yet, so accounts for it can’t be created right now.",
    "requestId": "c7fcc468-1230-4cfe-8e97-414b41a5b475",
    "details": {
      "reason": "unlisted",
      "domains": []
    }
  }
}
```

The registration body used in steps 5 and 6 (step 6 adds `verificationTicket`):

```json
{
  "nickname": "Sadia",
  "password": "MuddyPass1iubdemo2026",
  "gender": "FEMALE",
  "dateOfBirth": "2004-03-12",
  "universitySlug": "independent-university-bangladesh",
  "major": {
    "kind": "catalog",
    "slug": "cse"
  },
  "interests": [
    "gaming"
  ],
  "hobbies": [
    "#Gardening"
  ],
  "recoveryAnswer": "Biryani",
  "acceptedTerms": true
}
```

## 5. Register WITHOUT a verification ticket

```http
POST /api/auth/register
HTTP 400
```

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Registration details are not valid",
    "requestId": "8d09084e-d0ca-4289-89ca-6ea07992dfa6",
    "details": {
      "issues": [
        {
          "path": "verificationTicket",
          "message": "Invalid input: expected string, received undefined"
        }
      ]
    }
  }
}
```

## 6. Register WITH the ticket from step 1

```http
POST /api/auth/register
HTTP 201
```

```json
{
  "account": {
    "publicRef": "89317c95-03c2-47f2-a28c-bd88889d9b8a",
    "nickname": "Sadia",
    "tag": "RX27",
    "handle": "Sadia#RX27",
    "avatarKey": "av-01",
    "gender": "FEMALE",
    "university": {
      "slug": "independent-university-bangladesh",
      "name": "Independent University, Bangladesh",
      "shortName": "IUB"
    },
    "department": {
      "slug": "cse",
      "name": "Computer Science and Engineering",
      "isCustom": false
    },
    "interests": [
      "Gaming"
    ],
    "hobbies": [
      "#Gardening"
    ]
  },
  "recoveryCodes": [
    "VF34-2UP2-4JPP",
    "KMXL-FCHW-FRBT",
    "SJHE-L3T8-S856",
    "WH3T-AAN7-XPN2",
    "5LBF-AHXH-DLQC",
    "YVM7-ARKK-YPZ6",
    "PMXN-XKGQ-XS53",
    "W8SQ-RMMJ-5YY5"
  ]
}
```

The full ticket from step 1 was sent as `verificationTicket`; the response above is the API’s reply.

## 7. Same Google account signing in again after registration

```http
POST /api/auth/google
HTTP 409
```

```json
{
  "error": {
    "code": "ACCOUNT_EXISTS",
    "message": "An account already exists for this university email. Log in instead, or verify with a different university Google account.",
    "requestId": "6a23e29b-2bdb-4219-99a8-679c0181e8c7"
  }
}
```

## 8. Server with no GOOGLE_CLIENT_ID configured (the state of the local .env right now)

```http
POST /api/auth/google
HTTP 503
```

```json
{
  "error": {
    "code": "GOOGLE_NOT_CONFIGURED",
    "message": "Student email verification is not available right now. Please try again later.",
    "requestId": "1487cded-8ee7-454b-a909-aae90a657398"
  }
}
```

## What this shows

- Step 1: a Google-verified `@iub.edu.bd` email for IUB returns a 30-minute ticket; nothing is written to the database.
- Steps 2-4: an unverified Google email (401), an email outside the chosen university’s domain (422 `mismatch`) and a university without a recognised domain (422 `unlisted`) are all refused before any ticket is issued.
- Step 5: registration without a ticket is refused at schema validation (`VALIDATION_ERROR`, at the `verificationTicket` path). A ticket that is present but forged, expired, wrong-university or wrong-domain gets `VERIFICATION_REQUIRED` instead.
- Step 6: with the ticket the account is created (201); the response carries the public account and one-time recovery codes only - no email, Google identifier or password material. The verified email and Google account ID are stored on the user row.
- Step 7: the same Google account or email cannot verify a second account (409 `ACCOUNT_EXISTS`).
- Step 8: with no `GOOGLE_CLIENT_ID` the endpoint fails closed (503 `GOOGLE_NOT_CONFIGURED`), which is how signup behaves until the owner sets a real client ID.

To exercise the same flow against real Google, set `GOOGLE_CLIENT_ID` (no client secret needed) and an Authorized JavaScript origin for the site - see `docs/DEPLOYMENT.md` section 3.6.
