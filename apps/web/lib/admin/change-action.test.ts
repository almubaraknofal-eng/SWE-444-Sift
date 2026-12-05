import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  decideChanges: vi.fn(),
  loadChangeReview: vi.fn(),
  revalidatePath: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/server", () => ({ auth: vi.fn() }));
vi.mock("@/lib/auth/guards", async () => ({
  ...(await vi.importActual<typeof import("@/lib/auth/guards")>("@/lib/auth/guards")),
  requireAdmin: mocks.requireAdmin,
}));
vi.mock("@/lib/admin/change-review", () => ({
  decideChanges: mocks.decideChanges,
  loadChangeReview: mocks.loadChangeReview,
}));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
const { changeAction } = await import("@/app/[locale]/admin/(area)/changes/actions");
const { AccessDenied } = await import("@/lib/auth/guards");
const previous = { result: null, version: 4 };
function form(intent = "save") {
  const f = new FormData();
  f.set("intent", intent);
  f.set("version", "4");
  f.set("token", "a".repeat(64));
  f.set("draft", "{}");
  f.set("reviewerId", "forged");
  return f;
}
beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireAdmin.mockResolvedValue({ id: "real-admin" });
});
describe("SFT-72 authorized actions", () => {
  it("returns a fresh token after saving so the same form can apply without reloading", async () => {
    mocks.decideChanges.mockResolvedValue("saved");
    mocks.loadChangeReview.mockResolvedValue({ token: "b".repeat(64) });
    expect(await changeAction("en", "request", previous, form())).toEqual({
      result: "saved",
      version: 5,
      token: "b".repeat(64),
    });
  });
  it.each(["save", "apply"])("denies unauthorized %s", async (intent) => {
    mocks.requireAdmin.mockRejectedValue(new AccessDenied(403));
    expect((await changeAction("en", "request", previous, form(intent))).result).toBe("forbidden");
    expect(mocks.decideChanges).not.toHaveBeenCalled();
  });
  it("uses session identity and refreshes public routes in both languages after applying", async () => {
    mocks.decideChanges.mockResolvedValue("applied");
    expect(await changeAction("en", "request", previous, form("apply"))).toEqual({
      result: "applied",
      version: 5,
    });
    expect(mocks.decideChanges).toHaveBeenCalledWith(
      "request",
      "a".repeat(64),
      4,
      {},
      "apply",
      "real-admin",
    );
    for (const locale of ["ar", "en"]) {
      expect(mocks.revalidatePath).toHaveBeenCalledWith(`/${locale}`);
      expect(mocks.revalidatePath).toHaveBeenCalledWith(`/${locale}/cards/[cardId]`, "page");
      expect(mocks.revalidatePath).toHaveBeenCalledWith(`/${locale}/admin/changes/request`);
    }
  });
  it("does not revalidate the public card after all-rejected decisions", async () => {
    mocks.decideChanges.mockResolvedValue("rejected");
    expect((await changeAction("ar", "request", previous, form("apply"))).result).toBe("rejected");
    expect(
      mocks.revalidatePath.mock.calls.every(([path]) => String(path).includes("/admin/changes")),
    ).toBe(true);
  });
  it("refuses malformed input and unsupported intents", async () => {
    const f = form();
    f.set("draft", "bad json");
    expect((await changeAction("en", "request", previous, f)).result).toBe("invalid");
    expect((await changeAction("en", "request", previous, form("publish"))).result).toBe("invalid");
    f.set("draft", "{}");
    f.set("version", "-1");
    expect((await changeAction("en", "request", previous, f)).result).toBe("invalid");
    expect(mocks.decideChanges).not.toHaveBeenCalled();
  });
  it("does not report success after a conflict or database failure", async () => {
    mocks.decideChanges.mockResolvedValue("conflict");
    expect(await changeAction("en", "request", previous, form())).toEqual({
      result: "conflict",
      version: 4,
    });
    mocks.decideChanges.mockRejectedValue(new Error("offline"));
    expect(await changeAction("en", "request", previous, form())).toEqual({
      result: "unavailable",
      version: 4,
    });
  });
});
