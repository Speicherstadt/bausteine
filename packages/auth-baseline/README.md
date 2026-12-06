# @speicherstadt/auth-baseline

Security baseline for [Better Auth](https://www.better-auth.com/), combined from Haben and Belegt. The app writes its configuration as usual and passes it through `withBaseline`:

```ts
import { oidcAccountId, withBaseline } from "@speicherstadt/auth-baseline";

export const auth = betterAuth(
  withBaseline(
    { baseURL, secret, database, emailAndPassword: { enabled: true }, plugins: [twoFactor(), passkey()] },
    { clientIpHeader: "x-app-client-ip" },
  ),
);
```

Before `auth.handler`, the app writes the verified client address to this header and strips any client-supplied value (`@speicherstadt/auth-security/client-ip`).

| Setting | Value |
|---|---|
| Password | 12 to 128 characters; an app can only be stricter |
| Rate limit | always enabled, 20 requests per minute and address; two-factor codes 5 per minute instead of 3 in 10 seconds |
| Client IP | only from `clientIpHeader`, never from `X-Forwarded-For` |
| `/update-user`, `/change-email` | disabled (404): account changes go through the app with actor and role checks |
| Provider accounts | no implicit linking by email, no provider tokens stored in the database or cookie |
| Log | first line of the message only (up to 200 chars), no SQL parameters or tokens |

The app's own options and hooks stay intact; app account hooks run first, and the package strips provider tokens afterwards. An app's own custom rule for a path replaces the package's rule.

For OpenID Connect sign-in, `oidcAccountId(issuer)` builds the account identifier from issuer and `sub` (for `accountSubject` in `genericOAuth`); without `sub`, Better Auth rejects sign-in.

`better-auth` is a peer dependency (`^1.7.14`).
