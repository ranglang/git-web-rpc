# Tasks: server-cli-bin

## Task 1: Create CLI argument parser and port validator
- [x] 1.1 Create `packages/server/cli.ts` with `CliOptions` interface, `parseArgs` function (--port/-p flag, PORT env, default 3001), and `validatePort` function
- [x] 1.2 Implement `formatHelp()` and `formatStartupMessage(port)` output formatting functions
- [x] 1.3 Write unit tests for `parseArgs` — default port, --help, --version flags, --port without value error
- [x] 1.4 Write property test: Feature: server-cli-bin, Property 2: Flag parsing equivalence
- [x] 1.5 Write property test: Feature: server-cli-bin, Property 3: Port resolution precedence
- [x] 1.6 Write property test: Feature: server-cli-bin, Property 4: Invalid port rejection

## Task 2: Create main entry and bin entry point
- [x] 2.1 Implement `main()` function in `cli.ts` with dependency injection for stdout/stderr/exit, server startup, and SIGINT/SIGTERM signal handling
- [x] 2.2 Create `packages/server/bin.ts` with shebang line and `main()` call using real `node:fs`
- [x] 2.3 Write property test: Feature: server-cli-bin, Property 1: Startup output contains listening URL and endpoints
- [x] 2.4 Write unit tests for graceful shutdown (SIGINT/SIGTERM prints message, exits 0) and port conflict (EADDRINUSE prints error, exits 1)

## Task 3: Package configuration and build
- [x] 3.1 Add `bin` field to root `package.json` pointing to `dist/packages/server/bin.js` under name `git-rpc-serve`
- [x] 3.2 Add `build` script to root `package.json` that runs `tsc` and preserves shebang in output
- [x] 3.3 Write unit test verifying `bin.ts` source contains shebang line and `package.json` has correct bin field
