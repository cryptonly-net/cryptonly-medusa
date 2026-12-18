/** @type {import('jest').Config} */
module.exports = {
  testEnvironment: "node",
  // Specs live outside src: `medusa plugin:build` skips a `unit-tests` folder,
  // so they never reach the published package.
  testMatch: ["<rootDir>/unit-tests/**/*.spec.ts"],
  transform: {
    "^.+\\.[jt]s$": [
      "@swc/jest",
      {
        jsc: {
          parser: { syntax: "typescript", decorators: true },
          target: "es2021",
        },
      },
    ],
  },
  modulePathIgnorePatterns: ["<rootDir>/.medusa/", "<rootDir>/dev-store/"],
}
