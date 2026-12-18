export type CryptonlyPaymentOptions = {
  /**
   * Cryptonly API key. The key selects the account. It needs the scopes
   * `invoices.create`, `invoices.list` and `invoices.cancel`.
   */
  apiKey: string
  /**
   * Webhook signing key (64-char hex) from that account's Security settings.
   * Pass several while you rotate the key: a webhook signed with any of them
   * is accepted.
   */
  webhookSigningKey: string | string[]
  /**
   * When true, use the Cryptonly sandbox: test networks, no real funds.
   * @default false
   */
  sandbox?: boolean
  /**
   * Another Cryptonly API host, for testing. Takes precedence over `sandbox`.
   */
  apiBaseUrl?: string
  /**
   * Public Medusa backend origin (no trailing slash), used to build the
   * invoice webhook address as `{backendUrl}/hooks/payment/cryptonly_cryptonly`.
   * The path assumes the provider `id` is `cryptonly`; with another id set
   * `webhookUrl` instead.
   */
  backendUrl?: string
  /**
   * Full webhook URL override. When set, takes precedence over `backendUrl`.
   */
  webhookUrl?: string
  /**
   * Origin of your storefront, or several, e.g. `https://shop.example.com`.
   * A return URL the storefront passes with a payment session is used only
   * when it is on one of these origins, or on the origin of `returnUrl`,
   * `successUrl` or `failedUrl`.
   */
  storefrontUrl?: string | string[]
  /**
   * Where the payment page sends the customer back to from a cancelled or
   * expired invoice. Used unless the payment session carries its own
   * `data.returnUrl`.
   */
  returnUrl?: string
  /**
   * Where the payment page sends the customer after a payment. Used unless
   * the payment session carries its own `data.successUrl`.
   */
  successUrl?: string
  /**
   * Where the payment page sends the customer when the payment failed or
   * fell short. Used unless the payment session carries its own
   * `data.failedUrl`.
   */
  failedUrl?: string
  /**
   * How long an invoice can be paid, in minutes. Cryptonly's default is 24 hours.
   */
  expiresInMinutes?: number
}

/**
 * Session `data` stored on the Medusa payment session. The storefront can
 * read it, so it holds nothing private.
 */
export type CryptonlyPaymentSessionData = {
  session_id?: string
  invoiceId?: string
  /** The invoice's `reference`: the payment session id, with a suffix when the invoice was re-created. */
  reference?: string
  /** The hosted payment page. Send the customer here. */
  paymentUrl?: string
  status?: string
  /** What the customer owes, as a decimal string in `currency`. */
  amount?: string
  currency?: string
  /** Value received toward the invoice so far, in `currency`. */
  paid?: string
  /** What is still missing, in `currency`. */
  due?: string
  expiresAt?: string
  returnUrl?: string
  successUrl?: string
  failedUrl?: string
}

export const CRYPTONLY_PROVIDER_IDENTIFIER = "cryptonly"

/** Default Medusa config provider `id` — keep in sync with webhook path docs. */
export const CRYPTONLY_DEFAULT_PROVIDER_CONFIG_ID = "cryptonly"

export function buildCryptonlyWebhookPath(
  providerConfigId: string = CRYPTONLY_DEFAULT_PROVIDER_CONFIG_ID
): string {
  // Medusa route is /hooks/payment/{provider}; it then resolves pp_{provider}.
  // So the path segment must be `{identifier}_{id}` WITHOUT the `pp_` prefix
  // (e.g. cryptonly_cryptonly → container key pp_cryptonly_cryptonly).
  return `/hooks/payment/${CRYPTONLY_PROVIDER_IDENTIFIER}_${providerConfigId}`
}
