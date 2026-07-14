/**
 * FileContentRenderer — Rich content viewer for the Deliverables Browser.
 *
 * Renders files based on their extension:
 *   .md            → parsed Markdown with prose typography
 *   .json          → syntax-highlighted JSON
 *   .yml / .yaml   → syntax-highlighted YAML
 *   .html / .htm   → sandboxed iframe preview
 *   .csv           → rendered table
 *   .png/.jpg/…    → <img> with zoom
 *   .pdf           → <iframe> embed
 *   .mp4/.webm/…   → <video> player
 *   .mp3/.ogg/…    → <audio> player
 *   .svg           → inline rendered + source toggle
 *   everything else → plain <pre> fallback
 */

import { useState, useMemo } from "react";
import { clsx } from "clsx";
import {
  Code,
  Eye,
  FileText,
  Image,
  Film,
  Music,
  Table,
  FileCode,
  ExternalLink,
  ZoomIn,
  ZoomOut,
  X,
} from "lucide-react";

// ─── Helpers ─────────────────────────────────────────────────────────────────

const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".avif", ".ico"]);
const VIDEO_EXTS = new Set([".mp4", ".webm", ".ogv", ".mov", ".avi"]);
const AUDIO_EXTS = new Set([".mp3", ".ogg", ".wav", ".m4a", ".flac"]);
const CODE_EXTS  = new Set([".js", ".ts", ".jsx", ".tsx", ".css", ".py", ".sh", ".bash", ".sql", ".xml"]);

function getFileCategory(ext) {
  const e = (ext || "").toLowerCase();
  if (e === ".md" || e === ".markdown")  return "markdown";
  if (e === ".json")                      return "json";
  if (e === ".yml" || e === ".yaml")      return "yaml";
  if (e === ".csv")                       return "csv";
  if (e === ".html" || e === ".htm")      return "html";
  if (e === ".svg")                       return "svg";
  if (e === ".pdf")                       return "pdf";
  if (IMAGE_EXTS.has(e))                  return "image";
  if (VIDEO_EXTS.has(e))                  return "video";
  if (AUDIO_EXTS.has(e))                  return "audio";
  if (CODE_EXTS.has(e))                   return "code";
  return "text";
}

function rawUrl(filePath) {
  return `/api/raw/${filePath}`;
}

// ─── Markdown Parser ─────────────────────────────────────────────────────────
// A zero-dependency Markdown → React element parser that handles the common
// patterns found in our blog-post deliverables.

function parseFrontmatter(text) {
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) return { meta: null, body: text };
  const raw = match[1];
  const body = match[2];
  const meta = {};
  for (const line of raw.split("\n")) {
    const m = line.match(/^(\w[\w_]*)\s*:\s*(.+)$/);
    if (m) {
      let val = m[2].trim();
      // Strip wrapping quotes
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      // Parse arrays
      if (val.startsWith("[") && val.endsWith("]")) {
        try {
          val = JSON.parse(val.replace(/'/g, '"'));
        } catch { /* leave as string */ }
      }
      meta[m[1]] = val;
    }
  }
  return { meta, body };
}

/** Escape HTML special chars */
function esc(s) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Parse inline markdown (bold, italic, code, links, images) */
function parseInline(text) {
  if (!text) return "";
  // Process in order: images, links, bold+italic, bold, italic, inline code, strikethrough
  let html = esc(text);

  // Inline code `...`
  html = html.replace(/`([^`]+)`/g, '<code class="md-inline-code">$1</code>');

  // Images ![alt](url)
  html = html.replace(
    /!\[([^\]]*)\]\(([^)]+)\)/g,
    '<img src="$2" alt="$1" class="md-img" loading="lazy" />'
  );

  // Links [text](url)
  html = html.replace(
    /\[([^\]]+)\]\(([^)]+)\)/g,
    '<a href="$2" target="_blank" rel="noopener noreferrer" class="md-link">$1</a>'
  );

  // Bold + Italic ***text*** or ___text___
  html = html.replace(/\*\*\*(.+?)\*\*\*/g, "<strong><em>$1</em></strong>");
  html = html.replace(/___(.+?)___/g, "<strong><em>$1</em></strong>");

  // Bold **text** or __text__
  html = html.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
  html = html.replace(/__(.+?)__/g, "<strong>$1</strong>");

  // Italic *text* or _text_
  html = html.replace(/\*(.+?)\*/g, "<em>$1</em>");
  html = html.replace(/(?<!\w)_(.+?)_(?!\w)/g, "<em>$1</em>");

  // Strikethrough ~~text~~
  html = html.replace(/~~(.+?)~~/g, "<del>$1</del>");

  return html;
}

/** Parse a full markdown string into HTML */
function markdownToHtml(md) {
  const lines = md.split("\n");
  const out = [];
  let i = 0;

  function consumeList(startIdx, ordered) {
    const items = [];
    let idx = startIdx;
    const pattern = ordered ? /^\d+\.\s+(.*)$/ : /^[-*+]\s+(.*)$/;
    while (idx < lines.length) {
      const m = lines[idx].match(pattern);
      if (m) {
        items.push(m[1]);
        idx++;
      } else if (lines[idx].trim() === "") {
        // blank line might separate items or end list
        if (idx + 1 < lines.length && lines[idx + 1].match(pattern)) {
          idx++; // skip blank between items
        } else {
          break;
        }
      } else {
        break;
      }
    }
    const tag = ordered ? "ol" : "ul";
    const cls = ordered ? "md-ol" : "md-ul";
    out.push(`<${tag} class="${cls}">`);
    for (const item of items) {
      out.push(`<li>${parseInline(item)}</li>`);
    }
    out.push(`</${tag}>`);
    return idx;
  }

  function consumeTable(startIdx) {
    // Gather contiguous lines that start with |
    const tableLines = [];
    let idx = startIdx;
    while (idx < lines.length && lines[idx].trim().startsWith("|")) {
      tableLines.push(lines[idx].trim());
      idx++;
    }
    if (tableLines.length < 2) {
      // Not a real table, just render as paragraphs
      for (const tl of tableLines) {
        out.push(`<p class="md-p">${parseInline(tl)}</p>`);
      }
      return idx;
    }

    const parseRow = (row) =>
      row
        .split("|")
        .slice(1, -1) // drop empty first/last from leading/trailing |
        .map((c) => c.trim());

    // Check if line 2 is a separator (e.g. |---|---|---|)
    const isSeparator = /^\|[\s:]*-+[\s:]*\|/.test(tableLines[1]);

    out.push('<div class="md-table-wrap"><table class="md-table">');

    if (isSeparator) {
      // First line is header
      const headers = parseRow(tableLines[0]);
      out.push("<thead><tr>");
      for (const h of headers) {
        out.push(`<th>${parseInline(h)}</th>`);
      }
      out.push("</tr></thead>");

      // Remaining lines are body
      out.push("<tbody>");
      for (let r = 2; r < tableLines.length; r++) {
        const cells = parseRow(tableLines[r]);
        out.push("<tr>");
        for (const c of cells) {
          out.push(`<td>${parseInline(c)}</td>`);
        }
        out.push("</tr>");
      }
      out.push("</tbody>");
    } else {
      // No header row
      out.push("<tbody>");
      for (const row of tableLines) {
        const cells = parseRow(row);
        out.push("<tr>");
        for (const c of cells) {
          out.push(`<td>${parseInline(c)}</td>`);
        }
        out.push("</tr>");
      }
      out.push("</tbody>");
    }

    out.push("</table></div>");
    return idx;
  }

  function consumeCodeBlock(startIdx) {
    const openMatch = lines[startIdx].match(/^```(\w*)$/);
    const lang = openMatch ? openMatch[1] : "";
    let idx = startIdx + 1;
    const code = [];
    while (idx < lines.length && !lines[idx].startsWith("```")) {
      code.push(lines[idx]);
      idx++;
    }
    if (idx < lines.length) idx++; // skip closing ```
    out.push(
      `<pre class="md-code-block"><code${lang ? ` data-lang="${esc(lang)}"` : ""}>${esc(code.join("\n"))}</code></pre>`
    );
    return idx;
  }

  function consumeBlockquote(startIdx) {
    const bqLines = [];
    let idx = startIdx;
    while (idx < lines.length && lines[idx].startsWith(">")) {
      bqLines.push(lines[idx].replace(/^>\s?/, ""));
      idx++;
    }
    out.push(`<blockquote class="md-blockquote">${bqLines.map(l => parseInline(l)).join("<br/>")}</blockquote>`);
    return idx;
  }

  while (i < lines.length) {
    const line = lines[i];

    // Blank line
    if (line.trim() === "") {
      i++;
      continue;
    }

    // Code block
    if (line.startsWith("```")) {
      i = consumeCodeBlock(i);
      continue;
    }

    // Heading
    const headingMatch = line.match(/^(#{1,6})\s+(.*)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      out.push(`<h${level} class="md-h${level}">${parseInline(headingMatch[2])}</h${level}>`);
      i++;
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|_{3,}|\*{3,})$/.test(line.trim())) {
      out.push('<hr class="md-hr" />');
      i++;
      continue;
    }

    // Blockquote
    if (line.startsWith(">")) {
      i = consumeBlockquote(i);
      continue;
    }

    // Table (starts with |)
    if (line.trim().startsWith("|")) {
      i = consumeTable(i);
      continue;
    }

    // Unordered list
    if (/^[-*+]\s+/.test(line)) {
      i = consumeList(i, false);
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(line)) {
      i = consumeList(i, true);
      continue;
    }

    // Paragraph (default)
    const paraLines = [line];
    i++;
    // Gather consecutive non-blank, non-special lines into one paragraph
    while (
      i < lines.length &&
      lines[i].trim() !== "" &&
      !lines[i].startsWith("#") &&
      !lines[i].startsWith("```") &&
      !lines[i].startsWith(">") &&
      !lines[i].trim().startsWith("|") &&
      !/^[-*+]\s+/.test(lines[i]) &&
      !/^\d+\.\s+/.test(lines[i]) &&
      !/^(-{3,}|_{3,}|\*{3,})$/.test(lines[i].trim())
    ) {
      paraLines.push(lines[i]);
      i++;
    }
    out.push(`<p class="md-p">${paraLines.map(l => parseInline(l)).join(" ")}</p>`);
  }

  return out.join("\n");
}

// ─── Frontmatter Card ────────────────────────────────────────────────────────

function FrontmatterCard({ meta }) {
  if (!meta || Object.keys(meta).length === 0) return null;

  return (
    <div className="mb-6 rounded-lg border border-violet-200 bg-gradient-to-br from-violet-50 to-white p-4">
      <div className="flex items-center gap-2 mb-3">
        <FileCode className="h-4 w-4 text-violet-500" />
        <span className="text-xs font-semibold text-violet-600 uppercase tracking-wider">Frontmatter</span>
      </div>
      <div className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
        {Object.entries(meta).map(([key, val]) => (
          <div key={key} className="contents">
            <span className="text-xs font-medium text-slate-500">{key}</span>
            <span className="text-sm text-slate-700">
              {Array.isArray(val) ? (
                <span className="flex flex-wrap gap-1">
                  {val.map((tag, i) => (
                    <span
                      key={i}
                      className="inline-block rounded-full bg-slate-100 px-2 py-0.5 text-[11px] text-slate-600"
                    >
                      {tag}
                    </span>
                  ))}
                </span>
              ) : (
                String(val)
              )}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

// ─── Renderers ───────────────────────────────────────────────────────────────

function MarkdownRenderer({ content }) {
  const { meta, body } = useMemo(() => parseFrontmatter(content), [content]);
  const html = useMemo(() => markdownToHtml(body), [body]);

  return (
    <div className="p-6 max-w-none">
      <FrontmatterCard meta={meta} />
      <div
        className="md-prose"
        dangerouslySetInnerHTML={{ __html: html }}
      />
    </div>
  );
}

function JsonRenderer({ content }) {
  const formatted = useMemo(() => {
    try {
      return JSON.stringify(JSON.parse(content), null, 2);
    } catch {
      return content;
    }
  }, [content]);

  return (
    <div className="p-4">
      <pre className="rounded-lg bg-slate-900 p-4 text-sm font-mono text-emerald-400 overflow-x-auto leading-relaxed">
        {formatted}
      </pre>
    </div>
  );
}

function YamlRenderer({ content }) {
  return (
    <div className="p-4">
      <pre className="rounded-lg bg-slate-900 p-4 text-sm font-mono text-sky-400 overflow-x-auto leading-relaxed">
        {content}
      </pre>
    </div>
  );
}

function CodeRenderer({ content, ext }) {
  return (
    <div className="p-4">
      <div className="rounded-lg bg-slate-900 overflow-hidden">
        <div className="flex items-center gap-2 px-4 py-2 bg-slate-800 border-b border-slate-700">
          <Code className="h-3.5 w-3.5 text-slate-400" />
          <span className="text-[11px] font-mono text-slate-400">{ext}</span>
        </div>
        <pre className="p-4 text-sm font-mono text-slate-300 overflow-x-auto leading-relaxed">
          {content}
        </pre>
      </div>
    </div>
  );
}

function CsvRenderer({ content }) {
  const { headers, rows } = useMemo(() => {
    const lines = content.split("\n").filter((l) => l.trim());
    if (lines.length === 0) return { headers: [], rows: [] };
    const parse = (line) =>
      line.split(",").map((c) => c.trim().replace(/^"|"$/g, ""));
    return {
      headers: parse(lines[0]),
      rows: lines.slice(1).map(parse),
    };
  }, [content]);

  return (
    <div className="p-4">
      <div className="md-table-wrap">
        <table className="md-table">
          <thead>
            <tr>
              {headers.map((h, i) => (
                <th key={i}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, ri) => (
              <tr key={ri}>
                {row.map((cell, ci) => (
                  <td key={ci}>{cell}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function HtmlRenderer({ content }) {
  const srcDoc = useMemo(() => content, [content]);
  return (
    <div className="p-4 h-full">
      <iframe
        srcDoc={srcDoc}
        title="HTML preview"
        className="w-full h-full min-h-[500px] rounded-lg border border-slate-200 bg-white"
        sandbox="allow-scripts"
      />
    </div>
  );
}

function SvgRenderer({ content, filePath }) {
  const [showSource, setShowSource] = useState(false);
  return (
    <div className="p-4 space-y-3">
      <div className="flex items-center gap-2">
        <button
          onClick={() => setShowSource(false)}
          className={clsx(
            "btn text-xs",
            !showSource ? "bg-blue-50 text-blue-700" : "btn-ghost"
          )}
        >
          <Eye className="h-3.5 w-3.5" /> Preview
        </button>
        <button
          onClick={() => setShowSource(true)}
          className={clsx(
            "btn text-xs",
            showSource ? "bg-blue-50 text-blue-700" : "btn-ghost"
          )}
        >
          <Code className="h-3.5 w-3.5" /> Source
        </button>
      </div>
      {showSource ? (
        <pre className="rounded-lg bg-slate-900 p-4 text-sm font-mono text-orange-400 overflow-x-auto leading-relaxed">
          {content}
        </pre>
      ) : (
        <div className="flex items-center justify-center p-8 rounded-lg border border-slate-200 bg-white">
          <div dangerouslySetInnerHTML={{ __html: content }} className="max-w-full max-h-[600px]" />
        </div>
      )}
    </div>
  );
}

function ImageRenderer({ filePath, fileName }) {
  const [zoomed, setZoomed] = useState(false);
  const src = rawUrl(filePath);

  return (
    <>
      <div className="p-6 flex flex-col items-center gap-4">
        <div
          className={clsx(
            "relative rounded-lg border border-slate-200 bg-[repeating-conic-gradient(#f1f5f9_0%_25%,#fff_0%_50%)] bg-[length:20px_20px] overflow-hidden cursor-zoom-in transition-all",
            zoomed ? "max-w-full" : "max-w-2xl"
          )}
          onClick={() => setZoomed(true)}
        >
          <img
            src={src}
            alt={fileName}
            className="max-w-full h-auto"
            loading="lazy"
          />
        </div>
        <div className="flex items-center gap-2 text-xs text-slate-400">
          <Image className="h-3.5 w-3.5" />
          <span>Click to enlarge</span>
          <span className="mx-1">·</span>
          <a
            href={src}
            target="_blank"
            rel="noopener noreferrer"
            className="text-blue-500 hover:text-blue-700 flex items-center gap-1"
          >
            Open original <ExternalLink className="h-3 w-3" />
          </a>
        </div>
      </div>

      {/* Zoom overlay */}
      {zoomed && (
        <div
          className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-8 cursor-zoom-out"
          onClick={() => setZoomed(false)}
        >
          <button
            className="absolute top-4 right-4 text-white/80 hover:text-white p-2"
            onClick={() => setZoomed(false)}
          >
            <X className="h-6 w-6" />
          </button>
          <img
            src={src}
            alt={fileName}
            className="max-w-full max-h-full object-contain rounded-lg shadow-2xl"
          />
        </div>
      )}
    </>
  );
}

function PdfRenderer({ filePath }) {
  const src = rawUrl(filePath);
  return (
    <div className="p-4 h-full">
      <iframe
        src={src}
        title="PDF preview"
        className="w-full rounded-lg border border-slate-200"
        style={{ height: "calc(100% - 32px)", minHeight: "600px" }}
      />
      <div className="mt-2 text-center">
        <a
          href={src}
          target="_blank"
          rel="noopener noreferrer"
          className="text-xs text-blue-500 hover:text-blue-700 inline-flex items-center gap-1"
        >
          Open in new tab <ExternalLink className="h-3 w-3" />
        </a>
      </div>
    </div>
  );
}

function VideoRenderer({ filePath, ext }) {
  const src = rawUrl(filePath);
  const mimeMap = { ".mp4": "video/mp4", ".webm": "video/webm", ".ogv": "video/ogg", ".mov": "video/quicktime" };
  return (
    <div className="p-6 flex flex-col items-center gap-3">
      <div className="rounded-lg overflow-hidden border border-slate-200 bg-black max-w-3xl w-full">
        <video controls className="w-full" preload="metadata">
          <source src={src} type={mimeMap[ext] || "video/mp4"} />
          Your browser does not support the video tag.
        </video>
      </div>
      <div className="flex items-center gap-2 text-xs text-slate-400">
        <Film className="h-3.5 w-3.5" />
        <a
          href={src}
          target="_blank"
          rel="noopener noreferrer"
          className="text-blue-500 hover:text-blue-700 flex items-center gap-1"
        >
          Download <ExternalLink className="h-3 w-3" />
        </a>
      </div>
    </div>
  );
}

function AudioRenderer({ filePath, fileName, ext }) {
  const src = rawUrl(filePath);
  const mimeMap = { ".mp3": "audio/mpeg", ".ogg": "audio/ogg", ".wav": "audio/wav", ".m4a": "audio/mp4", ".flac": "audio/flac" };
  return (
    <div className="p-6 flex flex-col items-center gap-4">
      <div className="flex items-center gap-3 rounded-xl bg-gradient-to-r from-violet-50 to-blue-50 p-6 border border-violet-100 w-full max-w-lg">
        <Music className="h-8 w-8 text-violet-400 shrink-0" />
        <div className="flex-1 min-w-0">
          <p className="text-sm font-medium text-slate-700 truncate">{fileName}</p>
          <audio controls className="w-full mt-2" preload="metadata">
            <source src={src} type={mimeMap[ext] || "audio/mpeg"} />
            Your browser does not support the audio tag.
          </audio>
        </div>
      </div>
    </div>
  );
}

function PlainTextRenderer({ content }) {
  return (
    <pre className="p-4 text-sm font-mono text-slate-700 whitespace-pre-wrap break-words leading-relaxed">
      {content}
    </pre>
  );
}

// ─── Main Router ─────────────────────────────────────────────────────────────

/**
 * @param {Object} props
 * @param {string} props.content    — file content (text), null for binary
 * @param {string} props.ext        — file extension (e.g. ".md")
 * @param {string} props.filePath   — relative path (for raw URL generation)
 * @param {string} props.fileName   — display name
 */
export default function FileContentRenderer({ content, ext, filePath, fileName }) {
  const category = getFileCategory(ext);

  // Binary files — rendered from raw URL, no text content needed
  if (category === "image") {
    return <ImageRenderer filePath={filePath} fileName={fileName} />;
  }
  if (category === "pdf") {
    return <PdfRenderer filePath={filePath} />;
  }
  if (category === "video") {
    return <VideoRenderer filePath={filePath} ext={ext} />;
  }
  if (category === "audio") {
    return <AudioRenderer filePath={filePath} fileName={fileName} ext={ext} />;
  }

  // Text-based files — require content
  if (!content) {
    return (
      <div className="p-8 text-center text-sm text-slate-400">
        No content available
      </div>
    );
  }

  switch (category) {
    case "markdown":
      return <MarkdownRenderer content={content} />;
    case "json":
      return <JsonRenderer content={content} />;
    case "yaml":
      return <YamlRenderer content={content} />;
    case "csv":
      return <CsvRenderer content={content} />;
    case "html":
      return <HtmlRenderer content={content} />;
    case "svg":
      return <SvgRenderer content={content} filePath={filePath} />;
    case "code":
      return <CodeRenderer content={content} ext={ext} />;
    default:
      return <PlainTextRenderer content={content} />;
  }
}

/** Export helper so the parent can skip text fetch for binary files */
export function isBinaryFile(ext) {
  const cat = getFileCategory(ext);
  return cat === "image" || cat === "pdf" || cat === "video" || cat === "audio";
}
