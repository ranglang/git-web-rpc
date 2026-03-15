/**
 * __tests__/cli.property.test.ts
 * ─────────────────────────────────────────────────────────────
 * Property tests: CLI argument parser
 *
 * Feature: server-cli-bin, Property 2: Flag parsing equivalence
 * ─────────────────────────────────────────────────────────────
 */

import * as fc from "fast-check"

// Mock chokidar to avoid ESM import issues (chokidar v5 uses ESM)
jest.mock("chokidar", () => ({
  default: { watch: jest.fn() },
  watch: jest.fn(),
}))

import { parseArgs, validatePort, formatStartupMessage } from "../packages/server/cli"

// ─── Property 2: Flag parsing equivalence ─────────────────────

describe("Feature: server-cli-bin, Property 2: Flag parsing equivalence", () => {
  /**
   * **Validates: Requirements 2.1, 2.2**
   *
   * For any valid port number in [0, 65535], parsing argv with
   * `--port <n>` and `-p <n>` should both produce a CliOptions
   * with port equal to n. The two flag forms are interchangeable.
   */
  it("--port and -p produce identical CliOptions for any valid port", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 65535 }),
        (port) => {
          const longForm = parseArgs(["node", "script", "--port", String(port)])
          const shortForm = parseArgs(["node", "script", "-p", String(port)])

          expect(longForm).toEqual({ port, help: false, version: false })
          expect(shortForm).toEqual({ port, help: false, version: false })
          expect(longForm).toEqual(shortForm)
        }
      ),
      { numRuns: 100 }
    )
  })
})

// ─── Property 3: Port resolution precedence ───────────────────

describe("Feature: server-cli-bin, Property 3: Port resolution precedence", () => {
  /**
   * **Validates: Requirements 2.3, 2.4, 2.5**
   *
   * For any two distinct valid port numbers flagPort and envPort:
   * - When --port <flagPort> is provided and PORT=<envPort> is set, parseArgs resolves to flagPort.
   * - When only PORT=<envPort> is set (no flag), parseArgs resolves to envPort.
   * - When neither is provided, parseArgs resolves to 3001.
   */
  it("flag beats env, env beats default, default is 3001", () => {
    fc.assert(
      fc.property(
        fc
          .tuple(
            fc.integer({ min: 0, max: 65535 }),
            fc.integer({ min: 0, max: 65535 })
          )
          .filter(([a, b]) => a !== b),
        ([flagPort, envPort]) => {
          // Scenario 1: both flag and env → flag wins
          const withBoth = parseArgs(
            ["node", "script", "--port", String(flagPort)],
            { PORT: String(envPort) }
          )
          expect(withBoth).toEqual({ port: flagPort, help: false, version: false })

          // Scenario 2: only env set → env wins
          const envOnly = parseArgs(["node", "script"], { PORT: String(envPort) })
          expect(envOnly).toEqual({ port: envPort, help: false, version: false })

          // Scenario 3: neither set → default 3001
          const neither = parseArgs(["node", "script"], {})
          expect(neither).toEqual({ port: 3001, help: false, version: false })
        }
      ),
      { numRuns: 100 }
    )
  })
})

// ─── Property 4: Invalid port rejection ───────────────────────

describe("Feature: server-cli-bin, Property 4: Invalid port rejection", () => {
  /**
   * **Validates: Requirements 3.1**
   *
   * For any value that is not an integer in [0, 65535] (negative numbers,
   * numbers > 65535, floating-point numbers, non-numeric strings),
   * validatePort should return a non-null error message string.
   */
  it("rejects any value that is not an integer in [0, 65535]", () => {
    const invalidPort = fc.oneof(
      // Negative integers
      fc.integer({ max: -1 }),
      // Integers above 65535
      fc.integer({ min: 65536 }),
      // Floating-point numbers that are NOT valid integers in [0, 65535]
      fc.double().filter((d) => !Number.isInteger(d) || d < 0 || d > 65535),
      // Non-numeric strings
      fc.string()
    )

    fc.assert(
      fc.property(invalidPort, (value) => {
        const result = validatePort(value)
        expect(result).not.toBeNull()
        expect(typeof result).toBe("string")
      }),
      { numRuns: 100 }
    )
  })
})


// ─── Property 1: Startup output contains listening URL and endpoints ──

describe("Feature: server-cli-bin, Property 1: Startup output contains listening URL and endpoints", () => {
  /**
   * **Validates: Requirements 1.2, 1.3**
   *
   * For any valid port number in [0, 65535], formatStartupMessage(port)
   * should contain `http://localhost:<port>` and all three endpoint paths:
   * `/api/git`, `/api/git/events`, and `/api/git/status-events`.
   */
  it("contains listening URL and all endpoint paths for any valid port", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 65535 }),
        (port) => {
          const output = formatStartupMessage(port)

          expect(output).toContain(`http://localhost:${port}`)
          expect(output).toContain("/api/git")
          expect(output).toContain("/api/git/events")
          expect(output).toContain("/api/git/status-events")
        }
      ),
      { numRuns: 100 }
    )
  })
})
