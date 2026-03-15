# Requirements Document

## Introduction

Package the existing Git RPC server (packages/server/) into a standalone CLI binary that can be started from the command line, similar to tools like `serve`. The CLI accepts a `--port` parameter and starts the HTTP server on the specified port. The binary is registered in package.json under the `bin` field so it can be invoked directly after install (e.g., `npx git-rpc-serve` or `git-rpc-serve`).

## Glossary

- **CLI**: The command-line interface entry point that parses arguments and starts the Server
- **Server**: The Node.js HTTP server created by `createNodeHttpAdapter` in httpAdapter.ts
- **Port**: The TCP port number on which the Server listens for incoming connections
- **Bin_Entry**: The executable file registered in package.json `bin` field, invoked from the terminal

## Requirements

### Requirement 1: CLI Entry Point

**User Story:** As a developer, I want to start the Git RPC server from the command line with a single command, so that I can quickly launch the server without writing custom startup code.

#### Acceptance Criteria

1. WHEN the developer runs the Bin_Entry command, THE CLI SHALL start the Server and listen for HTTP connections
2. THE CLI SHALL display the listening URL (host and port) to standard output upon successful startup
3. WHEN the Server starts successfully, THE CLI SHALL display the available API endpoints to standard output

### Requirement 2: Port Configuration

**User Story:** As a developer, I want to specify the port via a CLI flag, so that I can run the server on any available port.

#### Acceptance Criteria

1. THE CLI SHALL accept a `--port` flag followed by a port number
2. THE CLI SHALL accept a `-p` short alias for the `--port` flag
3. WHEN no `--port` flag is provided, THE CLI SHALL default to port 3001
4. WHEN the `PORT` environment variable is set and no `--port` flag is provided, THE CLI SHALL use the `PORT` environment variable value
5. WHEN both the `--port` flag and the `PORT` environment variable are set, THE CLI SHALL use the `--port` flag value

### Requirement 3: Port Validation

**User Story:** As a developer, I want clear error messages when I provide an invalid port, so that I can correct my input.

#### Acceptance Criteria

1. IF the provided port value is not an integer between 0 and 65535, THEN THE CLI SHALL print an error message to standard error and exit with a non-zero exit code
2. IF the provided port is already in use, THEN THE CLI SHALL print an error message indicating the port conflict to standard error and exit with a non-zero exit code

### Requirement 4: Package Bin Registration

**User Story:** As a developer, I want the server registered as a bin command in package.json, so that I can invoke it directly via npx or after global install.

#### Acceptance Criteria

1. THE Bin_Entry SHALL be registered in the root package.json `bin` field under the name `git-rpc-serve`
2. THE Bin_Entry file SHALL include a Node.js shebang line (`#!/usr/bin/env node`) as the first line
3. THE Bin_Entry SHALL use the real filesystem (`node:fs`) instead of memfs when started from the CLI

### Requirement 5: Help and Version Output

**User Story:** As a developer, I want to see usage instructions and version info, so that I can understand the available options.

#### Acceptance Criteria

1. WHEN the `--help` or `-h` flag is provided, THE CLI SHALL print usage instructions to standard output and exit with code 0
2. WHEN the `--version` or `-v` flag is provided, THE CLI SHALL print the version from package.json to standard output and exit with code 0

### Requirement 6: Graceful Shutdown

**User Story:** As a developer, I want the server to shut down cleanly when I press Ctrl+C, so that resources are released properly.

#### Acceptance Criteria

1. WHEN the CLI process receives a SIGINT or SIGTERM signal, THE Server SHALL stop accepting new connections and close existing connections
2. WHEN the Server completes shutdown, THE CLI SHALL print a shutdown confirmation message to standard output and exit with code 0

### Requirement 7: TypeScript Compilation for Bin Entry

**User Story:** As a developer, I want the CLI entry point to work without requiring ts-node at runtime, so that the binary is portable and fast to start.

#### Acceptance Criteria

1. THE Bin_Entry SHALL be a compiled JavaScript file located in the build output directory
2. THE project SHALL include a build script in package.json that compiles the CLI entry point to JavaScript
3. WHEN the developer runs the build script, THE compiler SHALL produce a runnable JavaScript file with the shebang line preserved
