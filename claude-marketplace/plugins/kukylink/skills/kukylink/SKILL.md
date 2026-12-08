---
name: kukylink
description: Use when the user wants Claude to work with files on one of their OTHER computers (laptop, desktop, phone/Termux) through Kukylink, e.g. "open the file on my laptop", "search my work PC", "what's in my Kukylink folder", or asks how to connect/pair a computer to Kukylink.
---

# Kukylink

Kukylink tools (`mcp__kukylink__*` or the `kukylink` MCP server) reach a folder the user shared on their own computers.

1. Call `list_devices` first. Pass `device` (name) whenever more than one computer is online.
2. Paths are always relative to the shared folder. Never use absolute paths.
3. Prefer `search_files` / `grep` to find things, then `read_file` (use `offset`/`limit` for big files).
4. `write_file` replaces the whole file; for small changes use `edit_file`. `delete_path` moves to a recoverable trash.
5. `run_command` waits until the owner approves the exact command at https://mcp.kuky.solutions/painel — tell the user to approve it there.
6. Credential files (.env, SSH keys, certificates) are always refused; don't try to work around it.

## If the server is not authenticated or has no computers
- Authenticate: run `/mcp`, pick `kukylink`, sign in (create a free account at https://mcp.kuky.solutions).
- Pair a computer: on that computer run
  `npx -y --allow-remote=all https://mcp.kuky.solutions/kukylink.tgz`
  and approve the code shown in the browser. It keeps running in the background.
- Useful agent commands (same command + word): `status`, `logs`, `pasta <dir>`, `edicao off`, `comandos off`, `desinstalar`.
