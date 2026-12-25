/**
 * The one message for a share link that cannot be opened, whatever the cause (docs/canvas/SPEC.md 8.11).
 * No imports: the proxy uses it for a token that was cut short, the page for a link that has ended.
 */
export const DEAD_LINK_TITLE = "Link not available";
export const DEAD_LINK_HEADING = "This link is not available";
export const DEAD_LINK_TEXT =
  "It may have expired, been turned off, or been cut short when it was copied. Ask the person who sent it for a new one.";

/**
 * A whole page with inline styles and no scripts, for the 404 the proxy answers before anything
 * renders. The colours are the app's `--bg`, `--fg` and `--fg-muted`, light and dark.
 */
export const DEAD_LINK_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${DEAD_LINK_TITLE}</title>
<style>
html{color-scheme:light dark}
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px;box-sizing:border-box;font-family:system-ui,-apple-system,"Segoe UI",sans-serif;background:#f7f7f8;color:#18181b}
main{max-width:420px}
h1{margin:0 0 8px;font-size:18px;line-height:1.3;font-weight:600}
p{margin:0;font-size:14px;line-height:1.5;color:#52525b}
@media (prefers-color-scheme:dark){body{background:#0f0f11;color:#ececef}p{color:#a1a1aa}}
</style>
</head>
<body>
<main>
<h1>${DEAD_LINK_HEADING}</h1>
<p>${DEAD_LINK_TEXT}</p>
</main>
</body>
</html>
`;
