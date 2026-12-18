import { PLUGIN_VERSION } from "../src/version"
import * as entry from "../src/providers/cryptonly"

// eslint-disable-next-line @typescript-eslint/no-var-requires
const pkg = require("../package.json") as {
  version: string
  exports: Record<string, unknown>
  dependencies: Record<string, string>
}

describe("package", () => {
  it("names its own version", () => {
    expect(PLUGIN_VERSION).toBe(pkg.version)
  })

  it("exposes the provider where Medusa resolves it", () => {
    expect(pkg.exports["./providers/*"]).toBe(
      "./.medusa/server/src/providers/*/index.js"
    )
  })

  it("exports the provider and its helpers", () => {
    expect(Object.keys(entry).sort()).toEqual([
      "CRYPTONLY_DEFAULT_PROVIDER_CONFIG_ID",
      "CRYPTONLY_PROVIDER_IDENTIFIER",
      "buildCryptonlyWebhookPath",
      "default",
      "isPublicHttpsWebhookUrl",
    ])
    expect(entry.buildCryptonlyWebhookPath()).toBe(
      "/hooks/payment/cryptonly_cryptonly"
    )
    expect(entry.buildCryptonlyWebhookPath("main")).toBe(
      "/hooks/payment/cryptonly_main"
    )
  })
})
