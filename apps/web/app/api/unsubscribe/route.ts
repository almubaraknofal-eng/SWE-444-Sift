import { prisma } from "@sift/db";
import { unsubscribeByToken } from "@/lib/email/preferences";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * RFC 8058 one-click unsubscribe (S-55). Gmail and Outlook show their own "Unsubscribe" button
 * for the digest's List-Unsubscribe header and POST here with no cookies. The token in the URL
 * is the only credential. The answer is the same for unknown tokens, so it reveals nothing.
 */
export async function POST(request: Request) {
  const token = new URL(request.url).searchParams.get("token");
  await unsubscribeByToken(prisma, token);
  return new Response(null, { status: 200, headers: { "Cache-Control": "no-store" } });
}
