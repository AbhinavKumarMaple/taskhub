/** Shell text for the Connect page: the environment and Keychain lines the skill and `th` read. */

/** A value as one single-quoted POSIX shell word. A quote inside closes, escapes and reopens: it's → 'it'\''s'. */
export function shQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** The Keychain service `th` looks up for a Space: `taskhub-space-` and the name lowercased, spaces kept as `th` keeps them. */
export function keychainService(spaceName: string): string {
  return `taskhub-space-${spaceName.trim().toLowerCase()}`;
}

/** A shell word left bare when it is plain, quoted when it holds anything a shell would read. */
function shWord(value: string): string {
  return /^[A-Za-z0-9._-]+$/.test(value) ? value : shQuote(value);
}

/** `export` lines for TASKHUB_TOKEN and TASKHUB_KEY. Without a key the second line is a comment. */
export function envExports(token: string, key: string): string {
  return [
    `export TASKHUB_TOKEN=${shQuote(token)}`,
    key ? `export TASKHUB_KEY=${shQuote(key)}` : `# pick a Space above to add TASKHUB_KEY`,
  ].join("\n");
}

/** `security` lines that save the token, and the picked Space's key, in the macOS Keychain. */
export function keychainCommands(token: string, space?: { name: string; key: string }): string {
  const lines = [`security add-generic-password -U -a "$USER" -s taskhub-agent-token -w ${shQuote(token)}`];
  if (space) {
    lines.push(
      `security add-generic-password -U -a "$USER" -s ${shWord(keychainService(space.name))} -w ${shQuote(space.key)}`,
    );
  }
  return lines.join("\n");
}
