# Design Document: server-cli-bin

## Overview

This feature packages the existing Git RPC server (`packages/server/`) into a standalone CLI binary invokable as `git-rpc-serve`. The CLI parses command-line arguments (`--port`/`-p`, `--help`/`-h`, `--version`/`-v`), validates the port, creates a Node.js HTTP server using the existing `createNodeHttpAdapter`, and handles graceful shutdown on SIGINT/SIGTERM. The entry point is a TypeScript file compiled to JavaScript with a preserved shebang line, registered in the root `package.json` `bin` field.

The design reuses the existing server infrastructure entirely — no changes to `gitRouter`, `httpAdapter`, `fileWatcher`, or `statusNotifier`. The new code is limited to:
1. A CLI argument parser module (`packages/server/cli.ts`)
2. A bin entry point (`packages/server/bin.ts`)
3. Build configuration updates

## Architecture

```mermaid
graph TD
    A[Terminal: git-rpc-serve --port 3001] --> B[bin.ts - shebang entry]
    B --> C[cli.ts - parseArgs]
    C -->|--help / --version| D[Print & exit 0]
    C -->|valid port| E[createNodeHttpAdapter fsImpl: node:fs]
    C -->|invalid port| F[Print error to stderr & exit 1]
    E --> G[http.createServer handler]
    G --> H[server.listen port]
    H -->|success| I[Print listening URL + endpoints to stdout]
    H -->|EADDRINUSE| J[Print port conflict error to stderr & exit 1]
    I --> K[Register SIGINT/SIGTERM handlers]
    K -->|signal received| L[server.close]
    L --> M[Print shutdown message & exit 0]
```

### Component Responsibilities

- **bin.ts**: Shebang entry point. Imports and calls `main()` from `cli.ts`. This file is minimal — just the shebang and a single function call.
- **cli.ts**: All CLI logic — argument parsing, port resolution, validation, server startup, signal handling, and output formatting. Exported functions are independently testable.
- **httpAdapter.ts**: Unchanged. `createNodeHttpAdapter({ fsImpl })` is called with `node:fs`.
- **package.json**: Updated with `bin` field and `build` script.
- **tsconfig.json**: Already configured with `outDir: ./dist`. No changes needed.

## Components and Interfaces

### cli.ts — Argument Parsing

```typescript
export interface CliOptions {
  port: number;
  help: boolean;
  version: boolean;
}

/**
 * Parse raw process.argv into structured CLI options.
 * Resolves port from: --port/-p flag > PORT env var > default 3001.
 */
export function parseArgs(argv: string[], env: Record<string, string | undefined>): CliOptions;
```

**Port resolution order** (Requirement 2):
1. `--port <n>` or `-p <n>` flag (highest priority)
2. `PORT` environment variable
3. Default: `3001`

### cli.ts — Port Validation

```typescript
/**
 * Validate that a port number is an integer in [0, 65535].
 * Returns an error message string if invalid, or null if valid.
 */
export function validatePort(value: unknown): string | null;
```

### cli.ts — Main Entry

```typescript
/**
 * Main CLI entry point. Parses args, validates, starts server, registers signal handlers.
 * Accepts injected dependencies for testability.
 */
export async function main(options?: {
  argv?: string[];
  env?: Record<string, string | undefined>;
  stdout?: Pick<NodeJS.WriteStream, 'write'>;
  stderr?: Pick<NodeJS.WriteStream, 'write'>;
  exit?: (code: number) => void;
}): Promise<void>;
```

### bin.ts — Entry Point

```typescript
#!/usr/bin/env node
import { main } from "./cli";
main();
```

### package.json Changes

```json
{
  "bin": {
    "git-rpc-serve": "./dist/packages/server/bin.js"
  },
  "scripts": {
    "build": "tsc && node -e \"const fs=require('fs');const f='dist/packages/server/bin.js';const c=fs.readFileSync(f,'utf8');if(!c.startsWith('#!')){fs.writeFileSync(f,'#!/usr/bin/env node\\n'+c)}\""
  }
}
```

The build script compiles TypeScript and ensures the shebang line is present in the output (TypeScript strips shebangs during compilation, so a post-build step re-adds it if missing).

### Help Output Format

```
Usage: git-rpc-serve [options]

Options:
  -p, --port <number>  Port to listen on (default: 3001, env: PORT)
  -h, --help           Show this help message
  -v, --version        Show version number
```

### Startup Output Format

```
✅ Git RPC server running on http://localhost:3001
   POST /api/git              → RPC endpoint
   GET  /api/git/events       → SSE progress stream
   GET  /api/git/status-events → SSE status change stream
```

## Data Models

### CliOptions

| Field     | Type      | Description                                |
|-----------|-----------|--------------------------------------------|
| `port`    | `number`  | Resolved port number (flag > env > default) |
| `help`    | `boolean` | Whether `--help` or `-h` was passed         |
| `version` | `boolean` | Whether `--version` or `-v` was passed      |

### Port Resolution Precedence

| Priority | Source                  | Example                    |
|----------|------------------------|----------------------------|
| 1        | `--port` / `-p` flag   | `git-rpc-serve --port 8080`|
| 2        | `PORT` env variable    | `PORT=8080 git-rpc-serve`  |
| 3        | Default                | `3001`                     |

No new persistent data models are introduced. The CLI is stateless — it reads arguments, starts the server, and exits on signal.


## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: Startup output contains listening URL and endpoints

*For any* valid port number in [0, 65535], when the server starts successfully on that port, the stdout output should contain the string `http://localhost:<port>` and should contain all three endpoint paths: `/api/git`, `/api/git/events`, and `/api/git/status-events`.

**Validates: Requirements 1.2, 1.3**

### Property 2: Flag parsing equivalence

*For any* valid port number in [0, 65535], parsing argv with `--port <n>` and parsing argv with `-p <n>` should both produce a `CliOptions` with `port` equal to `n`. The two flag forms are interchangeable.

**Validates: Requirements 2.1, 2.2**

### Property 3: Port resolution precedence

*For any* two distinct valid port numbers `flagPort` and `envPort`, when `--port <flagPort>` is provided and `PORT=<envPort>` is set in the environment, `parseArgs` should resolve to `flagPort`. When only `PORT=<envPort>` is set (no flag), `parseArgs` should resolve to `envPort`. When neither is provided, `parseArgs` should resolve to `3001`.

**Validates: Requirements 2.3, 2.4, 2.5**

### Property 4: Invalid port rejection

*For any* value that is not an integer in [0, 65535] (negative numbers, numbers > 65535, floating-point numbers, non-numeric strings), `validatePort` should return a non-null error message string.

**Validates: Requirements 3.1**

## Error Handling

| Error Condition | Detection | User-Facing Message | Exit Code |
|---|---|---|---|
| Invalid port (not integer 0–65535) | `validatePort()` returns error | `Error: Invalid port "<value>". Port must be an integer between 0 and 65535.` → stderr | 1 |
| Port already in use | `server.listen` emits `EADDRINUSE` error | `Error: Port <port> is already in use.` → stderr | 1 |
| Unknown flag | `parseArgs` encounters unrecognized flag | Print help text → stderr | 1 |
| `--port` without value | `parseArgs` finds flag with no following argument | `Error: --port requires a value.` → stderr | 1 |

All error messages go to stderr. All informational output (help, version, startup, shutdown) goes to stdout.

## Testing Strategy

### Property-Based Testing

Library: **fast-check** (already installed in devDependencies)

Each property test runs a minimum of 100 iterations. Each test is tagged with a comment referencing the design property.

| Property | Test Description | Generator Strategy |
|---|---|---|
| Property 1 | Generate random valid ports, call `main()` with mocked stdout, verify output contains URL and endpoints | `fc.integer({ min: 0, max: 65535 })` |
| Property 2 | Generate random valid ports, call `parseArgs` with `--port` and `-p` variants, assert equal results | `fc.integer({ min: 0, max: 65535 })` |
| Property 3 | Generate pairs of distinct valid ports, test all three precedence scenarios | `fc.tuple(fc.integer({ min: 0, max: 65535 }), fc.integer({ min: 0, max: 65535 }))` |
| Property 4 | Generate invalid port values (negatives, > 65535, floats, strings), verify `validatePort` rejects | `fc.oneof(fc.integer({ max: -1 }), fc.integer({ min: 65536 }), fc.double(), fc.string())` |

Each correctness property is implemented by a single property-based test. Tag format: `Feature: server-cli-bin, Property N: <title>`.

### Unit Tests

Unit tests complement property tests by covering specific examples, edge cases, and integration points:

- **Help output**: `--help` and `-h` print usage and exit 0
- **Version output**: `--version` and `-v` print version from package.json and exit 0
- **Default port**: No args → port 3001
- **Port conflict**: Server on occupied port prints EADDRINUSE error to stderr, exits 1
- **Graceful shutdown**: SIGINT/SIGTERM triggers `server.close()`, prints shutdown message, exits 0
- **Shebang presence**: `bin.ts` source starts with `#!/usr/bin/env node`
- **Bin field**: `package.json` contains `bin["git-rpc-serve"]`
- **Real fs injection**: `main()` passes `node:fs` to `createNodeHttpAdapter`
- **Build output**: After `tsc`, `dist/packages/server/bin.js` exists with shebang
