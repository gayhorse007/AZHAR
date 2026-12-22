# Agent integrations

Files that let AI agents and agent frameworks find and use AZHAR. Nothing here has been submitted to a registry;
each section lists the steps a human (`zyan`) takes to submit it.

Everything is read-only by default. Integrations call the public agent API
(`https://azharapi-production.up.railway.app`) and return unsigned transactions for the user's own wallet. Only the
local MCP server can sign, and only with `AGENT_PRIVATE_KEY` set, `confirm: true` on the call, and the amount within
`AGENT_MAX_SPEND_USDG`. No file here asks for or stores a private key.

**Prerequisite for the MCP entries: publish `azhar-mcp` to npm.** The name was free when checked (`npm view azhar-mcp`
returned 404). From `packages/mcp`, run `pnpm publish --access public`. Use pnpm, not npm: it rewrites the
`workspace:*` dev dependency. `npx -y azhar-mcp`, the MCP Registry entry and Smithery all depend on this.

## Files

| File | What it is | Target |
| --- | --- | --- |
| [`apps/web/public/llms.txt`](../apps/web/public/llms.txt) | Short llms.txt: summary, endpoints, MCP setup, contracts, links | Crawlers and agents reading `https://azhar-chi.vercel.app/llms.txt`; also served by the API at `/llms.txt` |
| [`apps/web/public/llms-full.txt`](../apps/web/public/llms-full.txt) | Full reference: request and response shapes, x402 flow, every MCP tool | `https://azhar-chi.vercel.app/llms-full.txt` |
| [`packages/mcp/server.json`](../packages/mcp/server.json) | Official MCP Registry entry (`io.github.gayhorse007/azhar`): npm stdio package plus the remote Streamable HTTP endpoint | [registry.modelcontextprotocol.io](https://registry.modelcontextprotocol.io) |
| [`packages/mcp/smithery.yaml`](../packages/mcp/smithery.yaml) | Smithery stdio start command and config schema (`RH_RPC_URL`, `CREDIT_VAULT`, `AGENT_MAX_SPEND_USDG`; no key field) | [smithery.ai](https://smithery.ai) |
| [`eliza/`](eliza/) | ElizaOS plugin: list credits, quote, GPU offers, and unsigned mint, redeem and swap builders | ElizaOS projects; [elizaOS plugin registry](https://github.com/elizaos-plugins/registry) |
| [`virtuals/azhar-game-tools.json`](virtuals/azhar-game-tools.json) | GAME tool manifest: worker plus functions, each mapped to one HTTP call | Virtuals GAME agents |
| [`virtuals/src/index.ts`](virtuals/src/index.ts) | TypeScript wrapper: `callAzharTool()` and `createAzharWorker(game)` built from the manifest | Virtuals GAME SDK (`@virtuals-protocol/game`) |

The live discovery manifest, `GET https://azharapi-production.up.railway.app/.well-known/x402`, already works for any
x402-aware agent. It needs no submission.

## Submitting

### llms.txt

Nothing to submit. Both files are deployed with the web app and the API. To be listed in llms.txt directories such
as directory.llmstxt.cloud or llmstxt.site, submit `https://azhar-chi.vercel.app/llms.txt` through their forms.

### Official MCP Registry

1. Publish `azhar-mcp` to npm (see above). `packages/mcp/package.json` already has
   `"mcpName": "io.github.gayhorse007/azhar"`, which must match `server.json` `name`.
2. Install the publisher CLI from the
   [registry releases](https://github.com/modelcontextprotocol/registry/releases) and put `mcp-publisher` on PATH.
3. From `packages/mcp`, run `mcp-publisher validate`, then `mcp-publisher login github` (as gayhorse007), then
   `mcp-publisher publish`.
4. Confirm the entry at `https://registry.modelcontextprotocol.io/v0.1/servers?search=io.github.gayhorse007/azhar`.

For each new npm version, bump `version` in both `server.json` places (top level and `packages[0]`) and publish again.

The remote entry declares a required `Authorization` header, because production `/mcp` needs a bearer token. If you
would rather not hand out tokens, remove the `remotes` block before publishing; the npm package covers local use.

### Smithery

1. Publish `azhar-mcp` to npm.
2. Sign in at smithery.ai with GitHub, add a server from `gayhorse007/AZHAR`, and set the base directory to
   `packages/mcp` so Smithery finds `smithery.yaml`.
3. Check the config form shows the three optional fields and no key field, then publish the listing.

### ElizaOS

In an Eliza project, copy `eliza/` (or add it as a local package) and register the plugin:

```ts
import { azharPlugin } from "./integrations/eliza/src/index";
// character or project config: plugins: [azharPlugin]
```

Set `AZHAR_API_URL` only to use another deployment. For the community registry, move the plugin into its own public
repo named `plugin-azhar` with a built `dist/`, then open a PR adding it to
[elizaos-plugins/registry](https://github.com/elizaos-plugins/registry) as that repo describes.

### Virtuals GAME

```ts
import * as game from "@virtuals-protocol/game";
import { createAzharWorker } from "./integrations/virtuals/src/index.js";
const agent = new game.GameAgent(process.env.GAME_API_KEY!, { name: "...", goal: "...", description: "...", workers: [createAzharWorker(game)] });
```

There is no open registry to submit to. Share `virtuals/azhar-game-tools.json` with Virtuals builders, or list the
agent through the Virtuals app as an agent creator.

## Checking

The integrations sit outside the pnpm workspace (they are meant to be copied into other projects). Typecheck them
from the repo root with `node packages/mcp/node_modules/typescript/bin/tsc -p integrations/tsconfig.json` (any
TypeScript 5.9+ works).
