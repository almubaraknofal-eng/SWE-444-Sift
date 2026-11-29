import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  changeCardStatus: vi.fn(),
  redirect: vi.fn((to: string) => {
    throw new Error(`REDIRECT ${to}`);
  }),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/guards", async () => {
  const actual = await vi.importActual<typeof import("@/lib/auth/guards")>("@/lib/auth/guards");
  return { AccessDenied: actual.AccessDenied, requireAdmin: mocks.requireAdmin };
});
vi.mock("@/lib/auth/server", () => ({ auth: vi.fn() }));
vi.mock("@/lib/admin/cards", async () => ({
  saveCard: vi.fn(),
  changeCardStatus: mocks.changeCardStatus,
}));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));

const { changeCardStatusAction } = await import("@/app/[locale]/admin/(area)/cards/actions");
const { AccessDenied } = await import("@/lib/auth/guards");

function form(change: string, cardId = "card_1") {
  const f = new FormData();
  f.set("cardId", cardId);
  f.set("change", change);
  return f;
}

beforeEach(() => vi.clearAllMocks());

describe("changeCardStatusAction", () => {
  it("re-checks the administrator role before changing anything", async () => {
    mocks.requireAdmin.mockRejectedValue(new AccessDenied(403));
    await expect(changeCardStatusAction("en", form("archive"))).rejects.toThrow(
      "REDIRECT /en/admin/login",
    );
    expect(mocks.changeCardStatus).not.toHaveBeenCalled();
  });

  it("ignores anything that is not publish, archive or restore", async () => {
    mocks.requireAdmin.mockResolvedValue({ id: "a", email: null, role: "admin" });
    await changeCardStatusAction("en", form("delete"));
    expect(mocks.changeCardStatus).not.toHaveBeenCalled();
  });

  it.each(["publish", "archive", "restore"])(
    "reports a successful %s on the list",
    async (change) => {
      mocks.requireAdmin.mockResolvedValue({ id: "a", email: null, role: "admin" });
      mocks.changeCardStatus.mockResolvedValue({ ok: true });
      await expect(changeCardStatusAction("ar", form(change))).rejects.toThrow(
        `REDIRECT /ar/admin/cards?changed=${change}&card=card_1`,
      );
      expect(mocks.changeCardStatus).toHaveBeenCalledWith("card_1", change);
    },
  );

  it("reports a refused publication instead of hiding it", async () => {
    mocks.requireAdmin.mockResolvedValue({ id: "a", email: null, role: "admin" });
    mocks.changeCardStatus.mockResolvedValue({ ok: false, error: "notOfficialSource" });
    await expect(changeCardStatusAction("en", form("publish"))).rejects.toThrow(
      "REDIRECT /en/admin/cards?refused=notOfficialSource&card=card_1",
    );
  });
});

describe("statusChangesFor", () => {
  it("offers publish for drafts, archive for published cards, restore or publish for archived", async () => {
    const { statusChangesFor } =
      await vi.importActual<typeof import("@/lib/admin/cards")>("@/lib/admin/cards");
    expect(statusChangesFor("draft")).toEqual(["publish"]);
    expect(statusChangesFor("published")).toEqual(["archive"]);
    expect(statusChangesFor("archived")).toEqual(["restore", "publish"]);
  });
});
