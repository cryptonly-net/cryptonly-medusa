import { MedusaError } from "@medusajs/framework/utils"
import CryptonlyProviderService from "../src/providers/cryptonly/service"
import { OPTIONS, SIGNING_KEY, OTHER_KEY } from "./helpers"

const validate = (overrides: Record<string, unknown>) =>
  CryptonlyProviderService.validateOptions({ ...OPTIONS, ...overrides })

describe("validateOptions", () => {
  it("accepts the documented options", () => {
    expect(() => validate({})).not.toThrow()
    expect(() =>
      validate({
        webhookSigningKey: [SIGNING_KEY, OTHER_KEY],
        sandbox: false,
        apiBaseUrl: "http://localhost:8000/tenant-api-key",
        backendUrl: undefined,
        webhookUrl: "https://hooks.shop.example/hooks/payment/cryptonly_main",
        storefrontUrl: ["https://shop.example", "https://shop.example.de"],
        returnUrl: "https://shop.example/cart",
        successUrl: "https://shop.example/thanks",
        failedUrl: "https://shop.example/failed",
        expiresInMinutes: 60,
      })
    ).not.toThrow()
  })

  it.each([
    ["apiKey", undefined],
    ["apiKey", "  "],
    ["apiKey", 42],
    ["webhookSigningKey", undefined],
    ["webhookSigningKey", ""],
    ["webhookSigningKey", []],
    ["webhookSigningKey", [SIGNING_KEY, ""]],
    // An env string is not a boolean: "false" would otherwise turn the sandbox on.
    ["sandbox", "false"],
    ["sandbox", "true"],
    ["apiBaseUrl", "localhost:8000"],
    ["storefrontUrl", "shop.example"],
    ["storefrontUrl", []],
    ["storefrontUrl", ["https://shop.example", "nope"]],
    ["returnUrl", "/cart"],
    ["successUrl", "javascript:alert(1)"],
    ["failedUrl", 1],
    ["expiresInMinutes", "60"],
    ["expiresInMinutes", 0],
    ["expiresInMinutes", 1.5],
  ])("refuses %s = %p", (key, value) => {
    let error: unknown
    try {
      validate({ [key]: value })
    } catch (e) {
      error = e
    }
    expect(MedusaError.isMedusaError(error)).toBe(true)
    expect((error as MedusaError).type).toBe(MedusaError.Types.INVALID_DATA)
    expect((error as MedusaError).message).toContain(`"${key}"`)
  })

  it("needs somewhere to receive webhooks", () => {
    expect(() => validate({ backendUrl: undefined })).toThrow(
      'requires "webhookUrl" or "backendUrl"'
    )
  })

  it.each([
    { backendUrl: "http://api.shop.example" },
    { backendUrl: "https://localhost:9000" },
    { backendUrl: "https://10.0.0.5" },
    { webhookUrl: "https://localhost/hooks/payment/cryptonly_cryptonly" },
  ])("refuses a webhook address Cryptonly cannot reach: %j", (overrides) => {
    expect(() => validate(overrides)).toThrow("public https://")
  })

  it("prefers webhookUrl over backendUrl", () => {
    expect(() =>
      validate({
        backendUrl: "http://localhost:9000",
        webhookUrl: "https://tunnel.example.dev/hooks/payment/cryptonly_cryptonly",
      })
    ).not.toThrow()
  })
})
