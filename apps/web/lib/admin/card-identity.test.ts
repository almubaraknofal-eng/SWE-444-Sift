import { beforeEach, expect, it, vi } from "vitest";
import { confirmCardUrlMatch } from "@sift/db";
import { confirmCardUrlMatchAction } from "@/app/[locale]/admin/(area)/cards/identity/actions";
import { AccessDenied, requireAdmin } from "@/lib/auth/guards";

vi.mock("@sift/db", () => ({ confirmCardUrlMatch: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/server", () => ({ auth: vi.fn() }));
vi.mock("@/lib/auth/guards", async (original) => ({
  ...(await original<typeof import("@/lib/auth/guards")>()),
  requireAdmin: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(url);
  },
}));

beforeEach(() => vi.resetAllMocks());

function proposal() {
  const form = new FormData();
  form.set("matchId", "stored-proposal");
  form.set("reviewerId", "untrusted");
  form.set("url", "https://example.test/untrusted");
  return form;
}

it("blocks confirmation without a validated administrator session", async () => {
  vi.mocked(requireAdmin).mockRejectedValue(new AccessDenied(403));
  await expect(confirmCardUrlMatchAction("en", proposal())).rejects.toThrow("/en/admin/login");
  expect(confirmCardUrlMatch).not.toHaveBeenCalled();
});

it("confirms the stored proposal with the server-validated reviewer", async () => {
  vi.mocked(requireAdmin).mockResolvedValue({ id: "admin", email: null, role: "admin" });
  vi.mocked(confirmCardUrlMatch).mockResolvedValue(true);
  await expect(confirmCardUrlMatchAction("ar", proposal())).rejects.toThrow(
    "/ar/admin/cards/identity?result=confirmed",
  );
  expect(confirmCardUrlMatch).toHaveBeenCalledExactlyOnceWith("stored-proposal", "admin");
});
