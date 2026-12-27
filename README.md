<img src="https://raw.githubusercontent.com/cryptonly-net/.github/main/profile/assets/header-banner.svg" alt="Cryptonly" width="100%" />

<div align="center">

# Cryptonly — Crypto payments for Medusa v2

Accept Bitcoin, Ethereum, stablecoins, and more in your Medusa store.

[Website](https://cryptonly.net) · [Documentation](https://docs.cryptonly.net/integration/plugins/medusa/) · [Live demo](https://medusa-demo.cryptonly.net) · [Contact](https://cryptonly.net/contact/)

</div>

---

[`@cryptonly/medusa-plugin-cryptonly`](https://www.npmjs.com/package/@cryptonly/medusa-plugin-cryptonly) adds crypto payments to Medusa v2 via Cryptonly's hosted checkout.

Customers pay on a secure Cryptonly page and return to your store. You keep pricing in fiat. Payment status updates automatically via signed webhooks - no manual matching, no chargebacks.

## Features

- **Hosted checkout** — no crypto UI to build, customers pay on Cryptonly's page
- **Signed webhooks** — payments capture automatically when paid
- **One order per payment** — an invoice that is being paid keeps its payment session, so a paid order is never lost to a second checkout attempt
- **Fiat pricing** — price products in your currency, crypto amounts calculated at checkout
- **Sandbox mode** — test the full flow before going live
- **0.5% per transaction** — no setup fee, no monthly fee

## Quick start

```bash
npm install @cryptonly/medusa-plugin-cryptonly
```

Register the provider in `medusa-config.ts`:

```ts
{
  resolve: "@medusajs/medusa/payment",
  options: {
    providers: [
      {
        resolve: "@cryptonly/medusa-plugin-cryptonly/providers/cryptonly",
        id: "cryptonly",
        options: {
          apiKey: process.env.CRYPTONLY_API_KEY,
          webhookSigningKey: process.env.CRYPTONLY_WEBHOOK_SIGNING_KEY,
          sandbox: process.env.CRYPTONLY_SANDBOX === "true",
          backendUrl: process.env.MEDUSA_BACKEND_URL,
          storefrontUrl: process.env.STOREFRONT_URL,
        },
      },
    ],
  },
}
```

Then enable Cryptonly on a region in Medusa Admin — done.

In the storefront, start a payment session with the provider `pp_cryptonly_cryptonly` and send the customer to `payment_session.data.paymentUrl`. When the invoice is paid, Cryptonly calls `{MEDUSA_BACKEND_URL}/hooks/payment/cryptonly_cryptonly` and Medusa captures the payment and places the order.

📘 Full setup (webhooks, storefront, testing): **[Medusa integration guide](https://docs.cryptonly.net/integration/plugins/medusa/)**

🔑 Get your API keys: **[merchant.cryptonly.net](https://merchant.cryptonly.net/)**

Key scopes required: `invoices.create`, `invoices.list`, and `invoices.cancel`. The API key selects the account.

## Options

| Option | | |
| --- | --- | --- |
| `apiKey` | required | Cryptonly API key of the account that receives the payments. |
| `webhookSigningKey` | required | Signing key of that account. Pass a list of keys while you rotate it. |
| `backendUrl` | required, or `webhookUrl` | Public HTTPS origin of the Medusa backend. Webhooks go to `{backendUrl}/hooks/payment/cryptonly_cryptonly`. |
| `webhookUrl` | | Full webhook address. Set it when the provider `id` is not `cryptonly`. |
| `sandbox` | `false` | Use the Cryptonly sandbox: test networks, no real funds. Must be a boolean. |
| `storefrontUrl` | | Origin of your storefront, or a list. Return URLs the storefront passes with a payment session (`data.successUrl`, `data.failedUrl`, `data.returnUrl`) are used only on these origins. |
| `successUrl`, `failedUrl`, `returnUrl` | | Where the payment page sends the customer when the session carries no URL of its own. |
| `expiresInMinutes` | 1440 | How long an invoice can be paid. |

## Good to know

- An order is placed when the invoice is paid in full or overpaid. An expired or failed invoice places no order; the customer starts the payment again and gets a new invoice.
- A customer who sent less than the invoice amount can pay the rest on the same payment page until the invoice expires. The payment session stays pending meanwhile, and the order is placed once the rest arrives. If it never does, the invoice ends `partially_paid` and places no order; the amount that arrived stays on your Cryptonly balance.
- While an invoice is being paid, Medusa refuses to replace its payment session (`payment_session_already_paid`, Medusa 2.24+). Send the customer to your order confirmation page instead of starting another payment. When the message says the invoice is partly paid, send them to `payment_session.data.paymentUrl` to pay the rest.
- Refunds are made from your Cryptonly account, not from Medusa Admin.
- Run Medusa with the Redis event bus in production. Medusa acknowledges a webhook before it is processed, so with the in-memory event bus a restart can lose one.

## Requirements

- Medusa v2.18+
- Node 20+ (Medusa 2.22 and later need Node 22.22+)
- Cryptonly merchant account

## Support

- 📧 [support@cryptonly.net](mailto:support@cryptonly.net)
- 💬 [cryptonly.net/contact](https://cryptonly.net/contact)
- 💼 [LinkedIn](https://www.linkedin.com/company/cryptonly)

## License

MIT