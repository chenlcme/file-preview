import hljs from "highlight.js/lib/common";
import cmake from "highlight.js/lib/languages/cmake";
import dockerfile from "highlight.js/lib/languages/dockerfile";
import gradle from "highlight.js/lib/languages/gradle";
import powershell from "highlight.js/lib/languages/powershell";
import scala from "highlight.js/lib/languages/scala";

hljs.registerLanguage("cmake", cmake);
hljs.registerLanguage("dockerfile", dockerfile);
hljs.registerLanguage("gradle", gradle);
hljs.registerLanguage("powershell", powershell);
hljs.registerLanguage("scala", scala);

export function highlight(source: string, language?: string) {
  if (language && hljs.getLanguage(language)) {
    return { html: hljs.highlight(source, { language, ignoreIllegals: true }).value, language };
  }
  if (source.length > 50_000) return highlight(source, "plaintext");
  const result = hljs.highlightAuto(source);
  return { html: result.value, language: result.language ?? "plaintext" };
}

// Close and reopen highlight spans at line breaks so multiline tokens keep their color.
export function highlightedLines(html: string) {
  const spans: string[] = [];
  return html.split("\n").map((line) => {
    const prefix = spans.join("");
    for (const match of line.matchAll(/<span class="[^"]+">|<\/span>/g)) {
      if (match[0] === "</span>") spans.pop();
      else spans.push(match[0]);
    }
    return prefix + line + "</span>".repeat(spans.length);
  });
}
