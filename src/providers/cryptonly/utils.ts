import { InvoiceStatus, type Invoice } from "@cryptonly/sdk"
import type {
  BigNumberInput,
  PaymentSessionStatus,
} from "@medusajs/framework/types"
import { defaultCurrencies, MathBN } from "@medusajs/framework/utils"
import type {
  CryptonlyPaymentOptions,
  CryptonlyPaymentSessionData,
} from "./types"

/** Cryptonly refuses a longer return URL. */
const MAX_RETURN_URL_LENGTH = 512

/** Decimals of a currency Medusa does not list. */
const DEFAULT_CURRENCY_DECIMALS = 2

export function normalizeCurrencyCode(code: string | undefined): string {
  const currency = (code || "").trim().toUpperCase()
  if (!/^[A-Z]{3}$/.test(currency)) {
    throw new Error(
      `Invalid currency "${code ?? ""}": expected a 3-letter ISO code (e.g. "USD").`
    )
  }
  return currency
}

/**
 * A Medusa amount (major units) as the decimal string a Cryptonly invoice
 * takes, rounded to the decimals of the currency. Cart totals can carry more
 * decimals than the currency has; Medusa rounds them the same way when it
 * compares amounts.
 */
export function toInvoiceAmount(
  amount: BigNumberInput,
  currency: string
): string {
  const decimals =
    (defaultCurrencies as Record<string, { decimal_digits?: number }>)[currency]
      ?.decimal_digits ?? DEFAULT_CURRENCY_DECIMALS

  let value: ReturnType<typeof MathBN.convert>
  try {
    value = MathBN.convert(amount, decimals)
  } catch {
    throw new Error(`Invalid payment amount: ${String(amount)}`)
  }
  if (!value.isFinite() || value.lte(0)) {
    throw new Error(`Invalid payment amount: ${String(amount)}`)
  }
  return value.toFixed(decimals)
}

/** Whether two amounts are the same number, whatever their type or trailing zeros. */
export function sameAmount(a: BigNumberInput, b: BigNumberInput): boolean {
  try {
    return MathBN.eq(a, b)
  } catch {
    return false
  }
}

/**
 * Cryptonly rejects non-public webhook URLs: HTTPS only, hostname with a
 * public TLD, no localhost / loopback / raw IPs.
 */
export function isPublicHttpsWebhookUrl(url: string): boolean {
  const trimmed = (url || "").trim()
  if (!trimmed) {
    return false
  }

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return false
  }

  if (parsed.protocol !== "https:") {
    return false
  }

  const host = parsed.hostname.toLowerCase()
  if (!host || host === "localhost" || host === "127.0.0.1" || host === "::1") {
    return false
  }

  // Reject raw IPv4 / IPv6 hosts (Cryptonly expects a public hostname).
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.includes(":")) {
    return false
  }

  // Require at least one dot and a 2+ letter TLD (e.g. example.com, *.ngrok-free.app).
  if (!/\.[a-z]{2,}$/i.test(host)) {
    return false
  }

  return true
}

function httpUrl(value: unknown): URL | undefined {
  if (typeof value !== "string" || !value.trim()) {
    return undefined
  }
  try {
    const url = new URL(value.trim())
    return url.protocol === "https:" || url.protocol === "http:"
      ? url
      : undefined
  } catch {
    return undefined
  }
}

/** Whether the value is an absolute http(s) URL. */
export function isHttpUrl(value: unknown): boolean {
  return httpUrl(value) !== undefined
}

/** The signing keys of the `webhookSigningKey` option, one or several. */
export function signingKeysOf(
  option: CryptonlyPaymentOptions["webhookSigningKey"] | undefined
): string[] {
  const keys = Array.isArray(option) ? option : [option]
  return keys
    .filter((key): key is string => typeof key === "string")
    .map((key) => key.trim())
    .filter(Boolean)
}

/**
 * Origins the customer may be sent back to: `storefrontUrl` and the origins
 * of the configured return URLs.
 */
export function allowedReturnOrigins(
  options: Pick<
    CryptonlyPaymentOptions,
    "storefrontUrl" | "returnUrl" | "successUrl" | "failedUrl"
  >
): Set<string> {
  const storefront = Array.isArray(options.storefrontUrl)
    ? options.storefrontUrl
    : [options.storefrontUrl]
  const origins = new Set<string>()
  for (const value of [
    ...storefront,
    options.returnUrl,
    options.successUrl,
    options.failedUrl,
  ]) {
    const url = httpUrl(value)
    if (url) {
      origins.add(url.origin)
    }
  }
  return origins
}

/**
 * The return URL for an invoice: the one the storefront passed with the
 * session when it is on an allowed origin, otherwise the configured default.
 * The storefront's value comes from the shopper's browser, so an address on
 * any other origin is refused; `refused` tells the caller to log it.
 */
export function pickReturnUrl(
  fromSession: unknown,
  configured: string | undefined,
  origins: Set<string>
): { url: string | undefined; refused: boolean } {
  if (typeof fromSession !== "string" || !fromSession.trim()) {
    return { url: configured, refused: false }
  }
  const url = httpUrl(fromSession)
  if (
    url &&
    origins.has(url.origin) &&
    fromSession.trim().length <= MAX_RETURN_URL_LENGTH
  ) {
    return { url: fromSession.trim(), refused: false }
  }
  return { url: configured, refused: true }
}

export function mapInvoiceToSessionStatus(
  status: InvoiceStatus
): PaymentSessionStatus {
  // Only fully paid / overpaid complete the Medusa payment.
  if (status === InvoiceStatus.PAID || status === InvoiceStatus.OVERPAID) {
    return "captured"
  }

  switch (status) {
    case InvoiceStatus.CANCELLED:
      return "canceled"
    case InvoiceStatus.FAILED:
    case InvoiceStatus.EXPIRED:
    case InvoiceStatus.PARTIALLY_PAID:
      return "error"
    case InvoiceStatus.PROCESSING:
    // Held for a compliance review: it ends paid or failed.
    case InvoiceStatus.SUSPENDED:
    case InvoiceStatus.CREATED:
    // Part arrived and the customer can still pay the rest on the same page.
    case InvoiceStatus.PARTIALLY_PAID_WAITING:
    default:
      return "pending"
  }
}

/**
 * Whether money is on its way to the invoice or has arrived, in full or in
 * part while the rest can still be paid. Such an invoice cannot be cancelled,
 * and its payment session must not be replaced: the customer would pay and
 * the store would not know the session.
 */
export function isInvoicePaidOrPaying(status: InvoiceStatus): boolean {
  return (
    status === InvoiceStatus.PROCESSING ||
    status === InvoiceStatus.SUSPENDED ||
    status === InvoiceStatus.PARTIALLY_PAID_WAITING ||
    status === InvoiceStatus.PAID ||
    status === InvoiceStatus.OVERPAID
  )
}

/** What the payment session stores about its invoice. */
export function sessionDataOf(
  invoice: Invoice,
  sessionId: string | undefined
): CryptonlyPaymentSessionData {
  const data: CryptonlyPaymentSessionData = {
    session_id: sessionId,
    invoiceId: invoice.id,
    reference: invoice.reference ?? undefined,
    paymentUrl: invoice.urls.payment,
    status: invoice.status,
    amount: invoice.amount,
    currency: invoice.currency,
    paid: invoice.paid,
    due: invoice.due,
    expiresAt: invoice.expiresAt,
  }

  if (invoice.urls.return) {
    data.returnUrl = invoice.urls.return
  }
  if (invoice.urls.success) {
    data.successUrl = invoice.urls.success
  }
  if (invoice.urls.failure) {
    data.failedUrl = invoice.urls.failure
  }

  return data
}
