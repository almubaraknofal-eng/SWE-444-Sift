import { prisma } from "@sift/db";
import { applyProviderEvent, verifySignature } from "@/lib/email/webhook";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Bounce and complaint reports from Resend (T-15, SFT-85). Configure in the Resend dashboard:
 * Webhooks -> endpoint https://<site>/api/email/webhook, events email.bounced and
 * email.complained, and put its signing secret in RESEND_WEBHOOK_SECRET. See docs/email.md.
 */
export async function POST(request: Request) {
  const secret = process.env.RESEND_WEBHOOK_SECRET?.trim();
  if (!secret) return Response.json({ error: "not configured" }, { status: 503 });

  const body = await request.text();
  const ok = verifySignature({
    secret,
    id: request.headers.get("svix-id"),
    timestamp: request.headers.get("svix-timestamp"),
    signature: request.headers.get("svix-signature"),
    body,
  });
  if (!ok) return Response.json({ error: "invalid signature" }, { status: 401 });

  let event: unknown;
  try {
    event = JSON.parse(body);
  } catch {
    return Response.json({ error: "invalid body" }, { status: 400 });
  }
  if (typeof event !== "object" || event === null)
    return Response.json({ error: "invalid body" }, { status: 400 });
  const outcome = await applyProviderEvent(prisma, event);
  return Response.json({ outcome });
}
