import { createHmac } from "node:crypto"
import type { Invoice } from "@cryptonly/sdk"
import type { Logger } from "@medusajs/framework/types"
import CryptonlyProviderService from "../src/providers/cryptonly/service"
import type { CryptonlyPaymentOptions } from "../src/providers/cryptonly/types"

export const SIGNING_KEY = "a".repeat(64)
export const OTHER_KEY = "b".repeat(64)
export const SESSION_ID = "payses_01JTEST0000000000000000001"
export const INVOICE_ID = "01a28800-0000-7000-8000-0000000000a1"

export const OPTIONS: CryptonlyPaymentOptions = {
  apiKey: "key_test",
  webhookSigningKey: SIGNING_KEY,
  sandbox: true,
  backendUrl: "https://api.shop.example",
  storefrontUrl: "https://shop.example",
}

export type RecordedRequest = {
  method: string
  url: string
  path: string
  headers: Record<string, string>
  body: any
}

export type Reply =
  | { status?: number; data: unknown }
  | { status: number; error: Record<string, unknown> }
  | Error

/**
 * Replaces the global `fetch` with one that answers from a queue (the last
 * reply repeats) and records what the SDK sent.
 */
export function stubFetch(...replies: Reply[]) {
  const requests: RecordedRequest[] = []
  const queue = [...replies]

  const impl = async (input: unknown, init?: RequestInit): Promise<Response> => {
    const url = String(input)
    const headers: Record<string, string> = {}
    for (const [name, value] of Object.entries(
      (init?.headers ?? {}) as Record<string, string>
    )) {
      headers[name.toLowerCase()] = value
    }
    requests.push({
      method: init?.method ?? "GET",
      url,
      path: new URL(url).pathname,
      headers,
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    })

    const reply = queue.length > 1 ? queue.shift()! : queue[0]
    if (reply === undefined) {
      throw new Error(`unexpected request: ${init?.method} ${url}`)
    }
    if (reply instanceof Error) {
      throw reply
    }
    const body = "error" in reply ? { error: reply.error } : { data: reply.data }
    return new Response(JSON.stringify(body), {
      status: reply.status ?? 200,
      headers: { "content-type": "application/json" },
    })
  }

  globalThis.fetch = impl as typeof fetch
  return { requests, last: () => requests[requests.length - 1] }
}

export function apiError(
  status: number,
  code: string,
  extra: Record<string, unknown> = {}
): Reply {
  return {
    status,
    error: {
      code,
      message: `${code} happened`,
      fields: null,
      details: null,
      docUrl: `https://docs.cryptonly.net/api-reference/errors/#${code}`,
      requestId: "req_test",
      ...extra,
    },
  }
}

export function makeLogger() {
  const logger = {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  }
  return logger as typeof logger & Logger
}

export function makeProvider(overrides: Partial<CryptonlyPaymentOptions> = {}) {
  const logger = makeLogger()
  const provider = new CryptonlyProviderService(
    { logger },
    { ...OPTIONS, ...overrides }
  )
  return { provider, logger }
}

/** An invoice as API v2 returns it. */
export function makeInvoice(overrides: Partial<Invoice> = {}): Invoice {
  return {
    id: INVOICE_ID,
    accountId: "01a0e08f-a016-7a67-b5ea-bb4b0f7785ca",
    reference: SESSION_ID,
    number: null,
    status: "created",
    statusReason: null,
    amount: "49.90",
    currency: "EUR",
    paid: "0.00",
    due: "49.90",
    overpaid: "0.00",
    underpaymentTolerance: "0.001",
    commissionPaidBy: "merchant",
    description: null,
    items: [],
    customerId: null,
    metadata: { session_id: SESSION_ID },
    urls: {
      payment: `https://pay.cryptonly.net/invoice/tok_${INVOICE_ID}`,
      x402: null,
      webhook: "https://api.shop.example/hooks/payment/cryptonly_cryptonly",
      success: null,
      failure: null,
      return: null,
    },
    payments: [],
    createdVia: "api",
    apiVersion: 2,
    expiresAt: "2026-12-19T10:00:00.000Z",
    paidAt: null,
    createdAt: "2026-12-18T10:00:00.000Z",
    updatedAt: "2026-12-18T10:00:00.000Z",
    ...overrides,
  }
}

/** The body of an API v2 `invoice.statusChanged` webhook. */
export function makeEventBody(
  invoice: Invoice,
  overrides: Record<string, unknown> = {}
): string {
  return JSON.stringify({
    id: "01a28800-0000-7000-8000-0000000000e1",
    event: "invoice.statusChanged",
    apiVersion: 2,
    test: false,
    createdAt: "2026-12-18T10:05:00.000Z",
    data: { previousStatus: "processing", invoice },
    ...overrides,
  })
}

/** `x-webhook-signature` of an API v2 webhook: `t=<unix>,v1=<hmac of "t.body">`. */
export function signV2(
  body: string,
  keys: string[] = [SIGNING_KEY],
  at: Date = new Date()
): string {
  const t = Math.floor(at.getTime() / 1000)
  return [
    `t=${t}`,
    ...keys.map(
      (key) =>
        `v1=${createHmac("sha256", key).update(`${t}.${body}`).digest("hex")}`
    ),
  ].join(",")
}

/** A webhook as Medusa hands it to the provider. */
export function webhookPayload(
  body: string,
  signature: string | undefined,
  raw: "buffer" | "string" | "none" = "buffer"
) {
  return {
    data: JSON.parse(body) as Record<string, unknown>,
    rawData: (raw === "buffer"
      ? Buffer.from(body)
      : raw === "string"
        ? body
        : undefined) as string | Buffer,
    headers: signature === undefined ? {} : { "X-Webhook-Signature": signature },
  }
}
