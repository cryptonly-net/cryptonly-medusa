# Changelog

All notable changes to this package are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the package uses [semantic versioning](https://semver.org/).

## [2.1.3] - 2027-01-02

### Changed

- An invoice held for a compliance review (`suspended`) leaves the payment session pending instead of failed. The review ends with `paid` or `failed`.

## [2.1.2] - 2026-12-30

### Changed

- No code changes. Published again from a new repository, because npm could not find the source commit of 2.1.1.

## [2.1.1] - 2026-12-29

### Changed

- The homepage link on npm opens the plugin's page on cryptonly.net. The plugin itself works as before.

## [2.1.0] - 2026-12-19

### Added

- A customer who sent less than the invoice amount pays the rest on the same payment page. While Cryptonly waits for the rest (`partially_paid_waiting`), the payment session stays pending and is not replaced, and the order is placed once, when the invoice is paid in full. Before, an underpaid invoice failed the session and the customer started again with a new invoice for the whole amount.
- The refusal to replace such a session says the invoice "is partly paid and waits for the rest on its payment page", under the same code `payment_session_already_paid`. Send the customer to `payment_session.data.paymentUrl`.
- Starting the payment of a session twice uses its invoice again while part of it is paid and the rest is awaited.

### Changed

- `partially_paid` now means the invoice expired with only part of it paid. It still fails the session, and the next attempt gets a new invoice.
- Built on `@cryptonly/sdk` 2.1.

## [2.0.0] - 2026-12-18

### Changed

- **Breaking:** the payment session data has new names. The payment page is `data.paymentUrl` (was `paymentPageUrl`) and the invoice reference is `data.reference` (was `orderId`). Amounts are decimal strings. The session also carries `paid`, `due` and `expiresAt`.
- **Breaking:** requires Medusa 2.18 or later.
- **Breaking:** `sandbox` must be a boolean. A string such as `"false"` is refused at startup instead of turning the sandbox on.
- **Breaking:** return URLs passed with a payment session are used only on the origins named in the new `storefrontUrl` option, or on the origin of a configured `returnUrl`, `successUrl` or `failedUrl`. Any other address is replaced by the configured one.
- The API key needs the scopes `invoices.create`, `invoices.list` and `invoices.cancel`. `currencies.list` is no longer asked for.
- Invoice amounts are exact decimal strings rounded to the currency's decimals. They no longer pass through a floating-point number.
- Built on `@cryptonly/sdk` 2.

### Added

- A payment session whose invoice is being paid is not replaced. Medusa 2.24 and later stop the replacement with `payment_session_already_paid`; earlier versions keep the session. Before, the customer could pay an invoice the store no longer knew, and no order was placed.
- Starting the payment of a session twice uses its first invoice again while that invoice can still be paid for the same amount.
- `webhookSigningKey` takes a list of keys, so a key can be rotated without losing webhooks.
- `storefrontUrl` and `apiBaseUrl` options.
- The plugin names itself and its version to Cryptonly on every request, which helps support find your calls.
- Unit tests for every provider method and for webhook verification.

### Fixed

- A webhook is verified against the raw request body only. The fallback that re-serialised a parsed body is gone.
