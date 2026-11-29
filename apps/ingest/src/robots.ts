/** Robots Exclusion Protocol rules for the SiftResearchBot user-agent. */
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

/** Select the most specific user-agent group, combining equally specific groups. */
export function parseRobots(text: string, product = "SiftResearchBot"): RobotsPolicy {
  const groups: Group[] = [];
  const sitemaps: string[] = [];
  let current: Group | undefined;
  let hasRules = false;
  for (const raw of text.replace(/^\uFEFF/, "").split(/\r?\n/)) {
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
      if (value) current.agents.push(value.toLowerCase());
      continue;
    }
    if ((key === "allow" || key === "disallow") && current) {
      hasRules = true;
      if (value) current.rules.push({ allow: key === "allow", pattern: value });
    }
  }
  const name = product.toLowerCase();
  const score = (agent: string) => (agent === "*" ? 0 : name.includes(agent) ? agent.length : -1);
  const best = Math.max(-1, ...groups.flatMap((group) => group.agents.map(score)));
  return {
    rules: groups
      .filter((group) => group.agents.some((agent) => score(agent) === best))
      .flatMap((group) => group.rules),
    sitemaps: [...new Set(sitemaps)],
  };
}

function ruleRegex(pattern: string): RegExp {
  const anchored = pattern.endsWith("$");
  const value = anchored ? pattern.slice(0, -1) : pattern;
  const escaped = value
    .replace(/[^\x21-\x7e]/g, (character) => encodeURIComponent(character))
    .split("*")
    .map((part) => part.replace(/[.*+?^$()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp("^" + escaped + (anchored ? "$" : ""));
}

/** Longest matching rule wins, and Allow wins a tie. */
export function robotsAllows(policy: RobotsPolicy, url: string): boolean {
  const parsed = new URL(url);
  const path = parsed.pathname + parsed.search;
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
