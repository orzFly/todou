import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { evaluate } from "../lib/browser-cdp.mjs";

// A phone's one column, and columns of the reader's own width from `md` up.
const WIDTHS = [390, 800, 1440];
const HEIGHT = 900;
const EPSILON = 0.5;

/** Failures that say a pass did not measure what it is here to measure. */
const COVERAGE = new Set([
  "card-row-missing",
  "clipping-ancestor-missing",
  "expected-clipping-allowance-missing",
  "fault-injection-not-confirmed",
]);

function failure(name, detail, width) {
  return { name, detail, ...(width ? { width } : {}) };
}

async function seedFixture(serverPort) {
  const base = `http://127.0.0.1:${serverPort}/api`;
  let cookie = "";
  const call = async (method, path, body) => {
    const response = await fetch(base + path, {
      method,
      headers: {
        "content-type": "application/json",
        ...(cookie ? { cookie } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const setCookie = response.headers.get("set-cookie");
    if (setCookie) cookie = setCookie.split(";", 1)[0];
    if (!response.ok)
      throw new Error(
        `${method} ${path} -> ${response.status} ${await response.text()}`,
      );
    const text = await response.text();
    return text ? JSON.parse(text) : null;
  };
  await call("POST", "/auth/login");
  await call("PATCH", "/me", { display_name: "Neutral Human" });
  const slug = `layout-badge-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`;
  await call("POST", "/projects", {
    slug,
    name: `Badge clipping ${slug}`,
    description: "",
  });
  const machine = await call("POST", "/agents", {
    login: `neutral-machine-${randomUUID().slice(0, 8)}`,
    display_name: "Neutral Machine",
  });
  await call("PUT", `/projects/${slug}/members/${machine.id}`, {
    role: "writer",
  });
  const { number } = await call("POST", `/projects/${slug}/issues`, {
    title: "A card that a machine works on",
    body: "",
  });
  await call("PATCH", `/projects/${slug}/issues/${number}`, {
    assignee_ids: [machine.id],
  });
  return { slug, cookie, number, machine };
}

/** Run before the page's own scripts: the machine watches the card. */
function watchedBy(path, number, user) {
  const body = JSON.stringify({
    project: [],
    issues: {
      [String(number)]: [
        {
          user,
          agent_context: { agent: "claude-code", session_id: "s-1" },
          kind: "watch",
          scope: "issue",
          since: new Date().toISOString(),
        },
      ],
    },
  });
  const original = window.fetch;
  window.fetch = (input, init) => {
    const url = typeof input === "string" ? input : (input?.url ?? "");
    const { pathname } = new URL(url, location.href);
    // Without the batch gateway every read goes out on its own, this one too.
    if (pathname === "/api/batch")
      return Promise.resolve(new Response("{}", { status: 404 }));
    if (pathname !== path) return original(input, init);
    return Promise.resolve(
      new Response(body, {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
  };
}

function probeSource(fault) {
  return `(() => {
    const fault = ${JSON.stringify(fault)};
    const round = value => Number.isFinite(value) ? Number(value.toFixed(3)) : null;
    const clips = value => ['auto', 'clip', 'hidden', 'scroll'].includes(value);
    const clipMargin = style => {
      if (style.overflowX !== 'clip' && style.overflowY !== 'clip') return 0;
      const values = style.overflowClipMargin.match(/-?[0-9.]+px/g) || [];
      return values.length ? Math.max(0, Number.parseFloat(values.at(-1))) : 0;
    };
    const describe = element => ({
      tag: element.tagName.toLowerCase(),
      testid: element.getAttribute('data-testid'),
      className: element.getAttribute('class'),
    });
    // The target is the box that clips the avatar first, found by walking out
    // from it: a row that stops clipping then says so, where a selector for
    // the box would only stop matching.
    const locate = () => {
      const row = document.querySelector('[data-card-meta]');
      const avatar = row?.querySelector('[data-slot="avatar"][data-machine]');
      const dot = row?.querySelector('[data-live-dot]');
      if (!avatar || !dot) return null;
      for (let element = avatar.parentElement; row.contains(element); element = element.parentElement) {
        const style = getComputedStyle(element);
        if (clips(style.overflowX) || clips(style.overflowY)) return { row, avatar, dot, target: element };
      }
      return { row, avatar, dot, target: null };
    };
    // What the row keeps free over the avatar, for the dot of an account that
    // watches the card, which hangs from its corner with a ring (T-540).
    const allowanceOf = (row) => {
      const { paddingTop, paddingBottom, marginTop, marginBottom } = getComputedStyle(row);
      return { paddingTop, paddingBottom, marginTop, marginBottom };
    };
    /** How far the ring round \`element\`, a shadow, reaches past its box. */
    const ringOf = element => Math.max(0, ...[...getComputedStyle(element).boxShadow.matchAll(/(?:-?[0-9.]+px ){3}(-?[0-9.]+)px/g)].map(m => Number(m[1])));
    const measurePart = (part, target) => {
      const own = part.getBoundingClientRect();
      const ring = ringOf(part);
      const box = { top: own.top - ring, right: own.right + ring, bottom: own.bottom + ring, left: own.left - ring, width: own.width, height: own.height };
      const ancestors = [];
      let left = 0, right = innerWidth, top = -Infinity, bottom = Infinity;
      for (let element = part.parentElement, depth = 0; element; element = element.parentElement, depth += 1) {
        const computed = getComputedStyle(element);
        const clipX = clips(computed.overflowX);
        const clipY = clips(computed.overflowY);
        if (!clipX && !clipY) continue;
        const rect = element.getBoundingClientRect();
        const margin = clipMargin(computed);
        const edges = {
          left: rect.left + (Number.parseFloat(computed.borderLeftWidth) || 0) - (computed.overflowX === 'clip' ? margin : 0),
          right: rect.right - (Number.parseFloat(computed.borderRightWidth) || 0) + (computed.overflowX === 'clip' ? margin : 0),
          top: rect.top + (Number.parseFloat(computed.borderTopWidth) || 0) - (computed.overflowY === 'clip' ? margin : 0),
          bottom: rect.bottom - (Number.parseFloat(computed.borderBottomWidth) || 0) + (computed.overflowY === 'clip' ? margin : 0),
        };
        if (clipX) { left = Math.max(left, edges.left); right = Math.min(right, edges.right); }
        if (clipY) { top = Math.max(top, edges.top); bottom = Math.min(bottom, edges.bottom); }
        ancestors.push({ depth, ...describe(element), isTarget: element === target, overflowX: computed.overflowX, overflowY: computed.overflowY, overflowClipMargin: computed.overflowClipMargin, clipX, clipY, edges: Object.fromEntries(Object.entries(edges).map(([key, value]) => [key, round(value)])) });
      }
      return {
        ring,
        box: Object.fromEntries(Object.entries(box).map(([key, value]) => [key, round(value)])),
        clipped: {
          top: round(Math.max(0, top - box.top)),
          right: round(Math.max(0, box.right - right)),
          bottom: round(Math.max(0, box.bottom - bottom)),
          left: round(Math.max(0, left - box.left)),
        },
        clippingAncestors: ancestors,
      };
    };
    const measure = () => {
      const found = locate();
      if (!found) return { found: false };
      const { row, avatar, dot, target } = found;
      return {
        found: true,
        hexagon: getComputedStyle(avatar, '::before').maskImage !== 'none',
        target: target && describe(target),
        allowance: allowanceOf(row),
        parts: { avatar: measurePart(avatar, target), dot: measurePart(dot, target) },
        faultMarker: !!document.querySelector('style[data-badge-clip-fault]'),
      };
    };
    const inject = () => {
      if (!fault || !document.head || document.querySelector('style[data-badge-clip-fault]')) return;
      const style = document.createElement('style');
      style.dataset.badgeClipFault = 'remove-allowance';
      style.textContent = '[data-card-meta] { padding-block: 0 !important; margin-block: 0 !important; }';
      document.head.append(style);
    };
    if (fault) { new MutationObserver(inject).observe(document, { childList: true, subtree: true }); inject(); }
    window.__badgeClipSmoke = { locate, measure, inject };
  })()`;
}

async function waitForTarget(page) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const found = await evaluate(
      page,
      () => !!window.__badgeClipSmoke?.locate(),
    );
    if (found) return;
    await sleep(80);
  }
  throw new Error(
    "the seeded card's row with its machine's avatar and dot did not render",
  );
}

async function stableFrames(page) {
  await evaluate(page, async () => {
    await document.fonts.ready;
    const row = window.__badgeClipSmoke?.locate()?.row;
    if (!row) throw new Error("target row disappeared before settlement");
    row.scrollIntoView({ block: "center" });
    const box = () => {
      const found = window.__badgeClipSmoke?.locate();
      if (!found) return null;
      return [found.row, found.target ?? found.avatar].flatMap((element) => {
        const rect = element.getBoundingClientRect();
        return [rect.x, rect.y, rect.width, rect.height].map((value) =>
          Number(value.toFixed(3)),
        );
      });
    };
    for (let tries = 0; tries < 12; tries += 1) {
      const first = box();
      await new Promise((resolve) => requestAnimationFrame(resolve));
      const second = box();
      await new Promise((resolve) => requestAnimationFrame(resolve));
      const third = box();
      if (
        JSON.stringify(first) === JSON.stringify(second) &&
        JSON.stringify(second) === JSON.stringify(third)
      ) {
        return;
      }
    }
    throw new Error("layout did not hold stable for two animation frames");
  });
}

function inspectMeasurement(measurement, width, fault) {
  if (!measurement.found)
    return [
      failure(
        "card-row-missing",
        "the seeded card's row with its machine's avatar and dot was not found",
        width,
      ),
    ];
  if (!measurement.target)
    return [
      failure(
        "clipping-ancestor-missing",
        "nothing on the card's row clips the avatar, so there is nothing here to grade",
        width,
      ),
    ];
  const failures = [];
  if (!measurement.hexagon)
    failures.push(
      failure("agent-not-a-hexagon", "the machine's avatar is round", width),
    );
  if (!fault && !(Number.parseFloat(measurement.allowance.paddingTop) > 0))
    failures.push(
      failure(
        "expected-clipping-allowance-missing",
        `the row keeps no room for the dot: ${JSON.stringify(measurement.allowance)}`,
        width,
      ),
    );
  for (const [part, { clipped }] of Object.entries(measurement.parts))
    for (const edge of ["top", "right", "bottom", "left"])
      if (clipped[edge] > EPSILON)
        failures.push(
          failure(
            `${part}-${edge}-clipping`,
            `${part} clipped ${clipped[edge]}px`,
            width,
          ),
        );
  return failures;
}

async function runPass({ browser, stack, fixture, fault, label }) {
  const context = await browser.newContext();
  let page;
  const failures = [];
  const measurements = [];
  try {
    page = await context.newPage({
      viewport: {
        width: WIDTHS[0],
        height: HEIGHT,
        deviceScaleFactor: 1,
        mobile: false,
      },
      cookie: fixture.cookie,
      scripts: [
        `(${watchedBy})(${[
          `/api/projects/${fixture.slug}/watchers`,
          fixture.number,
          fixture.machine,
        ]
          .map((value) => JSON.stringify(value))
          .join()})`,
        probeSource(fault),
      ],
    });
    await page.navigate(
      `http://127.0.0.1:${stack.webPort}/projects/${fixture.slug}/board`,
    );
    await waitForTarget(page);
    for (const width of WIDTHS) {
      await page.send("Emulation.setDeviceMetricsOverride", {
        width,
        height: HEIGHT,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await stableFrames(page);
      const measurement = await evaluate(page, () =>
        window.__badgeClipSmoke.measure(),
      );
      measurements.push({ width, ...measurement });
      failures.push(...inspectMeasurement(measurement, width, fault));
    }
    const mutationConfirmed =
      fault &&
      measurements.every(
        ({ faultMarker, allowance }) =>
          faultMarker &&
          Object.values(allowance ?? { none: "" }).every(
            (value) => value === "0px",
          ),
      );
    if (fault && !mutationConfirmed)
      failures.push(
        failure(
          "fault-injection-not-confirmed",
          "removing the row's room was not effective at every width",
        ),
      );
    const result = {
      name: `badge-clip:${label}`,
      fixture: { slug: fixture.slug },
      mutationConfirmed,
      failures,
      measurements,
    };
    if (failures.length) {
      const shot = await page.send("Page.captureScreenshot", {
        format: "png",
        captureBeyondViewport: false,
      });
      writeFileSync(
        join(stack.dir, `badge-clip-${label}.png`),
        Buffer.from(shot.data, "base64"),
      );
      writeFileSync(
        join(stack.dir, `badge-clip-${label}.json`),
        `${JSON.stringify(result, null, 2)}\n`,
      );
    }
    return result;
  } finally {
    await context.close();
  }
}

export async function runBadgeClip(options) {
  const fixture = await seedFixture(options.stack.serverPort);
  if (!options.selfTest) {
    return {
      name: "badge-clip",
      passes: [
        await runPass({
          ...options,
          fixture,
          fault: false,
          label: "clean",
        }),
      ],
    };
  }
  const baseline = await runPass({
    ...options,
    fixture,
    fault: false,
    label: "baseline",
  });
  const fault = await runPass({
    ...options,
    fixture,
    fault: true,
    label: "fault",
  });
  const restored = await runPass({
    ...options,
    fixture,
    fault: false,
    label: "restored",
  });
  const baselineKeys = new Set(
    baseline.failures.map((item) => `${item.name}:${item.width ?? "all"}`),
  );
  const faultKeys = new Set(
    fault.failures.map((item) => `${item.name}:${item.width ?? "all"}`),
  );
  // The edge the row makes room at has to be seen cut.
  const newlyClipped = WIDTHS.every(
    (width) =>
      faultKeys.has(`dot-top-clipping:${width}`) &&
      !baselineKeys.has(`dot-top-clipping:${width}`),
  );
  const failures = [];
  if (baseline.failures.length) {
    failures.push(
      failure(
        "self-test-baseline-not-clean",
        `pre-existing failures cannot prove the injected fault: ${[...baselineKeys].join(", ")}`,
      ),
    );
  }
  if (baseline.failures.some((item) => COVERAGE.has(item.name))) {
    failures.push(
      failure(
        "self-test-baseline-coverage",
        "baseline lacked required row/avatar/ancestor coverage",
      ),
    );
  }
  if (fault.failures.some((item) => COVERAGE.has(item.name))) {
    failures.push(
      failure(
        "self-test-fault-coverage",
        "fault pass lacked required row/avatar/ancestor coverage",
      ),
    );
  }
  if (restored.failures.some((item) => COVERAGE.has(item.name))) {
    failures.push(
      failure(
        "self-test-restoration-coverage",
        "restored pass lacked required row/avatar/ancestor coverage",
      ),
    );
  }
  if (!fault.mutationConfirmed) {
    failures.push(
      failure("self-test-injection", "fault mutation was not confirmed"),
    );
  }
  if (
    baseline.failures.length ||
    fault.failures.some((item) => COVERAGE.has(item.name)) ||
    !newlyClipped
  ) {
    failures.push(
      failure(
        "self-test-new-targeted-failure",
        "confirmed mutation did not clip the dot above at every width, over a green, complete baseline",
      ),
    );
  }
  if (restored.failures.length) {
    failures.push(
      failure(
        "self-test-fresh-restoration",
        `fresh clean rerun failed: ${restored.failures.map((item) => item.name).join(", ")}`,
      ),
    );
  }
  return {
    name: "badge-clip",
    passes: [baseline, fault, restored],
    failures,
  };
}
