# Content Mate MCP server

Lets Claude use Content Mate as a tool: read the doctor profile and ideas,
get the scripting brief, and save scripts straight into the review queue.

```
Claude ──MCP (stdio)──▶ contentmate-mcp.mjs ──127.0.0.1:8766──▶ open Content Mate tab
```

Content Mate's data lives in the browser, so a Content Mate tab must be open
on the same PC with the **Claude link** on:

- `http://127.0.0.1:8765` (run `python server.py`): on automatically.
- `https://contentmate.medcortico.com`: Settings → Developer options → type
  `CLAUDE` in the access key field (type it again to switch off). Chrome may
  ask to allow local network access; allow it.

## Register with Claude

This repo's `.mcp.json` registers it for Claude Code sessions opened here.
To use it from any folder:

```
claude mcp add --scope user contentmate -- node "C:\Users\kanishk\Desktop\Everything\GitHub\contentmate\mcp\contentmate-mcp.mjs"
```

For Claude Desktop (chat), add the same command under `mcpServers` in
`claude_desktop_config.json`.

## Tools

| Tool | Does |
| --- | --- |
| `contentmate_status` | Is a tab connected; workspace summary |
| `contentmate_get_profile` | Doctor voice, language, tone, writing instructions |
| `contentmate_list_ideas` | Ideas with script counts (`needs_scripts` filter) |
| `contentmate_get_idea` | One idea with its scripts |
| `contentmate_get_script_brief` | The exact brief Content Mate would give ChatGPT |
| `contentmate_add_idea` | New idea (also syncs to IdeaMate) |
| `contentmate_save_scripts` | Scripts into the flashcard review queue |
| `contentmate_list_scripts` | Scripts by status (accepted/rejected = taste) |
| `contentmate_update_script` | Revise a script still waiting for review |

No dependencies; Node 18+. Port can be changed with `CONTENTMATE_BRIDGE_PORT`.
