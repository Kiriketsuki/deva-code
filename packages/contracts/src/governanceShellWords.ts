/**
 * Splits a shell line into simple commands of unquoted words for the merge guard. It follows the
 * quoting rules that bash and PowerShell share closely enough for that check: single quotes are
 * literal, double quotes still expand `$(...)` and backticks, and `;`, `&&`, `||`, `|`, `&`,
 * parentheses, and newlines end a command. It is not a full shell parser.
 */
export interface ShellWord {
  /** The word with its quotes removed. */
  readonly text: string;
  /** Part of the word came from quotes or a substitution, so the shell did not split it. */
  readonly quoted: boolean;
}

export interface ShellWords {
  /** Each simple command, as its words. */
  readonly commands: ReadonlyArray<ReadonlyArray<ShellWord>>;
  /** The scripts inside `$(...)` and backtick substitutions, which the shell also runs. */
  readonly substitutions: ReadonlyArray<string>;
}

/** Characters that a backslash outside quotes escapes. Others keep it, as in Windows paths. */
const ESCAPABLE = new Set([" ", "\t", "\n", '"', "'", "\\", "$", "`", ";", "&", "|", "(", ")"]);
const DOUBLE_QUOTE_ESCAPABLE = new Set(['"', "\\", "$", "`"]);

/** The index of the `)` that closes the `$(` before `start`, or -1 when none does. */
function closingParen(text: string, start: number): number {
  let depth = 1;
  let quote: string | null = null;
  for (let index = start; index < text.length; index += 1) {
    const char = text[index]!;
    if (quote !== null) {
      if (char === "\\" && quote === '"') index += 1;
      else if (char === quote) quote = null;
      continue;
    }
    if (char === "\\") index += 1;
    else if (char === "'" || char === '"') quote = char;
    else if (char === "(") depth += 1;
    else if (char === ")" && (depth -= 1) === 0) return index;
  }
  return -1;
}

/** The words of `text`, or undefined when a quote or substitution never closes. */
export function shellWords(text: string): ShellWords | undefined {
  const commands: Array<Array<ShellWord>> = [];
  const substitutions: Array<string> = [];
  let words: Array<ShellWord> = [];
  let word = "";
  let inWord = false;
  let quoted = false;
  const endWord = () => {
    if (inWord) words.push({ text: word, quoted });
    word = "";
    inWord = false;
    quoted = false;
  };
  const endCommand = () => {
    endWord();
    if (words.length > 0) commands.push(words);
    words = [];
  };
  /** Reads a `$(` or backtick substitution at `index` and returns the index after it. */
  const substitution = (index: number): number | undefined => {
    if (text[index] === "`") {
      const end = text.indexOf("`", index + 1);
      if (end === -1) return undefined;
      substitutions.push(text.slice(index + 1, end));
      return end + 1;
    }
    const end = closingParen(text, index + 2);
    if (end === -1) return undefined;
    substitutions.push(text.slice(index + 2, end));
    return end + 1;
  };

  let index = 0;
  while (index < text.length) {
    const char = text[index]!;
    const next = text[index + 1];
    if (char === "`" || (char === "$" && next === "(")) {
      const after = substitution(index);
      if (after === undefined) return undefined;
      inWord = true;
      quoted = true;
      index = after;
    } else if (char === "'") {
      const end = text.indexOf("'", index + 1);
      if (end === -1) return undefined;
      word += text.slice(index + 1, end);
      inWord = true;
      quoted = true;
      index = end + 1;
    } else if (char === '"') {
      inWord = true;
      quoted = true;
      index += 1;
      for (;;) {
        if (index >= text.length) return undefined;
        const inner = text[index]!;
        if (inner === '"') break;
        if (inner === "\\" && DOUBLE_QUOTE_ESCAPABLE.has(text[index + 1] ?? "")) {
          word += text[index + 1];
          index += 2;
        } else if (inner === "`" || (inner === "$" && text[index + 1] === "(")) {
          const after = substitution(index);
          if (after === undefined) return undefined;
          index = after;
        } else {
          word += inner;
          index += 1;
        }
      }
      index += 1;
    } else if (char === "\\" && next !== undefined && ESCAPABLE.has(next)) {
      word += next;
      inWord = true;
      index += 2;
    } else if (char === " " || char === "\t" || char === "\r") {
      endWord();
      index += 1;
    } else if (char === "#" && !inWord) {
      while (index < text.length && text[index] !== "\n") index += 1;
    } else if (char === "&" && (text[index - 1] === ">" || text[index - 1] === "<")) {
      // `2>&1` redirects a stream. It does not end the command.
      word += char;
      inWord = true;
      index += 1;
    } else if ("\n;&|()".includes(char)) {
      endCommand();
      index += (char === "&" || char === "|") && next === char ? 2 : 1;
    } else {
      word += char;
      inWord = true;
      index += 1;
    }
  }
  endCommand();
  return { commands, substitutions };
}
