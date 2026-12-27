"use client";

import { Eye, EyeOff } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { IconButton } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { Field, Select } from "@/components/ui/input";
import { maskSecret } from "@/lib/format";
import { envExports, keychainCommands } from "@/lib/shell-env";

type SpaceOption = { id: string; name: string; key: string };

function CodeBlock({ label, shown, copy, copyLabel }: { label: string; shown: string; copy: string; copyLabel?: string }) {
  return (
    <div className="overflow-hidden rounded-lg border border-border bg-surface-2">
      <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-1">
        <span className="text-[12px] font-medium text-fg-muted">{label}</span>
        <CopyButton value={copy} label={copyLabel ?? `Copy ${label.toLowerCase()}`} size="xs" />
      </div>
      <pre className="overflow-x-auto px-3 py-2.5 font-mono text-[12px] leading-relaxed whitespace-pre-wrap break-all text-fg">
        {shown}
      </pre>
    </div>
  );
}

function Section({ title, description, children }: { title: string; description?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="space-y-3 rounded-lg border border-border bg-surface p-4">
      <div>
        <h2 className="text-sm font-semibold">{title}</h2>
        {description && <p className="mt-0.5 text-[13px] text-fg-muted">{description}</p>}
      </div>
      {children}
    </section>
  );
}

/** The paragraph of docs/canvas/SPEC.md appendix A, for the owner's own instructions for chats. */
const CANVAS_PARAGRAPH = `## Canvas (optional)
A canvas (CV-<n>) is a sheet the owner looks at: before and after screenshots, flowcharts, notes.
List the Space's canvases with th GET /canvases and reuse the one whose topic fits the work.
Otherwise create one for the new diagram or topic, in a fitting folder.
After a UI change with a task ref: th upload CV-3 before.webp, th upload CV-3 after.webp, then
th POST /canvases/CV-3/compare with task, before {asset, alt}, after {asset, alt} and note.
Work only in the frame keyed by your task ref or topic slug. th guide rule 10 has every call.
Name the canvas ref in your reply.`;

/** The interactive part of /connect: token reveal, Space picker, commands with the real values on copy. */
export function ConnectView({
  origin,
  token,
  spaces,
  focused = "",
}: {
  origin: string;
  token: string;
  spaces: SpaceOption[];
  /** The focused Space: filled in to start with. */
  focused?: string;
}) {
  const [reveal, setReveal] = useState(false);
  const [spaceId, setSpaceId] = useState(focused);
  const space = spaces.find((s) => s.id === spaceId);
  const shownToken = reveal ? token : maskSecret(token);
  const shownKey = space ? (reveal ? space.key : maskSecret(space.key)) : "";
  const mcpUrl = `${origin}/api/mcp`;

  const claudeCmd = (t: string, k: string) =>
    `claude mcp add --transport http taskhub ${mcpUrl} --header "Authorization: Bearer ${t}"` +
    (k ? ` --header "X-Space-Key: ${k}"` : "");

  const jsonConfig = (t: string, k: string) =>
    JSON.stringify(
      {
        mcpServers: {
          taskhub: {
            type: "http",
            url: mcpUrl,
            headers: { Authorization: `Bearer ${t}`, ...(k ? { "X-Space-Key": k } : {}) },
          },
        },
      },
      null,
      2,
    );

  const keyHeader = (k: string) => ` \\\n  -H "X-Space-Key: ${k || "sk_…"}"`;
  const curl = (t: string, k: string) =>
    [
      `# Create a Space (the response holds its key)`,
      `curl -X POST ${origin}/api/v1/spaces \\\n  -H "Authorization: Bearer ${t}" \\\n  -H "Content-Type: application/json" \\\n  -d '{"name":"My project"}'`,
      ``,
      `# List open features`,
      `curl "${origin}/api/v1/tasks?type=feature&exclude_status=Done" \\\n  -H "Authorization: Bearer ${t}"${keyHeader(k)}`,
      ``,
      `# Create a task`,
      `curl -X POST ${origin}/api/v1/tasks \\\n  -H "Authorization: Bearer ${t}"${keyHeader(k)} \\\n  -H "Content-Type: application/json" \\\n  -d '{"title":"Add login","type":"feature","acceptance_criteria":["Owner can sign in"]}'`,
      ``,
      `# The board as markdown`,
      `curl ${origin}/api/v1/board.md \\\n  -H "Authorization: Bearer ${t}"${keyHeader(k)}`,
    ].join("\n");

  const skillBrief = (t: string, k: string) =>
    [
      `Track your work in Taskhub.`,
      `1. Read the install steps: curl -s ${origin}/api/v1/skill`,
      `2. Follow them to install the skill, then use it for all tracking.`,
      `Token: TASKHUB_TOKEN=${t}`,
      k
        ? `Space key: TASKHUB_KEY=${k}`
        : `No Space key yet: create a Space (th create-space <name>) and tell me its key.`,
    ].join("\n");

  const chatBrief = (t: string, k: string) =>
    [
      `Track your work in Taskhub over its REST API with curl.`,
      `First read the guide: curl -s ${origin}/api/v1 — then follow it.`,
      `Token: TASKHUB_TOKEN=${t}`,
      k
        ? `Space key: TASKHUB_KEY=${k}`
        : `No Space key yet: create a Space for this chat (POST /api/v1/spaces) and tell me its key.`,
    ].join("\n");

  return (
    <div className="space-y-4">
      <Section
        title="Credentials"
        description={
          <>
            Every chat uses the same agent token. What a chat can see is decided by the Space keys it passes. Every
            project is a Space with its own key; create or regenerate keys on the{" "}
            <Link href="/spaces" className="font-medium text-accent hover:underline">
              Spaces page
            </Link>
            .
          </>
        }
      >
        <div className="grid gap-3 md:grid-cols-2">
          <Field label="Agent token" hint="Set as AGENT_TOKEN in the environment.">
            <div className="flex items-center gap-1.5">
              <code className="min-w-0 flex-1 truncate rounded-md border border-border bg-surface-2 px-2.5 py-1.5 font-mono text-[12px]">
                {shownToken}
              </code>
              <IconButton
                label={reveal ? "Hide secrets" : "Reveal secrets"}
                variant="ghost"
                size="sm"
                aria-pressed={reveal}
                onClick={() => setReveal((r) => !r)}
              >
                {reveal ? <EyeOff className="size-3.5" aria-hidden /> : <Eye className="size-3.5" aria-hidden />}
              </IconButton>
              <CopyButton value={token} label="Copy agent token" />
            </div>
          </Field>
          <Field
            label="Fill in a Space key"
            hint={space ? `Everything below is filled in for "${space.name}".` : "Optional. Without one, the chat passes space_key on each call."}
            htmlFor="connect-space"
          >
            <Select
              id="connect-space"
              value={spaceId}
              onChange={(e) => setSpaceId(e.target.value)}
              placeholder="No Space key"
              options={spaces.map((s) => ({ value: s.id, label: s.name }))}
            />
          </Field>
        </div>
      </Section>

      <Section
        title="Give this to any chat"
        description="Paste it into a chat that can run curl. It reads the install steps at /api/v1/skill, saves the skill's three files and tracks its work with them. Pick a Space above to put its key in the message."
      >
        <CodeBlock label="Message for the chat" shown={skillBrief(shownToken, shownKey)} copy={skillBrief(token, space?.key ?? "")} />
        <CodeBlock
          label="For a chat that cannot install files"
          shown={chatBrief(shownToken, shownKey)}
          copy={chatBrief(token, space?.key ?? "")}
          copyLabel="Copy the curl-only message"
        />
      </Section>

      <Section
        title="Environment for the skill and th"
        description={
          <>
            The Taskhub skill&apos;s <code className="font-mono">th</code> script reads these two variables. Pick a Space
            above to get the pair for that project.
          </>
        }
      >
        <CodeBlock
          label="Shell environment"
          shown={envExports(shownToken, shownKey)}
          copy={envExports(token, space?.key ?? "")}
        />
        <CodeBlock
          label="macOS Keychain (th reads these)"
          shown={keychainCommands(shownToken, space && { name: space.name, key: shownKey })}
          copy={keychainCommands(token, space)}
        />
      </Section>

      <Section
        title="Claude Code"
        description="Run once in a terminal. The chat can then call the Taskhub tools (start with instructions and space_info)."
      >
        <CodeBlock label="Command" shown={claudeCmd(shownToken, shownKey)} copy={claudeCmd(token, space?.key ?? "")} />
        <CodeBlock
          label="Other MCP clients (JSON config)"
          shown={jsonConfig(shownToken, shownKey)}
          copy={jsonConfig(token, space?.key ?? "")}
        />
      </Section>

      <Section
        title="How Spaces keep chats apart"
        description={
          <>
            A chat creates its own Space with <code className="font-mono">space_create</code> and keeps the key it gets
            back. It sees only Spaces whose key it passes (comma-separate several). To let a chat see another chat&apos;s
            tasks, give it that Space&apos;s key from the Spaces page. Regenerating a key cuts off every chat holding it.
          </>
        }
      >
        <ol className="list-decimal space-y-1 pl-5 text-[13px] text-fg-muted">
          <li>New chat: &ldquo;Create a Taskhub Space called <em>my project</em> and remember its key.&rdquo;</li>
          <li>Each call: the chat passes <code className="font-mono">space_key</code> (or the X-Space-Key header).</li>
          <li>Sharing: paste another Space&apos;s key into the chat; it can now see and update those tasks too.</li>
        </ol>
      </Section>

      <Section title="REST API" description={<>JSON over HTTP at <code className="font-mono">{origin}/api/v1</code>. Errors are {"{error:{code,message}}"}.</>}>
        <CodeBlock label="curl examples" shown={curl(shownToken, shownKey)} copy={curl(token, space?.key ?? "")} />
      </Section>

      <Section
        title="Canvas"
        description={
          <>
            Optional. Paste this into a chat&apos;s instructions so it posts before and after screenshots and flowcharts to a
            canvas. It is written for the <code className="font-mono">th</code> helper; chats on MCP have the same steps in
            rule 7 of the tracking rules.
          </>
        }
      >
        <CodeBlock label="Paragraph for the chat's instructions" shown={CANVAS_PARAGRAPH} copy={CANVAS_PARAGRAPH} />
      </Section>
    </div>
  );
}
