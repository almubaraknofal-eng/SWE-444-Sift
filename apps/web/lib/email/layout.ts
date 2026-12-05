import { directionOf, type Locale } from "@/lib/locale";
import type { Translator } from "@/lib/i18n";

/**
 * The shared shell of every Sift email (SFT-87 notes, docs/email.md).
 *
 * Email clients are not browsers: no external CSS, no flexbox, and Gmail and Outlook ignore
 * `dir` on <body>. So direction and alignment are repeated on <html>, on the outer table and on
 * every cell, and all styles are inline. Layout is a single 600px-wide table column.
 */

const COLORS = {
  text: "#1f2328",
  muted: "#57606a",
  line: "#d0d7de",
  surface: "#f6f8fa",
  button: "#1f2328",
};

const FONT = "'IBM Plex Sans Arabic', 'Segoe UI', Tahoma, Arial, sans-serif";

/** Escape text for HTML element content and attribute values. */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export interface Dir {
  dir: "rtl" | "ltr";
  align: "right" | "left";
}

export function dirOf(locale: Locale): Dir {
  const dir = directionOf(locale) === "rtl" ? "rtl" : "ltr";
  return { dir, align: dir === "rtl" ? "right" : "left" };
}

/** A text cell style with direction repeated, for clients that drop inherited direction. */
export function cellStyle(d: Dir, extra = ""): string {
  return `direction:${d.dir};text-align:${d.align};font-family:${FONT};color:${COLORS.text};${extra}`;
}

export function paragraph(d: Dir, html: string, extra = ""): string {
  return `<p style="${cellStyle(d, `margin:0 0 16px;font-size:16px;line-height:26px;${extra}`)}">${html}</p>`;
}

export function mutedParagraph(d: Dir, html: string): string {
  return paragraph(d, html, `font-size:14px;line-height:22px;color:${COLORS.muted};`);
}

export function heading(d: Dir, text: string): string {
  return `<h1 style="${cellStyle(d, "margin:0 0 16px;font-size:24px;line-height:32px;font-weight:700;")}">${escapeHtml(text)}</h1>`;
}

/** A link styled as a button (a table cell, which Outlook renders reliably). */
export function button(d: Dir, href: string, label: string): string {
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" dir="${d.dir}" align="${d.align}" style="margin:8px 0 24px;"><tr><td dir="${d.dir}" style="border-radius:6px;background:${COLORS.button};"><a href="${escapeHtml(href)}" style="display:inline-block;padding:12px 24px;font-family:${FONT};font-size:16px;font-weight:600;color:#ffffff;text-decoration:none;">${escapeHtml(label)}</a></td></tr></table>`;
}

export function link(href: string, label: string): string {
  return `<a href="${escapeHtml(href)}" style="color:${COLORS.text};text-decoration:underline;">${escapeHtml(label)}</a>`;
}

/** Bidi-isolate a value written left-to-right (an email address, a URL) inside RTL text. */
export function ltr(value: string): string {
  return `<span dir="ltr" style="unicode-bidi:isolate;">${escapeHtml(value)}</span>`;
}

export const colors = COLORS;

/** Wrap body blocks in the full document with header and footer. */
export function emailDocument(options: {
  locale: Locale;
  t: Translator;
  title: string;
  preheader: string;
  body: string;
  footer?: string;
}): string {
  const { locale, t, title, preheader, body, footer = "" } = options;
  const d = dirOf(locale);
  return `<!doctype html>
<html lang="${locale}" dir="${d.dir}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<title>${escapeHtml(title)}</title>
</head>
<body dir="${d.dir}" style="margin:0;padding:0;background:${COLORS.surface};">
<div style="display:none;max-height:0;overflow:hidden;">${escapeHtml(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" dir="${d.dir}" style="background:${COLORS.surface};">
<tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" dir="${d.dir}" style="max-width:600px;background:#ffffff;border:1px solid ${COLORS.line};border-radius:8px;">
<tr><td dir="${d.dir}" style="${cellStyle(d, `padding:20px 32px;border-bottom:1px solid ${COLORS.line};font-size:20px;font-weight:700;`)}">${escapeHtml(t("email.brand"))}</td></tr>
<tr><td dir="${d.dir}" style="${cellStyle(d, "padding:32px;")}">
${body}
</td></tr>
<tr><td dir="${d.dir}" style="${cellStyle(d, `padding:20px 32px;border-top:1px solid ${COLORS.line};`)}">
${footer}${mutedParagraph(d, escapeHtml(t("email.footerAccount")))}${mutedParagraph(d, escapeHtml(t("email.disclaimer")))}
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
}
