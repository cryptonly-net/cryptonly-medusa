import { BigNumber, MedusaError } from "@medusajs/framework/utils"
import { PLUGIN_VERSION } from "../src/version"
import {
  apiError,
  INVOICE_ID,
  makeInvoice,
  makeProvider,
  SESSION_ID,
  stubFetch,
} from "./helpers"

const sessionInput = (data: Record<string, unknown> = {}) => ({
  amount: 49.9,
  currency_code: "eur",
  data: { session_id: SESSION_ID, ...data },
  context: { idempotency_key: SESSION_ID },
})

const stored = (overrides: Record<string, unknown> = {}) => ({
  session_id: SESSION_ID,
  invoiceId: INVOICE_ID,
  reference: SESSION_ID,
  paymentUrl: makeInvoice().urls.payment,
  status: "created",
  amount: "49.90",
  currency: "EUR",
  paid: "0.00",
  due: "49.90",
  expiresAt: "2026-12-19T10:00:00.000Z",
  ...overrides,
})

/** An expiry the clock has not reached, whenever the tests run. */
const tomorrow = () => new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString()

async function rejection(promise: Promise<unknown>): Promise<MedusaError> {
  try {
    await promise
  } catch (error) {
    return error as MedusaError
  }
  throw new Error("expected the call to fail")
}

describe("initiatePayment", () => {
  it("creates an invoice for the session and returns where to pay it", async () => {
    const { requests } = stubFetch({ status: 201, data: makeInvoice() })
    const { provider } = makeProvider({ expiresInMinutes: 90 })

    const out = await provider.initiatePayment(sessionInput())

    expect(requests).toHaveLength(1)
    expect(requests[0].method).toBe("POST")
    expect(requests[0].url).toBe(
      "https://sandbox-api-merchant.cryptonly.net/v2/invoices"
    )
    expect(requests[0].body).toEqual({
      amount: "49.90",
      currency: "EUR",
      reference: SESSION_ID,
      metadata: { session_id: SESSION_ID },
      expiresInMinutes: 90,
      urls: {
        webhook: "https://api.shop.example/hooks/payment/cryptonly_cryptonly",
      },
    })
    expect(out).toEqual({
      id: INVOICE_ID,
      status: "pending",
      data: {
        session_id: SESSION_ID,
        invoiceId: INVOICE_ID,
        reference: SESSION_ID,
        paymentUrl: makeInvoice().urls.payment,
        status: "created",
        amount: "49.90",
        currency: "EUR",
        paid: "0.00",
        due: "49.90",
        expiresAt: "2026-12-19T10:00:00.000Z",
      },
    })
  })

  it("authenticates with the key and names itself to the API", async () => {
    const { last } = stubFetch({ data: makeInvoice() })
    await makeProvider().provider.initiatePayment(sessionInput())

    expect(last().headers).toMatchObject({
      authorization: "Bearer key_test",
      "x-cryptonly-plugin-name": "medusa",
      "x-cryptonly-plugin-version": PLUGIN_VERSION,
      "content-type": "application/json",
    })
    expect(last().headers["x-cryptonly-typescript-sdk-version"]).toMatch(/^2\./)
    expect(last().headers["idempotency-key"]).toBeTruthy()
  })

  it.each([
    [{ sandbox: false }, "https://api-merchant.cryptonly.net/v2/invoices"],
    [{ sandbox: undefined }, "https://api-merchant.cryptonly.net/v2/invoices"],
    [
      { apiBaseUrl: "http://localhost:8000/tenant-api-key/" },
      "http://localhost:8000/tenant-api-key/v2/invoices",
    ],
  ])("calls the host of %j", async (options, url) => {
    const { last } = stubFetch({ data: makeInvoice() })
    await makeProvider(options).provider.initiatePayment(sessionInput())
    expect(last().url).toBe(url)
  })

  it.each([
    [12.345, "usd", "12.35"],
    [new BigNumber("1999.5"), "usd", "1999.50"],
    ["1500", "jpy", "1500"],
  ])("sends %p %s as %s", async (amount, currency, expected) => {
    const { last } = stubFetch({ data: makeInvoice() })
    await makeProvider().provider.initiatePayment({
      ...sessionInput(),
      amount: amount as never,
      currency_code: currency,
    })
    expect(last().body.amount).toBe(expected)
    expect(last().body.currency).toBe(currency.toUpperCase())
  })

  it("passes the storefront's return URLs when they are on its origin", async () => {
    const { last } = stubFetch({ data: makeInvoice() })
    const { provider, logger } = makeProvider({
      returnUrl: "https://shop.example/cart",
    })
    await provider.initiatePayment(
      sessionInput({
        successUrl: "https://shop.example/order/cryptonly/return?cart_id=c1",
        failedUrl: "https://shop.example/checkout?step=review&cart_id=c1",
      })
    )

    expect(last().body.urls).toEqual({
      webhook: "https://api.shop.example/hooks/payment/cryptonly_cryptonly",
      return: "https://shop.example/cart",
      success: "https://shop.example/order/cryptonly/return?cart_id=c1",
      failure: "https://shop.example/checkout?step=review&cart_id=c1",
    })
    expect(logger.warn).not.toHaveBeenCalled()
  })

  it("does not send the customer to an address the store did not name", async () => {
    const { last } = stubFetch({ data: makeInvoice() })
    const { provider, logger } = makeProvider({
      successUrl: "https://shop.example/thanks",
    })
    await provider.initiatePayment(
      sessionInput({
        successUrl: "https://evil.example/thanks",
        returnUrl: "https://evil.example/back",
      })
    )

    expect(last().body.urls).toEqual({
      webhook: "https://api.shop.example/hooks/payment/cryptonly_cryptonly",
      success: "https://shop.example/thanks",
    })
    expect(logger.warn).toHaveBeenCalledTimes(2)
  })

  it("refuses every session URL when no storefront is configured", async () => {
    const { last } = stubFetch({ data: makeInvoice() })
    const { provider } = makeProvider({ storefrontUrl: undefined })
    await provider.initiatePayment(
      sessionInput({ successUrl: "https://shop.example/thanks" })
    )
    expect(last().body.urls).toEqual({
      webhook: "https://api.shop.example/hooks/payment/cryptonly_cryptonly",
    })
  })

  it("shows the description and number the storefront sent, within the limits", async () => {
    const { last } = stubFetch({ data: makeInvoice() })
    await makeProvider().provider.initiatePayment(
      sessionInput({ description: "  Order #1001 ", number: "n".repeat(300) })
    )
    expect(last().body.description).toBe("Order #1001")
    expect(last().body.number).toHaveLength(256)
  })

  it("takes nothing else from the session data", async () => {
    // Medusa re-creates a deleted session with the data of the old one.
    const { last } = stubFetch({ data: makeInvoice() })
    await makeProvider().provider.initiatePayment(
      sessionInput({
        invoiceId: "old-invoice",
        reference: "old-reference",
        orderId: "forged",
        amount: "0.01",
        metadata: { session_id: "another" },
        commissionPaidBy: "merchant",
      })
    )
    expect(Object.keys(last().body).sort()).toEqual([
      "amount",
      "currency",
      "metadata",
      "reference",
      "urls",
    ])
    expect(last().body.reference).toBe(SESSION_ID)
    expect(last().body.metadata).toEqual({ session_id: SESSION_ID })
  })

  it("needs the session id Medusa adds", async () => {
    const { requests } = stubFetch({ data: makeInvoice() })
    const error = await rejection(
      makeProvider().provider.initiatePayment({
        amount: 10,
        currency_code: "usd",
        data: {},
      })
    )
    expect(error.type).toBe(MedusaError.Types.INVALID_DATA)
    expect(requests).toHaveLength(0)
  })

  it.each([
    [{ currency_code: "euro" }, "Invalid currency"],
    [{ amount: 0 }, "Invalid payment amount"],
    [{ amount: "abc" }, "Invalid payment amount"],
  ])("refuses %j before calling the API", async (overrides, message) => {
    const { requests } = stubFetch({ data: makeInvoice() })
    const error = await rejection(
      makeProvider().provider.initiatePayment({
        ...sessionInput(),
        ...(overrides as object),
      })
    )
    expect(error.type).toBe(MedusaError.Types.INVALID_DATA)
    expect(error.message).toContain(message)
    expect(requests).toHaveLength(0)
  })

  describe("when the session already has an invoice", () => {
    const taken = apiError(409, "invoice.referenceTaken", {
      details: { existingId: INVOICE_ID },
    })

    it("uses the invoice again while it can be paid for the same amount", async () => {
      const { requests } = stubFetch(taken, {
        data: makeInvoice({ expiresAt: tomorrow() }),
      })
      const out = await makeProvider().provider.initiatePayment(sessionInput())

      expect(requests.map((r) => `${r.method} ${r.path}`)).toEqual([
        "POST /v2/invoices",
        `GET /v2/invoices/${INVOICE_ID}`,
      ])
      expect(out.id).toBe(INVOICE_ID)
    })

    it("uses a partly paid invoice again, so the customer pays the rest of it", async () => {
      const { requests } = stubFetch(taken, {
        data: makeInvoice({
          status: "partially_paid_waiting",
          paid: "20.00",
          due: "29.90",
          expiresAt: tomorrow(),
        }),
      })
      const out = await makeProvider().provider.initiatePayment(sessionInput())

      expect(requests).toHaveLength(2)
      expect(out.id).toBe(INVOICE_ID)
      expect(out.status).toBe("pending")
      expect(out.data).toMatchObject({
        status: "partially_paid_waiting",
        paid: "20.00",
        due: "29.90",
      })
    })

    it.each([
      ["was cancelled", { status: "cancelled" as const }],
      ["expired", { status: "expired" as const }],
      ["is past its expiry", { expiresAt: "2026-01-01T00:00:00.000Z" }],
      ["ended partly paid", { status: "partially_paid" as const }],
      ["is for another amount", { amount: "10.00" }],
      ["is in another currency", { currency: "USD" }],
      ["belongs to another session", { metadata: { session_id: "payses_other" } }],
    ])("creates another one when the first %s", async (_name, overrides) => {
      const fresh = makeInvoice({ id: "01a28800-0000-7000-8000-0000000000b2" })
      const { requests } = stubFetch(
        taken,
        { data: makeInvoice(overrides) },
        { status: 201, data: fresh }
      )
      const out = await makeProvider().provider.initiatePayment(sessionInput())

      expect(requests).toHaveLength(3)
      expect(requests[2].method).toBe("POST")
      expect(requests[2].body.reference).toMatch(
        new RegExp(`^${SESSION_ID}-[a-z0-9]+$`)
      )
      expect(requests[2].body.metadata).toEqual({ session_id: SESSION_ID })
      expect(out.id).toBe(fresh.id)
    })

    it("creates another one when the first cannot be read", async () => {
      const fresh = makeInvoice({ id: "01a28800-0000-7000-8000-0000000000b2" })
      const { requests } = stubFetch(
        taken,
        apiError(404, "invoice.notFound"),
        { status: 201, data: fresh }
      )
      const out = await makeProvider().provider.initiatePayment(sessionInput())
      expect(requests).toHaveLength(3)
      expect(out.id).toBe(fresh.id)
    })
  })

  describe("when the API refuses", () => {
    it("reports a refused request as the caller's to fix, with what failed", async () => {
      stubFetch(
        apiError(422, "validation.failed", {
          message: "The request is not valid",
          fields: [
            { field: "amount", code: "min", message: "amount is below the minimum of 1.00" },
          ],
        })
      )
      const error = await rejection(
        makeProvider().provider.initiatePayment(sessionInput())
      )
      expect(error.type).toBe(MedusaError.Types.INVALID_DATA)
      expect(error.message).toBe(
        "Cryptonly could not create the invoice: The request is not valid [amount: amount is below the minimum of 1.00] (validation.failed) request req_test"
      )
    })

    it.each([
      [401, "auth.invalidApiKey"],
      [403, "tenant.fullAccessRequired"],
      [403, "auth.missingScope"],
    ])("reports %i %s as a fault of the setup", async (status, code) => {
      const { requests } = stubFetch(apiError(status, code))
      const error = await rejection(
        makeProvider().provider.initiatePayment(sessionInput())
      )
      expect(error.type).toBe(MedusaError.Types.UNEXPECTED_STATE)
      expect(error.message).toContain(`(${code})`)
      expect(requests).toHaveLength(1)
    })

    it("tries once more when no answer arrives, then gives up", async () => {
      const { requests } = stubFetch(new TypeError("fetch failed"))
      const error = await rejection(
        makeProvider().provider.initiatePayment(sessionInput())
      )
      expect(error.type).toBe(MedusaError.Types.UNEXPECTED_STATE)
      expect(requests).toHaveLength(2)
      // Both attempts carry one key, so the API creates one invoice at most.
      expect(requests[0].headers["idempotency-key"]).toBe(
        requests[1].headers["idempotency-key"]
      )
    })

    it("says so when the API key is not set", async () => {
      const { requests } = stubFetch({ data: makeInvoice() })
      const error = await rejection(
        makeProvider({ apiKey: "" }).provider.initiatePayment(sessionInput())
      )
      expect(error.message).toContain("missing apiKey")
      expect(requests).toHaveLength(0)
    })
  })
})

describe.each([
  ["authorizePayment", "error"],
  ["getPaymentStatus", "pending"],
] as const)("%s", (method, withoutInvoice) => {
  it.each([
    ["created", "pending"],
    ["processing", "pending"],
    ["partially_paid_waiting", "pending"],
    ["paid", "captured"],
    ["overpaid", "captured"],
    ["partially_paid", "error"],
    ["expired", "error"],
    ["failed", "error"],
    ["suspended", "error"],
    ["cancelled", "canceled"],
  ] as const)("an invoice that is %s gives %s", async (status, expected) => {
    const invoice = makeInvoice({ status, paid: "49.90", due: "0.00" })
    const { requests } = stubFetch({ data: invoice })
    const out = await makeProvider().provider[method]({ data: stored() })

    expect(requests.map((r) => `${r.method} ${r.path}`)).toEqual([
      `GET /v2/invoices/${INVOICE_ID}`,
    ])
    expect(out.status).toBe(expected)
    expect(out.data).toMatchObject({
      session_id: SESSION_ID,
      invoiceId: INVOICE_ID,
      status,
      paid: "49.90",
      due: "0.00",
    })
  })

  it(`gives ${withoutInvoice} for a session without an invoice`, async () => {
    const { requests } = stubFetch({ data: makeInvoice() })
    const out = await makeProvider().provider[method]({
      data: { session_id: SESSION_ID },
    })
    expect(out.status).toBe(withoutInvoice)
    expect(requests).toHaveLength(0)
  })

  it("leaves the session pending while the API cannot be reached", async () => {
    stubFetch(apiError(503, "internal.error"))
    const { provider, logger } = makeProvider()
    const out = await provider[method]({ data: stored() })

    expect(out).toEqual({ status: "pending", data: stored() })
    expect(logger.error).toHaveBeenCalledTimes(1)
  })

  it("fails a session whose invoice does not exist", async () => {
    stubFetch(apiError(404, "invoice.notFound"))
    const out = await makeProvider().provider[method]({ data: stored() })
    expect(out.status).toBe("error")
  })

  it("fails a session that points at the invoice of another session", async () => {
    stubFetch({
      data: makeInvoice({ status: "paid", metadata: { session_id: "payses_other" } }),
    })
    const out = await makeProvider().provider[method]({ data: stored() })
    expect(out.status).toBe("error")
    expect(out.data).toEqual(stored())
  })
})

describe("retrievePayment", () => {
  it("returns the session as its invoice stands", async () => {
    stubFetch({ data: makeInvoice({ status: "processing" }) })
    const out = await makeProvider().provider.retrievePayment({ data: stored() })
    expect(out.data).toMatchObject({ status: "processing", invoiceId: INVOICE_ID })
  })

  it("returns the stored session when the API cannot be reached", async () => {
    stubFetch(apiError(500, "internal.error"))
    const out = await makeProvider().provider.retrievePayment({ data: stored() })
    expect(out.data).toEqual(stored())
  })
})

describe("cancelPayment", () => {
  it("cancels the invoice", async () => {
    const { requests } = stubFetch({ data: makeInvoice({ status: "cancelled" }) })
    const out = await makeProvider().provider.cancelPayment({ data: stored() })

    expect(requests.map((r) => `${r.method} ${r.path}`)).toEqual([
      `POST /v2/invoices/${INVOICE_ID}/cancel`,
    ])
    expect(out.data).toMatchObject({ status: "cancelled", invoiceId: INVOICE_ID })
  })

  it("leaves an invoice that is paid as it is", async () => {
    stubFetch(apiError(409, "invoice.cannotCancel"), {
      data: makeInvoice({ status: "paid", paid: "49.90", due: "0.00" }),
    })
    const out = await makeProvider().provider.cancelPayment({ data: stored() })
    expect(out.data).toMatchObject({ status: "paid", paid: "49.90" })
  })

  it("keeps the session when the API cannot be reached", async () => {
    stubFetch(apiError(500, "internal.error"))
    const { provider, logger } = makeProvider()
    const out = await provider.cancelPayment({ data: stored() })
    expect(out.data).toEqual(stored())
    expect(logger.warn).toHaveBeenCalledTimes(1)
  })

  it("does nothing for a session without an invoice", async () => {
    const { requests } = stubFetch({ data: makeInvoice() })
    await makeProvider().provider.cancelPayment({ data: {} })
    expect(requests).toHaveLength(0)
  })
})

describe("deletePayment", () => {
  it("cancels the invoice, so nobody pays for a session that is gone", async () => {
    const { requests } = stubFetch({ data: makeInvoice({ status: "cancelled" }) })
    const out = await makeProvider().provider.deletePayment({ data: stored() })
    expect(requests.map((r) => `${r.method} ${r.path}`)).toEqual([
      `POST /v2/invoices/${INVOICE_ID}/cancel`,
    ])
    expect(out.data).toMatchObject({ status: "cancelled" })
  })

  it("keeps a session whose invoice is partly paid, and says the rest is awaited", async () => {
    stubFetch(apiError(409, "invoice.cannotCancel"), {
      data: makeInvoice({ status: "partially_paid_waiting", paid: "20.00", due: "29.90" }),
    })
    const error = await rejection(
      makeProvider().provider.deletePayment({ data: stored() })
    )
    expect(error.code).toBe("payment_session_already_paid")
    // A storefront tells the two refusals apart by the message.
    expect(error.message).toMatch(/partly paid and waits for the rest/)
    expect(error.message).toMatch(/payment session can't be replaced/)
  })

  it.each(["processing", "suspended", "paid", "overpaid"] as const)(
    "keeps a session whose invoice is %s",
    async (status) => {
      stubFetch(apiError(409, "invoice.cannotCancel"), {
        data: makeInvoice({ status }),
      })
      const error = await rejection(
        makeProvider().provider.deletePayment({ data: stored() })
      )
      expect(MedusaError.isMedusaError(error)).toBe(true)
      expect(error.type).toBe(MedusaError.Types.NOT_ALLOWED)
      // Medusa 2.24+ stops the replacement on this code.
      expect(error.code).toBe("payment_session_already_paid")
      expect(error.code).toBe(MedusaError.Codes.PAYMENT_SESSION_ALREADY_PAID)
      expect(error.message).toMatch(/is being paid or is paid/)
    }
  )

  it.each(["expired", "failed", "partially_paid"] as const)(
    "lets go of a session whose invoice %s",
    async (status) => {
      stubFetch(apiError(409, "invoice.cannotCancel"), {
        data: makeInvoice({ status }),
      })
      const out = await makeProvider().provider.deletePayment({ data: stored() })
      expect(out.data).toMatchObject({ status })
    }
  )

  it("keeps the session when the invoice cannot be cancelled or read", async () => {
    stubFetch(
      apiError(409, "invoice.cannotCancel"),
      apiError(500, "internal.error")
    )
    const error = await rejection(
      makeProvider().provider.deletePayment({ data: stored() })
    )
    expect(error.code).toBe("payment_session_already_paid")
  })

  it("keeps the session when the API cannot be reached", async () => {
    stubFetch(apiError(503, "internal.error"))
    const error = await rejection(
      makeProvider().provider.deletePayment({ data: stored() })
    )
    expect(error.type).toBe(MedusaError.Types.UNEXPECTED_STATE)
    expect(error.code).toBeUndefined()
  })

  it("does nothing for a session without an invoice", async () => {
    const { requests } = stubFetch({ data: makeInvoice() })
    await expect(
      makeProvider().provider.deletePayment({ data: { session_id: SESSION_ID } })
    ).resolves.toEqual({ data: { session_id: SESSION_ID } })
    expect(requests).toHaveLength(0)
  })
})

describe("updatePayment", () => {
  it("does nothing when the amount is the same", async () => {
    const { requests } = stubFetch({ data: makeInvoice() })
    const out = await makeProvider().provider.updatePayment({
      amount: new BigNumber("49.9"),
      currency_code: "eur",
      // Medusa adds what the storefront sent under `client`.
      data: { ...stored(), client: { paymentUrl: "https://evil.example" } },
    })

    expect(requests).toHaveLength(0)
    expect(out).toEqual({ data: stored() })
  })

  it("replaces the invoice when the amount changed", async () => {
    const fresh = makeInvoice({
      id: "01a28800-0000-7000-8000-0000000000b2",
      amount: "60.00",
      due: "60.00",
    })
    const { requests } = stubFetch(
      { data: makeInvoice({ status: "cancelled" }) },
      { status: 201, data: fresh }
    )
    const out = await makeProvider().provider.updatePayment({
      amount: 60,
      currency_code: "eur",
      data: stored({ successUrl: "https://shop.example/thanks" }),
    })

    expect(requests.map((r) => `${r.method} ${r.path}`)).toEqual([
      `POST /v2/invoices/${INVOICE_ID}/cancel`,
      "POST /v2/invoices",
    ])
    expect(requests[1].body).toMatchObject({
      amount: "60.00",
      currency: "EUR",
      metadata: { session_id: SESSION_ID },
      urls: { success: "https://shop.example/thanks" },
    })
    expect(requests[1].body.reference).toMatch(
      new RegExp(`^${SESSION_ID}-[a-z0-9]+$`)
    )
    expect(out.status).toBe("pending")
    expect(out.data).toMatchObject({ invoiceId: fresh.id, amount: "60.00" })
  })

  it("replaces the invoice when the currency changed", async () => {
    const { requests } = stubFetch(
      { data: makeInvoice({ status: "cancelled" }) },
      { data: makeInvoice({ currency: "USD" }) }
    )
    await makeProvider().provider.updatePayment({
      amount: 49.9,
      currency_code: "usd",
      data: stored(),
    })
    expect(requests[1].body.currency).toBe("USD")
  })

  it("does not change an invoice that is being paid", async () => {
    const { requests } = stubFetch(apiError(409, "invoice.cannotCancel"), {
      data: makeInvoice({ status: "processing" }),
    })
    const error = await rejection(
      makeProvider().provider.updatePayment({
        amount: 60,
        currency_code: "eur",
        data: stored(),
      })
    )
    expect(error.code).toBe("payment_session_already_paid")
    expect(requests.some((r) => r.path === "/v2/invoices")).toBe(false)
  })

  it("refuses a new amount when part of the invoice is paid", async () => {
    const { requests } = stubFetch(apiError(409, "invoice.cannotCancel"), {
      data: makeInvoice({ status: "partially_paid_waiting", paid: "20.00", due: "29.90" }),
    })
    const error = await rejection(
      makeProvider().provider.updatePayment({
        amount: 60,
        currency_code: "eur",
        data: stored(),
      })
    )
    expect(error.code).toBe("payment_session_already_paid")
    expect(error.message).toMatch(/partly paid and waits for the rest/)
    expect(requests.some((r) => r.path === "/v2/invoices")).toBe(false)
  })

  it("creates the invoice of a session that has none", async () => {
    const { requests } = stubFetch({ status: 201, data: makeInvoice() })
    const out = await makeProvider().provider.updatePayment({
      amount: 49.9,
      currency_code: "eur",
      data: { session_id: SESSION_ID },
    })
    expect(requests).toHaveLength(1)
    expect(out.data).toMatchObject({ invoiceId: INVOICE_ID })
  })
})

describe("capturePayment and refundPayment", () => {
  it("has nothing to capture: the payment is final on-chain", async () => {
    const { requests } = stubFetch({ data: makeInvoice() })
    await expect(
      makeProvider().provider.capturePayment({ data: stored() })
    ).resolves.toEqual({ data: stored() })
    expect(requests).toHaveLength(0)
  })

  it("cannot refund", async () => {
    const error = await rejection(
      makeProvider().provider.refundPayment({ amount: 10, data: stored() })
    )
    expect(error.type).toBe(MedusaError.Types.NOT_ALLOWED)
  })
})
