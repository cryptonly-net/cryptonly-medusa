# Changelog

All notable changes to this package are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the package uses [semantic versioning](https://semver.org/).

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
