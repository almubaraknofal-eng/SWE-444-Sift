import { timingSafeEqual } from "node:crypto";
import { prisma } from "@sift/db";
import { runDigest } from "@/lib/email/digest";
import { getMailer, siteUrl } from "@/lib/email/mailer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

function authorised(request: Request): boolean {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return false;
  const given = Buffer.from(request.headers.get("authorization") ?? "");
  const expected = Buffer.from(`Bearer ${secret}`);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/**
 * The daily digest (S-54, SFT-88). Vercel Cron calls this once a day (vercel.json) and sends
 * `Authorization: Bearer $CRON_SECRET`. Without CRON_SECRET set it refuses every call.
 * Safe to call more than once a day: a user gets at most one digest per day.
 */
export async function GET(request: Request) {
  if (!authorised(request)) return Response.json({ error: "unauthorised" }, { status: 401 });
  const summary = await runDigest(prisma, getMailer(), { baseUrl: siteUrl() });
  console.info("[digest]", JSON.stringify(summary));
  return Response.json(summary, { headers: { "Cache-Control": "no-store" } });
}
