// This is a local desktop-style app talking to a local backend (settings,
// WebSocket conversation stream, localStorage theme cache) -- there's no
// server-rendering/SEO use case, and SSR would mean every browser API call
// needs load-function plumbing for no benefit. Plain CSR SPA instead.
export const ssr = false;
