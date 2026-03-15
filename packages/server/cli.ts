import { createServer, type Server } from "node:http";
import { createNodeHttpAdapter } from "./httpAdapter";
export interface CliOptions {
  port: number;
  help: boolean;
  version: boolean;
}

/**
 * Validate that a port number is an integer in [0, 65535].
 * Returns an error message string if invalid, or null if valid.
 */
export function validatePort(value: unknown): string | null {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 65535) {
    return `Invalid port "${value}". Port must be an integer between 0 and 65535.`;
  }
  return null;
}

/**
 * Parse raw process.argv into structured CLI options.
 * Resolves port from: --port/-p flag > PORT env var > default 3001.
 */
export function parseArgs(
  argv: string[],
  env: Record<string, string | undefined> = {}
): CliOptions {
  const args = argv.slice(2);

  let help = false;
  let version = false;
  let portFromFlag: number | undefined;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];

    if (arg === "--help" || arg === "-h") {
      help = true;
    } else if (arg === "--version" || arg === "-v") {
      version = true;
    } else if (arg === "--port" || arg === "-p") {
      const next = args[i + 1];
      if (next === undefined || next.startsWith("-")) {
        process.stderr.write("Error: --port requires a value.\n");
        process.exit(1);
      }
      const parsed = Number(next);
      const error = validatePort(parsed);
      if (error) {
        process.stderr.write(`Error: ${error}\n`);
        process.exit(1);
      }
      portFromFlag = parsed;
      i++; // skip the value
    }
  }

  let port: number;
  if (portFromFlag !== undefined) {
    port = portFromFlag;
  } else if (env.PORT !== undefined) {
    const parsed = Number(env.PORT);
    const error = validatePort(parsed);
    if (error) {
      process.stderr.write(`Error: ${error}\n`);
      process.exit(1);
    }
    port = parsed;
  } else {
    port = 3001;
  }

  return { port, help, version };
}

/**
 * Format the help/usage text shown when --help or -h is passed.
 */
export function formatHelp(): string {
  return [
    "Usage: git-rpc-serve [options]",
    "",
    "Options:",
    "  -p, --port <number>  Port to listen on (default: 3001, env: PORT)",
    "  -h, --help           Show this help message",
    "  -v, --version        Show version number",
    "",
  ].join("\n");
}

/**
 * Format the startup message shown when the server starts successfully.
 */
export function formatStartupMessage(port: number): string {
  return [
    `✅ Git RPC server running on http://localhost:${port}`,
    "   POST /api/git              → RPC endpoint",
    "   GET  /api/git/events       → SSE progress stream",
    "   GET  /api/git/status-events → SSE status change stream",
    "",
  ].join("\n");
}

/**
 * Main CLI entry point. Parses args, validates, starts server, registers signal handlers.
 * Accepts injected dependencies for testability.
 */
export async function main(options?: {
  argv?: string[];
  env?: Record<string, string | undefined>;
  stdout?: Pick<NodeJS.WriteStream, "write">;
  stderr?: Pick<NodeJS.WriteStream, "write">;
  exit?: (code: number) => void;
  fsImpl?: any;
}): Promise<void> {
  const argv = options?.argv ?? process.argv;
  const env = options?.env ?? process.env;
  const stdout = options?.stdout ?? process.stdout;
  const stderr = options?.stderr ?? process.stderr;
  const exit = options?.exit ?? process.exit;
  const fsImpl = options?.fsImpl ?? require("node:fs");

  const opts = parseArgs(argv, env);

  if (opts.help) {
    stdout.write(formatHelp());
    exit(0);
    return;
  }

  if (opts.version) {
    const { version } = require("../../package.json");
    stdout.write(version + "\n");
    exit(0);
    return;
  }

  const portError = validatePort(opts.port);
  if (portError) {
    stderr.write(`Error: ${portError}\n`);
    exit(1);
    return;
  }

  const handler = createNodeHttpAdapter({ fsImpl });
  const server: Server = createServer(handler);

  // Track open connections so we can destroy them on shutdown
  const connections = new Set<import("net").Socket>();
  server.on("connection", (socket) => {
    connections.add(socket);
    socket.once("close", () => connections.delete(socket));
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", (err: NodeJS.ErrnoException) => {
      if (err.code === "EADDRINUSE") {
        stderr.write(`Error: Port ${opts.port} is already in use.\n`);
        exit(1);
      }
      reject(err);
    });

    server.listen(opts.port, () => {
      stdout.write(formatStartupMessage(opts.port));
      resolve();
    });
  });

  let shuttingDown = false;

  const shutdown = () => {
    if (shuttingDown) return; // prevent duplicate shutdown attempts
    shuttingDown = true;
    stdout.write("\nShutting down...\n");

    // Stop accepting new connections
    server.close(() => {
      stdout.write("Server shut down.\n");
      exit(0);
    });

    // Destroy all open connections (SSE streams, keep-alive, etc.)
    for (const socket of connections) {
      socket.destroy();
    }

    // Force exit after 3 seconds if something is still hanging
    setTimeout(() => {
      stderr.write("Force exiting after timeout.\n");
      exit(1);
    }, 3000).unref();
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
