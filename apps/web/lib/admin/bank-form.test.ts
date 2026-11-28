import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  BANK_FORM_ERROR_CODES,
  bankDomainOf,
  normaliseBankSiteUrl,
  parseBankForm,
  type BankFormInput,
} from "@sift/schema";
import ar from "@/messages/ar.json";
import en from "@/messages/en.json";

function bank(patch: Partial<BankFormInput> = {}): BankFormInput {
  return {
    nameAr: "بنك التجربة",
    nameEn: "Test Bank",
    siteUrlAr: "",
    siteUrlEn: "https://www.testbank.example/en",
    crawlCadenceDays: "7",
    ...patch,
  };
}

describe("normaliseBankSiteUrl", () => {
  it("lowercases the host and drops the default port, query, fragment and trailing slash", () => {
    expect(normaliseBankSiteUrl(" HTTPS://WWW.TestBank.Example:443/En/Cards/?utm=x#top ")).toBe(
      "https://www.testbank.example/En/Cards",
    );
    expect(normaliseBankSiteUrl("https://testbank.example")).toBe("https://testbank.example/");
  });

  it("refuses anything that is not a plain HTTPS web address", () => {
    for (const bad of [
      "http://testbank.example",
      "testbank.example",
      "https://user:pw@testbank.example",
      "https://127.0.0.1",
      "javascript:alert(1)",
    ])
      expect(normaliseBankSiteUrl(bad), bad).toBeNull();
  });

  it("compares domains without a leading www.", () => {
    expect(bankDomainOf("https://www.testbank.example/ar")).toBe("testbank.example");
    expect(bankDomainOf("https://cards.testbank.example/")).toBe("cards.testbank.example");
  });
});

describe("parseBankForm", () => {
  it("accepts an Arabic site, an English site, or both", () => {
    expect(parseBankForm(bank()).ok).toBe(true);
    expect(
      parseBankForm(bank({ siteUrlAr: "https://www.testbank.example/ar", siteUrlEn: "" })).ok,
    ).toBe(true);
    const both = parseBankForm(bank({ siteUrlAr: "https://www.testbank.example/ar/" }));
    expect(both.ok && [both.values.siteUrlAr, both.values.siteUrlEn]).toEqual([
      "https://www.testbank.example/ar",
      "https://www.testbank.example/en",
    ]);
  });

  it("needs at least one of the two sites", () => {
    expect(parseBankForm(bank({ siteUrlEn: "" }))).toEqual({
      ok: false,
      errors: { siteUrlAr: "oneSiteRequired", siteUrlEn: "oneSiteRequired" },
    });
  });

  it("explains an http:// address, a bad address, a missing name and a bad cadence", () => {
    expect(
      parseBankForm(
        bank({
          nameAr: "",
          siteUrlAr: "not a url",
          siteUrlEn: "http://x.example",
          crawlCadenceDays: "0",
        }),
      ),
    ).toEqual({
      ok: false,
      errors: {
        nameAr: "required",
        siteUrlAr: "invalidUrl",
        siteUrlEn: "httpsOnly",
        crawlCadenceDays: "invalidCadence",
      },
    });
    expect(parseBankForm(bank({ crawlCadenceDays: "91" })).ok).toBe(false);
    expect(parseBankForm(bank({ crawlCadenceDays: "2.5" })).ok).toBe(false);
  });

  it("has a message for every error code in both languages", () => {
    for (const code of BANK_FORM_ERROR_CODES) {
      expect(en.admin.banks.form.errors[code].trim(), code).not.toBe("");
      expect(ar.admin.banks.form.errors[code].trim(), code).not.toBe("");
    }
  });
});

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  createBank: vi.fn(),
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
vi.mock("@/lib/admin/banks", () => ({ createBank: mocks.createBank }));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));

const { createBankAction } = await import("@/app/[locale]/admin/(area)/banks/actions");
const { AccessDenied } = await import("@/lib/auth/guards");
const initial = { values: null, errors: {}, formError: null, existing: null };

function form(values: BankFormInput) {
  const f = new FormData();
  for (const [key, value] of Object.entries(values)) f.set(key, value);
  return f;
}

describe("createBankAction", () => {
  beforeEach(() => vi.clearAllMocks());

  it("re-checks the administrator role on the server", async () => {
    mocks.requireAdmin.mockRejectedValue(new AccessDenied(403));
    expect((await createBankAction("en", initial, form(bank()))).formError).toBe("forbidden");
    expect(mocks.createBank).not.toHaveBeenCalled();
  });

  it("stores the normalised URL, not what was typed", async () => {
    mocks.requireAdmin.mockResolvedValue({ id: "a", email: null, role: "admin" });
    mocks.createBank.mockResolvedValue({ ok: true, bankId: "bank_9" });
    await expect(
      createBankAction(
        "en",
        initial,
        form(bank({ siteUrlEn: "HTTPS://WWW.TestBank.Example/EN/?a=1" })),
      ),
    ).rejects.toThrow("REDIRECT /en/admin/banks/bank_9?registered=1");
    expect(mocks.createBank).toHaveBeenCalledWith(
      expect.objectContaining({ siteUrlEn: "https://www.testbank.example/EN" }),
    );
  });

  it("warns about an already-registered domain and points to that bank", async () => {
    mocks.requireAdmin.mockResolvedValue({ id: "a", email: null, role: "admin" });
    mocks.createBank.mockResolvedValue({
      ok: false,
      errors: { siteUrlEn: "duplicateDomain" },
      existing: { id: "bank_1", nameAr: "البنك الأول", nameEn: "First Bank" },
    });
    const state = await createBankAction("ar", initial, form(bank()));
    expect(state.errors).toEqual({ siteUrlEn: "duplicateDomain" });
    expect(state.existing).toEqual({ id: "bank_1", name: "البنك الأول" });
    expect(state.values?.nameEn).toBe("Test Bank");
  });
});
