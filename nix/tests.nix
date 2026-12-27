# Acceptance tests for both packages, mirrored into the root flake's `checks`.
# None of them needs network access, which the build sandbox does not have.
{ lib, runCommand, common, version }:

{
  cjs = { todou-cli-cjs }:
    let
      bundle = "${todou-cli-cjs}/lib/todou/todou.cjs";
    in
    {
      version-string = runCommand "todou-cli-cjs-test-version" { } ''
        export HOME="$PWD/home" && mkdir -p "$HOME"
        got=$(${common.nodejs}/bin/node ${bundle} --version)
        if [ "$got" != "${version}" ]; then
          echo "todou.cjs printed '$got', want '${version}'" >&2
          exit 1
        fi
        touch $out
      '';

      # The version test above invokes `node <file>`, which never consults the
      # shebang, so only this one notices dontPatchShebangs going missing.
      shebang-intact = runCommand "todou-cli-cjs-test-shebang" { } ''
        got=$(head -1 ${bundle})
        if [ "$got" != '#!/usr/bin/env node' ]; then
          echo "first line is '$got', want '#!/usr/bin/env node'" >&2
          exit 1
        fi
        touch $out
      '';

      # pele reaches the bundle only behind a lazy import that nothing runs
      # until a body holds a diagram, so no other check here would notice it
      # missing or failing to load.
      mermaid-smoke = runCommand "todou-cli-cjs-test-mermaid" { } ''
        export HOME="$PWD/home" && mkdir -p "$HOME"
        ${common.nodejs}/bin/node ${../scripts/mermaid-bundle-smoke.mjs} ${bundle}
        touch $out
      '';
    };

  cli = { todou-cli, todou-cli-cjs, openssl, nginxMainline, python3 }:
    let
      todou = "${todou-cli}/bin/todou";
    in
    {
      version-string = runCommand "todou-cli-test-version" { } ''
        export HOME="$PWD/home" && mkdir -p "$HOME"
        got=$(${todou} --version)
        if [ "$got" != "${version}" ]; then
          echo "todou printed '$got', want '${version}'" >&2
          exit 1
        fi
        touch $out
      '';

      # HOME is a fresh directory rather than unset: with no HOME, homedir()
      # falls back to the real home from /etc/passwd and reads real config.
      # Only the `server:` line is asserted, because `config show` also prints a
      # git remote whose value differs between the sandbox and a checkout.
      passed-vars = runCommand "todou-cli-test-passed-vars" { } ''
        export HOME="$PWD/home" && mkdir -p "$HOME"
        export TODOU_SERVER=https://example.invalid
        ${todou} config show > shown.txt
        if ! grep -qE '^ *server: https://example\.invalid \(TODOU_SERVER\)$' shown.txt; then
          echo "config show did not report TODOU_SERVER as the source:" >&2
          cat shown.txt >&2
          exit 1
        fi
        touch $out
      '';

      # The same diagram check under QuickJS rather than node: pele has to run
      # there as well, and the source run and unit tests never reach it.
      mermaid-smoke = runCommand "todou-cli-test-mermaid" { } ''
        export HOME="$PWD/home" && mkdir -p "$HOME"
        ${common.nodejs}/bin/node ${../scripts/mermaid-bundle-smoke.mjs} ${todou}
        touch $out
      '';

      # The runtime's own command line keeps a home in ~/.neko and creates it on
      # every start. What it compiles must leave nothing behind (T-792).
      no-neko-home = runCommand "todou-cli-test-no-neko-home" { } ''
        export HOME="$PWD/home" && mkdir -p "$HOME"
        ${todou} --version > /dev/null
        ${todou} config show > /dev/null
        if [ -e "$HOME/.neko" ]; then
          echo "todou created $HOME/.neko" >&2
          exit 1
        fi
        touch $out
      '';

      # A program can be started with stdin, stdout or stderr closed (T-1125).
      # Node opens /dev/null in their place, and the executable has to do as the
      # bundle does: say the same on the streams that are left, and end.
      closed-streams = runCommand "todou-cli-test-closed-streams" { } ''
        export HOME="$PWD/home" && mkdir -p "$HOME"
        # stdenv sets it to /no-cert-file.crt.
        unset SSL_CERT_FILE

        cat > run.mjs <<'EOF'
        import { spawn } from "node:child_process";
        import { mkdtempSync, readFileSync } from "node:fs";
        import { createServer } from "node:http";
        const [executable, bundle] = process.argv.slice(2);
        const fail = (what, got) => {
          console.error("FAIL: " + what + ": " + JSON.stringify(got));
          process.exitCode = 1;
        };

        const answers = {
          "/api/me": { id: 1, login: "user", display_name: "User", kind: "human" },
          "/api/projects": [{ id: 1, slug: "x", name: "X", viewer_role: "admin", viewer_is_member: true }],
          "/api/projects/x/references/config": { format: { prefix: null, history: [] }, autolinks: [] },
          "/api/projects/x/activity": { items: [], next_cursor: "3:a.1.1", has_more: false },
        };
        const server = createServer(async (req, res) => {
          let body = "";
          for await (const chunk of req) body += chunk;
          const { pathname } = new URL(req.url, "http://localhost");
          if (pathname === "/api/events") {
            res.writeHead(200, { "content-type": "text/event-stream" });
            return res.write("event: hello\ndata: {}\n\n");
          }
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify(answers[pathname] ?? { received: body }));
        });
        await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
        const origin = "http://127.0.0.1:" + server.address().port;

        /** What a command says, and how it ends, with those descriptors closed. */
        const run = async (command, args, closed) => {
          const dir = mkdtempSync("run-");
          const redirect = ["< " + dir + "/../in.txt", "> " + dir + "/out", "2> " + dir + "/err"];
          for (const fd of closed) redirect[fd] = ["<&-", ">&-", "2>&-"][fd];
          const child = spawn("bash", ["-c", '"$@" ' + redirect.join(" "), "-", ...command, ...args], {
            env: { ...process.env, TODOU_SERVER: origin, TODOU_TOKEN: "todou_pat_fallback", TMPDIR: dir },
            stdio: "ignore",
            timeout: 20000,
          });
          const code = await new Promise((resolve) => child.on("close", (code, signal) => resolve(signal ?? code)));
          const said = (fd, name) => (closed.includes(fd) ? "" : readFileSync(dir + "/" + name, "utf8"));
          return { code, out: said(1, "out"), err: said(2, "err") };
        };

        // What each prints with every stream open, so that no case compares nothing.
        const commands = {
          "one that only prints": [["--version"], /\d\.\d/],
          "one that fails": [["nope"], /unknown command 'nope'/],
          "one that reads stdin": [["api", "POST", "/thing", "--body", "-"], /"received": "\{\}"/],
          "one that asks": [["comment", "delete", "1", "1", "-p", "x"], /without a confirmation/],
          "one that waits": [["watch", "-p", "x", "--timeout", "1"], /no new activity within 1s/],
        };
        const sets = [[], [0], [1], [2], [0, 1], [0, 2], [1, 2], [0, 1, 2]];
        await Promise.all(
          Object.entries(commands).map(async ([what, [args, says]]) => {
            for (const closed of sets) {
              const got = await run([executable], args, closed);
              const want = await run([process.execPath, bundle], args, closed);
              if (JSON.stringify(got) !== JSON.stringify(want)) {
                fail(what + ", without " + (closed.join(" and ") || "nothing"), { got, want });
              }
              if (closed.length === 0 && !says.test(want.out + want.err)) fail(what, want);
            }
          }),
        );
        // A prompt that cannot be answered says so, in both (T-1125, T-1132).
        for (const command of [[executable], [process.execPath, bundle]]) {
          for (const closed of [[0], [0, 1]]) {
            const got = await run(command, ["login", origin, "--manual"], closed);
            if (got.code !== 1 || !got.err.includes("no token given")) {
              fail(command.at(-1) + " asks without " + closed.join(" and "), got);
            }
          }
        }
        process.exit();
        EOF
        echo '{}' > in.txt
        ${common.nodejs}/bin/node run.mjs ${todou} ${todou-cli-cjs}/lib/todou/todou.cjs
        touch $out
      '';

      # The executable trusts a private CA from NODE_EXTRA_CA_CERTS or
      # DENO_CERT on top of its built-in roots, and from SSL_CERT_FILE in place
      # of them, and a file it cannot use does not cost it the rest (T-999).
      # Two test CAs made here each issue a localhost certificate to a stub
      # server, and A issues a third stub one that has expired. A request in a
      # stub's log is what shows the handshake passed: whoami sends exactly
      # one, and the 401 it gets back does not matter. Every case runs even
      # after one fails, so a runtime without the CA patches shows each case it
      # breaks. It also checks that `upgrade --check` reports an untrusted
      # server on that server's own line (T-1009), and that a certificate
      # failing several checks at once has every one of them reported, with
      # the hint when the untrusted CA is among them (T-1011).
      private-ca = runCommand "todou-cli-test-private-ca" { nativeBuildInputs = [ openssl ]; } ''
        export HOME="$PWD/home" && mkdir -p "$HOME"
        # stdenv sets it to /no-cert-file.crt.
        unset SSL_CERT_FILE

        for n in A B; do
          openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes \
            -keyout $n-ca.key -out $n-ca.pem -days 2 -subj "/CN=todou test CA $n" \
            -addext basicConstraints=critical,CA:TRUE \
            -addext keyUsage=critical,keyCertSign,cRLSign
          openssl req -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes \
            -keyout $n-server.key -out $n-server.csr -subj /CN=localhost
          printf 'subjectAltName=DNS:localhost\nextendedKeyUsage=serverAuth\n' > $n-ext.cnf
          openssl x509 -req -in $n-server.csr -CA $n-ca.pem -CAkey $n-ca.key \
            -set_serial 1 -days 2 -extfile $n-ext.cnf -out $n-server.pem
        done
        # C: a localhost certificate from CA A that expired in 2020.
        openssl req -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes \
          -keyout C-server.key -out C-server.csr -subj /CN=localhost
        openssl x509 -req -in C-server.csr -CA A-ca.pem -CAkey A-ca.key \
          -set_serial 2 -not_before 20200101000000Z -not_after 20200102000000Z \
          -extfile A-ext.cnf -out C-server.pem
        # Well-formed PEM around bytes that are no certificate.
        printf -- '-----BEGIN CERTIFICATE-----\nTUlJQm9ndXM=\n-----END CERTIFICATE-----\n' > bad-block.pem
        cat A-ca.pem bad-block.pem > A-plus-bad.pem

        # No address, so that `localhost` connects whichever family it
        # resolves to.
        cat > stub.mjs <<'EOF'
        import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
        import { createServer } from "node:https";
        const ports = [];
        for (const name of ["A", "B", "C"]) {
          const options = {
            key: readFileSync(name + "-server.key"),
            cert: readFileSync(name + "-server.pem"),
          };
          const server = createServer(options, (req, res) => {
            appendFileSync("requests.log", name + " " + req.url + "\n");
            res.writeHead(401, { "content-type": "application/json" });
            res.end(JSON.stringify({ error: { code: "unauthorized", message: "stub" } }));
          });
          await new Promise((resolve) => server.listen(0, resolve));
          ports.push(server.address().port);
        }
        writeFileSync("ports.txt", ports.join(" ") + "\n");
        EOF
        ${common.nodejs}/bin/node stub.mjs &
        stub=$!
        trap 'kill $stub' EXIT
        for _ in $(seq 1 100); do
          [ -s ports.txt ] && break
          sleep 0.1
        done
        read -r portA portB portC < ports.txt

        # reach A|B [VAR=value ...]: whoami against that stub with only these
        # CA variables set; succeeds when the stub logged the request.
        reach() {
          target=$1
          shift
          if [ "$target" = A ]; then port=$portA; else port=$portB; fi
          : > requests.log
          status=0
          env "$@" TODOU_TOKEN=todou_pat_fallback \
            ${todou} whoami --server "https://localhost:$port" > /dev/null 2> stderr.txt \
            || status=$?
          grep -q "^$target " requests.log
        }

        failed=0
        fail() {
          echo "FAIL: $1" >&2
          sed 's/^/  stderr: /' stderr.txt >&2
          sed 's/^/  stub: /' requests.log >&2
          failed=1
        }

        if reach A; then fail "unset: A reached without its CA"; fi
        if [ "$(wc -l < stderr.txt)" != 2 ] \
          || ! head -n 1 stderr.txt | grep -q '^error: cannot reach .* not correctly signed by the trusted CA$' \
          || [ "$(sed -n 2p stderr.txt)" != "hint: to trust a private CA, set NODE_EXTRA_CA_CERTS to its PEM file" ]; then
          fail "unset: stderr is not the untrusted-chain error and its hint, alone"
        fi

        # 127.0.0.1 is not a name on A's certificate, so it fails one check more.
        for host in localhost 127.0.0.1; do
          ${todou} upgrade --check --from server --server "https://$host:$portA" \
            > check.txt 2> stderr.txt || true
          if [ "$(wc -l < check.txt)" != 4 ] \
            || ! grep -qx "server   - (unreachable (Network request failed: The certificate .*))  https://$host:$portA" check.txt; then
            fail "upgrade --check $host: the server is not reported on one line of its own"
            sed 's/^/  stdout: /' check.txt >&2
          fi
          if [ "$host" = 127.0.0.1 ] \
            && ! grep -q 'expected CN; The certificate is not correctly signed' check.txt; then
            fail "upgrade --check $host: the two failed checks are not joined on one line"
            sed 's/^/  stdout: /' check.txt >&2
          fi
        done

        reach A NODE_EXTRA_CA_CERTS="$PWD/A-ca.pem" \
          || fail "NODE_EXTRA_CA_CERTS=A: A not reached"

        # Relative, which resolves against the working directory.
        reach A DENO_CERT=A-ca.pem \
          || fail "DENO_CERT=A: A not reached"

        reach A NODE_EXTRA_CA_CERTS="$PWD/A-ca.pem" DENO_CERT="$PWD/B-ca.pem" \
          || fail "NODE_EXTRA_CA_CERTS=A DENO_CERT=B: A not reached"
        reach B NODE_EXTRA_CA_CERTS="$PWD/A-ca.pem" DENO_CERT="$PWD/B-ca.pem" \
          || fail "NODE_EXTRA_CA_CERTS=A DENO_CERT=B: B not reached"

        reach A SSL_CERT_FILE="$PWD/A-ca.pem" \
          || fail "SSL_CERT_FILE=A: A not reached"

        reach A SSL_CERT_FILE="$PWD/B-ca.pem" NODE_EXTRA_CA_CERTS="$PWD/A-ca.pem" \
          || fail "SSL_CERT_FILE=B NODE_EXTRA_CA_CERTS=A: A not reached"
        reach B SSL_CERT_FILE="$PWD/B-ca.pem" NODE_EXTRA_CA_CERTS="$PWD/A-ca.pem" \
          || fail "SSL_CERT_FILE=B NODE_EXTRA_CA_CERTS=A: B not reached"

        if reach A NODE_EXTRA_CA_CERTS="$PWD/missing.pem"; then
          fail "NODE_EXTRA_CA_CERTS=<missing>: A reached"
        fi
        if [ "$status" != 1 ] || ! grep -q 'not correctly signed' stderr.txt; then
          fail "NODE_EXTRA_CA_CERTS=<missing>: exit $status, not the CLI's certificate error"
        fi
        grep -q '^warning: ignoring NODE_EXTRA_CA_CERTS ' stderr.txt \
          || fail "NODE_EXTRA_CA_CERTS=<missing>: no warning"

        reach A SSL_CERT_FILE="$PWD/A-ca.pem" NODE_EXTRA_CA_CERTS="$PWD/A-ca.key" \
          || fail "SSL_CERT_FILE=A NODE_EXTRA_CA_CERTS=<key>: A not reached"
        grep -q '^warning: ignoring NODE_EXTRA_CA_CERTS ' stderr.txt \
          || fail "SSL_CERT_FILE=A NODE_EXTRA_CA_CERTS=<key>: no warning"

        reach B SSL_CERT_FILE="$PWD/A-plus-bad.pem" NODE_EXTRA_CA_CERTS="$PWD/B-ca.pem" \
          || fail "SSL_CERT_FILE=<A + bad> NODE_EXTRA_CA_CERTS=B: B not reached"
        grep -q '^warning: ignoring CA bundle ' stderr.txt \
          || fail "SSL_CERT_FILE=<A + bad> NODE_EXTRA_CA_CERTS=B: no warning"
        if reach A SSL_CERT_FILE="$PWD/A-plus-bad.pem" NODE_EXTRA_CA_CERTS="$PWD/B-ca.pem"; then
          fail "SSL_CERT_FILE=<A + bad> NODE_EXTRA_CA_CERTS=B: A reached through an ignored bundle"
        fi
        grep -q 'not correctly signed' stderr.txt \
          || fail "SSL_CERT_FILE=<A + bad> NODE_EXTRA_CA_CERTS=B: A failed, but not on its certificate"

        # Certificates failing several checks at once (T-1011). 127.0.0.1 is not
        # the name on A's or C's certificate, and C's expired in 2020. Every
        # failed check is named, and the hint follows when the untrusted CA is one
        # of them.
        # several LABEL PORT [VAR=value ...]: whoami at 127.0.0.1:PORT has to exit
        # 1 with exactly expected.txt on stderr.
        several() {
          label=$1
          port=$2
          shift 2
          : > requests.log
          status=0
          env "$@" TODOU_TOKEN=todou_pat_fallback \
            ${todou} whoami --server "https://127.0.0.1:$port" > /dev/null 2> stderr.txt \
            || status=$?
          if [ "$status" != 1 ] || ! cmp -s expected.txt stderr.txt; then
            fail "$label: exit $status, or stderr is not what was expected"
            sed 's/^/  expected: /' expected.txt >&2
          fi
        }

        cat > expected.txt <<EOF
        error: cannot reach https://127.0.0.1:$portA — Network request failed: The certificate Common Name (CN) does not match with the expected CN; The certificate is not correctly signed by the trusted CA
        hint: to trust a private CA, set NODE_EXTRA_CA_CERTS to its PEM file
        EOF
        several "127.0.0.1:A" "$portA"

        cat > expected.txt <<EOF
        error: cannot reach https://127.0.0.1:$portC — Network request failed: The certificate validity has expired; The certificate Common Name (CN) does not match with the expected CN; The certificate is not correctly signed by the trusted CA
        hint: to trust a private CA, set NODE_EXTRA_CA_CERTS to its PEM file
        EOF
        several "127.0.0.1:C" "$portC"

        cat > expected.txt <<EOF
        error: cannot reach https://127.0.0.1:$portC — Network request failed: The certificate validity has expired; The certificate Common Name (CN) does not match with the expected CN
        EOF
        several "127.0.0.1:C NODE_EXTRA_CA_CERTS=A" "$portC" NODE_EXTRA_CA_CERTS="$PWD/A-ca.pem"

        ${todou} upgrade --check --from server --server "https://127.0.0.1:$portC" \
          > check.txt 2> stderr.txt || true
        if ! grep -qF 'signed by the trusted CA))' check.txt; then
          fail "upgrade --check 127.0.0.1:C: the server's reason is cut short"
          sed 's/^/  stdout: /' check.txt >&2
        fi

        [ "$failed" = 0 ]
        touch $out
      '';

      # Redirects between two servers, as the receiving one sees them (T-1045).
      # The unit tests run on Node, whose fetch sits under the same code but
      # keeps its connections differently.
      redirects = runCommand "todou-cli-test-redirects" { nativeBuildInputs = [ openssl ]; } ''
        export HOME="$PWD/home" && mkdir -p "$HOME"
        # stdenv sets it to /no-cert-file.crt.
        unset SSL_CERT_FILE

        openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes \
          -keyout key.pem -out cert.pem -days 2 -subj /CN=localhost \
          -addext subjectAltName=DNS:localhost,IP:127.0.0.1

        # Card N's attachment is stored where the Nth target says. Card 9 has
        # moved. Every request is logged with the names of the headers that say
        # who sent it.
        cat > stub.mjs <<'EOF'
        import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
        import { createServer } from "node:http";
        import { createServer as createSecureServer } from "node:https";
        const tls = { key: readFileSync("key.pem"), cert: readFileSync("cert.pem") };
        const targets = [];
        const answer = (name) => (req, res) => {
          const who = Object.keys(req.headers)
            .filter((header) => header === "authorization" || header.startsWith("x-todou-"))
            .sort();
          appendFileSync("requests.log", [name, req.method, req.url, ...who].join(" ") + "\n");
          const json = (body) => {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify(body));
          };
          const go = (status, location) => {
            res.writeHead(status, { location });
            res.end("moved");
          };
          const url = new URL(req.url, "http://stub");
          const card = Number(url.searchParams.get("issue_number"));
          const id = /\/attachments\/(\d)\/download$/.exec(url.pathname)?.[1];
          if (id !== undefined) go(302, targets[id] + "?signature=a%2Fb");
          else if (url.pathname.startsWith("/stored")) res.end("stored bytes\n");
          else if (url.pathname === "/api/written") json({ method: req.method });
          else if (url.pathname === "/api/write") go(301, "/api/written");
          else if (url.pathname === "/api/projects/p/attachments" && card === 9) {
            go(301, "/api/projects/q/attachments?issue_number=4");
          } else if (url.pathname.endsWith("/attachments")) {
            json([{ id: card, filename: "f" + card, size: 13, content_type: "text/plain", url: "/x" }]);
          } else {
            res.writeHead(404).end();
          }
        };
        const listen = (server) =>
          new Promise((resolve) => server.listen(0, () => resolve(server.address().port)));
        const home = await listen(createServer(answer("home")));
        const secure = await listen(createSecureServer(tls, answer("secure")));
        const store = await listen(createServer(answer("store")));
        targets.push(
          null,
          "http://localhost:" + store + "/stored",
          "http://127.0.0.1:" + store + "/stored",
          "https://127.0.0.1:" + secure + "/stored",
          "/stored",
        );
        writeFileSync("ports.txt", [home, secure].join(" ") + "\n");
        EOF
        ${common.nodejs}/bin/node stub.mjs &
        stub=$!
        trap 'kill $stub' EXIT
        for _ in $(seq 1 100); do
          [ -s ports.txt ] && break
          sleep 0.1
        done
        read -r home secure < ports.txt

        mkdir -p "$HOME/.config/todou"
        for server in "http://127.0.0.1:$home" "https://127.0.0.1:$secure"; do
          printf '[servers."%s"]\ntoken = "todou_pat_fallback"\n' "$server"
          printf '[servers."%s".tokens]\nbot = { act_as = "bot-one" }\n' "$server"
        done > "$HOME/.config/todou/config.toml"

        failed=0
        # asks SERVER WANT ARGS...: the last request ARGS lead to is WANT.
        asks() {
          server=$1 want=$2
          shift 2
          status=0
          # A session id makes the command send an agent context.
          CODEX_THREAD_ID=01900000-0000-7000-8000-000000000001 \
            NODE_EXTRA_CA_CERTS="$PWD/cert.pem" \
            ${todou} "$@" --server "$server" --profile bot > output.txt 2>&1 || status=$?
          got=$(tail -n 1 requests.log)
          if [ "$got" != "$want" ]; then
            echo "FAIL: todou $* (exit $status)" >&2
            echo "  asked: $got" >&2
            echo "  want:  $want" >&2
            sed 's/^/  output: /' output.txt >&2
            failed=1
          fi
        }
        # stored SERVER CARD WANT: its attachment arrives, and the store is asked WANT.
        stored() {
          asks "$1" "$3" attach download "$2" "$2" -p p
          [ "$(cat "f$2")" = "stored bytes" ] || { echo "FAIL: f$2 is not what was stored" >&2; failed=1; }
          rm -f "f$2"
        }

        plain=http://127.0.0.1:$home
        who="authorization x-todou-act-as x-todou-agent-context"
        # Another host, another port, http to https, and the same server.
        stored "$plain" 1 "store GET /stored?signature=a%2Fb"
        stored "$plain" 2 "store GET /stored?signature=a%2Fb"
        stored "$plain" 3 "secure GET /stored?signature=a%2Fb"
        stored "$plain" 4 "home GET /stored?signature=a%2Fb $who"
        # https to http, and the same server over TLS.
        stored "https://127.0.0.1:$secure" 1 "store GET /stored?signature=a%2Fb"
        stored "https://127.0.0.1:$secure" 4 "secure GET /stored?signature=a%2Fb $who"

        asks "$plain" "home DELETE /api/written $who" api delete /write
        asks "$plain" "home GET /api/projects/q/attachments?issue_number=4 $who" \
          attach list 9 -p p
        grep -q '^error: moved to q/4$' output.txt \
          || { echo "FAIL: a moved card was not told from the one asked for" >&2; failed=1; }

        [ "$failed" = 0 ]
        touch $out
      '';

      # The executable sends no header that the Node build does not (T-1068). A
      # server takes some for a browser's, `Origin` above all, and refuses the
      # request over them. Both builds run the same commands, each against a stub
      # of its own for each protocol, on ports that are not the default ones.
      request-headers = runCommand "todou-cli-test-request-headers" { nativeBuildInputs = [ openssl ]; } ''
        # stdenv sets it to /no-cert-file.crt.
        unset SSL_CERT_FILE

        openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes \
          -keyout key.pem -out cert.pem -days 2 -subj /CN=localhost \
          -addext subjectAltName=IP:127.0.0.1
        echo hello > file.txt

        cat > compare.mjs <<'EOF'
        import { execFile } from "node:child_process";
        import { mkdirSync, readFileSync } from "node:fs";
        import { createServer } from "node:http";
        import { createSecureServer } from "node:http2";
        import { createServer as createTlsServer } from "node:https";
        const [executable, bundle] = process.argv.slice(2);
        const tls = { key: readFileSync("key.pem"), cert: readFileSync("cert.pem") };
        const protocols = {
          h1: createServer,
          "h1-tls": (answer) => createTlsServer(tls, answer),
          h2: (answer) => createSecureServer(tls, answer),
        };
        const commands = [
          ["login", "--no-browser"],
          ["api", "GET", "/thing"],
          ["api", "POST", "/thing", "-f", "a=b"],
          ["attach", "1", "-p", "x", "file.txt"],
        ];
        const answers = {
          "GET /api/version": { version: "0" },
          "POST /api/auth/cli/requests": { id: 1, code: "ABCD2345", poll_secret: "s", interval: 1 },
          "POST /api/auth/cli/requests/1/poll": { status: "approved", token: "todou_pat_fallback" },
          "GET /api/me": { id: 1, login: "user", display_name: "User", kind: "human" },
          "GET /api/thing": {},
          "POST /api/thing": {},
          "POST /api/projects/x/attachments": {
            id: 1, filename: "file.txt", size: 6, content_type: "text/plain", url: "/x",
          },
        };

        // The header names of every request NAME makes over PROTOCOL.
        async function sent(name, program, protocol) {
          const requests = new Map();
          const server = protocols[protocol]((req, res) => {
            const request = req.method + " " + req.url.split("?")[0];
            requests.set(request, Object.keys(req.headers));
            req.resume();
            req.on("end", () => {
              const known = Object.hasOwn(answers, request);
              res.writeHead(known ? 200 : 409, { "content-type": "application/json" });
              res.end(JSON.stringify(known ? answers[request] : { error: { code: "direct_upload_unavailable", message: "stub" } }));
            });
          });
          await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
          const origin = (protocol === "h1" ? "http" : "https") + "://127.0.0.1:" + server.address().port;
          const HOME = process.cwd() + "/" + name + "-" + protocol;
          mkdirSync(HOME);
          for (const command of commands) {
            const args = [...program.slice(1), ...command, ...(command[0] === "login" ? [origin] : [])];
            const env = { HOME, NODE_EXTRA_CA_CERTS: "cert.pem", CODEX_THREAD_ID: "01900000-0000-7000-8000-000000000001" };
            await new Promise((resolve) =>
              execFile(program[0], args, { env, timeout: 30000 }, (error, stdout, stderr) => {
                if (error) {
                  console.error("FAIL: " + name + " over " + protocol + ": todou " + command.join(" ") + "\n" + stderr);
                  process.exitCode = 1;
                }
                resolve();
              }),
            );
          }
          return requests;
        }

        await Promise.all(
          Object.keys(protocols).map(async (protocol) => {
            const [ours, node] = await Promise.all([
              sent("executable", [executable], protocol),
              sent("node", [process.execPath, bundle], protocol),
            ]);
            for (const request of new Set([...Object.keys(answers), ...ours.keys(), ...node.keys()])) {
              const extra = ours.get(request)?.filter((header) => !node.get(request)?.includes(header));
              if (extra?.length === 0) continue;
              console.error("FAIL: " + protocol + ": " + request + ": " + (extra ? "only the executable sends " + extra.join(", ") : "it was not made"));
              process.exitCode = 1;
            }
          }),
        );
        process.exit();
        EOF
        ${common.nodejs}/bin/node compare.mjs ${todou} ${todou-cli-cjs}/lib/todou/todou.cjs
        touch $out
      '';

      # A server may send any number of 1xx before it answers, and the answer is
      # what comes after them (T-1066). The names of the cases are what is sent
      # first, `+` for a packet of its own. Each command has a server to itself.
      # HTTP/3 is left to nginx, where a watch opens its event stream over it.
      interim-responses = runCommand "todou-cli-test-interim-responses" { nativeBuildInputs = [ openssl nginxMainline ]; } ''
        export HOME="$PWD/home" && mkdir -p "$HOME" tmp
        # stdenv sets it to /no-cert-file.crt.
        unset SSL_CERT_FILE

        openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes \
          -keyout key.pem -out cert.pem -days 2 -subj /CN=localhost \
          -addext subjectAltName=IP:127.0.0.1
        head -c 200000 /dev/urandom > file.bin

        cat > run.mjs <<'EOF'
        import { execFile, spawn } from "node:child_process";
        import { existsSync, readFileSync, writeFileSync } from "node:fs";
        import { createServer } from "node:http";
        import { createSecureServer } from "node:http2";
        import { createServer as createTlsServer } from "node:https";
        import { createServer as createTcp } from "node:net";
        import { setTimeout as sleep } from "node:timers/promises";
        const [todou] = process.argv.slice(2);
        const tls = { key: readFileSync("key.pem"), cert: readFileSync("cert.pem") };
        const file = readFileSync("file.bin");
        // Were it taken for a header of the answer, no body could be read.
        const early = { link: "</a>; rel=preload", "content-encoding": "gzip" };
        const say = (res, status) => {
          const headers = status === 103 ? early : {};
          if (res.stream) return res.stream.additionalHeaders({ ":status": status, ...headers });
          const lines = Object.entries(headers).map(([name, value]) => name + ": " + value + "\r\n");
          // Not res.socket: Node may still be done with the answer before this one.
          res.req.socket.write("HTTP/1.1 " + status + " Interim\r\n" + lines.join("") + "\r\n");
        };
        const answer = (first) => async (req, res) => {
          for (const status of first.split(" ")) {
            if (status === "+") await sleep(50);
            else if (res.stream?.destroyed) return;
            else say(res, Number(status));
          }
          let received = 0;
          try {
            for await (const chunk of req) received += chunk.length;
          } catch {
            return;
          }
          const direct = req.url.endsWith("/direct-uploads");
          const refusal = { error: { code: "direct_upload_unavailable", message: "stub" } };
          res.writeHead(direct ? 409 : 200, { "content-type": "application/json" });
          res.end(JSON.stringify(direct ? refusal : { id: 1, filename: "f", content_type: "text/plain", url: "/f", received }));
        };
        const listen = (server) =>
          new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
        const run = (origin, args, timeout = 20000) =>
          new Promise((resolve) => {
            const env = { HOME: process.env.HOME, TODOU_TOKEN: "todou_pat_fallback", NODE_EXTRA_CA_CERTS: "cert.pem" };
            const options = { env, timeout };
            execFile(todou, [...args, "--server", origin], options, (error, stdout, stderr) =>
              resolve({ code: error ? (error.code ?? error.signal) : 0, stdout, stderr }),
            );
          });
        const fail = (what, got) => {
          console.error("FAIL: " + what + ": " + JSON.stringify(got));
          process.exitCode = 1;
        };

        const protocols = {
          h1: ["http", (answer) => createServer(answer)],
          "h1 over TLS": ["https", (answer) => createTlsServer(tls, answer)],
          h2: ["https", (answer) => createSecureServer(tls, answer)],
        };
        // The last one is more than would fit in lws' header table together.
        const firsts = ["103 +", "103", "103 + 103 + 103 +", "100 +", "100 + 102 103 +", "199 +", "103 ".repeat(6000) + "+"];
        const checks = Object.entries(protocols).flatMap(([protocol, [scheme, create]]) => {
          const against = async (first, args) =>
            run(scheme + "://127.0.0.1:" + (await listen(create(answer(first)))), args);
          return [
            ...firsts.map(async (first) => {
              const got = await against(first, ["api", "GET", "/thing"]);
              if (got.code !== 0 || !got.stdout.includes('"received": 0')) fail(protocol + ", " + first.slice(0, 20), got);
            }),
            against("100 +", ["attach", "1", "-p", "x", "file.bin", "--json"]).then((got) => {
              // The file in its multipart body, which is a little more.
              const received = Number(/"received": (\d+)/.exec(got.stdout)?.[1]);
              if (got.code !== 0 || !(received > file.length)) fail(protocol + ", 100 before an upload", got);
            }),
          ];
        });
        // The one 1xx nothing more comes after. h2 does not have it.
        checks.push(
          listen(createServer(answer("101 +")))
            .then((port) => run("http://127.0.0.1:" + port, ["api", "GET", "/thing"]))
            .then((got) => {
              if (!got.stderr.includes("unexpected 101 Switching Protocols")) fail("h1, 101", got);
            }),
        );

        const events = [];
        const store = createServer(async (req, res) => {
          const url = new URL(req.url, "http://localhost");
          const json = (body) => {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify(body));
          };
          say(res, 103);
          await sleep(50);
          if (url.pathname === "/api/events") {
            const protocol = req.headers["x-protocol"];
            events.push("open " + protocol);
            res.on("close", () => events.push("closed " + protocol));
            res.writeHead(200, { "content-type": "text/event-stream" });
            res.write("event: hello\ndata: {}\n\n");
          } else if (url.pathname === "/api/me") {
            json({ id: 1, login: "user", display_name: "User", kind: "human" });
          } else if (url.pathname === "/api/projects") {
            json([{ id: 1, slug: "x", name: "X", viewer_role: "admin", viewer_is_member: true }]);
          } else if (url.pathname.endsWith("/references/config")) {
            json({ format: { prefix: null, history: [] }, autolinks: [] });
          } else json({ items: [], next_cursor: "3:a.1.1", has_more: false });
        });
        const behind = await listen(store);
        // A port free a moment ago, for nginx.
        const free = createTcp();
        const quic = await listen(free);
        await new Promise((resolve) => free.close(resolve));
        writeFileSync(
          "nginx.conf",
          `daemon off;
          pid nginx.pid;
          events {}
          http {
            access_log off;
            client_body_temp_path tmp;
            proxy_temp_path tmp;
            fastcgi_temp_path tmp;
            uwsgi_temp_path tmp;
            scgi_temp_path tmp;
            server {
              listen 127.0.0.1:''${quic} ssl;
              listen 127.0.0.1:''${quic} quic reuseport;
              http2 on;
              http3 on;
              ssl_certificate cert.pem;
              ssl_certificate_key key.pem;
              location / {
                early_hints 1;
                add_header Alt-Svc 'h3=":''${quic}"; ma=86400' always;
                proxy_pass http://127.0.0.1:''${behind};
                proxy_http_version 1.1;
                proxy_buffering off;
                proxy_set_header Connection "";
                proxy_set_header X-Protocol $server_protocol;
              }
            }
          }`,
        );
        const nginx = spawn("nginx", ["-p", process.cwd(), "-e", "nginx.log", "-c", "nginx.conf"], { stdio: "inherit" });
        for (let i = 0; i < 100 && !existsSync("nginx.pid"); i++) await sleep(100);
        // It would run on, and is stopped after 10 s.
        checks.push(
          run("https://127.0.0.1:" + quic, ["watch", "-p", "x", "--forever"], 10000).then((got) => {
            if (events[0] !== "open HTTP/3.0" || events.length > 2 || got.stderr.includes("failure")) {
              fail("a watch over h3", { events, ...got });
            }
          }),
        );
        await Promise.all(checks);
        nginx.kill();
        process.exit();
        EOF
        ${common.nodejs}/bin/node run.mjs ${todou}
        touch $out
      '';

      # A server need not wait for the whole body before it says something
      # (T-1072). Where the runtime gets this wrong, an upload uses a CPU for as
      # long as the server makes it wait, over HTTP/2 and over HTTP/3, and a
      # refusal hangs or loses its reason.
      #
      # How much CPU a wait takes is measured against a thread that does nothing
      # but use it: the wait lasts until that thread has had `WAIT`, and what the
      # same command uses without a wait is taken off. A busy machine makes the
      # wait longer and leaves the proportion as it is.
      early-answers = runCommand "todou-cli-test-early-answers"
        { nativeBuildInputs = [ openssl (python3.withPackages (ps: [ ps.aioquic ])) ]; } ''
        export HOME="$PWD/home" && mkdir -p "$HOME"
        # stdenv sets it to /no-cert-file.crt.
        unset SSL_CERT_FILE

        openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes \
          -keyout key.pem -out cert.pem -days 2 -subj /CN=localhost \
          -addext subjectAltName=IP:127.0.0.1
        # More than the sockets of both ends hold, so that a server which does
        # not read stops the upload.
        head -c 24000000 /dev/zero > file.bin
        head -c 3000000 /dev/zero > quic.bin

        # Three HTTP/3 servers, on ports it is given. Two grant more credit than
        # fits in 31 bits. Two stop at the first data until they are told to go on:
        # one hears nothing meanwhile, so it acknowledges nothing, and answers
        # without the rest; one gives no more credit for its connection.
        cat > quic.py <<'EOF'
        import asyncio, sys
        from aioquic.asyncio import QuicConnectionProtocol, serve
        from aioquic.h3.connection import H3_ALPN, H3Connection
        from aioquic.h3.events import DataReceived
        from aioquic.quic.configuration import QuicConfiguration

        def protocol(kind, go):
            class Server(QuicConnectionProtocol):
                http = None
                held = False
                received = 0

                def answer(self, stream_id):
                    print("received", kind, self.received, flush=True)
                    self.http.send_headers(stream_id, [(b":status", b"200")], True)
                    self.transmit()

                async def hold(self, stream_id):
                    self.held = True
                    print("holds", kind, flush=True)
                    await go.wait()
                    self.held = False
                    if kind == "silence":
                        return self.answer(stream_id)
                    del self._quic._write_connection_limits
                    self.transmit()

                def datagram_received(self, data, addr):
                    if not (self.held and kind == "silence"):
                        super().datagram_received(data, addr)

                def quic_event_received(self, event):
                    if self.http is None:
                        self.http = H3Connection(self._quic)
                        if kind == "credit":
                            self._quic._write_connection_limits = lambda *args, **kwargs: None
                    for event in self.http.handle_event(event):
                        if isinstance(event, DataReceived):
                            if not self.received and kind != "plenty":
                                asyncio.ensure_future(self.hold(event.stream_id))
                            self.received += len(event.data)
                        if event.stream_ended and kind != "silence":
                            self.answer(event.stream_id)
            return Server

        async def main():
            loop = asyncio.get_running_loop()
            go = {kind: asyncio.Event() for kind in ("silence", "credit", "plenty")}
            loop.add_reader(sys.stdin, lambda: go[sys.stdin.readline().strip() or "plenty"].set())
            for kind, port in zip(go, sys.argv[1:]):
                config = QuicConfiguration(
                    is_client=False, alpn_protocols=H3_ALPN, max_stream_data=2**40,
                    max_data=500000 if kind == "credit" else 2**40)
                config.load_cert_chain("cert.pem", "key.pem")
                await serve("127.0.0.1", int(port), configuration=config, create_protocol=protocol(kind, go[kind]))
            print("ready", flush=True)
            await asyncio.Event().wait()

        asyncio.run(main())
        EOF

        cat > run.mjs <<'EOF'
        import { spawn } from "node:child_process";
        import { readFileSync } from "node:fs";
        import { createServer } from "node:http";
        import { createSecureServer } from "node:http2";
        import { createServer as createTlsServer } from "node:https";
        import { createServer as createTcp } from "node:net";
        import { createInterface } from "node:readline";
        import { setTimeout as sleep } from "node:timers/promises";
        import { createServer as createTls } from "node:tls";
        import { Worker } from "node:worker_threads";
        const [todou] = process.argv.slice(2);
        const tls = { key: readFileSync("key.pem"), cert: readFileSync("cert.pem") };
        const size = readFileSync("file.bin").length;
        const fail = (what, got) => {
          console.error("FAIL: " + what + ": " + JSON.stringify(got));
          process.exitCode = 1;
        };

        const WAIT = 1500;
        const used = new Int32Array(new SharedArrayBuffer(4));
        new Worker(
          `const { workerData } = require("node:worker_threads");
          for (;;) {
            const { user, system } = process.threadCpuUsage();
            Atomics.store(workerData, 0, (user + system) / 1000);
          }`,
          { eval: true, workerData: used },
        );
        const wait = async () => {
          const end = Atomics.load(used, 0) + WAIT;
          while (Atomics.load(used, 0) < end) await sleep(20);
        };

        const listen = (server) =>
          new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
        // A few at a time. The time limit is the command's own, so none outlives this.
        let free = 4;
        const queue = [];
        /** The process group of the command for a server. */
        const groups = new Map();
        process.on("SIGTERM", () => process.exit(1));
        process.on("exit", () => {
          for (const group of groups.values()) {
            try {
              process.kill(-group, "SIGKILL");
            } catch {
              // It has ended.
            }
          }
        });
        const attach = async (origin, ...files) => {
          if (free > 0) free--;
          else await new Promise((resolve) => queue.push(resolve));
          const env = {
            PATH: process.env.PATH,
            HOME: process.env.HOME,
            TODOU_TOKEN: "todou_pat_fallback",
            NODE_EXTRA_CA_CERTS: "cert.pem",
          };
          const command = [todou, "attach", "1", "-p", "x", ...files, "--json", "--server", origin];
          const timed = 'TIMEFORMAT="cpu %U %S"; time timeout --foreground -k 5 30 "$@"';
          const child = spawn("bash", ["-c", timed, "bash", ...command], { env, detached: true });
          groups.set(origin, child.pid);
          const got = { stdout: "", stderr: "" };
          child.stdout.on("data", (chunk) => (got.stdout += chunk));
          child.stderr.on("data", (chunk) => (got.stderr += chunk));
          got.code = await new Promise((resolve) => child.on("close", resolve));
          const [, user, system] = /cpu ([\d.]+) ([\d.]+)\s*$/.exec(got.stderr);
          got.cpu = Math.round((Number(user) + Number(system)) * 1000);
          if (queue.length) queue.shift()();
          else free++;
          return got;
        };

        const json = (res, body, status = 200) => {
          res.writeHead(status, { "content-type": "application/json" });
          res.end(JSON.stringify(body));
        };
        const receive = async (req) => {
          let received = 0;
          try {
            for await (const chunk of req) received += chunk.length;
          } catch {}
          return received;
        };
        const stored = { id: 1, filename: "f", content_type: "text/plain", url: "/f" };
        const here = JSON.stringify({ error: { code: "direct_upload_unavailable", message: "stub" } });
        const tooLarge = JSON.stringify({ error: { code: "too_large", message: "the file is too large" } });
        // `upload` gets the file, on a connection of its own, unless `store` has a URL for it.
        const api = (upload, store) => async (req, res) => {
          if (req.url.endsWith("/attachments")) return upload(req, res);
          await receive(req);
          if (req.url.endsWith("/complete")) return json(res, stored);
          if (store) return json(res, { upload_id: "u", url: await store(), headers: {} });
          res.writeHead(409, { "content-type": "application/json", connection: "close" });
          res.end(here);
        };

        const compare = (what, waited, straight) => {
          const cpu = waited.cpu - straight.cpu;
          console.log(what + ": " + cpu + " ms of CPU in a wait of " + WAIT);
          if (waited.code !== 0 || straight.code !== 0) fail(what, { waited, straight });
          else if (cpu > WAIT / 2) fail(what, "it used the CPU while it waited");
        };
        const slow = (pause, first) => async (req, res) => {
          if (first) req.socket.write("HTTP/1.1 " + first + " Interim\r\n\r\n");
          await pause();
          const received = await receive(req);
          json(res, { ...stored, received }, received >= size ? 200 : 400);
        };
        const uploads = {
          "a first request over https": async (pause) =>
            attach("https://127.0.0.1:" + (await listen(createTlsServer(tls, api(slow(pause))))), "file.bin"),
          "a direct upload to an https store": async (pause) => {
            const store = "https://127.0.0.1:" + (await listen(createTlsServer(tls, slow(pause)))) + "/put";
            // Were that to fail, the file would come here.
            const refuse = (req, res) => json(res, {}, 400);
            return attach("http://127.0.0.1:" + (await listen(createServer(api(refuse, () => store)))), "file.bin");
          },
        };
        for (const first of [100, 103]) {
          uploads["an upload that gets a " + first] = async (pause) =>
            attach("http://127.0.0.1:" + (await listen(createServer(api(slow(pause, first))))), "file.bin");
        }
        const checks = Object.entries(uploads).map(async ([what, upload]) =>
          compare(what, ...(await Promise.all([upload(wait), upload(async () => {})]))),
        );

        // The second file goes to the store over HTTP/3. The first one went there
        // over TCP, which advertised that and closed.
        const kinds = ["silence", "credit", "plenty"];
        const stores = await Promise.all(
          kinds.map(async () => {
            const server = createSecureServer(tls);
            const store = { port: await listen(server), files: 0 };
            store.closed = new Promise((resolve) => {
              server.on("session", (session) => session.on("close", resolve));
            });
            server.on("stream", (stream) => {
              // Taken now: a stream that has ended no longer names its session.
              const { session } = stream;
              stream.on("error", () => {});
              stream.resume();
              stream.on("end", () => {
                stream.respond({ ":status": 200, "alt-svc": 'h3=":' + store.port + '"; ma=600' });
                stream.end("{}");
                setTimeout(() => session.destroy(), 50);
              });
            });
            return store;
          }),
        );
        const quic = spawn("python3", ["quic.py", ...stores.map(({ port }) => port)], {
          stdio: ["pipe", "pipe", "inherit"],
        });
        process.on("exit", () => quic.kill("SIGKILL"));
        const said = [];
        await new Promise((ready) =>
          createInterface({ input: quic.stdout }).on("line", async (line) => {
            said.push(line);
            if (line === "ready") ready();
            if (!line.startsWith("holds ")) return;
            await wait();
            quic.stdin.write(line.slice(6) + "\n");
          }),
        );
        checks.push(
          Promise.all(
            stores.map(async (store, i) => {
              const kind = kinds[i];
              const url = async () => {
                if (++store.files === 2) await store.closed;
                return "https://127.0.0.1:" + store.port + "/put";
              };
              // On a busy machine the silence can get too long for QUIC, and the
              // file then comes here.
              const upload = async (req, res) =>
                json(res, stored, kind === "silence" && (await receive(req)) > size ? 200 : 400);
              const origin = "http://127.0.0.1:" + (await listen(createServer(api(upload, url))));
              return attach(origin, "quic.bin", kind === "silence" ? "file.bin" : "quic.bin");
            }),
          ).then(([silence, credit, plenty]) => {
            compare("an upload over HTTP/3 that is not acknowledged", silence, plenty);
            compare("an upload over HTTP/3 with its credit used up", credit, plenty);
            const whole = ["received credit 3000000", "received plenty 3000000"];
            for (const line of ["holds silence", "holds credit", ...whole]) {
              if (!said.includes(line)) fail("HTTP/3, no " + line, said);
            }
          }),
        );

        // A server that refuses the file as soon as it has the headers.
        // The client is stopped for the one that closes: the answer and the end of
        // the connection are there together when it goes on. At once that is most
        // likely while it writes, later while it waits to write more.
        const stopped = (after) => async (say, socket, group) => {
          await sleep(after);
          process.kill(-group(), "SIGSTOP");
          await sleep(100);
          say();
          // Over TLS its callback can come before the bytes are out.
          await sleep(100);
          socket.destroy();
          await sleep(100);
          process.kill(-group(), "SIGCONT");
        };
        const refuses = (then, group) => (socket) => {
          let head = "";
          socket.on("error", () => {});
          socket.on("data", function read(chunk) {
            head += chunk.toString("latin1");
            if (!head.includes("\r\n\r\n")) return;
            const say = (status, body) =>
              socket.write(
                "HTTP/1.1 " + status + " Stub\r\ncontent-type: application/json\r\nconnection: close\r\n" +
                  "content-length: " + body.length + "\r\n\r\n" + body,
              );
            if (head.includes("/direct-uploads ")) {
              if (head.endsWith("}")) {
                say(409, here);
                socket.end();
              }
              return;
            }
            socket.off("data", read);
            socket.pause();
            then(() => say(413, tooLarge), socket, group);
          });
        };
        const endings = {
          "reads no more": (say) => say(),
          "closes at once": stopped(0),
          "closes in the middle": stopped(300),
        };
        const schemes = { http: createTcp, https: (serve) => createTls(tls, serve) };
        for (const [ending, then] of Object.entries(endings)) {
          for (const [scheme, create] of Object.entries(schemes)) {
            let origin;
            checks.push(
              listen(create(refuses(then, () => groups.get(origin))))
                .then((port) => attach((origin = scheme + "://127.0.0.1:" + port), "file.bin"))
                .then((got) => {
                  if (got.code !== 1 || !got.stderr.includes("the file is too large")) {
                    fail(scheme + ", a refusal from a server that " + ending, got);
                  }
                }),
            );
          }
        }
        const bare = createSecureServer(tls);
        bare.on("stream", (stream, headers) => {
          stream.on("error", () => {});
          stream.resume();
          if (headers[":path"].endsWith("/attachments")) return stream.respond({ ":status": 413 }, { endStream: true });
          stream.respond({ ":status": 409, "content-type": "application/json" });
          stream.end(here);
        });
        checks.push(
          listen(bare)
            .then((port) => attach("https://127.0.0.1:" + port, "file.bin"))
            .then((got) => {
              if (got.code !== 1 || !got.stderr.includes("413")) fail("h2, a refusal with no body", got);
            }),
        );

        // An answer that begins before the body is in, and ends with what was in it.
        const count = async (req, res) => {
          res.writeHead(200, { "content-type": "application/json" });
          res.write(JSON.stringify(stored).replace("}", ',"received":'));
          res.end((await receive(req)) + "}");
        };
        checks.push(
          listen(createServer(api(count)))
            .then((port) => attach("http://127.0.0.1:" + port, "file.bin"))
            .then((got) => {
              if (!(Number(/"received": (\d+)/.exec(got.stdout)?.[1]) > size)) fail("an answer to the whole body", got);
            }),
        );

        // The rest of a file that is answered already is not sent: its connection
        // is closed, and the next request gets another.
        const files = [];
        const early = async (req, res) => {
          const closed = new Promise((resolve) => req.socket.on("close", () => resolve(true)));
          if (files.push(closed) === 1) return json(res, stored);
          const [ended, received] = await Promise.all([Promise.race([files[0], sleep(3000)]), receive(req)]);
          json(res, stored, ended && received > size ? 200 : 400);
        };
        const kept = createServer((req, res) => {
          if (req.url.endsWith("/attachments")) return early(req, res);
          req.resume();
          json(res, JSON.parse(here), 409);
        });
        checks.push(
          listen(kept)
            .then((port) => attach("http://127.0.0.1:" + port, "file.bin", "file.bin"))
            .then((got) => {
              if (got.code !== 0 || files.length !== 2) fail("a request after an early answer", got);
            }),
        );

        await Promise.all(checks);
        process.exit();
        EOF
        ${common.nodejs}/bin/node run.mjs ${todou}
        touch $out
      '';

      # A server that is about to close a connection says up to which request it
      # answers (T-1071). Those are waited for, further ones go elsewhere, and what
      # it did not take is sent again; anything else that goes unanswered is sent
      # once only.
      goaway = runCommand "todou-cli-test-goaway"
        { nativeBuildInputs = [ openssl nginxMainline (python3.withPackages (ps: [ ps.aioquic ])) ]; } ''
        export HOME="$PWD/home" && mkdir -p "$HOME"
        # stdenv sets it to /no-cert-file.crt.
        unset SSL_CERT_FILE

        openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes \
          -keyout key.pem -out cert.pem -days 2 -subj /CN=localhost \
          -addext subjectAltName=IP:127.0.0.1
        head -c 3000000 /dev/zero > file.bin
        head -c 100000 /dev/zero > small.bin

        # An HTTP/3 server for each way to end a connection, on the port it is given.
        # It prints the name at every request.
        cat > quic.py <<'EOF'
        import asyncio, sys
        from aioquic.asyncio import QuicConnectionProtocol, serve
        from aioquic.buffer import encode_uint_var
        from aioquic.h3.connection import H3_ALPN, H3Connection, encode_frame
        from aioquic.quic.configuration import QuicConfiguration
        from aioquic.quic.events import StreamReset

        def protocol(kind):
            class Server(QuicConnectionProtocol):
                http = None
                connections = 0

                def goaway(self, stream_id):
                    frame = encode_frame(7, encode_uint_var(stream_id))
                    self._quic.send_stream_data(self.http._local_control_stream_id, frame)

                def quic_event_received(self, event):
                    if self.http is None:
                        self.http = H3Connection(self._quic)
                        Server.connections += 1
                    if isinstance(event, StreamReset):
                        # One of the client's own, which last as long as the connection.
                        print(kind, flush=True)
                    for event in self.http.handle_event(event):
                        if event.stream_ended:
                            self.whole(event.stream_id, Server.connections == 1)

                def whole(self, stream_id, first):
                    print(kind, flush=True)
                    if kind == "refused" and first:
                        self.goaway(stream_id)
                    elif kind == "rejected" and first:
                        self._quic.reset_stream(stream_id, 0x10B)
                    elif kind == "closed":
                        self.goaway(stream_id + 4)
                        self.close(0x100)
                    else:
                        self.goaway(stream_id + 4)
                        self.http.send_headers(stream_id, [(b":status", b"200")], True)
                    self.transmit()
            return Server

        async def main():
            config = QuicConfiguration(
                is_client=False, alpn_protocols=H3_ALPN, max_data=2**24, max_stream_data=2**24)
            config.load_cert_chain("cert.pem", "key.pem")
            for arg in sys.argv[1:]:
                kind, port = arg.split("=")
                await serve("127.0.0.1", int(port), configuration=config, create_protocol=protocol(kind))
            print("ready", flush=True)
            await asyncio.Event().wait()

        asyncio.run(main())
        EOF

        cat > run.mjs <<'EOF'
        import { spawn } from "node:child_process";
        import { readFileSync, writeFileSync } from "node:fs";
        import { createServer } from "node:http";
        import { createSecureServer } from "node:http2";
        import { createServer as createTcp } from "node:net";
        import { createInterface } from "node:readline";
        import { setTimeout as sleep } from "node:timers/promises";
        import { createServer as createTls } from "node:tls";
        const [todou] = process.argv.slice(2);
        const tls = { key: readFileSync("key.pem"), cert: readFileSync("cert.pem") };
        const size = readFileSync("file.bin").length;
        const fail = (what, got) => {
          console.error("FAIL: " + what + ": " + JSON.stringify(got));
          process.exitCode = 1;
        };
        const listen = (server) =>
          new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
        const children = new Set();
        const start = (...args) => {
          const child = spawn(...args);
          children.add(child);
          child.on("close", () => children.delete(child));
          return child;
        };
        process.on("SIGTERM", () => process.exit(1));
        process.on("exit", () => {
          for (const child of children) child.kill("SIGKILL");
        });
        /** The command against a server; `until` ends one that would go on. */
        const run = async (origin, args, until) => {
          const env = {
            PATH: process.env.PATH,
            HOME: process.env.HOME,
            TODOU_TOKEN: "todou_pat_fallback",
            NODE_EXTRA_CA_CERTS: "cert.pem",
          };
          const child = start(todou, [...args, "--server", origin], { env });
          const got = { output: "" };
          child.stdout.on("data", (chunk) => (got.output += chunk));
          child.stderr.on("data", (chunk) => (got.output += chunk));
          const limit = setTimeout(() => child.kill("SIGKILL"), 30000);
          until?.then(() => child.kill("SIGTERM"));
          got.code = await new Promise((resolve) => child.on("close", resolve));
          clearTimeout(limit);
          return got;
        };

        const frame = (type, flags, id, body = Buffer.alloc(0)) => {
          const head = Buffer.alloc(9);
          head.writeUIntBE(body.length, 0, 3);
          head[3] = type;
          head[4] = flags;
          head.writeUInt32BE(id, 5);
          return Buffer.concat([head, body]);
        };
        const uint32 = (...values) => {
          const bytes = Buffer.alloc(4 * values.length);
          values.forEach((value, i) => bytes.writeUInt32BE(value, 4 * i));
          return bytes;
        };
        const goaway = (last, error = 0) => frame(7, 0, 0, uint32(last, error));
        const reset = (id, error) => frame(3, 0, id, uint32(error));
        const credit = (id) => frame(8, 0, id, uint32(2 ** 28));
        // `:status` is entry 8 of the static table, `content-type` entry 31.
        const headers = (id, status) =>
          frame(1, 4, id, Buffer.from("\x08\x03" + status + "\x0f\x10\x10application/json", "latin1"));
        const answer = (id, status, body) =>
          Buffer.concat([headers(id, status), frame(0, 1, id, Buffer.from(JSON.stringify(body)))]);
        /**
         * An HTTP/2 server made of frames, so that a case says exactly what the client
         * is told, and in which write. `head` is called at the headers of a request,
         * `whole` at its end. `hello` is what a connection begins with.
         */
        const framed = async ({ head = () => {}, whole = () => {}, hello = () => [] }) => {
          let requests = 0;
          let connections = 0;
          const server = createTls({ ...tls, ALPNProtocols: ["h2"] }, (socket) => {
            const connection = ++connections;
            const streams = new Map();
            let input = Buffer.alloc(0);
            let preface = 24;
            const write = (...frames) => socket.write(Buffer.concat(frames));
            socket.on("error", () => {});
            write(frame(4, 0, 0), credit(0), ...hello(connection));
            socket.on("data", (chunk) => {
              input = Buffer.concat([input, chunk]);
              if (input.length < preface) return;
              input = input.subarray(preface);
              preface = 0;
              while (input.length >= 9 && input.length >= 9 + input.readUIntBE(0, 3)) {
                const length = input.readUIntBE(0, 3);
                const [type, flags] = [input[3], input[4]];
                const id = input.readUInt32BE(5);
                const path = /\/api\/[\w/]+/.exec(input.toString("latin1", 9, 9 + length))?.[0];
                input = input.subarray(9 + length);
                if (type === 4 && !(flags & 1)) write(frame(4, 1, 0));
                if (type === 1) {
                  const request = { id, path, connection, number: ++requests, received: 0, write, socket };
                  streams.set(id, request);
                  write(credit(id));
                  head(request);
                }
                if (type === 0) streams.get(id).received += length;
                if (type < 2 && flags & 1) whole(streams.get(id));
              }
            });
          });
          return { origin: "https://127.0.0.1:" + (await listen(server)), requests: () => requests };
        };

        const done = { done: true };
        /** What the server says to a watch, for which nothing ever happens. */
        const reply = (path) => {
          if (path === "/api/me") return { id: 1, login: "user", display_name: "User", kind: "human" };
          if (path === "/api/projects") {
            return [{ id: 1, slug: "x", name: "X", viewer_role: "admin", viewer_is_member: true }];
          }
          if (path.endsWith("/references/config")) return { format: { prefix: null, history: [] }, autolinks: [] };
          return { items: [], next_cursor: "3:a.1.1", has_more: false };
        };
        const opened = "event: hello\ndata: {}\n\n";
        const closed = (why) => "connection closed (" + why + ")";
        const untaken = "the server did not take the request";
        const stored = { id: 1, filename: "f", content_type: "text/plain", url: "/f" };
        const here = { error: { code: "direct_upload_unavailable", message: "stub" } };
        const post = ["api", "POST", "/thing"];
        // What the server does, how many requests it gets, and the failure, if there is one.
        const endings = {
          "answered after a GOAWAY": [
            { whole: (r) => r.write(goaway(r.id), answer(r.id, 200, done)) },
            1,
          ],
          "answered after a notice and a GOAWAY": [
            {
              whole: async (r) => {
                r.write(goaway(2 ** 31 - 1));
                await sleep(100);
                r.write(goaway(r.id));
                await sleep(100);
                r.write(answer(r.id, 200, done));
              },
            },
            1,
          ],
          "taken, and never answered": [
            {
              whole: (r) => {
                r.write(goaway(r.id));
                r.socket.end();
              },
            },
            1,
            closed("peer closed tls"),
          ],
          "answered in part, and then not taken": [
            { whole: (r) => r.write(headers(r.id, 200), goaway(0)) },
            1,
            closed("not processed by the server"),
          ],
          "ended by a GOAWAY with an error": [{ whole: (r) => r.write(goaway(0, 2)) }, 1, closed("peer GOAWAY, error 2")],
          "reset for another reason": [{ whole: (r) => r.write(reset(r.id, 8)) }, 1, closed("peer RST_STREAM, error 8")],
          "not taken": [
            { whole: (r) => r.write(...(r.connection === 1 ? [goaway(0)] : [answer(r.id, 200, done)])) },
            2,
          ],
          "refused": [
            { whole: (r) => r.write(...(r.number === 1 ? [reset(r.id, 7)] : [answer(r.id, 200, done)])) },
            2,
          ],
          "never taken": [{ whole: (r) => r.write(goaway(0)) }, 11, untaken],
        };
        const checks = Object.entries(endings).map(async ([what, [hooks, requests, failure]]) => {
          const server = await framed(hooks);
          const got = await run(server.origin, post);
          got.requests = server.requests();
          const said = got.output.includes(failure ?? '"done": true');
          if (got.code !== (failure ? 1 : 0) || !said || got.requests !== requests) fail("a request " + what, got);
        });

        // The file is on its way when the server says that it took nothing after the
        // first request. All of it has to go again.
        const files = [];
        checks.push(
          framed({
            head: (r) => r.number === 2 && r.write(goaway(r.id - 2)),
            whole: (r) => {
              if (r.number === 1) return r.write(answer(r.id, 409, here));
              files.push(r.received);
              r.write(answer(r.id, 200, stored));
            },
          })
            .then((server) => run(server.origin, ["attach", "1", "-p", "x", "file.bin"]))
            .then((got) => {
              if (got.code !== 0 || files.length !== 1 || !(files[0] > size)) {
                fail("a file that was not taken", { got, files });
              }
            }),
        );

        // `issue view` begins with several requests at once. They wait for the connection
        // to be ready, and the word that it takes none comes with that: none has gone out,
        // and all go elsewhere. What they are answered is nothing it can use.
        const paths = [];
        checks.push(
          framed({
            hello: (connection) => (connection === 1 ? [goaway(0)] : []),
            head: (r) => {
              (paths[r.connection] ??= []).push(r.path);
              r.write(answer(r.id, 200, reply(r.path)));
            },
          })
            .then((server) => run(server.origin, ["issue", "view", "1", "-p", "x"]))
            .then((got) => {
              if (paths[1] || !(paths[2]?.length > 1)) fail("requests that wait for a connection", { got, paths });
            }),
        );

        // The ways to end an HTTP/3 connection, and how often the file is sent then. It is
        // the second one of an `attach` to a store: the first goes there over TCP, which
        // advertises HTTP/3 and closes. A file the store fails to take comes to the server.
        // A rejection leaves the connection open, so the file is tried on it once more
        // before it gets a connection of its own.
        const kinds = { answered: 1, refused: 2, rejected: 3, closed: 1 };
        const stores = await Promise.all(
          Object.keys(kinds).map(async (kind) => {
            const server = createSecureServer(tls);
            const store = { kind, port: await listen(server), files: 0 };
            store.closed = new Promise((resolve) => {
              server.on("session", (session) => session.on("close", resolve));
            });
            server.on("stream", (stream) => {
              stream.on("error", () => {});
              stream.resume();
              const { session } = stream;
              stream.on("end", () => {
                stream.respond({ ":status": 200, "alt-svc": 'h3=":' + store.port + '"; ma=600' });
                stream.end("{}");
                setTimeout(() => session.destroy(), 50);
              });
            });
            return store;
          }),
        );
        const quic = start("python3", ["quic.py", ...stores.map(({ kind, port }) => kind + "=" + port)], {
          stdio: ["ignore", "pipe", "inherit"],
        });
        const puts = [];
        await new Promise((ready) =>
          createInterface({ input: quic.stdout }).on("line", (line) => (line === "ready" ? ready() : puts.push(line))),
        );
        for (const store of stores) {
          const { kind } = store;
          let fallbacks = 0;
          const api = createServer(async (req, res) => {
            for await (const _ of req);
            if (req.url.endsWith("/attachments")) fallbacks++;
            let body = stored;
            if (req.url.endsWith("/direct-uploads")) {
              if (++store.files === 2) await store.closed;
              body = { upload_id: "u", url: "https://127.0.0.1:" + store.port + "/put", headers: {} };
            }
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify(body));
          });
          checks.push(
            listen(api)
              .then((port) => run("http://127.0.0.1:" + port, ["attach", "1", "-p", "x", "small.bin", "small.bin"]))
              .then((got) => {
                got.puts = puts.filter((put) => put === kind).length;
                got.fallbacks = fallbacks;
                if (got.code !== 0 || got.puts !== kinds[kind] || fallbacks !== (kind === "closed" ? 1 : 0)) {
                  fail("HTTP/3, a file that is " + kind, got);
                }
              }),
          );
        }

        // nginx, which ends a connection after three requests and when it is reloaded.
        // A watch goes on through both on the event stream it began with, and a request
        // that is being answered is answered.
        const events = new Set();
        const counts = { streams: 0, drains: 0, posts: 0 };
        const drained = async (count) => {
          while (counts.drains < count) await sleep(20);
        };
        const backend = createServer(async (req, res) => {
          const url = new URL(req.url, "http://localhost");
          const json = (body) => {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify(body));
          };
          if (url.pathname === "/api/events") {
            counts.streams++;
            events.add(res);
            res.writeHead(200, { "content-type": "text/event-stream" });
            res.write(opened);
          } else if (url.pathname === "/api/thing") {
            counts.posts++;
            await drained(12);
            const before = nginx.workers;
            nginx.kill("SIGHUP");
            while (nginx.workers === before) await sleep(20);
            // The old worker is told to end once the new one runs.
            await sleep(500);
            json(done);
          } else {
            if (url.pathname.endsWith("/activity")) counts.drains++;
            json(reply(url.pathname));
          }
        });
        const free = createTcp();
        const front = await listen(free);
        await new Promise((resolve) => free.close(resolve));
        writeFileSync(
          "nginx.conf",
          `daemon off;
          pid nginx.pid;
          error_log stderr notice;
          events {}
          http {
            access_log off;
            client_body_temp_path tmp;
            proxy_temp_path tmp;
            fastcgi_temp_path tmp;
            uwsgi_temp_path tmp;
            scgi_temp_path tmp;
            http2 on;
            keepalive_requests 3;
            server {
              listen 127.0.0.1:FRONT ssl;
              ssl_certificate cert.pem;
              ssl_certificate_key key.pem;
              location / {
                proxy_pass http://127.0.0.1:BACK;
                proxy_http_version 1.1;
                proxy_buffering off;
                proxy_set_header Connection "";
              }
            }
          }`.replace("FRONT", front).replace("BACK", await listen(backend)),
        );
        const nginx = start("nginx", ["-p", process.cwd(), "-e", "stderr", "-c", "nginx.conf"], {
          stdio: ["ignore", "inherit", "pipe"],
        });
        nginx.workers = 0;
        await new Promise((ready) =>
          createInterface({ input: nginx.stderr }).on("line", (line) => {
            if (line.includes("start worker processes")) {
              nginx.workers++;
              setTimeout(ready, 200);
            }
          }),
        );
        const change = { entity: "comment", id: 9, action: "created", issue_number: 1, project: "x" };
        setInterval(() => {
          for (const res of events) res.write("event: change\ndata: " + JSON.stringify(change) + "\n\n");
        }, 100);
        const origin = "https://127.0.0.1:" + front;
        checks.push(
          run(origin, ["watch", "-p", "x", "--forever"], drained(30)).then((got) => {
            if (counts.streams !== 1 || counts.drains < 30 || got.output.includes("failure")) {
              fail("a watch through nginx", { got, counts });
            }
          }),
          run(origin, post).then((got) => {
            if (got.code !== 0 || counts.posts !== 1) fail("a request while nginx is reloaded", { got, counts });
          }),
        );

        await Promise.all(checks);
        process.exit();
        EOF
        ${common.nodejs}/bin/node run.mjs ${todou}
        touch $out
      '';

      # A request says why its connection failed when it was not the request
      # opening it (T-1006). `issue view` sends several at once and reports one
      # of the others, so a runtime that tells only the first one leaves the first
      # three cases at "Network request failed". The last one died with a stack trace. It is the only
      # DNS failure the sandbox can show, having no nameserver to ask.
      failure-reasons = runCommand "todou-cli-test-failure-reasons" { nativeBuildInputs = [ openssl ]; } ''
        export HOME="$PWD/home" && mkdir -p "$HOME"
        # stdenv sets it to /no-cert-file.crt.
        unset SSL_CERT_FILE

        openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes \
          -keyout key.pem -out cert.pem -days 2 -subj /CN=localhost \
          -addext subjectAltName=DNS:localhost

        # No address, so that `localhost` connects whichever family it
        # resolves to.
        cat > stub.mjs <<'EOF'
        import { readFileSync, writeFileSync } from "node:fs";
        import { createSecureServer } from "node:http2";
        import { createServer } from "node:net";
        const listen = (server) =>
          new Promise((resolve) => server.listen(0, () => resolve(server.address().port)));
        const tls = { key: readFileSync("key.pem"), cert: readFileSync("cert.pem") };
        const untrusted = createSecureServer(tls);
        const closing = createSecureServer(tls);
        closing.on("session", (session) =>
          session.once("stream", () => setTimeout(() => session.destroy(), 200)),
        );
        for (const server of [untrusted, closing]) {
          server.on("stream", (stream) => stream.on("error", () => {}));
        }
        const gone = createServer();
        const refused = await listen(gone);
        gone.close();
        const ports = [refused, await listen(untrusted), await listen(closing)];
        writeFileSync("ports.txt", ports.join(" ") + "\n");
        EOF
        ${common.nodejs}/bin/node stub.mjs &
        stub=$!
        trap 'kill $stub' EXIT
        for _ in $(seq 1 100); do
          [ -s ports.txt ] && break
          sleep 0.1
        done
        read -r refused untrusted closing < ports.txt

        failed=0
        # says WANT ORIGIN [VAR=value ...]: issue view against ORIGIN has to exit
        # 1 with WANT as the reason on its first line.
        says() {
          want="error: cannot reach $2 — $1"
          origin=$2
          shift 2
          status=0
          env "$@" TODOU_TOKEN=todou_pat_fallback \
            ${todou} issue view 1 -p x --server "$origin" > /dev/null 2> stderr.txt \
            || status=$?
          if [ "$status" != 1 ] || [ "$(head -n 1 stderr.txt)" != "$want" ]; then
            echo "FAIL: exit $status, want 1 and: $want" >&2
            sed 's/^/  stderr: /' stderr.txt >&2
            failed=1
          fi
        }

        says "Network request failed: conn fail: ECONNREFUSED" "http://localhost:$refused"
        says "Network request failed: The certificate is not correctly signed by the trusted CA" \
          "https://localhost:$untrusted"
        says "Network request failed: connection closed (peer closed tls)" \
          "https://localhost:$closing" NODE_EXTRA_CA_CERTS="$PWD/cert.pem"
        if [ ! -e /etc/resolv.conf ]; then
          says "Network request failed: dns lookup could not start (is a nameserver configured?)" \
            http://nope.invalid
        fi

        [ "$failed" = 0 ]
        touch $out
      '';

      # Over h2 a connection stays while the server is only slow or quiet, and
      # goes when nothing uses it (T-1060); a server that does not answer is
      # reported after the CLI's own minute. Each case is a command against a stub
      # of its own, all at once. Most run for 40 s: lws gives a connection 15 s
      # unless told otherwise, and the point is what happens past that.
      h2-timeouts = runCommand "todou-cli-test-h2-timeouts" { nativeBuildInputs = [ openssl ]; } ''
        export HOME="$PWD/home" && mkdir -p "$HOME"
        # stdenv sets it to /no-cert-file.crt.
        unset SSL_CERT_FILE

        openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes \
          -keyout key.pem -out cert.pem -days 2 -subj /CN=localhost \
          -addext subjectAltName=DNS:localhost
        head -c 200000 /dev/urandom > file.bin

        # It answers only what these commands ask for. DRAIN is how it treats a watch's
        # drain of new activity: `slow` takes 7 s, `once` answers the first one
        # and no other. A download stops halfway for 20 s. Where drains are slow,
        # the connection of the first request, which a watch makes no other use
        # of, is sent PINGs. No other connection is: a PING is a frame, and with
        # frames arriving a quiet connection is not quiet.
        cat > stub.mjs <<'EOF'
        import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
        import { createSecureServer } from "node:http2";
        const [name, drain] = process.argv.slice(2);
        const file = readFileSync("file.bin");
        const log = (line) => appendFileSync(name + ".log", line + "\n");
        const started = Date.now();
        const user = { id: 1, login: "user", display_name: "User", kind: "human" };
        const project = { id: 1, slug: "x", name: "X", viewer_role: "admin", viewer_is_member: true };
        let connections = 0;
        let drains = 0;
        const server = createSecureServer({
          key: readFileSync("key.pem"),
          cert: readFileSync("cert.pem"),
        });
        server.on("session", (session) => {
          const id = ++connections;
          log("open " + id);
          session.on("error", () => {});
          if (drain === "slow" && id === 1) {
            const pings = setInterval(() => session.destroyed || session.ping(() => {}), 5000);
            session.on("close", () => clearInterval(pings));
          }
          session.on("close", () =>
            log("closed " + id + " " + Math.round((Date.now() - started) / 1000)),
          );
        });
        server.on("stream", (stream, headers) => {
          const url = new URL(headers[":path"], "https://localhost");
          const json = (body) => {
            if (stream.destroyed) return;
            stream.respond({ ":status": 200, "content-type": "application/json" });
            stream.end(JSON.stringify(body));
          };
          stream.on("error", () => {});
          if (url.pathname === "/api/events") {
            log("events");
            stream.respond({ ":status": 200, "content-type": "text/event-stream" });
            stream.write("event: hello\ndata: {}\n\n");
          } else if (url.pathname === "/api/me") json(user);
          else if (url.pathname === "/api/projects") json([project]);
          else if (url.pathname.endsWith("/references/config")) {
            json({ format: { prefix: null, history: [] }, autolinks: [] });
          } else if (url.pathname.endsWith("/attachments")) {
            json([{ id: 1, filename: "file.bin", size: file.length }]);
          } else if (url.pathname.includes("/download")) {
            stream.respond({ ":status": 200, "content-length": file.length });
            stream.write(file.subarray(0, file.length / 2));
            setTimeout(() => stream.destroyed || stream.end(file.subarray(file.length / 2)), 20000);
          } else if (url.pathname.endsWith("/activity")) {
            const page = { items: [], next_cursor: "3:a.1.1", has_more: false };
            if (url.searchParams.has("last")) json(page);
            else if (drain === "once" && ++drains > 1) log("unanswered");
            else setTimeout(json, drain === "slow" ? 7000 : 0, page);
          } else {
            log("unexpected " + url.pathname);
            stream.respond({ ":status": 404 }, { endStream: true });
          }
        });
        server.listen(0, () => writeFileSync(name + ".port", server.address().port + "\n"));
        EOF

        stubs=
        trap 'kill $stubs' EXIT
        # start NAME DRAIN SECONDS ARGS...: the command against a stub of its own,
        # stopped after so long, its output in NAME.txt and its exit status in
        # NAME.status.
        start() {
          name=$1
          seconds=$3
          ${common.nodejs}/bin/node stub.mjs "$name" "$2" &
          stubs="$stubs $!"
          shift 3
          for _ in $(seq 1 100); do
            [ -s "$name.port" ] && break
            sleep 0.1
          done
          (
            status=0
            NODE_EXTRA_CA_CERTS="$PWD/cert.pem" TODOU_TOKEN=todou_pat_fallback \
              timeout "$seconds" ${todou} "$@" --server "https://localhost:$(cat "$name.port")" \
              > "$name.txt" 2>&1 || status=$?
            echo "$status" > "$name.status"
          ) &
          commands="$commands $!"
        }

        commands=
        start quiet slow 40 watch -p x --forever
        start joining slow 40 watch -p x --forever --timeout 19
        start silent once 70 watch -p x --forever --timeout 5
        start download none 40 attach download 1 file.bin -p x -o got.bin
        wait $commands

        failed=0
        fail() {
          echo "FAIL: $1: $2" >&2
          sed 's/^/  output: /' "$1.txt" >&2
          sed 's/^/  stub: /' "$1.log" >&2
          failed=1
        }

        # The first drain of `joining` is answered after 7 s, and its second starts
        # at 19 s, 12 s after the last frame. What that frame left the connection,
        # 3 s, is less than the answer takes.
        for name in quiet joining; do
          [ "$(cat $name.status)" = 124 ] || fail $name "the watch did not keep running"
          if grep -q failure $name.txt; then fail $name "a slow answer was reported as a failure"; fi
          [ "$(grep -c '^events$' $name.log)" = 1 ] || fail $name "the event stream was opened again"
        done
        # The connection of the first request has nothing to do after it.
        grep -qE '^closed 1 1?[0-9]$' quiet.log || fail quiet "the idle connection was kept open"

        grep -q 'transient failure 1 (no answer from the server in 1m)' silent.txt \
          || fail silent "a server that does not answer was not reported in 1m"

        [ "$(cat download.status)" = 0 ] && cmp -s file.bin got.bin \
          || fail download "the download did not survive the pause"

        [ "$failed" = 0 ]
        touch $out
      '';

      # A slow link, or a slow server, is not a dead one (T-1064), and a dead one
      # is still reported. Each case is a command against a server of its own, all
      # at once, most of them behind a relay that passes on so many bytes a second.
      slow-links = runCommand "todou-cli-test-slow-links" { nativeBuildInputs = [ openssl ]; } ''
        export HOME="$PWD/home" && mkdir -p "$HOME"
        # stdenv sets it to /no-cert-file.crt.
        unset SSL_CERT_FILE

        openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes \
          -keyout key.pem -out cert.pem -days 2 -subj /CN=localhost \
          -addext subjectAltName=DNS:localhost
        head -c 1000000 /dev/urandom > 1m.bin
        head -c 3000000 /dev/urandom > 3m.bin

        # stub.mjs NAME h1|h2 BYTES-A-SECOND SECONDS. The relay reads all there is
        # at once and hands it on at that rate, as the queue in front of a slow
        # link does; 0 is no limit. The connections made within the first SECONDS
        # go dead then, without either end hearing of it; 0 is never.
        cat > stub.mjs <<'EOF'
        import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
        import { createServer as createHttp } from "node:http";
        import { createSecureServer } from "node:http2";
        import { connect, createServer } from "node:net";
        const [name, protocol, rateText, deadAfter] = process.argv.slice(2);
        const rate = Number(rateText);
        const started = Date.now();
        const log = (line) => appendFileSync(name + ".log", line + "\n");
        const answer = async (req, res) => {
          const url = new URL(req.url, "http://localhost");
          log(req.method + " " + url.pathname);
          const json = (body, status = 200) => {
            res.writeHead(status, { "content-type": "application/json" });
            res.end(JSON.stringify(body));
          };
          let received = 0;
          try {
            for await (const chunk of req) received += chunk.length;
          } catch {
            return log("cut off after " + received);
          }
          if (url.pathname.endsWith("/direct-uploads")) {
            json({ error: { code: "direct_upload_unavailable", message: "stub" } }, 409);
          } else if (url.pathname.endsWith("/attachments")) {
            log("received " + received);
            json({ id: 1, filename: "f", size: received, content_type: "text/plain", url: "/f" });
          } else if (url.pathname === "/api/file") {
            res.writeHead(200, { "content-type": "application/octet-stream" });
            res.end(Buffer.alloc(Number(url.searchParams.get("bytes"))));
          } else if (url.pathname === "/api/late") setTimeout(json, 25000, { late: true });
          else if (url.pathname === "/api/half") {
            res.writeHead(200, { "content-type": "application/json" });
            res.write("{");
          } else if (url.pathname === "/api/events") {
            res.writeHead(200, { "content-type": "text/event-stream" });
            res.write("event: hello\ndata: {}\n\n");
          } else if (url.pathname === "/api/me") {
            json({ id: 1, login: "user", display_name: "User", kind: "human" });
          } else if (url.pathname === "/api/projects") {
            json([{ id: 1, slug: "x", name: "X", viewer_role: "admin", viewer_is_member: true }]);
          } else if (url.pathname.endsWith("/references/config")) {
            json({ format: { prefix: null, history: [] }, autolinks: [] });
          } else if (url.pathname.endsWith("/activity")) {
            json({ items: [], next_cursor: "3:a.1.1", has_more: false });
          }
        };
        // With Node's own window, 64 KB, little is ever on its way to it. Proxies
        // give 1 MB and more.
        const window = 1000000;
        const server =
          protocol === "h1"
            ? createHttp(answer)
            : createSecureServer(
                {
                  key: readFileSync("key.pem"),
                  cert: readFileSync("cert.pem"),
                  settings: { initialWindowSize: window },
                },
                answer,
              );
        server.on("session", (session) => {
          session.setLocalWindowSize(window);
          session.on("error", () => {});
        });
        const pass = (from, to, dead) => {
          let queue = Buffer.alloc(0);
          const step = rate ? rate / 10 : Number.MAX_SAFE_INTEGER;
          from.on("data", (chunk) => (queue = Buffer.concat([queue, chunk])));
          const tick = setInterval(() => {
            if (dead()) return clearInterval(tick);
            if (!queue.length) return;
            to.write(queue.subarray(0, step));
            queue = queue.subarray(step);
          }, 100);
          from.on("close", () => {
            clearInterval(tick);
            if (!dead()) to.end(queue);
          });
          from.on("error", () => {});
        };
        server.listen(0, () => {
          const relay = createServer((client) => {
            const upstream = connect(server.address().port, "127.0.0.1");
            const end = Number(deadAfter) * 1000 + started;
            const mortal = Date.now() < end;
            const dead = () => mortal && Date.now() >= end;
            pass(client, upstream, dead);
            pass(upstream, client, dead);
          });
          relay.listen(0, () => writeFileSync(name + ".port", relay.address().port + "\n"));
        });
        EOF

        stubs=
        trap 'kill $stubs' EXIT
        commands=
        # start NAME PROTOCOL RATE DEAD-AFTER ARGS...: the command against a stub of
        # its own, its output in NAME.out and NAME.err, its exit status in
        # NAME.status and the seconds it took in NAME.took.
        start() {
          name=$1
          scheme=https
          if [ "$2" = h1 ]; then scheme=http; fi
          ${common.nodejs}/bin/node stub.mjs "$1" "$2" "$3" "$4" &
          stubs="$stubs $!"
          shift 4
          for _ in $(seq 1 100); do
            [ -s "$name.port" ] && break
            sleep 0.1
          done
          (
            status=0
            SECONDS=0
            NODE_EXTRA_CA_CERTS="$PWD/cert.pem" TODOU_TOKEN=todou_pat_fallback \
              timeout 90 ${todou} "$@" --server "$scheme://localhost:$(cat "$name.port")" \
              > "$name.out" 2> "$name.err" || status=$?
            echo "$SECONDS" > "$name.took"
            echo "$status" > "$name.status"
          ) &
          commands="$commands $!"
        }

        # Left alone, lws times the body and the answer at 15 s each. Over h2 it also
        # sends a PING after 40 s and gives the answer 10 s, which here is behind 1 MB
        # of the upload, or behind the 40 s of the download the client lets come.
        start upload-h1 h1 40000 0 attach 1 -p x 1m.bin
        start upload-h2 h2 50000 0 attach 1 -p x 3m.bin
        start download h2 6000 0 api GET "/file?bytes=360000"
        start late-h1 h1 0 0 api GET /late
        start late-h2 h2 0 0 api GET /late
        start silent-h1 h1 0 0 api GET /silent
        start silent-h2 h2 0 0 api GET /silent
        start half-h1 h1 0 0 api GET /half
        start half-h2 h2 0 0 api GET /half
        start died h2 0 8 watch -p x --forever --timeout 5
        wait $commands

        failed=0
        fail() {
          echo "FAIL: $1: $2 (exit $(cat "$1.status") after $(cat "$1.took")s)" >&2
          sed 's/^/  stderr: /' "$1.err" >&2
          sed 's/^/  stub: /' "$1.log" >&2
          failed=1
        }

        for name in upload-h1 upload-h2; do
          [ "$(cat $name.status)" = 0 ] || fail $name "the upload broke off"
        done
        [ "$(cat download.status)" = 0 ] && [ "$(wc -c < download.out)" = 360000 ] \
          || fail download "it broke off after $(wc -c < download.out) bytes"
        for name in late-h1 late-h2; do
          grep -q '"late": true' $name.out || fail $name "the answer was not waited for"
        done
        # A case that ends early proves nothing about what comes later.
        for took in upload-h1:25 upload-h2:55 download:55 late-h1:25 late-h2:25; do
          [ "$(cat "''${took%:*}.took")" -ge "''${took#*:}" ] || fail "''${took%:*}" "it was not slow"
        done

        for name in silent-h1 silent-h2; do
          grep -q 'no answer from the server in 1m$' $name.err || fail $name "it was not reported in 1m"
        done
        for name in half-h1 half-h2; do
          grep -q 'broke off: nothing more in 1m$' $name.err || fail $name "it was not reported in 1m"
        done

        # The dead connection is given up when it leaves a PING unanswered, before the
        # CLI's own minute is over, and the next drain is not sent there.
        grep -A 1 'transient failure 1 (.*connection closed (no reply to validity ping))' died.err \
          | tail -n 1 | grep -q 'still watching' || fail died "it did not go on over a new connection"

        [ "$failed" = 0 ]
        touch $out
      '';

      # Behind a server that advertises HTTP/3 a watch opens its event stream over
      # it (T-1064). The stream has to outlast the 30 s of silence QUIC gives it,
      # and where nothing answers on UDP it has to open over TCP at once, on a port
      # that is not the default one.
      h3 = runCommand "todou-cli-test-h3" { nativeBuildInputs = [ openssl nginxMainline ]; } ''
        export HOME="$PWD/home" && mkdir -p "$HOME"
        # stdenv sets it to /no-cert-file.crt.
        unset SSL_CERT_FILE

        openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes \
          -keyout key.pem -out cert.pem -days 2 -subj /CN=localhost \
          -addext subjectAltName=IP:127.0.0.1

        cat > stub.mjs <<'EOF'
        import { appendFileSync, writeFileSync } from "node:fs";
        import { createServer } from "node:http";
        import { createServer as createTcp } from "node:net";
        const started = Date.now();
        const log = (line) =>
          appendFileSync("events.log", line + " " + Math.round((Date.now() - started) / 1000) + "\n");
        const listen = (server) =>
          new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
        const server = createServer((req, res) => {
          const url = new URL(req.url, "http://localhost");
          const via = req.headers["x-case"] + " " + req.headers["x-protocol"];
          const json = (body) => {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify(body));
          };
          if (url.pathname === "/api/events") {
            log("open " + via);
            res.on("close", () => log("closed " + via));
            res.writeHead(200, { "content-type": "text/event-stream" });
            res.write("event: hello\ndata: {}\n\n");
          } else if (url.pathname === "/api/me") {
            json({ id: 1, login: "user", display_name: "User", kind: "human" });
          } else if (url.pathname === "/api/projects") {
            json([{ id: 1, slug: "x", name: "X", viewer_role: "admin", viewer_is_member: true }]);
          } else if (url.pathname.endsWith("/references/config")) {
            json({ format: { prefix: null, history: [] }, autolinks: [] });
          } else json({ items: [], next_cursor: "3:a.1.1", has_more: false });
        });
        const backend = await listen(server);
        // Two ports free a moment ago, for nginx.
        const free = [createTcp(), createTcp()];
        const [quic, tcp] = await Promise.all(free.map(listen));
        await Promise.all(free.map((one) => new Promise((resolve) => one.close(resolve))));
        const site = (name, port, listen) => `
          server {
            listen 127.0.0.1:''${port} ssl;
            ''${listen}
            ssl_certificate cert.pem;
            ssl_certificate_key key.pem;
            location / {
              add_header Alt-Svc 'h3=":''${port}"; ma=86400' always;
              proxy_pass http://127.0.0.1:''${backend};
              proxy_http_version 1.1;
              proxy_buffering off;
              proxy_read_timeout 1h;
              proxy_set_header Connection "";
              proxy_set_header X-Case ''${name};
              proxy_set_header X-Protocol $server_protocol;
            }
          }`;
        writeFileSync(
          "nginx.conf",
          `daemon off;
          pid nginx.pid;
          events {}
          http {
            access_log off;
            client_body_temp_path tmp;
            proxy_temp_path tmp;
            fastcgi_temp_path tmp;
            uwsgi_temp_path tmp;
            scgi_temp_path tmp;
            http2 on;
            ''${site("quiet", quic, `listen 127.0.0.1:''${quic} quic reuseport; http3 on;`)}
            ''${site("unreachable", tcp, "")}
          }`,
        );
        writeFileSync("ports.txt", quic + " " + tcp + "\n");
        EOF
        ${common.nodejs}/bin/node stub.mjs &
        stub=$!
        nginx=
        trap 'kill $stub $nginx' EXIT
        for _ in $(seq 1 100); do
          [ -s ports.txt ] && break
          sleep 0.1
        done
        read -r quic tcp < ports.txt
        nginx -p "$PWD" -e nginx.log -c nginx.conf &
        nginx=$!
        for _ in $(seq 1 100); do
          [ -s nginx.pid ] && break
          sleep 0.1
        done

        # Not localhost, which can be ::1 as well: nginx listens on 127.0.0.1.
        run() {
          status=0
          NODE_EXTRA_CA_CERTS="$PWD/cert.pem" TODOU_TOKEN=todou_pat_fallback \
            timeout "$2" ${todou} watch -p x --forever --server "https://127.0.0.1:$3" \
            > "$1.txt" 2>&1 || status=$?
          echo "exit $status" >> "$1.txt"
        }
        run quiet 45 "$quic" &
        first=$!
        run unreachable 8 "$tcp"
        wait "$first"

        failed=0
        fail() {
          echo "FAIL: $1" >&2
          sed 's/^/  events: /' events.log >&2
          sed 's/^/  output: /' quiet.txt unreachable.txt >&2
          sed 's/^/  nginx: /' nginx.log >&2
          failed=1
        }
        [ "$(grep -c '^open quiet HTTP/3.0 ' events.log)" = 1 ] \
          || fail "the quiet event stream was not opened over HTTP/3, or more than once"
        if grep -qE '^closed quiet HTTP/3.0 ([12]?[0-9]|3[0-9])$' events.log; then
          fail "the quiet event stream was dropped"
        fi
        grep -qE '^open unreachable HTTP/2.0 [0-4]$' events.log \
          || fail "without HTTP/3 the event stream was not opened over TCP"

        [ "$failed" = 0 ]
        touch $out
      '';
    };
}
