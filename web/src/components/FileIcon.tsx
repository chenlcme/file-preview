import {
  Braces, File, FileArchive, FileCode2, FileSpreadsheet, FileText, Film,
  Folder, FolderOpen, Image, Music2, Scaling,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { FileEntry, ViewerKind } from "../types/api";

const appearance: Record<ViewerKind, [LucideIcon, string]> = {
  markdown: [FileText, "blue"],
  code: [FileCode2, "violet"],
  data: [Braces, "amber"],
  csv: [FileSpreadsheet, "green"],
  html: [FileCode2, "amber"],
  image: [Image, "green"],
  svg: [Scaling, "green"],
  video: [Film, "violet"],
  audio: [Music2, "blue"],
  pdf: [FileText, "rose"],
  text: [FileText, "muted"],
  binary: [File, "muted"],
};

export function FileIcon({
  entry, open = false, size = 16, className = "",
}: {
  entry: Pick<FileEntry, "isDir" | "kind" | "ext">;
  open?: boolean;
  size?: number;
  className?: string;
}) {
  const archive = /^\.(zip|tar|gz|7z|rar|xz|bz2)$/i.test(entry.ext);
  let Icon: LucideIcon;
  let tone: string;
  if (entry.isDir) {
    Icon = open ? FolderOpen : Folder;
    tone = "folder";
  } else if (archive) {
    Icon = FileArchive;
    tone = "amber";
  } else {
    [Icon, tone] = appearance[entry.kind || "binary"];
  }
  return <Icon className={`file-icon tone-${tone} ${className}`} size={size} strokeWidth={1.7} aria-hidden />;
}
