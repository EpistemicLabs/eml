# EML Cockpit — public OAuth client metadata

`oauth/client.json` is the EML Cockpit's OAuth Client ID Metadata Document (MCP authorization, draft-ietf-oauth-client-id-metadata-document). Its URL is the cockpit's `client_id` at sign-in services that take no dynamic client registration. It holds no secret: only the app's name and the loopback addresses the browser returns to after consent. The cockpit keeps the same document in `cockpit/host/src/infrastructure/plugins/mcp-oauth.ts` (`CLIENT_METADATA`); change both together.
