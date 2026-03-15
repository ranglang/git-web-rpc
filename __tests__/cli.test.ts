/**
 * __tests__/cli.test.ts
 * ─────────────────────────────────────────────────────────────
 * Unit tests: CLI argument parser (parseArgs) and main() function
 *
 * Test cases:
 *   - Default port when no args provided
 *   - --help and -h flags set help: true
 *   - --version and -v flags set version: true
 *   - --port without value writes to stderr and exits with code 1
 *   - Port conflict (EADDRINUSE) prints error to stderr, exits 1
 *   - Graceful shutdown on SIGINT prints message, exits 0
 *   - Graceful shutdown on SIGTERM prints message, exits 0
 *
 * Requirements: 2.3, 3.2, 5.1, 5.2, 6.1, 6.2
 * ─────────────────────────────────────────────────────────────
 */

jest.mock("chokidar", () => ({
  default: { watch: jest.fn() },
  watch: jest.fn(),
}))

jest.mock("../packages/server/httpAdapter", () => ({
  createNodeHttpAdapter: jest.fn(() => jest.fn()),
}))

import * as net from "node:net"
import { parseArgs, main } from "../packages/server/cli"

describe("parseArgs", () => {
  test("defaults to port 3001 when no args provided", () => {
    const result = parseArgs(["node", "script"])
    expect(result).toEqual({ port: 3001, help: false, version: false })
  })

  test("--help flag sets help: true", () => {
    const result = parseArgs(["node", "script", "--help"])
    expect(result.help).toBe(true)
  })

  test("-h flag sets help: true", () => {
    const result = parseArgs(["node", "script", "-h"])
    expect(result.help).toBe(true)
  })

  test("--version flag sets version: true", () => {
    const result = parseArgs(["node", "script", "--version"])
    expect(result.version).toBe(true)
  })

  test("-v flag sets version: true", () => {
    const result = parseArgs(["node", "script", "-v"])
    expect(result.version).toBe(true)
  })

  test("--port without value writes to stderr and exits with code 1", () => {
    const stderrSpy = jest.spyOn(process.stderr, "write").mockImplementation(() => true)
    const exitSpy = jest.spyOn(process, "exit").mockImplementation((() => {
      throw new Error("process.exit called")
    }) as any)

    expect(() => parseArgs(["node", "script", "--port"])).toThrow("process.exit called")
    expect(stderrSpy).toHaveBeenCalledWith("Error: --port requires a value.\n")
    expect(exitSpy).toHaveBeenCalledWith(1)

    stderrSpy.mockRestore()
    exitSpy.mockRestore()
  })
})

describe("main()", () => {
  /** Helper to create mock stdout/stderr/exit for dependency injection */
  function createMocks() {
    const output: string[] = []
    const errors: string[] = []
    let exitCode: number | undefined

    return {
      stdout: { write: (msg: string) => { output.push(msg); return true } },
      stderr: { write: (msg: string) => { errors.push(msg); return true } },
      exit: (code: number) => { exitCode = code },
      get output() { return output.join("") },
      get errors() { return errors.join("") },
      get exitCode() { return exitCode },
    }
  }

  describe("port conflict (EADDRINUSE)", () => {
    let blockingServer: net.Server
    let occupiedPort: number

    beforeAll(
      () =>
        new Promise<void>((resolve) => {
          blockingServer = net.createServer()
          blockingServer.listen(0, () => {
            occupiedPort = (blockingServer.address() as net.AddressInfo).port
            resolve()
          })
        })
    )

    afterAll(
      () =>
        new Promise<void>((resolve) => {
          blockingServer.close(() => resolve())
        })
    )

    test("prints port-in-use error to stderr and exits with code 1", async () => {
      const mocks = createMocks()

      // main() rejects because the error handler calls reject(err)
      await expect(
        main({
          argv: ["node", "script", "--port", String(occupiedPort)],
          env: {},
          stdout: mocks.stdout,
          stderr: mocks.stderr,
          exit: mocks.exit,
        })
      ).rejects.toThrow()

      expect(mocks.errors).toContain(`Port ${occupiedPort} is already in use`)
      expect(mocks.exitCode).toBe(1)
    })
  })

  describe("graceful shutdown", () => {
    // Save original signal listeners so we can restore them after each test
    let originalSigintListeners: Function[]
    let originalSigtermListeners: Function[]

    beforeEach(() => {
      originalSigintListeners = process.listeners("SIGINT") as Function[]
      originalSigtermListeners = process.listeners("SIGTERM") as Function[]
    })

    afterEach(() => {
      // Remove any listeners added during the test
      process.removeAllListeners("SIGINT")
      process.removeAllListeners("SIGTERM")

      // Restore original listeners
      for (const listener of originalSigintListeners) {
        process.on("SIGINT", listener as any)
      }
      for (const listener of originalSigtermListeners) {
        process.on("SIGTERM", listener as any)
      }
    })

    test("SIGINT prints shutdown message and exits with code 0", async () => {
      const mocks = createMocks()

      // Start server on auto-assigned port
      await main({
        argv: ["node", "script", "--port", "0"],
        env: {},
        stdout: mocks.stdout,
        stderr: mocks.stderr,
        exit: mocks.exit,
      })

      // Emit SIGINT to trigger the shutdown handler (does not send OS signal)
      process.emit("SIGINT")

      // server.close is async — wait a tick for the callback
      await new Promise((r) => setTimeout(r, 100))

      expect(mocks.output).toContain("Server shut down.")
      expect(mocks.exitCode).toBe(0)
    })

    test("SIGTERM prints shutdown message and exits with code 0", async () => {
      const mocks = createMocks()

      await main({
        argv: ["node", "script", "--port", "0"],
        env: {},
        stdout: mocks.stdout,
        stderr: mocks.stderr,
        exit: mocks.exit,
      })

      process.emit("SIGTERM")

      await new Promise((r) => setTimeout(r, 100))

      expect(mocks.output).toContain("Server shut down.")
      expect(mocks.exitCode).toBe(0)
    })
  })
})

describe("package configuration", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const projectRoot = path.resolve(__dirname, "..");

  test("bin.ts source file starts with #!/usr/bin/env node shebang line", () => {
    const binSource = fs.readFileSync(
      path.join(projectRoot, "packages/server/bin.ts"),
      "utf8"
    );
    const firstLine = binSource.split("\n")[0];
    expect(firstLine).toBe("#!/usr/bin/env node");
  });

  test('package.json has bin field with git-rpc-serve pointing to ./dist/packages/server/bin.js', () => {
    const pkg = JSON.parse(
      fs.readFileSync(path.join(projectRoot, "package.json"), "utf8")
    );
    expect(pkg.bin).toBeDefined();
    expect(pkg.bin["git-rpc-serve"]).toBe("./dist/packages/server/bin.js");
  });
});

