# Webhook fixtures

`webhooks/*.json` are bodies of `invoice.statusChanged` webhooks exactly as a local Cryptonly API sent them to a Medusa store during an end-to-end run: one per payment case (paid, overpaid, underpaid and waiting for the rest, paid in two payments, underpaid for good, failed, expired), with the commission paid by the merchant or by the customer, in a stablecoin and in a native coin. The specs sign them with a test key.

The ids, addresses and `sim:` transaction hashes belong to that local run and to nothing real.
