import {
  Cryptonly,
  CryptonlyApiError,
  EVENT_INVOICE_STATUS_CHANGED,
  InvoiceStatus,
  isInvoicePayable,
  verifyWebhook,
  type CreateInvoiceParams,
  type Invoice,
} from "@cryptonly/sdk"
import {
  AbstractPaymentProvider,
  BigNumber,
  MedusaError,
  PaymentActions,
} from "@medusajs/framework/utils"
import type {
  AuthorizePaymentInput,
  AuthorizePaymentOutput,
  CancelPaymentInput,
  CancelPaymentOutput,
  CapturePaymentInput,
  CapturePaymentOutput,
  DeletePaymentInput,
  DeletePaymentOutput,
  GetPaymentStatusInput,
  GetPaymentStatusOutput,
  InitiatePaymentInput,
  InitiatePaymentOutput,
  Logger,
  PaymentProviderInput,
  ProviderWebhookPayload,
  RefundPaymentInput,
  RefundPaymentOutput,
  RetrievePaymentInput,
  RetrievePaymentOutput,
  UpdatePaymentInput,
  UpdatePaymentOutput,
  WebhookActionResult,
} from "@medusajs/framework/types"
import {
  buildCryptonlyWebhookPath,
  CRYPTONLY_DEFAULT_PROVIDER_CONFIG_ID,
  CRYPTONLY_PROVIDER_IDENTIFIER,
  type CryptonlyPaymentOptions,
  type CryptonlyPaymentSessionData,
} from "./types"
import {
  allowedReturnOrigins,
  isHttpUrl,
  isInvoicePaidOrPaying,
  isPublicHttpsWebhookUrl,
  mapInvoiceToSessionStatus,
  normalizeCurrencyCode,
  pickReturnUrl,
  sameAmount,
  sessionDataOf,
  signingKeysOf,
  toInvoiceAmount,
} from "./utils"
import { PLUGIN_VERSION } from "../../version"

type InjectedDependencies = {
  logger: Logger
}

/** How the plugin names itself to the Cryptonly API. */
const APP_NAME = "medusa"

/**
 * Medusa holds the cart lock for ten seconds while a payment session is
 * created. One attempt and its single retry end before that.
 */
const REQUEST_TIMEOUT_MS = 4_000
const MAX_RETRIES = 1

/**
 * Medusa answers a webhook before the provider sees it, so one that waited in
 * the queue must still be accepted. A paid invoice is confirmed against the
 * API when its session is authorized, whatever the webhook said.
 */
const WEBHOOK_TOLERANCE_SECONDS = 24 * 60 * 60

/** Cryptonly's limits on the texts of an invoice. */
const MAX_DESCRIPTION_LENGTH = 512
const MAX_NUMBER_LENGTH = 256

/**
 * Medusa's code for "this session must not be replaced". Medusa 2.24 and
 * later stop the replacement and pass the error to the storefront; earlier
 * versions log it and keep the session.
 */
const SESSION_ALREADY_PAID_CODE =
  (MedusaError.Codes as Record<string, string>).PAYMENT_SESSION_ALREADY_PAID ??
  "payment_session_already_paid"

function isApiError(error: unknown, code?: string): error is CryptonlyApiError {
  return (
    error instanceof CryptonlyApiError &&
    (code === undefined || error.code === code)
  )
}

function textOf(value: unknown, maxLength: number): string | undefined {
  return typeof value === "string" && value.trim()
    ? value.trim().slice(0, maxLength)
    : undefined
}

/**
 * Cryptonly hosted crypto checkout for Medusa v2.
 *
 * Provider identifier: `cryptonly` → registered as `pp_cryptonly_<id>`.
 * Prefer `id: "cryptonly"` in medusa-config so the webhook path is
 * `/hooks/payment/cryptonly_cryptonly` (Medusa prepends `pp_` when resolving).
 *
 * Flow:
 * 1. `initiatePayment` creates a Cryptonly invoice and returns its `paymentUrl`
 * 2. Storefront redirects the customer to the hosted payment page
 * 3. Cryptonly webhook hits Medusa `/hooks/payment/...` → `getWebhookActionAndData`
 *    returns `captured` when the invoice is fully paid or overpaid.
 *    `partially_paid_waiting` stays pending: the customer pays the rest on
 *    the same payment page. `partially_paid` (nobody did) maps to failed
 * 4. Medusa authorizes the session (`authorizePayment` reads the invoice from
 *    the API), captures the payment and completes the cart
 */
class CryptonlyProviderService extends AbstractPaymentProvider<CryptonlyPaymentOptions> {
  static identifier = CRYPTONLY_PROVIDER_IDENTIFIER

  protected readonly logger_: Logger
  protected readonly options_: CryptonlyPaymentOptions
  private client__: Cryptonly | undefined

  constructor(container: InjectedDependencies, options: CryptonlyPaymentOptions) {
    super(container as unknown as Record<string, unknown>, options)
    this.logger_ = container.logger
    this.options_ = options || ({} as CryptonlyPaymentOptions)
  }

  static validateOptions(options: Record<string, unknown>): void {
    const invalid = (message: string) =>
      new MedusaError(MedusaError.Types.INVALID_DATA, message)

    if (typeof options.apiKey !== "string" || !options.apiKey.trim()) {
      throw invalid(
        'Cryptonly payment provider option "apiKey" is required and must be a non-empty string.'
      )
    }

    const signingKey = options.webhookSigningKey
    const signingKeys = Array.isArray(signingKey) ? signingKey : [signingKey]
    if (
      signingKeys.length === 0 ||
      signingKeys.some((key) => typeof key !== "string" || !key.trim())
    ) {
      throw invalid(
        'Cryptonly payment provider option "webhookSigningKey" is required: a non-empty string, or a list of them while you rotate the key.'
      )
    }

    if (options.sandbox !== undefined && typeof options.sandbox !== "boolean") {
      throw invalid(
        'Cryptonly payment provider option "sandbox" must be true or false, e.g. process.env.CRYPTONLY_SANDBOX === "true".'
      )
    }

    if (options.apiBaseUrl !== undefined && !isHttpUrl(options.apiBaseUrl)) {
      throw invalid(
        'Cryptonly payment provider option "apiBaseUrl" must be an http(s) URL.'
      )
    }

    const storefrontUrls = Array.isArray(options.storefrontUrl)
      ? options.storefrontUrl
      : [options.storefrontUrl]
    if (
      options.storefrontUrl !== undefined &&
      (storefrontUrls.length === 0 || !storefrontUrls.every(isHttpUrl))
    ) {
      throw invalid(
        'Cryptonly payment provider option "storefrontUrl" must be an http(s) URL, or a list of them.'
      )
    }

    for (const key of ["returnUrl", "successUrl", "failedUrl"] as const) {
      if (options[key] !== undefined && !isHttpUrl(options[key])) {
        throw invalid(
          `Cryptonly payment provider option "${key}" must be an http(s) URL.`
        )
      }
    }

    const expiresInMinutes = options.expiresInMinutes
    if (
      expiresInMinutes !== undefined &&
      (!Number.isInteger(expiresInMinutes) || (expiresInMinutes as number) <= 0)
    ) {
      throw invalid(
        'Cryptonly payment provider option "expiresInMinutes" must be a whole number of minutes.'
      )
    }

    const webhookUrl =
      typeof options.webhookUrl === "string" ? options.webhookUrl.trim() : ""
    const backendUrl =
      typeof options.backendUrl === "string" ? options.backendUrl.trim() : ""

    if (!webhookUrl && !backendUrl) {
      throw invalid(
        'Cryptonly payment provider requires "webhookUrl" or "backendUrl" so invoices can receive status webhooks.'
      )
    }

    const resolved = webhookUrl
      ? webhookUrl
      : `${backendUrl.replace(/\/$/, "")}${buildCryptonlyWebhookPath(
          CRYPTONLY_DEFAULT_PROVIDER_CONFIG_ID
        )}`

    if (!isPublicHttpsWebhookUrl(resolved)) {
      throw invalid(
        'Cryptonly webhook URL must be a public https:// hostname (not localhost or a raw IP). Set webhookUrl or backendUrl accordingly.'
      )
    }
  }

  /** Created on first use, so a store can boot before its keys are set. */
  private get client_(): Cryptonly {
    if (!this.client__) {
      if (!this.options_.apiKey?.trim()) {
        throw new MedusaError(
          MedusaError.Types.INVALID_DATA,
          "Cryptonly payment provider is missing apiKey."
        )
      }
      this.client__ = new Cryptonly({
        apiKey: this.options_.apiKey,
        sandbox: this.options_.sandbox === true,
        baseUrl: this.options_.apiBaseUrl || undefined,
        timeout: REQUEST_TIMEOUT_MS,
        maxRetries: MAX_RETRIES,
        appInfo: { name: APP_NAME, version: PLUGIN_VERSION },
      })
    }
    return this.client__
  }

  private resolveWebhookUrl(): string {
    let url = this.options_.webhookUrl
    if (!url) {
      const base = (this.options_.backendUrl || "").replace(/\/$/, "")
      if (!base) {
        throw new MedusaError(
          MedusaError.Types.INVALID_DATA,
          "Cryptonly webhookUrl/backendUrl is not configured."
        )
      }
      url = `${base}${buildCryptonlyWebhookPath(CRYPTONLY_DEFAULT_PROVIDER_CONFIG_ID)}`
    }

    if (!isPublicHttpsWebhookUrl(url)) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "Cryptonly webhookUrl must be a public https:// hostname (not localhost or a raw IP). Use a tunnel (e.g. ngrok) and set CRYPTONLY_WEBHOOK_URL or MEDUSA_BACKEND_URL."
      )
    }

    return url
  }

  /**
   * Return URLs of an invoice. The storefront may pass its own with the
   * session; they come from the shopper's browser, so one on an origin the
   * store did not name is replaced by the configured default.
   */
  private resolveReturnUrls(
    data: Record<string, unknown>
  ): Pick<NonNullable<CreateInvoiceParams["urls"]>, "return" | "success" | "failure"> {
    const origins = allowedReturnOrigins(this.options_)
    const pick = (key: "returnUrl" | "successUrl" | "failedUrl") => {
      const { url, refused } = pickReturnUrl(
        data[key],
        this.options_[key],
        origins
      )
      if (refused) {
        this.logger_.warn(
          `[cryptonly] ${key} of the payment session is not on a storefront origin and was ignored. Set the storefrontUrl option to allow it.`
        )
      }
      return url
    }
    return {
      return: pick("returnUrl"),
      success: pick("successUrl"),
      failure: pick("failedUrl"),
    }
  }

  private sessionDataFrom(
    input: PaymentProviderInput
  ): CryptonlyPaymentSessionData {
    return (input.data || {}) as CryptonlyPaymentSessionData
  }

  /** A failed API call as the error Medusa reports. */
  private apiFailure(action: string, error: unknown): MedusaError {
    if (MedusaError.isMedusaError(error)) {
      return error
    }
    if (!isApiError(error)) {
      return new MedusaError(
        MedusaError.Types.UNEXPECTED_STATE,
        `Cryptonly could not ${action}: ${(error as Error)?.message ?? String(error)}`
      )
    }

    const fields = error.fields
      ?.map((field) => `${field.field}: ${field.message}`)
      .join("; ")
    const details = [
      fields && `[${fields}]`,
      error.code && `(${error.code})`,
      error.requestId && `request ${error.requestId}`,
    ]
      .filter(Boolean)
      .join(" ")
    // A refused request (unsupported currency, amount below the minimum, …)
    // is the caller's to fix; anything else is a fault on the way.
    const type =
      error.status === 400 || error.status === 422
        ? MedusaError.Types.INVALID_DATA
        : MedusaError.Types.UNEXPECTED_STATE
    return new MedusaError(
      type,
      `Cryptonly could not ${action}: ${error.message}${details ? ` ${details}` : ""}`
    )
  }

  private async fetchInvoice(data: CryptonlyPaymentSessionData): Promise<Invoice> {
    if (!data.invoiceId) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "Cryptonly payment session is missing invoiceId."
      )
    }
    const invoice = await this.client_.invoices.get(data.invoiceId)
    const owner = invoice.metadata?.session_id
    if (data.session_id && owner && owner !== data.session_id) {
      throw new MedusaError(
        MedusaError.Types.NOT_ALLOWED,
        `Cryptonly invoice ${invoice.id} belongs to another payment session.`
      )
    }
    return invoice
  }

  /**
   * Creates the invoice of a payment session. The `reference` is unique in
   * the Cryptonly account, so a second call for the same session finds the
   * first invoice: it is used again while it can still be paid for the same
   * amount (also when part of it is paid and the rest is awaited), otherwise
   * a new one is created under a suffixed reference.
   */
  private async createInvoice(input: {
    sessionId: string
    reference: string
    amount: string
    currency: string
    data: Record<string, unknown>
  }): Promise<Invoice> {
    const params: CreateInvoiceParams = {
      amount: input.amount,
      currency: input.currency,
      reference: input.reference,
      description: textOf(input.data.description, MAX_DESCRIPTION_LENGTH),
      number: textOf(input.data.number, MAX_NUMBER_LENGTH),
      metadata: { session_id: input.sessionId },
      expiresInMinutes: this.options_.expiresInMinutes,
      urls: {
        webhook: this.resolveWebhookUrl(),
        ...this.resolveReturnUrls(input.data),
      },
    }

    try {
      return await this.client_.invoices.create(params)
    } catch (error) {
      if (!isApiError(error, "invoice.referenceTaken")) {
        throw this.apiFailure("create the invoice", error)
      }

      const existingId = error.details?.existingId
      const existing =
        typeof existingId === "string"
          ? await this.client_.invoices.get(existingId).catch(() => undefined)
          : undefined
      if (
        existing &&
        isInvoicePayable(existing) &&
        existing.currency === input.currency &&
        sameAmount(existing.amount, input.amount) &&
        existing.metadata?.session_id === input.sessionId
      ) {
        return existing
      }

      try {
        return await this.client_.invoices.create({
          ...params,
          reference: this.nextReference(input.sessionId),
        })
      } catch (retryError) {
        throw this.apiFailure("create the invoice", retryError)
      }
    }
  }

  /** A reference for another invoice of the same payment session. */
  private nextReference(sessionId: string): string {
    return `${sessionId}-${Date.now().toString(36)}`
  }

  /**
   * Cancels the invoice of a session. An invoice that is no longer waiting
   * for a payment cannot be cancelled; `paying` then tells whether money is
   * on its way or has arrived.
   */
  private async cancelInvoice(
    invoiceId: string
  ): Promise<{ invoice?: Invoice; paying: boolean }> {
    try {
      return { invoice: await this.client_.invoices.cancel(invoiceId), paying: false }
    } catch (error) {
      if (!isApiError(error, "invoice.cannotCancel")) {
        throw error
      }
      const invoice = await this.client_.invoices
        .get(invoiceId)
        .catch(() => undefined)
      // Without the invoice at hand, assume the worst: it is being paid.
      return {
        invoice,
        paying: invoice ? isInvoicePaidOrPaying(invoice.status) : true,
      }
    }
  }

  /**
   * The refusal to replace a session. A partly paid invoice has its own
   * message, so a storefront can send the customer back to `paymentUrl` to
   * pay the rest instead of waiting for an order.
   */
  private alreadyPaidError(invoiceId: string, invoice?: Invoice): MedusaError {
    const state =
      invoice?.status === InvoiceStatus.PARTIALLY_PAID_WAITING
        ? "is partly paid and waits for the rest on its payment page"
        : "is being paid or is paid"
    return new MedusaError(
      MedusaError.Types.NOT_ALLOWED,
      `Cryptonly invoice ${invoiceId} ${state}, so its payment session can't be replaced.`,
      SESSION_ALREADY_PAID_CODE
    )
  }

  async initiatePayment(input: InitiatePaymentInput): Promise<InitiatePaymentOutput> {
    const data = (input.data || {}) as Record<string, unknown>
    // Medusa sets `session_id` itself, over whatever the storefront sent.
    const sessionId = textOf(data.session_id, 255)
    if (!sessionId) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "Cryptonly payment session is missing session_id."
      )
    }

    const { amount, currency } = this.invoiceAmountOf(input)
    const invoice = await this.createInvoice({
      sessionId,
      reference: sessionId,
      amount,
      currency,
      data,
    })

    return {
      id: invoice.id,
      status: "pending",
      data: sessionDataOf(invoice, sessionId),
    }
  }

  private invoiceAmountOf(input: InitiatePaymentInput | UpdatePaymentInput): {
    amount: string
    currency: string
  } {
    try {
      const currency = normalizeCurrencyCode(input.currency_code)
      return { currency, amount: toInvoiceAmount(input.amount, currency) }
    } catch (error) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        (error as Error).message
      )
    }
  }

  /**
   * The session as its invoice stands now. While the API cannot be reached
   * the session stays as it is, so a later call or the webhook settles it.
   */
  private async refresh(
    data: CryptonlyPaymentSessionData,
    caller: string
  ): Promise<{ status?: AuthorizePaymentOutput["status"]; data: CryptonlyPaymentSessionData }> {
    try {
      const invoice = await this.fetchInvoice(data)
      return {
        status: mapInvoiceToSessionStatus(invoice.status),
        data: sessionDataOf(invoice, data.session_id),
      }
    } catch (error) {
      this.logger_.error(
        `[cryptonly] ${caller} failed: ${this.apiFailure("read the invoice", error).message}`
      )
      const gone =
        MedusaError.isMedusaError(error) ||
        (isApiError(error) && error.status === 404)
      return { status: gone ? "error" : undefined, data }
    }
  }

  async authorizePayment(
    input: AuthorizePaymentInput
  ): Promise<AuthorizePaymentOutput> {
    const data = this.sessionDataFrom(input)
    if (!data.invoiceId) {
      return { status: "error", data }
    }

    const refreshed = await this.refresh(data, "authorizePayment")
    return { status: refreshed.status ?? "pending", data: refreshed.data }
  }

  async getPaymentStatus(
    input: GetPaymentStatusInput
  ): Promise<GetPaymentStatusOutput> {
    const data = this.sessionDataFrom(input)
    if (!data.invoiceId) {
      return { status: "pending", data }
    }

    const refreshed = await this.refresh(data, "getPaymentStatus")
    return { status: refreshed.status ?? "pending", data: refreshed.data }
  }

  async capturePayment(input: CapturePaymentInput): Promise<CapturePaymentOutput> {
    // Crypto settlement is final on-chain; Medusa capture confirms local state.
    return { data: input.data }
  }

  async cancelPayment(input: CancelPaymentInput): Promise<CancelPaymentOutput> {
    const data = this.sessionDataFrom(input)
    if (!data.invoiceId) {
      return { data }
    }

    try {
      const { invoice } = await this.cancelInvoice(data.invoiceId)
      return { data: invoice ? sessionDataOf(invoice, data.session_id) : data }
    } catch (error) {
      this.logger_.warn(
        `[cryptonly] cancelPayment: ${this.apiFailure("cancel the invoice", error).message}`
      )
      return { data }
    }
  }

  /**
   * Medusa deletes a session to replace it: the cart total changed, or the
   * customer started the payment again. The invoice is cancelled first, so
   * nobody pays for a session the store no longer has. When money is already
   * on its way the session is kept instead.
   */
  async deletePayment(input: DeletePaymentInput): Promise<DeletePaymentOutput> {
    const data = this.sessionDataFrom(input)
    if (!data.invoiceId) {
      return { data }
    }

    let outcome: Awaited<ReturnType<CryptonlyProviderService["cancelInvoice"]>>
    try {
      outcome = await this.cancelInvoice(data.invoiceId)
    } catch (error) {
      // The invoice may still be payable: keep the session that knows it.
      throw this.apiFailure("cancel the invoice", error)
    }
    if (outcome.paying) {
      throw this.alreadyPaidError(data.invoiceId, outcome.invoice)
    }
    return {
      data: outcome.invoice
        ? sessionDataOf(outcome.invoice, data.session_id)
        : data,
    }
  }

  async refundPayment(_input: RefundPaymentInput): Promise<RefundPaymentOutput> {
    throw new MedusaError(
      MedusaError.Types.NOT_ALLOWED,
      "Cryptonly invoices cannot be refunded through the Medusa payment provider. Handle refunds manually in Cryptonly if needed."
    )
  }

  async retrievePayment(
    input: RetrievePaymentInput
  ): Promise<RetrievePaymentOutput> {
    const data = this.sessionDataFrom(input)
    if (!data.invoiceId) {
      return { data }
    }

    return { data: (await this.refresh(data, "retrievePayment")).data }
  }

  async updatePayment(input: UpdatePaymentInput): Promise<UpdatePaymentOutput> {
    const stored = this.sessionDataFrom(input)
    const { amount, currency } = this.invoiceAmountOf(input)

    if (
      stored.invoiceId &&
      stored.amount !== undefined &&
      stored.currency === currency &&
      sameAmount(stored.amount, amount)
    ) {
      // Nothing to change. Whatever else the caller sent is not stored.
      const { client: _client, ...data } = stored as Record<string, unknown>
      return { data }
    }

    const sessionId = textOf(
      stored.session_id ?? input.context?.session_id,
      255
    )
    if (!sessionId) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "Cryptonly payment session is missing session_id."
      )
    }

    // Amount/currency changed — cancel the previous invoice, then create another.
    if (stored.invoiceId) {
      let outcome: Awaited<ReturnType<CryptonlyProviderService["cancelInvoice"]>>
      try {
        outcome = await this.cancelInvoice(stored.invoiceId)
      } catch (error) {
        throw this.apiFailure("cancel the invoice", error)
      }
      if (outcome.paying) {
        throw this.alreadyPaidError(stored.invoiceId, outcome.invoice)
      }
    }

    const invoice = await this.createInvoice({
      sessionId,
      reference: this.nextReference(sessionId),
      amount,
      currency,
      data: stored as Record<string, unknown>,
    })

    return {
      status: "pending",
      data: sessionDataOf(invoice, sessionId),
    }
  }

  async getWebhookActionAndData(
    payload: ProviderWebhookPayload["payload"]
  ): Promise<WebhookActionResult> {
    const ignored = (reason: string): WebhookActionResult => {
      this.logger_.warn(`[cryptonly] webhook ignored: ${reason}.`)
      return { action: PaymentActions.NOT_SUPPORTED }
    }

    const signingKeys = signingKeysOf(this.options_.webhookSigningKey)
    if (signingKeys.length === 0) {
      return ignored("webhookSigningKey is not configured")
    }

    // The signature covers the body as it arrived; a parsed body cannot be checked.
    const rawBody = payload.rawData as unknown
    if (!Buffer.isBuffer(rawBody) && typeof rawBody !== "string") {
      return ignored("the request has no raw body")
    }

    const headers = (payload.headers || {}) as Record<
      string,
      string | string[] | undefined
    >
    const verification = verifyWebhook(
      rawBody,
      headerValue(headers, "x-webhook-signature"),
      signingKeys,
      { toleranceSeconds: WEBHOOK_TOLERANCE_SECONDS }
    )

    if (!verification.ok) {
      return ignored(`not verified (${verification.reason})`)
    }
    if (verification.version !== 2) {
      return ignored("not an API v2 webhook")
    }

    const { event } = verification
    if (event.test) {
      this.logger_.info("[cryptonly] test webhook received and verified.")
      return { action: PaymentActions.NOT_SUPPORTED }
    }
    if (event.event !== EVENT_INVOICE_STATUS_CHANGED) {
      return { action: PaymentActions.NOT_SUPPORTED }
    }

    const { invoice } = event.data
    const sessionId = invoice.metadata?.session_id
    if (!sessionId) {
      // An invoice of the same account that this store did not create.
      return { action: PaymentActions.NOT_SUPPORTED }
    }

    // The invoice amount is what the session was opened for. An overpaid
    // invoice is still captured for that amount.
    const data = { session_id: sessionId, amount: new BigNumber(invoice.amount) }

    switch (invoice.status) {
      case InvoiceStatus.PAID:
      case InvoiceStatus.OVERPAID:
        return { action: PaymentActions.SUCCESSFUL, data }
      case InvoiceStatus.CANCELLED:
        return { action: PaymentActions.CANCELED, data }
      case InvoiceStatus.FAILED:
      case InvoiceStatus.EXPIRED:
      case InvoiceStatus.SUSPENDED:
      case InvoiceStatus.PARTIALLY_PAID:
        return { action: PaymentActions.FAILED, data }
      default:
        // created / processing / partially_paid_waiting — acknowledge but do
        // not complete the payment yet
        this.logger_.info(
          `[cryptonly] webhook status=${invoice.status} for session ${sessionId}: pending.`
        )
        return { action: PaymentActions.PENDING, data }
    }
  }
}

function headerValue(
  headers: Record<string, string | string[] | undefined>,
  name: string
): string | undefined {
  const lower = name.toLowerCase()
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lower) {
      if (Array.isArray(value)) {
        return value[0]
      }
      return value
    }
  }
  return undefined
}

export default CryptonlyProviderService
