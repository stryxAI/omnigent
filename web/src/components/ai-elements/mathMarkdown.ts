// Optional 1–3 space indent + a fence run, per CommonMark. Matching the full
// run (not just the first three chars) also keeps a ````-fenced block from
// leaking its fourth backtick into inline-code tracking.
const FENCE_RE = /^ {0,3}(`{3,}|~{3,})/;

const LATEX_COMMAND_RE = /\\[A-Za-z]+/;
const SUB_SUP_BRACE_RE = /[_^{}]/;
const SHELL_VAR_RE = /^[A-Z_][A-Z0-9_]*$/;
const BRACED_SHELL_VAR_RE = /^\{[A-Z_][A-Z0-9_]*\}$/;
const MATH_OPERATOR_RE = /[=<>+\-*±×÷≤≥≈≠∞∑∫√∂∇]/;
const NUMERIC_RANGE_RE = /^\d[\d.,\s]*(?:[-–—/]\s*\d[\d.,\s]*)+$/;
const SINGLE_VAR_OR_CALL_RE = /^[A-Za-z](?:\([A-Za-z0-9,\s]+\))?$/;
const INLINE_MATH_MAX_CHARS = 500;

function isPlausibleInlineMath(inner: string): boolean {
  if (!inner || inner.length > INLINE_MATH_MAX_CHARS) return false;
  if (BRACED_SHELL_VAR_RE.test(inner)) return false;
  if (LATEX_COMMAND_RE.test(inner)) return true;
  if (SUB_SUP_BRACE_RE.test(inner) && !SHELL_VAR_RE.test(inner)) return true;
  if (MATH_OPERATOR_RE.test(inner) && !NUMERIC_RANGE_RE.test(inner)) return true;
  if (SINGLE_VAR_OR_CALL_RE.test(inner)) return true;
  return false;
}

/**
 * Try to match a single-dollar inline LaTeX span starting at `openIndex`.
 * Returns the index of the closing `$`, or `-1` when the `$` looks like prose
 * (currency like `$5 or $10`, rates like `$/PR`, shell variables like `$HOME`).
 */
function findInlineDollarMathEnd(text: string, openIndex: number): number {
  if (openIndex > 0 && /[A-Za-z0-9$]/.test(text[openIndex - 1])) return -1;
  const first = text[openIndex + 1];
  if (!first || /\s/.test(first) || first === "$" || first === "/") return -1;

  for (let j = openIndex + 1; j < text.length; j += 1) {
    const ch = text[j];
    if (ch === "\n" || ch === "\r" || ch === "`") return -1;
    if (ch === "\\" && j + 1 < text.length) {
      j += 1;
      continue;
    }
    if (ch === "$") {
      if (text[j + 1] === "$") return -1;
      // Pandoc closing-delimiter rules: closing `$` cannot be preceded by
      // whitespace (blocks "$5 or $10", "$LLM_API_KEY or $OTHER", "$/PR vs $/s")
      // and cannot be followed by a digit (blocks "$5-$10", "$100/$200").
      if (/\s/.test(text[j - 1])) return -1;
      if (j + 1 < text.length && /\d/.test(text[j + 1])) return -1;
      const inner = text.slice(openIndex + 1, j);
      return isPlausibleInlineMath(inner) ? j : -1;
    }
  }
  return -1;
}

/**
 * LLMs emit TeX delimiters (`\(...\)`, `\[...\]`) as well as single-dollar
 * inline math (`$R = 1\text{ km}$`, `$\sigma_R$`), while Streamdown runs
 * remark-math with `singleDollarTextMath: false` so bare prose dollars stay
 * prose. Convert explicit TeX delimiters and safe single-dollar inline math
 * spans to `$$`, only where doing so is safe:
 *
 * - Not inside fenced or inline code, so code examples stay verbatim.
 * - Not inside an already `$$`-delimited math span, so a LaTeX line break
 *   (`\\[1em]`) inside `$$\begin{aligned}…\end{aligned}$$` isn't mistaken for a
 *   display-math opener and turned into `\$$1em]`.
 * - A literal `\\` or `\$` is copied verbatim so its trailing `\[`/`\(` isn't
 *   read as an explicit delimiter and an escaped dollar isn't re-toggled.
 * - Prose dollars (`$5 or $10`, `$/PR versus $/session`, `$LLM_API_KEY`,
 *   `${VAR}`) fail the Pandoc delimiter + math-content checks and stay verbatim.
 *
 * `$$…$$` inside a paragraph stays inline math, so a converted `\(x\)` or `$x$`
 * reads as inline math and only a `$$` opening its own line renders as a display block.
 */
export function normalizeExplicitMathDelimiters(text: string): string {
  let result = "";
  // The marker (`` ``` `` / `~~~` run) that opened the current fenced block, or
  // "" when outside a fence. CommonMark closes a fence only with the same char
  // and a run at least as long, so a stray `~~~` inside a ``` block stays code.
  let openFence = "";
  // Length of the backtick run that opened the current inline-code span, or 0
  // when not in inline code. Tracking the run length lets a ``…`` span close
  // only on a matching-length run, so single backticks inside it don't leak.
  let inlineCodeTicks = 0;
  // Inside a pre-existing `$$…$$` span (toggled on each run of 2+ `$`).
  let inMath = false;

  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    const atLineStart = i === 0 || text[i - 1] === "\n";

    if (!inlineCodeTicks && atLineStart) {
      const fence = text.slice(i).match(FENCE_RE);
      if (fence) {
        const marker = fence[1];
        if (!openFence) {
          openFence = marker;
        } else if (marker[0] === openFence[0] && marker.length >= openFence.length) {
          openFence = "";
        }
        result += fence[0];
        i += fence[0].length - 1;
        continue;
      }
    }
    if (openFence) {
      result += char;
      continue;
    }

    if (char === "`") {
      let run = 1;
      while (text[i + run] === "`") run += 1;
      if (inlineCodeTicks === 0) {
        inlineCodeTicks = run;
      } else if (run === inlineCodeTicks) {
        inlineCodeTicks = 0;
      }
      result += text.slice(i, i + run);
      i += run - 1;
      continue;
    }
    if (inlineCodeTicks) {
      result += char;
      continue;
    }

    if (char === "\\" && (text[i + 1] === "\\" || text[i + 1] === "$")) {
      result += text.slice(i, i + 2);
      i += 1;
      continue;
    }

    if (char === "$") {
      let run = 1;
      while (text[i + run] === "$") run += 1;
      if (run > 1) {
        inMath = !inMath;
        result += text.slice(i, i + run);
        i += run - 1;
        continue;
      }
      if (!inMath) {
        const closeIndex = findInlineDollarMathEnd(text, i);
        if (closeIndex !== -1) {
          result += `$$${text.slice(i + 1, closeIndex)}$$`;
          i = closeIndex;
          continue;
        }
      }
      // A lone prose `$` stays literal and leaves the math-span state alone:
      // "$5 … $10" must not swallow the text in between, and a `\(x\)` after it
      // still converts.
      result += char;
      continue;
    }

    if (!inMath) {
      const pair = text.slice(i, i + 2);
      if (pair === "\\(" || pair === "\\)" || pair === "\\[" || pair === "\\]") {
        result += "$$";
        i += 1;
        continue;
      }
    }

    result += char;
  }

  return result;
}
