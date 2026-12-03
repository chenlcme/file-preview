import { ChevronDown, ChevronRight } from "lucide-react";
import { load } from "js-yaml";
import { useDeferredValue, useMemo, useState } from "react";
import { parse } from "smol-toml";
import { useI18n } from "../../lib/i18n";
import { CodeViewer } from "./CodeViewer";
import { TruncationNotice, ViewerSearch } from "./shared";
import type { TextViewerProps } from "./shared";

function parseData(source: string, ext: string): unknown {
  switch (ext) {
    case "yaml": case "yml": return load(source);
    case "toml": return parse(source);
    case "ndjson": case "jsonl":
      return source.split(/\r?\n/).flatMap((line, index) => {
        if (!line.trim()) return [];
        try { return [JSON.parse(line)]; } catch { throw new Error(`Invalid JSON on line ${index + 1}.`); }
      });
    default: return JSON.parse(source);
  }
}

interface TreeNode {
  key: string;
  path: string;
  depth: number;
  type: string;
  value: unknown;
  label: string;
  children?: TreeNode[];
}

function jsonValue(value: unknown) {
  if (typeof value === "bigint" || (typeof value === "number" && !Number.isFinite(value))) return String(value);
  const seen = new WeakSet<object>();
  return JSON.stringify(value, (_key, entry: unknown) => {
    if (typeof entry === "bigint") return entry.toString();
    if (entry && typeof entry === "object") {
      if (seen.has(entry)) return "[Shared reference]";
      seen.add(entry);
    }
    return entry;
  }, 2) ?? String(value);
}

function buildTree(value: unknown) {
  const seen = new WeakSet<object>();
  function visit(value: unknown, key: string, path: string, depth: number): TreeNode {
    const node = { key, path, depth, value };
    if (value instanceof Date) return { ...node, type: "date", label: jsonValue(value) };
    if (value === null || typeof value !== "object") {
      return { ...node, type: value === null ? "null" : typeof value, label: jsonValue(value) };
    }
    const array = Array.isArray(value);
    const entries = Object.entries(value);
    const container = {
      ...node,
      type: array ? "array" : "object",
      label: array ? `[ ${entries.length} ]` : `{ ${entries.length} }`,
    };
    // YAML aliases may reference a parent or share the same branch many times.
    if (seen.has(value)) return { ...container, type: "reference", label: "Shared reference" };
    if (depth >= 128) return { ...container, label: `${container.label} · Open in source to view deeper levels` };
    seen.add(value);
    const children = entries.map(([name, child]) => {
      const component = array ? `[${name}]` : /^[A-Za-z_$][\w$]*$/.test(name) ? `.${name}` : `[${JSON.stringify(name)}]`;
      return visit(child, name, path + component, depth + 1);
    });
    return { ...container, children };
  }
  return visit(value, "Root", "$", 0);
}

const rowStep = 400;

function Tree({ root, ...props }: TextViewerProps & { root: TreeNode }) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const filter = useDeferredValue(query.trim().toLowerCase());
  const [depth, setDepth] = useState(1);
  const [overrides, setOverrides] = useState(new Map<string, boolean>());
  const [limit, setLimit] = useState(rowStep);
  const matched = useMemo(() => {
    if (!filter) return null;
    const matching = new Set<string>();
    function visit(node: TreeNode) {
      let included = node.key.toLowerCase().includes(filter) || (!node.children && node.label.toLowerCase().includes(filter));
      for (const child of node.children ?? []) {
        if (visit(child)) included = true;
      }
      if (included) matching.add(node.path);
      return included;
    }
    visit(root);
    return matching;
  }, [filter, root]);

  const visible = useMemo(() => {
    const rows: { node: TreeNode; open: boolean }[] = [];
    function visit(node: TreeNode) {
      if (rows.length > limit || (matched && !matched.has(node.path))) return;
      const open = overrides.get(node.path) ?? (matched !== null || node.depth < depth);
      rows.push({ node, open });
      if (open && node.children) {
        for (const child of node.children) {
          visit(child);
          if (rows.length > limit) break;
        }
      }
    }
    visit(root);
    return rows;
  }, [root, matched, overrides, depth, limit]);

  function changeDepth(nextDepth: number) {
    setQuery("");
    setDepth(nextDepth);
    setOverrides(new Map());
    setLimit(rowStep);
  }

  function copyValue(node: TreeNode) {
    try {
      const value = typeof node.value === "string" ? node.value : jsonValue(node.value);
      props.onCopy(value, t("toast.valueCopied"));
    } catch {
      props.onCopy(node.label, t("toast.valueSummaryCopied"));
    }
  }

  return <section className="fp-panel" aria-label={t("data.label")}>
    <div className="fp-toolbar" data-no-print="true">
      <ViewerSearch aria-label={t("data.filterLabel")} placeholder={t("data.filterPlaceholder")} value={query} onChange={(event) => {
        setQuery(event.target.value);
        setOverrides(new Map());
        setLimit(rowStep);
      }} />
      <span className="fp-spacer" />
      <button className="fp-button" type="button" onClick={() => changeDepth(Infinity)}>{t("data.expandAll")}</button>
      <button className="fp-button" type="button" onClick={() => changeDepth(0)}>{t("data.collapseAll")}</button>
    </div>
    {props.content.truncated && <TruncationNotice {...props} />}
    <ul className="fp-data-tree">
      {visible.slice(0, limit).map(({ node, open }) => {
        const expandable = Boolean(node.children?.length);
        return <li className="fp-data-row" key={node.path} style={{ paddingInlineStart: `${Math.min(node.depth, 24) * 16 + 10}px` }}>
          {expandable ? <button className="icon-button fp-data-toggle" type="button" aria-expanded={open}
            aria-label={t(open ? "sidebar.collapseItem" : "sidebar.expandItem", { name: node.key })}
            onClick={() => setOverrides((previous) => new Map(previous).set(node.path, !open))}>
            {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          </button> : <span className="fp-data-toggle" />}
          <span className="fp-data-key" title={node.path}>{node.key || '""'}</span>
          <span className={`fp-data-value fp-data-${node.type}`}>{node.label}</span>
          <span className={`fp-badge fp-data-${node.type}`}>{node.type}</span>
          <span className="fp-data-actions" data-no-print="true">
            <button className="fp-button" type="button" onClick={() => props.onCopy(node.path, t("toast.jsonPathCopied"))}>{t("data.copyPath")}</button>
            <button className="fp-button" type="button" onClick={() => copyValue(node)}>{t("data.copyValue")}</button>
          </span>
        </li>;
      })}
    </ul>
    {!visible.length && <p className="main-message" role="status">{t("data.noMatch")}</p>}
    {visible.length > limit && <div className="fp-toolbar fp-footer" data-no-print="true">
      <button className="fp-button" type="button" onClick={() => setLimit(limit + rowStep)}>{t("data.showMore")}</button>
    </div>}
  </section>;
}

export function DataTreeViewer(props: TextViewerProps) {
  const { t } = useI18n();
  const { mode, meta, content } = props;
  const ext = meta.ext.toLowerCase().replace(/^\./, "");
  const tree = useMemo(() => {
    if (mode === "source" || ext === "xml") return {};
    try {
      return { root: buildTree(parseData(content.content, ext)) };
    } catch (error) {
      return { error: error instanceof Error ? error.message : "Unable to parse this file." };
    }
  }, [content.content, ext, mode]);

  if (tree.root) return <Tree {...props} root={tree.root} />;
  return <>
    {tree.error && <p className="fp-notice fp-error" role="status">{t("data.parseError", { ext: ext.toUpperCase(), error: tree.error })}</p>}
    <CodeViewer {...props} />
  </>;
}
