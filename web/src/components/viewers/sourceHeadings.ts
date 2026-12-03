import type { SourceHeading } from "./CodeViewer";

export function sourceHeadings(text: string): SourceHeading[] {
  const headings: SourceHeading[] = [];
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  let fence = "";
  const add = (label: string, level: number, lineNumber: number) => {
    headings.push({ id: `fp-heading-${headings.length + 1}`, text: label, level, line: lineNumber });
  };
  let previous: { text: string; lineNumber: number } | undefined;

  for (const [index, line] of lines.entries()) {
    const lineNumber = index + 1;
    const marker = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = "";
      continue;
    }
    if (marker) {
      fence = marker[1];
      previous = undefined;
      continue;
    }
    const heading = line.match(/^ {0,3}(#{1,6})[ \t]+(.+?)\s*$/);
    const underline = line.match(/^ {0,3}(=+|-+)\s*$/);
    if (heading) {
      const label = heading[2].replace(/\s+#+\s*$/, "").trim();
      if (label) add(label, heading[1].length, lineNumber);
      previous = undefined;
    } else if (underline && previous) {
      add(previous.text, underline[1][0] === "=" ? 1 : 2, previous.lineNumber);
      previous = undefined;
    } else {
      previous = /^ {0,3}\S/.test(line) ? { text: line.trim(), lineNumber } : undefined;
    }
  }
  return headings;
}
