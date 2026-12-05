/** RFC 9309 robots rules for the SiftResearchBot user-agent. */
export interface RobotRule {
  allow: boolean;
  pattern: string;
}
interface Group {
  agents: string[];
  rules: RobotRule[];
}
export interface RobotsPolicy {
  rules: RobotRule[];
  sitemaps: string[];
}

/**
 * The product token of a User-agent line: "SiftResearchBot/0.1 (+url)" -> "siftresearchbot".
 * RFC 9309 matches the product token case-insensitively; it is not a substring match, so a group
 * for "bot" or "Sift" does not apply to SiftResearchBot.
 */
function productToken(value: string): string {
  return (value.split(/[\s/]/, 1)[0] ?? "").toLowerCase();
}

/**
 * Select the group for `product`, or the "*" group when none names it. Groups that name the same
 * agent are combined (RFC 9309 section 2.2.1). With neither, nothing is disallowed.
 */
export function parseRobots(text: string, product = "SiftResearchBot"): RobotsPolicy {
  const groups: Group[] = [];
  const sitemaps: string[] = [];
  let current: Group | undefined;
  let hasRules = false;
  for (const raw of text.replace(/^\uFEFF/, "").split(/\r\n|\r|\n/)) {
    const line = raw.split("#", 1)[0]?.trim() ?? "";
    if (!line) continue;
    const match = /^([^:]+):\s*(.*)$/.exec(line);
    if (!match) continue;
    const key = (match[1] ?? "").trim().toLowerCase();
    const value = (match[2] ?? "").trim();
    if (key === "sitemap") {
      if (value) sitemaps.push(value);
      continue;
    }
    if (key === "user-agent") {
      if (!current || hasRules) {
        current = { agents: [], rules: [] };
        groups.push(current);
        hasRules = false;
      }
      if (value) current.agents.push(value === "*" ? "*" : productToken(value));
      continue;
    }
    if ((key === "allow" || key === "disallow") && current) {
      hasRules = true;
      // An empty Disallow allows everything; an empty Allow says nothing.
      if (value) current.rules.push({ allow: key === "allow", pattern: value });
    }
  }
  const name = productToken(product);
  const named = groups.filter((group) => group.agents.includes(name));
  const chosen = named.length ? named : groups.filter((group) => group.agents.includes("*"));
  return {
    rules: chosen.flatMap((group) => group.rules),
    sitemaps: [...new Set(sitemaps)],
  };
}

/** "%2f" and "%2F" are the same octet; compare escapes in one case. */
const upperEscapes = (text: string) =>
  text.replace(/%[0-9a-f]{2}/gi, (escape) => escape.toUpperCase());

function ruleRegex(pattern: string): RegExp {
  const anchored = pattern.endsWith("$");
  const value = anchored ? pattern.slice(0, -1) : pattern;
  const escaped = upperEscapes(value)
    // Encode what the URL parser encodes in a path, so a rule matches the URL actually requested.
    // Whole code points (the u flag), so an emoji is encoded as one character, not two halves.
    .replace(/[^\x21-\x7e]|["<>`{}]/gu, (character) => encodeURIComponent(character))
    .split("*")
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp("^" + escaped + (anchored ? "$" : ""));
}

/** Longest matching rule wins, and Allow wins a tie (RFC 9309 section 2.2.2). */
export function robotsAllows(policy: RobotsPolicy, url: string): boolean {
  const parsed = new URL(url);
  const path = upperEscapes(parsed.pathname + parsed.search);
  let specificity = -1;
  let allowed = true;
  for (const rule of policy.rules) {
    if (!ruleRegex(rule.pattern).test(path)) continue;
    const size = Buffer.byteLength(rule.pattern.replace(/[*$]/g, ""), "utf8");
    if (size > specificity || (size === specificity && rule.allow)) {
      specificity = size;
      allowed = rule.allow;
    }
  }
  return allowed;
}
