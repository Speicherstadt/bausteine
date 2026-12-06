# @speicherstadt/auth-security

Authentication security primitives on `Request` and `Headers`, working the same in Hono, TanStack Start and plain Bun. Zero dependencies.

## Client IP

For rate limits and logs. `X-Forwarded-For` counts only as far as trusted proxies wrote it; a client reaching the app directly cannot forge its address.

```ts
import { createClientIp } from "@speicherstadt/auth-security/client-ip";

const clientIp = createClientIp({ trustedProxies: ["172.16.0.0/12"] });
// in Bun: server.requestIP(request)?.address
const ip = clientIp(request.headers, remoteAddress);
```

Every address is returned in one canonical form (IPv6 per RFC 5952, `::ffff:a.b.c.d` as IPv4), so a client cannot get a fresh counter by varying notation.

## Cross-origin requests (CSRF)

```ts
import { createOriginCheck } from "@speicherstadt/auth-security/origin";

const checkOrigin = createOriginCheck({ allowed: ["https://app.example.de"] });
const result = checkOrigin(request);
if (!result.ok) return new Response("Cross-origin request rejected", { status: 403 });
```

For state-changing requests only `Sec-Fetch-Site: same-origin` passes; without that header, a present `Origin` or `Referer` must match (requests with none of those headers pass by default unless `withoutOrigin: "deny"` is set). Routes that authenticate solely with a Bearer token are excluded by the app beforehand.

## API tokens

```ts
import { bearerToken, createApiToken, hashApiToken } from "@speicherstadt/auth-security/api-token";

const { token, hash, display } = createApiToken("hb_"); // show token once, store hash
const given = bearerToken(request.headers, ["hb_"]); // null if missing or foreign prefix
if (given) lookup(hashApiToken(given));
```

## Setup code

```ts
import { checkSetupCode, createSetupCode } from "@speicherstadt/auth-security/setup-code";

const code = process.env.SETUP_CODE || createSetupCode(); // log while no account exists
checkSetupCode(input, code);
```

The app keeps the code once per process, not per module: bundles loading the same file separately would otherwise see different codes.
