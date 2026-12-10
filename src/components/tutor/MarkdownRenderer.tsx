"use client";

import React, { useState } from "react";
import ReactMarkdown, { defaultUrlTransform } from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import { Check, Copy } from "lucide-react";
import { cn } from "@/lib/utils";
import { inertMath } from "./inert-math";

/**
 * Normalizes LaTeX delimiters (`\[...\]` -> `$$...$$` and `\(...\)` -> `$...$`)
 * outside fenced code blocks so remark-math + rehype-katex render all equations reliably.
 */
export function normalizeLatexDelimiters(markdown: string): string {
  const segments = markdown.split(/(```[\s\S]*?```|`[^`\n]+`)/g);
  return segments
    .map((segment) => {
      if (segment.startsWith("`")) return segment;
      return segment
        .replace(/\\\[([\s\S]*?)\\\]/g, (_m, inner) => `\n$$${inner}$$\n`)
        .replace(/\\\(([\s\S]*?)\\\)/g, (_m, inner) => `$${inner}$`);
    })
    .join("");
}

/**
 * Lightweight XSS-safe syntax highlighter producing React spans without innerHTML.
 */
function highlightCodeTokens(code: string): React.ReactNode[] {
  const tokenRegex =
    /(#.*$|\/\/.*$|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b(?:def|class|return|if|elif|else|for|while|in|import|from|as|try|except|finally|with|lambda|yield|async|await|const|let|var|function|interface|type|export|default|public|private|protected|static|void|int|float|double|boolean|string|number|true|false|null|None|True|False|SELECT|FROM|WHERE|JOIN|GROUP|BY|ORDER|INSERT|UPDATE|DELETE)\b|\b\d+(?:\.\d+)?\b)/gm;

  const nodes: React.ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = tokenRegex.exec(code)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(code.slice(lastIndex, match.index));
    }
    const token = match[0];
    let colorClass = "text-amber-300"; // numbers
    if (
      token.startsWith("#") ||
      token.startsWith("//") ||
      token.startsWith("/*")
    ) {
      colorClass = "text-slate-400 italic";
    } else if (
      token.startsWith('"') ||
      token.startsWith("'") ||
      token.startsWith("`")
    ) {
      colorClass = "text-emerald-300";
    } else if (!/^\d/.test(token)) {
      colorClass = "text-indigo-300 font-semibold";
    }

    nodes.push(
      <span key={key++} className={colorClass}>
        {token}
      </span>
    );
    lastIndex = match.index + token.length;
  }

  if (lastIndex < code.length) {
    nodes.push(code.slice(lastIndex));
  }
  return nodes;
}

function CodeBlock({
  language,
  code,
}: {
  language: string;
  code: string;
}) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Ignore clipboard permission errors
    }
  };

  return (
    <div className="my-3 overflow-hidden rounded-xl border border-slate-800 bg-slate-950 text-slate-100 shadow-xs">
      <div className="flex items-center justify-between border-b border-slate-800 bg-slate-900/90 px-3.5 py-1.5 text-[11px] text-slate-400">
        <span className="font-mono font-semibold uppercase tracking-wider text-teal-400">
          {language || "code"}
        </span>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium text-slate-300 hover:bg-slate-800 hover:text-white"
          aria-label="Copy code to clipboard"
        >
          {copied ? (
            <>
              <Check className="h-3 w-3 text-emerald-400" />
              <span className="text-emerald-400">Copied</span>
            </>
          ) : (
            <>
              <Copy className="h-3 w-3" />
              <span>Copy</span>
            </>
          )}
        </button>
      </div>
      <pre tabIndex={0} aria-label="Code block" className="overflow-x-auto p-3.5 font-mono text-xs leading-relaxed">
        <code>{highlightCodeTokens(code)}</code>
      </pre>
    </div>
  );
}

/**
 * Secure, XSS-safe Markdown + GFM + KaTeX renderer for AI Learning Tutor responses.
 * Renders directly to React VDOM elements (never parses raw HTML strings).
 */
export function MarkdownRenderer({
  content,
  className,
}: {
  content: string;
  className?: string;
}) {
  const prepared = normalizeLatexDelimiters(content);

  return (
    <div
      className={cn(
        "tutor-markdown min-w-0 max-w-full space-y-2.5 text-sm leading-relaxed text-slate-800 dark:text-slate-100",
        className
      )}
    >
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[[rehypeKatex, { trust: false }], inertMath]}
        skipHtml
        urlTransform={(url) => {
          const safe = defaultUrlTransform(url);
          if (
            safe.startsWith("http://") ||
            safe.startsWith("https://") ||
            safe.startsWith("mailto:") ||
            safe.startsWith("#") ||
            (safe.startsWith("/") && !safe.startsWith("//") && !safe.includes("\\"))
          ) {
            return safe;
          }
          return "";
        }}
        components={{
          img: ({ src, alt }) => typeof src === "string" && src ? (
            <a href={src} target="_blank" rel="noopener noreferrer" className="underline">
              {alt || "Open image"}
            </a>
          ) : <span>{alt}</span>,
          h1: ({ children }) => (
            <h3 className="mt-4 mb-1.5 text-base font-bold text-slate-900 dark:text-white">
              {children}
            </h3>
          ),
          h2: ({ children }) => (
            <h4 className="mt-3.5 mb-1.5 text-sm font-bold text-slate-900 dark:text-white">
              {children}
            </h4>
          ),
          h3: ({ children }) => (
            <h5 className="mt-3 mb-1 text-sm font-semibold text-indigo-700 dark:text-indigo-300">
              {children}
            </h5>
          ),
          p: ({ children }) => (
            <p className="leading-relaxed text-slate-800 dark:text-slate-200">
              {children}
            </p>
          ),
          strong: ({ children }) => (
            <strong className="font-semibold text-slate-950 dark:text-white">
              {children}
            </strong>
          ),
          em: ({ children }) => <em className="italic">{children}</em>,
          ul: ({ children }) => (
            <ul className="my-2 ml-5 list-disc space-y-1 text-slate-800 dark:text-slate-200">
              {children}
            </ul>
          ),
          ol: ({ children }) => (
            <ol className="my-2 ml-5 list-decimal space-y-1 text-slate-800 dark:text-slate-200">
              {children}
            </ol>
          ),
          li: ({ children }) => <li className="leading-relaxed">{children}</li>,
          blockquote: ({ children }) => (
            <blockquote className="my-2.5 rounded-r-lg border-l-4 border-indigo-500 bg-indigo-50/60 py-2 pr-3 pl-3.5 text-xs italic text-slate-700 dark:bg-indigo-950/40 dark:text-slate-300">
              {children}
            </blockquote>
          ),
          table: ({ children }) => (
            <div role="region" aria-label="Table" tabIndex={0} className="my-3 max-w-full overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-700">
              <table className="min-w-full divide-y divide-slate-200 text-xs dark:divide-slate-700">
                {children}
              </table>
            </div>
          ),
          thead: ({ children }) => (
            <thead className="bg-slate-100 dark:bg-slate-800/80">{children}</thead>
          ),
          th: ({ children }) => (
            <th className="px-3 py-2 text-left font-semibold text-slate-900 dark:text-white">
              {children}
            </th>
          ),
          td: ({ children }) => (
            <td className="border-t border-slate-200 px-3 py-2 text-slate-700 dark:border-slate-800 dark:text-slate-300">
              {children}
            </td>
          ),
          a: ({ href, children }) => (
            <a
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              className="font-medium text-indigo-600 underline underline-offset-2 hover:text-indigo-500 dark:text-indigo-400"
            >
              {children}
            </a>
          ),
          code: ({ className: codeClass, children, ...props }) => {
            const rawText = String(children).replace(/\n$/, "");
            const langMatch = /language-([\w+-]+)/.exec(codeClass || "");
            const isBlock = Boolean(langMatch) || rawText.includes("\n");

            if (isBlock) {
              return (
                <CodeBlock
                  language={langMatch?.[1] ?? ""}
                  code={rawText}
                />
              );
            }

            return (
              <code
                className="rounded bg-slate-200/80 px-1.5 py-0.5 font-mono text-[12px] font-medium text-indigo-800 dark:bg-slate-800 dark:text-indigo-300"
                {...props}
              >
                {children}
              </code>
            );
          },
          pre: ({ children }) => <>{children}</>,
        }}
      >
        {prepared}
      </ReactMarkdown>
    </div>
  );
}
