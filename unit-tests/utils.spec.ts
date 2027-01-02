import { BigNumber } from "@medusajs/framework/utils"
import {
  allowedReturnOrigins,
  isInvoicePaidOrPaying,
  isPublicHttpsWebhookUrl,
  mapInvoiceToSessionStatus,
  normalizeCurrencyCode,
  pickReturnUrl,
  sameAmount,
  sessionDataOf,
  signingKeysOf,
  toInvoiceAmount,
} from "../src/providers/cryptonly/utils"
import { makeInvoice, SESSION_ID } from "./helpers"

describe("normalizeCurrencyCode", () => {
  it("upper-cases a three-letter code", () => {
    expect(normalizeCurrencyCode("usd")).toBe("USD")
    expect(normalizeCurrencyCode(" eur ")).toBe("EUR")
  })

  it.each(["", "us", "usdt", "12e", undefined])("refuses %p", (code) => {
    expect(() => normalizeCurrencyCode(code)).toThrow("Invalid currency")
  })
})

describe("toInvoiceAmount", () => {
  it.each([
    [10, "EUR", "10.00"],
    ["49.9", "EUR", "49.90"],
    [49.9, "USD", "49.90"],
    [0.1 + 0.2, "USD", "0.30"],
    [new BigNumber("1234.5"), "USD", "1234.50"],
    [{ value: "19.99" }, "USD", "19.99"],
    ["1000000000000.01", "USD", "1000000000000.01"],
  ])("writes %p %s as %s", (amount, currency, expected) => {
    expect(toInvoiceAmount(amount as never, currency)).toBe(expected)
  })

  it("rounds a total with more decimals than the currency has", () => {
    expect(toInvoiceAmount(12.345, "EUR")).toBe("12.35")
    expect(toInvoiceAmount("12.344", "EUR")).toBe("12.34")
    expect(toInvoiceAmount(19.999, "USD")).toBe("20.00")
  })

  it("follows the decimals of the currency", () => {
    expect(toInvoiceAmount(1000.4, "JPY")).toBe("1000")
    expect(toInvoiceAmount(1.2345, "KWD")).toBe("1.235")
    // A currency Medusa does not list gets two.
    expect(toInvoiceAmount(5, "ZZZ")).toBe("5.00")
  })

  it.each(["abc", NaN, Infinity, 0, -5, "0.001"])("refuses %p", (amount) => {
    expect(() => toInvoiceAmount(amount as never, "USD")).toThrow(
      "Invalid payment amount"
    )
  })
})

describe("sameAmount", () => {
  it("compares numbers, not their spelling", () => {
    expect(sameAmount("49.90", 49.9)).toBe(true)
    expect(sameAmount("49.90", new BigNumber("49.9"))).toBe(true)
    expect(sameAmount("49.90", "49.91")).toBe(false)
    expect(sameAmount("49.90", "abc" as never)).toBe(false)
  })
})

describe("isPublicHttpsWebhookUrl", () => {
  it.each([
    "https://api.example.com/hooks/payment/cryptonly_cryptonly",
    "https://goofy.ngrok-free.app/hooks/payment/cryptonly_cryptonly",
    "https://medusa.localtest.me:8445/hooks/payment/cryptonly_cryptonly",
  ])("accepts %s", (url) => {
    expect(isPublicHttpsWebhookUrl(url)).toBe(true)
  })

  it.each([
    "http://api.example.com/hooks",
    "https://localhost:9000/hooks",
    "https://127.0.0.1/hooks",
    "https://192.168.1.1/hooks",
    "https://[::1]/hooks",
    "https://backend/hooks",
    "not-a-url",
    "",
  ])("refuses %p", (url) => {
    expect(isPublicHttpsWebhookUrl(url)).toBe(false)
  })
})

describe("signingKeysOf", () => {
  it("takes one key or several and drops blanks", () => {
    expect(signingKeysOf("abc")).toEqual(["abc"])
    expect(signingKeysOf([" abc ", "", "def"])).toEqual(["abc", "def"])
    expect(signingKeysOf(undefined)).toEqual([])
    expect(signingKeysOf([1 as never])).toEqual([])
  })
})

describe("return URLs", () => {
  const origins = allowedReturnOrigins({
    storefrontUrl: ["https://shop.example/", "http://localhost:8000"],
    successUrl: "https://thanks.example/done",
    returnUrl: "not a url",
  })

  it("collects the storefront origins and those of the configured URLs", () => {
    expect([...origins].sort()).toEqual([
      "http://localhost:8000",
      "https://shop.example",
      "https://thanks.example",
    ])
    expect(allowedReturnOrigins({}).size).toBe(0)
  })

  it("uses the session's URL on an allowed origin", () => {
    expect(
      pickReturnUrl("https://shop.example/order/return?cart_id=1", "https://d", origins)
    ).toEqual({ url: "https://shop.example/order/return?cart_id=1", refused: false })
    expect(pickReturnUrl("http://localhost:8000/x", undefined, origins).url).toBe(
      "http://localhost:8000/x"
    )
  })

  it.each([
    "https://evil.example/phish",
    "https://shop.example.evil.example/",
    "http://shop.example/downgraded",
    "javascript:alert(1)",
    "/relative",
    `https://shop.example/${"x".repeat(600)}`,
  ])("falls back to the configured URL for %p", (url) => {
    expect(pickReturnUrl(url, "https://shop.example/default", origins)).toEqual({
      url: "https://shop.example/default",
      refused: true,
    })
  })

  it("uses the configured URL when the session has none", () => {
    for (const absent of [undefined, null, "", "  ", 42]) {
      expect(pickReturnUrl(absent, "https://shop.example/default", origins)).toEqual({
        url: "https://shop.example/default",
        refused: false,
      })
    }
  })
})

describe("invoice status", () => {
  it.each([
    ["created", "pending"],
    ["processing", "pending"],
    ["partially_paid_waiting", "pending"],
    ["paid", "captured"],
    ["overpaid", "captured"],
    ["partially_paid", "error"],
    ["expired", "error"],
    ["failed", "error"],
    ["suspended", "pending"],
    ["cancelled", "canceled"],
    ["something_new", "pending"],
  ])("%s → session %s", (status, expected) => {
    expect(mapInvoiceToSessionStatus(status as never)).toBe(expected)
  })

  it.each([
    ["created", false],
    ["processing", true],
    ["suspended", true],
    ["paid", true],
    ["overpaid", true],
    ["partially_paid_waiting", true],
    ["partially_paid", false],
    ["expired", false],
    ["failed", false],
    ["cancelled", false],
  ])("%s: paid or being paid = %s", (status, expected) => {
    expect(isInvoicePaidOrPaying(status as never)).toBe(expected)
  })
})

describe("sessionDataOf", () => {
  it("keeps what the storefront needs and nothing private", () => {
    const invoice = makeInvoice({
      status: "paid",
      paid: "49.90",
      due: "0.00",
      urls: {
        ...makeInvoice().urls,
        success: "https://shop.example/ok",
        return: "https://shop.example/back",
      },
    })
    expect(sessionDataOf(invoice, SESSION_ID)).toEqual({
      session_id: SESSION_ID,
      invoiceId: invoice.id,
      reference: SESSION_ID,
      paymentUrl: invoice.urls.payment,
      status: "paid",
      amount: "49.90",
      currency: "EUR",
      paid: "49.90",
      due: "0.00",
      expiresAt: invoice.expiresAt,
      successUrl: "https://shop.example/ok",
      returnUrl: "https://shop.example/back",
    })
  })
})
