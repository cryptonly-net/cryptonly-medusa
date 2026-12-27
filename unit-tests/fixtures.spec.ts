import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import type { Invoice } from "@cryptonly/sdk"
import { PaymentActions } from "@medusajs/framework/utils"
import {
  mapInvoiceToSessionStatus,
  sessionDataOf,
} from "../src/providers/cryptonly/utils"
import { makeProvider, signV2, stubFetch, webhookPayload } from "./helpers"

const DIR = join(__dirname, "fixtures", "webhooks")

/** Webhook bodies a local Cryptonly sent during an end-to-end run; see fixtures/README.md. */
const fixtures = readdirSync(DIR)
  .filter((file) => file.endsWith(".json"))
  .map((file) => {
    const body = readFileSync(join(DIR, file), "utf8")
    return {
      name: file.replace(/\.json$/, ""),
      body,
      invoice: JSON.parse(body).data.invoice as Invoice,
    }
  })

const EXPECTED = {
  paid: { action: PaymentActions.SUCCESSFUL, session: "captured" },
  overpaid: { action: PaymentActions.SUCCESSFUL, session: "captured" },
  partially_paid_waiting: { action: PaymentActions.PENDING, session: "pending" },
  partially_paid: { action: PaymentActions.FAILED, session: "error" },
  failed: { action: PaymentActions.FAILED, session: "error" },
  expired: { action: PaymentActions.FAILED, session: "error" },
} as const

async function handle(body: string) {
  const { provider } = makeProvider()
  return provider.getWebhookActionAndData(webhookPayload(body, signV2(body)))
}

const numeric = (amount: unknown) => (amount as { numeric: number }).numeric

describe("webhooks as Cryptonly sends them", () => {
  beforeEach(() => {
    stubFetch()
  })

  it("covers every payment case, with either side paying the commission", () => {
    expect(fixtures.map((f) => f.name).sort()).toEqual([
      "expired",
      "failed",
      "overpaid-customer-pays-usdt_trc20",
      "overpaid-merchant-pays-usdt_trc20",
      "paid-customer-pays-trx",
      "paid-customer-pays-usdt_trc20",
      "paid-in-two-payments",
      "paid-merchant-pays-trx",
      "paid-merchant-pays-usdt_trc20",
      "partially_paid",
      "partially_paid_waiting",
    ])
  })

  it.each(fixtures)("$name", async ({ body, invoice }) => {
    const expected = EXPECTED[invoice.status as keyof typeof EXPECTED]
    const result = await handle(body)

    expect(result.action).toBe(expected.action)
    expect(result.data!.session_id).toBe(invoice.metadata.session_id)
    // The session was opened for the invoice amount, whatever arrived.
    expect(numeric(result.data!.amount)).toBe(Number(invoice.amount))
    expect(mapInvoiceToSessionStatus(invoice.status)).toBe(expected.session)
  })

  it.each(fixtures.filter((f) => f.invoice.status === "overpaid"))(
    "$name: the excess is not captured",
    async ({ body, invoice }) => {
      expect(Number(invoice.paid)).toBeGreaterThan(Number(invoice.amount))
      expect(numeric((await handle(body)).data!.amount)).toBe(
        Number(invoice.amount)
      )
    }
  )

  it.each(fixtures.filter((f) => f.name.includes("-pays-")))(
    "$name: the order amount does not depend on who pays the commission",
    ({ name, invoice }) => {
      const payer = name.includes("customer-pays") ? "customer" : "merchant"
      expect(invoice.commissionPaidBy).toBe(payer)
      expect(invoice.payments[0].commission?.paidBy).toBe(payer)
      // With the customer paying, the commission is added to what they send.
      expect(Number(invoice.payments[0].expectedBreakdown.commission) > 0).toBe(
        payer === "customer"
      )
      expect(invoice.amount).toBe("20.00")
    }
  )

  it.each(fixtures)("$name: the session data is built from it", ({ invoice }) => {
    const data = sessionDataOf(invoice, invoice.metadata.session_id)
    expect(data).toMatchObject({
      session_id: invoice.metadata.session_id,
      invoiceId: invoice.id,
      reference: invoice.reference,
      paymentUrl: invoice.urls.payment,
      status: invoice.status,
      amount: invoice.amount,
      paid: invoice.paid,
      due: invoice.due,
    })
    expect(Object.keys(data)).not.toContain("accountId")
  })

  describe("cases the simulator cannot produce, shaped from a real body", () => {
    const paid = fixtures.find((f) => f.name === "paid-merchant-pays-usdt_trc20")!
    const variant = (change: (invoice: Invoice) => void) => {
      const event = JSON.parse(paid.body)
      change(event.data.invoice)
      return JSON.stringify(event)
    }

    it("an invoice held for a compliance review places no order", async () => {
      const result = await handle(
        variant((invoice) => {
          invoice.status = "suspended"
          invoice.statusReason = "compliance_review"
          invoice.paidAt = null
        })
      )
      expect(result.action).toBe(PaymentActions.FAILED)
    })

    it("an underpayment inside the tolerance arrives as paid and is captured in full", async () => {
      const result = await handle(
        variant((invoice) => {
          invoice.paid = "19.99"
          invoice.due = "0.00"
        })
      )
      expect(result.action).toBe(PaymentActions.SUCCESSFUL)
      expect(numeric(result.data!.amount)).toBe(20)
    })

    it("a payment after expiry leaves the invoice expired and places no order", async () => {
      const result = await handle(
        variant((invoice) => {
          invoice.status = "expired"
          invoice.paidAt = null
          invoice.payments[0].afterExpiry = true
        })
      )
      expect(result.action).toBe(PaymentActions.FAILED)
    })
  })
})
