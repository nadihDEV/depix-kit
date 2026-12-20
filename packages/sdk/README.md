# @depix-kit/sdk

> **Unofficial.** Independent, not affiliated with the API operator. Based on the public docs at https://docs.eulen.app/.

Typed client for the Pix2DePix API with automatic JWT refresh, safe retries (writes are never resent blindly: the API has no idempotency key), per-network address validation and webhook verification.

```ts
import { createDepixClient } from '@depix-kit/sdk';

const client = createDepixClient({
  baseUrl: 'http://127.0.0.1:4010/api', // the depix-kit simulator
  credentials: {
    clientId: process.env.DEPIX_CLIENT_ID!,
    clientSecret: process.env.DEPIX_CLIENT_SECRET!,
  },
});

const { data } = await client.deposit({ amountInCents: 1500, timeout: 3600 });
```
