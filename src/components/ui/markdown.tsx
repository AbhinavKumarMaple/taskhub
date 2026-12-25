import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { canvasUrlTransform, linkHost } from "@/lib/canvas/links";
import { cn } from "@/lib/cn";

/** Renders GitHub-flavoured markdown with the `.md` styles (globals.css). Works in Server and Client Components. */
export function Markdown({ children, className, empty }: { children: string | null | undefined; className?: string; empty?: string }) {
  const text = children?.trim() ?? "";
  if (!text) return empty ? <p className={cn("text-[13px] text-fg-subtle italic", className)}>{empty}</p> : null;
  return (
    <div className={cn("md text-[13px] leading-relaxed", className)}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ href, children: c }) => (
            <a href={href} target={href?.startsWith("/") ? undefined : "_blank"} rel="noreferrer">
              {c}
            </a>
          ),
          input: ({ type, checked }) => <input type={type} name="task-item" checked={checked} disabled />,
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}

type HastNode = { type: string; tagName?: string; properties?: Record<string, unknown>; children?: HastNode[] };

/** Attributes that name an element or point at a name. remark-gfm builds them from a footnote label, and a code fence's language becomes a class. */
const NAMING = ["id", "name", "htmlFor", "ariaDescribedBy", "ariaLabelledBy"];

function stripNames(node: HastNode): void {
  if (node.properties) {
    for (const key of NAMING) delete node.properties[key];
    if (node.tagName === "code") delete node.properties.className;
  }
  node.children?.forEach(stripNames);
}

/** A rehype plugin: nothing a writer typed reaches an `id`, `name`, `for` or `class` attribute (docs/canvas/SPEC.md 11.1 row 1). */
const rehypeNoNames = () => stripNames;

type TextNode = { type: string; value?: string; children?: TextNode[] };
const textOf = (node: TextNode | undefined): string => (node ? (node.value ?? (node.children ?? []).map(textOf).join("")) : "");

/**
 * Markdown for canvas notes, which chats and guests write (docs/canvas/SPEC.md 11.1 row 2). No image
 * renders, a link is kept only when `canvasUrlTransform` keeps it, and a kept link whose text is not
 * its URL is followed by its host. Headings start at `<h4>`, under the frame's `<h2>` and a heading
 * note's `<h3>`.
 */
export function CanvasMarkdown({ children, className }: { children: string | null | undefined; className?: string }) {
  const text = children?.trim() ?? "";
  if (!text) return null;
  return (
    <div className={cn("md", className)}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[rehypeNoNames]}
        urlTransform={(url, key) => (key === "href" ? canvasUrlTransform(url) : null)}
        components={{
          a: ({ href, children: c, node }) => {
            // Checked again here, so the link never depends on the transform alone.
            const url = href ? canvasUrlTransform(href) : null;
            if (!url) return <>{c}</>;
            const host = linkHost(url, textOf(node as TextNode | undefined));
            return (
              <>
                <a href={url} target="_blank" rel="noreferrer noopener nofollow ugc">
                  {c}
                </a>
                {host && <span className="text-fg-muted"> ({host})</span>}
              </>
            );
          },
          img: ({ alt }) => <span>[image: {alt}]</span>,
          h1: ({ children: c }) => <h4 className="md-h1">{c}</h4>,
          h2: ({ children: c }) => <h5 className="md-h2">{c}</h5>,
          h3: ({ children: c }) => <h6 className="md-h3">{c}</h6>,
          h4: ({ children: c }) => <h6 className="md-h3">{c}</h6>,
          h5: ({ children: c }) => <h6 className="md-h3">{c}</h6>,
          input: ({ type, checked }) => <input type={type} name="task-item" checked={checked} disabled />,
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}
