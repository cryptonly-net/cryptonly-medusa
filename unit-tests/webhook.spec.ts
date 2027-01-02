import { createHmac } from "node:crypto"
import { PaymentActions } from "@medusajs/framework/utils"
import {
  makeEventBody,
  makeInvoice,
  makeProvider,
  OTHER_KEY,
  SESSION_ID,
  SIGNING_KEY,
  signV2,
  stubFetch,
  webhookPayload,
} from "./helpers"

const paid = makeInvoice({ status: "paid", paid: "49.90", due: "0.00" })

async function handle(
  body: string,
  signature: string | undefined,
  options: Parameters<typeof makeProvider>[0] = {},
  raw: Parameters<typeof webhookPayload>[2] = "buffer"
) {
  const { provider, logger } = makeProvider(options)
  const result = await provider.getWebhookActionAndData(
    webhookPayload(body, signature, raw)
  )
  return { result, logger }
}

const amountOf = (result: { data?: { amount: unknown } }) =>
  (result.data!.amount as { numeric: number }).numeric

describe("getWebhookActionAndData", () => {
  beforeEach(() => {
    // A webhook is handled without calling the API.
    stubFetch()
  })

  it("captures the session of a paid invoice", async () => {
    const body = makeEventBody(paid)
    const { result } = await handle(body, signV2(body))

    expect(result.action).toBe(PaymentActions.SUCCESSFUL)
    expect(result.data!.session_id).toBe(SESSION_ID)
    expect(amountOf(result)).toBe(49.9)
  })

  it("captures an overpaid invoice for the invoice amount, not what arrived", async () => {
    const body = makeEventBody(
      makeInvoice({ status: "overpaid", paid: "54.89", due: "0.00", overpaid: "4.99" })
    )
    const { result } = await handle(body, signV2(body))

    expect(result.action).toBe(PaymentActions.SUCCESSFUL)
    expect(amountOf(result)).toBe(49.9)
  })

  it.each([
    ["created", PaymentActions.PENDING],
    ["processing", PaymentActions.PENDING],
    ["partially_paid_waiting", PaymentActions.PENDING],
    ["partially_paid", PaymentActions.FAILED],
    ["expired", PaymentActions.FAILED],
    ["failed", PaymentActions.FAILED],
    ["suspended", PaymentActions.PENDING],
    ["cancelled", PaymentActions.CANCELED],
  ] as const)("an invoice that is %s gives %s", async (status, action) => {
    const body = makeEventBody(makeInvoice({ status }))
    const { result } = await handle(body, signV2(body))
    expect(result.action).toBe(action)
    expect(result.data!.session_id).toBe(SESSION_ID)
  })

  it("reads the body as a string too", async () => {
    const body = makeEventBody(paid)
    const { result } = await handle(body, signV2(body), {}, "string")
    expect(result.action).toBe(PaymentActions.SUCCESSFUL)
  })

  it("finds the signature whatever the case of the header", async () => {
    const body = makeEventBody(paid)
    const { provider } = makeProvider()
    for (const headers of [
      { "x-webhook-signature": signV2(body) },
      { "X-WEBHOOK-SIGNATURE": [signV2(body)] },
    ]) {
      const result = await provider.getWebhookActionAndData({
        data: {},
        rawData: Buffer.from(body),
        headers,
      })
      expect(result.action).toBe(PaymentActions.SUCCESSFUL)
    }
  })

  describe("while the signing key is rotated", () => {
    const body = makeEventBody(paid)

    it("accepts a webhook signed by the old and the new key with either one", async () => {
      const signature = signV2(body, [SIGNING_KEY, OTHER_KEY])
      for (const webhookSigningKey of [SIGNING_KEY, OTHER_KEY]) {
        const { result } = await handle(body, signature, { webhookSigningKey })
        expect(result.action).toBe(PaymentActions.SUCCESSFUL)
      }
    })

    it("accepts a webhook signed by any of the configured keys", async () => {
      const { result } = await handle(body, signV2(body, [OTHER_KEY]), {
        webhookSigningKey: [SIGNING_KEY, OTHER_KEY],
      })
      expect(result.action).toBe(PaymentActions.SUCCESSFUL)
    })
  })

  describe("what is not acted on", () => {
    const body = makeEventBody(paid)

    const expectIgnored = (result: { action: string; data?: unknown }) => {
      expect(result.action).toBe(PaymentActions.NOT_SUPPORTED)
      // Without data Medusa cannot tie the webhook to a session.
      expect(result.data).toBeUndefined()
    }

    it("a signature made with another key", async () => {
      const { result, logger } = await handle(body, signV2(body, [OTHER_KEY]))
      expectIgnored(result)
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining("invalid_signature")
      )
    })

    it("a body changed after it was signed", async () => {
      const forged = body.replace('"49.90"', '"0.01"')
      expectIgnored((await handle(forged, signV2(body))).result)
    })

    it("a webhook without a signature", async () => {
      const { result, logger } = await handle(body, undefined)
      expectIgnored(result)
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining("missing_signature")
      )
    })

    it("a signature older than a day", async () => {
      const yesterday = new Date(Date.now() - 25 * 60 * 60 * 1000)
      const { result, logger } = await handle(
        body,
        signV2(body, [SIGNING_KEY], yesterday)
      )
      expectIgnored(result)
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining("timestamp_out_of_tolerance")
      )
    })

    it("but a webhook that waited in Medusa's queue for hours is accepted", async () => {
      const earlier = new Date(Date.now() - 6 * 60 * 60 * 1000)
      const { result } = await handle(body, signV2(body, [SIGNING_KEY], earlier))
      expect(result.action).toBe(PaymentActions.SUCCESSFUL)
    })

    it("a webhook in another format, even with a valid signature", async () => {
      const other = JSON.stringify({
        event: "invoice.statusChanged",
        data: { id: paid.id, status: "paid", customPayload: `{"session_id":"${SESSION_ID}"}` },
        timestamp: "2026-12-18T10:05:00.000Z",
      })
      const signature = createHmac("sha256", SIGNING_KEY).update(other).digest("hex")
      expectIgnored((await handle(other, signature)).result)
    })

    it("a test webhook from the dashboard", async () => {
      const test = makeEventBody(paid, { test: true })
      const { result, logger } = await handle(test, signV2(test))
      expectIgnored(result)
      expect(logger.info).toHaveBeenCalledWith(
        expect.stringContaining("test webhook")
      )
    })

    it.each(["deposit.statusChanged", "withdrawal.statusChanged"])(
      "a %s event",
      async (event) => {
        const other = makeEventBody(paid, { event })
        expectIgnored((await handle(other, signV2(other))).result)
      }
    )

    it("an invoice this store did not create", async () => {
      const foreign = makeEventBody(makeInvoice({ status: "paid", metadata: {} }))
      expectIgnored((await handle(foreign, signV2(foreign))).result)
    })

    it("a request whose raw body Medusa did not keep", async () => {
      const { result, logger } = await handle(body, signV2(body), {}, "none")
      expectIgnored(result)
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining("no raw body")
      )
    })

    it("anything, while no signing key is configured", async () => {
      const { result } = await handle(body, signV2(body), {
        webhookSigningKey: "" as never,
      })
      expectIgnored(result)
    })

    it("a body that is not JSON", async () => {
      const junk = "not json"
      const { provider } = makeProvider()
      const result = await provider.getWebhookActionAndData({
        data: {},
        rawData: Buffer.from(junk),
        headers: { "x-webhook-signature": signV2(junk) },
      })
      expectIgnored(result)
    })
  })
})
