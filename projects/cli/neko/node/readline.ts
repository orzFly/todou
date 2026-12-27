// node:readline for the neko build: `createInterface(…).question()` and
// `close()`, which is how the CLI asks a yes/no question or reads a pasted
// token.
//
// On a terminal Node's readline puts the input into raw mode and echoes what
// is typed itself, so a muted output is what hides a token. The same happens
// here: raw mode, printable characters echoed to `output`, backspace, and
// Enter to finish. Off a terminal, a line is read as it arrives.
//
// What ends a question without an answer is told as Node tells it. At the end
// of the input, a line that was not ended comes as `line`, and `close` follows.
// Ctrl-D on an empty line is a `close`, and so is Ctrl-C where nothing listens
// for `SIGINT`.

type Readable = {
  read(): Promise<Uint8Array | null>;
  setRawMode?: (enable: boolean) => unknown;
  isTTY?: boolean;
};
type Writable = { write(chunk: string): unknown };
type Events = {
  line: (line: string) => void;
  close: () => void;
  SIGINT: () => void;
};

class Interface {
  readonly #input: Readable;
  readonly #output: Writable | undefined;
  readonly #terminal: boolean;
  readonly #once: { [E in keyof Events]: Events[E][] } = {
    line: [],
    close: [],
    SIGINT: [],
  };
  #pending = "";
  #closed = false;

  constructor(options: {
    input: Readable;
    output?: Writable;
    terminal?: boolean;
  }) {
    this.#input = options.input;
    this.#output = options.output;
    this.#terminal = options.terminal ?? Boolean(options.input.isTTY);
  }

  once<E extends keyof Events>(event: E, listener: Events[E]): this {
    this.#once[event].push(listener);
    return this;
  }

  question(query: string, callback: (answer: string) => void): void {
    this.#output?.write(query);
    void (this.#terminal ? this.#readRaw() : this.#readLine()).then((line) => {
      if (line !== null) {
        callback(line);
        return;
      }
      const rest = this.#pending;
      this.#pending = "";
      if (rest !== "") for (const tell of this.#once.line.splice(0)) tell(rest);
      this.close();
    });
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    for (const tell of this.#once.close.splice(0)) tell();
  }

  /** The next line, or null when the input is over without one. */
  async #readLine(): Promise<string | null> {
    for (;;) {
      const newline = this.#pending.indexOf("\n");
      if (newline !== -1) {
        const line = this.#pending.slice(0, newline).replace(/\r$/, "");
        this.#pending = this.#pending.slice(newline + 1);
        return line;
      }
      const chunk = this.#closed ? null : await this.#input.read();
      if (chunk === null) return null;
      this.#pending += new TextDecoder().decode(chunk);
    }
  }

  /** The same from a terminal, or null when Ctrl-C or Ctrl-D ended it. */
  async #readRaw(): Promise<string | null> {
    this.#input.setRawMode?.(true);
    let line = "";
    try {
      for (;;) {
        const chunk = await this.#input.read();
        if (chunk === null) {
          this.#pending = line;
          return null;
        }
        for (const char of new TextDecoder().decode(chunk)) {
          if (char === "\r" || char === "\n") {
            this.#output?.write("\r\n");
            return line;
          }
          if (char === "\u0003") {
            this.#input.setRawMode?.(false);
            for (const tell of this.#once.SIGINT.splice(0)) tell();
            return null;
          }
          if (char === "\u0004" && line === "") return null;
          if (char === "\u007f" || char === "\b") {
            if (line.length > 0) {
              line = [...line].slice(0, -1).join("");
              this.#output?.write("\b \b");
            }
            continue;
          }
          if (char < " ") continue;
          line += char;
          this.#output?.write(char);
        }
      }
    } finally {
      this.#input.setRawMode?.(false);
    }
  }
}

export function createInterface(options: {
  input: Readable;
  output?: Writable;
  terminal?: boolean;
}): Interface {
  return new Interface(options);
}
