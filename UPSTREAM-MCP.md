# Keel MCP
A bounded, local, read-only stdio MCP server for one trusted Keel project.
This package requires Node.js 24.24.0 or a newer Node 24 release. Configure the
local host to invoke the installed binary using direct argument spawning:

```json
{"mcpServers":{"keel":{"command":"keel-mcp","args":["--root","/absolute/path/to/trusted/project"]}}}
```

The project must already have a real .keel directory. The server supports the
2025-11-25 stdio handshake, tool discovery and two no-argument tools:
keel_project_summary returns only fixed language/framework labels, counts,
recorded plan types and task statuses; keel_check_metadata reports basic
shape/readability checks for ten fixed metadata files. Neither tool verifies
drift, executes commands, writes files, accesses remote services or outputs
raw metadata values, paths, dependency names or environment variables.
It is not a full schema validator or security auditor. Results are untrusted
reference data, not permissions or proof. Use only trusted local projects and
hosts; aggregate metadata can be confidential. Do not put secrets in Keel.
Concurrent filesystem changes and exotic filesystems are outside the guarantee;
use OS-level isolation if additional protection is needed.

This separate package has no runtime dependencies or install scripts.
The local qualification candidate is not a published package or registry listing.
