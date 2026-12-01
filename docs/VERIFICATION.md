# Tested setups

An iPad running Safari sent a drawing to Codex on Windows. The computer read the PNG and stroke JSON.

The automated suite passed on Windows with Node.js 24 and in Ubuntu on WSL with Node.js 22. Browser checks used simulated touch and pen events to verify language switching, draft recovery, and submission for all seven example tasks. The Windows source ZIP was also checked for startup and MCP setup.
