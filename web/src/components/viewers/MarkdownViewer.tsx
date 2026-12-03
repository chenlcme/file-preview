import { createContext, useContext, useLayoutEffect, useMemo, useRef } from "react";
import Markdown, { defaultUrlTransform } from "react-markdown";
import type { Components } from "react-markdown";
import rehypeKatex from "rehype-katex";
import rehypeRaw from "rehype-raw";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import rehypeSlug from "rehype-slug";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import { rawFileUrl } from "../../lib/api";
import { useI18n } from "../../lib/i18n";
import type { TocHeading } from "../../types/api";
import { CodeViewer } from "./CodeViewer";
import { highlight } from "./highlight";
import { MermaidBlock } from "./MermaidBlock";
import { CopyButton, TruncationNotice } from "./shared";
import type { TextViewerProps } from "./shared";
import { sourceHeadings } from "./sourceHeadings";

interface MarkdownProps extends TextViewerProps {
  onNavigate: (path: string, anchor?: string) => void;
  onToc: (headings: readonly TocHeading[]) => void;
  onSettled: () => void;
}

const MarkdownContext = createContext<MarkdownProps | null>(null);
const headingPrefix = "fp-md-";
const schema = {
  ...defaultSchema,
  attributes: { ...defaultSchema.attributes, code: [["className", /^language-./, "math-inline", "math-display"]] },
  protocols: { ...defaultSchema.protocols, src: [...(defaultSchema.protocols?.src ?? []), "data"] },
};
const dataImage = /^data:image\/[\w.+-]+[;,]/i;

function decode(value: string) {
  try { return decodeURIComponent(value); } catch { return value; }
}

function localPath(file: string, reference: string) {
  const segments = reference.startsWith("/") ? [] : file.split("/").slice(0, -1);
  for (const part of reference.split("/")) {
    const segment = decode(part);
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      if (!segments.length) return undefined;
      segments.pop();
    } else {
      if (/[\/\\\u0000]/.test(segment)) return undefined;
      segments.push(segment);
    }
  }
  return segments.join("/");
}

function scrollToAnchor(anchor: string) {
  const id = decode(anchor);
  const paper = document.querySelector(".fp-markdown");
  const target = [headingPrefix + id, id, "user-content-" + id]
    .map((candidate) => document.getElementById(candidate))
    .find((element) => element && paper?.contains(element));
  target?.scrollIntoView({
    block: "start",
    behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
  });
}

const components: Components = {
  pre({ node, children, ...props }) {
    const { onCopy } = useContext(MarkdownContext)!;
    const code = node?.children[0];
    if (code?.type !== "element" || code.tagName !== "code" || code.children.some((child) => child.type !== "text")) {
      return <pre {...props}>{children}</pre>;
    }
    const classes = code.properties.className;
    const language = Array.isArray(classes)
      ? classes.find((name) => typeof name === "string" && name.startsWith("language-"))
      : undefined;
    const name = typeof language === "string" ? language.slice(9).toLowerCase() : undefined;
    const source = code.children.map((child) => child.type === "text" ? child.value : "").join("").replace(/\n$/, "");
    if (name === "mermaid") return <MermaidBlock source={source} onCopy={onCopy} />;
    return <FencedCode source={source} language={name} onCopy={onCopy} />;
  },
  img({ node: _node, src, ...props }) {
    const { meta, revision, gitRef } = useContext(MarkdownContext)!;
    if (src && !/^(?:https?:|data:|\/)/i.test(src)) {
      const [reference, fragment] = src.split("#", 2);
      const path = localPath(meta.path, reference.split("?", 1)[0]);
      src = path ? rawFileUrl(path, { rev: revision, gitRef }) + (fragment ? `#${fragment}` : "") : undefined;
    }
    return <img {...props} src={src || undefined} />;
  },
  a({ node: _node, href, children, ...props }) {
    const { meta, gitRef, onNavigate } = useContext(MarkdownContext)!;
    const local = href && !href.startsWith("#") && !/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(href);
    const [reference, anchor] = (href ?? "").split("#", 2);
    const path = local ? localPath(meta.path, reference.split("?", 1)[0]) : undefined;
    const target = gitRef && path ? `?${new URLSearchParams({ path, ref: gitRef })}${anchor ? `#${anchor}` : ""}` : href;
    return <a {...props} href={target} onClick={(event) => {
      if (!href || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      if (href.startsWith("#")) {
        event.preventDefault();
        scrollToAnchor(href.slice(1));
      } else if (local) {
        event.preventDefault();
        if (path === meta.path && anchor) scrollToAnchor(anchor);
        else if (path !== undefined) onNavigate(path, anchor);
      }
    }}>{children}</a>;
  },
  table({ node: _node, ...props }) {
    return <div className="fp-md-table fp-overflow"><table {...props} /></div>;
  },
};

function FencedCode({ source, language, onCopy }: {
  source: string;
  language?: string;
  onCopy: MarkdownProps["onCopy"];
}) {
  const syntax = useMemo(() => highlight(source, language), [source, language]);
  return <div className="fp-panel fp-md-block">
    <div className="fp-toolbar" data-no-print="true">
      <span className="fp-badge">{language ?? syntax.language}</span>
      <span className="fp-spacer" />
      <CopyButton value={source} onCopy={onCopy} />
    </div>
    <pre className="fp-overflow"><code className="hljs" dangerouslySetInnerHTML={{ __html: syntax.html }} /></pre>
  </div>;
}

export function MarkdownViewer(props: MarkdownProps) {
  const { t } = useI18n();
  const { content, mode, onToc, onSettled, revision } = props;
  const documentRef = useRef<HTMLElement>(null);
  const initialAnchor = useRef(window.location.hash.slice(1));
  const headings = useMemo(() => mode === "source" ? sourceHeadings(content.content) : [], [content.content, mode]);

  useLayoutEffect(() => {
    const paper = documentRef.current;
    if (!paper) {
      onToc(headings);
      onSettled();
      return;
    }
    onToc([...paper.querySelectorAll<HTMLElement>("h1[id], h2[id], h3[id], h4[id]")].map((heading) => ({
      id: heading.id, text: heading.innerText, level: Number(heading.tagName.slice(1)),
    })));

    const settle = () => {
      if (paper.querySelector("[data-diagram-pending]") || [...paper.querySelectorAll<HTMLImageElement>("img[src]")].some((image) => !image.complete)) return;
      observer.disconnect();
      paper.removeEventListener("load", settle, true);
      paper.removeEventListener("error", settle, true);
      onSettled();
      if (initialAnchor.current) {
        scrollToAnchor(initialAnchor.current);
        initialAnchor.current = "";
      }
    };
    const observer = new MutationObserver(settle);
    observer.observe(paper, { subtree: true, attributes: true, attributeFilter: ["data-diagram-pending"] });
    paper.addEventListener("load", settle, true);
    paper.addEventListener("error", settle, true);
    settle();
    return () => {
      observer.disconnect();
      paper.removeEventListener("load", settle, true);
      paper.removeEventListener("error", settle, true);
    };
  }, [content, headings, mode, onSettled, onToc, revision]);

  if (mode === "source") return <CodeViewer {...props} language="markdown" headings={headings} />;

  return <MarkdownContext.Provider value={props}>
    {content.truncated && <TruncationNotice {...props} />}
    <article className="prose fp-markdown" ref={documentRef}>
      {content.content ? <Markdown remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[rehypeRaw, [rehypeSanitize, schema], [rehypeSlug, { prefix: headingPrefix }], rehypeKatex]}
        urlTransform={(url, key) => key === "src" && dataImage.test(url) ? url : defaultUrlTransform(url)}
        components={components}>{content.content}</Markdown> : <p>{t("viewer.emptyFile")}</p>}
    </article>
  </MarkdownContext.Provider>;
}
