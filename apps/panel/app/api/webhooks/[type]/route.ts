import { fromWebhook } from '@depix-kit/reconcile';
import { createWebhookHandler, type WebhookType } from '@depix-kit/sdk';
import { revalidatePath } from 'next/cache';
import { getRuntime } from '@/lib/runtime';

export const dynamic = 'force-dynamic';

const TYPES: readonly WebhookType[] = ['deposit', 'withdraw', 'med'];

/**
 * One URL per webhook type, so a body of the wrong type is refused.
 * Verification: Basic auth with the configured secret(s); duplicates by
 * `X-Webhook-Id` are acknowledged with 200 and recorded once.
 */
export async function POST(req: Request, ctx: { params: Promise<{ type: string }> }) {
  const { type } = await ctx.params;
  if (!TYPES.includes(type as WebhookType)) return new Response('not found', { status: 404 });
  const rt = await getRuntime();
  if (rt.config.webhookSecrets.length === 0) {
    return Response.json({ ok: false, reason: 'no webhook secret configured' }, { status: 503 });
  }
  const handler = createWebhookHandler({
    type: type as WebhookType,
    secrets: rt.config.webhookSecrets,
    async onEvent(event, { webhookId }) {
      await rt.store.append(fromWebhook(event, webhookId, { at: Date.now() }));
      revalidatePath('/', 'layout');
    },
    onRejected(reason) {
      rt.rejected = [{ at: Date.now(), reason }, ...rt.rejected].slice(0, 50);
    },
  });
  return handler(req);
}
