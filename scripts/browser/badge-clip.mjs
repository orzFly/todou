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
  return { slug, cookie };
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
    // The target is the box that clips the badge first, found by walking out
    // from it: a row that stops clipping then says so, where a selector for
    // the box would only stop matching.
    const locate = () => {
      const row = document.querySelector('[data-card-meta]');
      const badge = row?.querySelector('svg[aria-label="agent"]');
      if (!badge) return null;
      for (let element = badge.parentElement; row.contains(element); element = element.parentElement) {
        const style = getComputedStyle(element);
        if (clips(style.overflowX) || clips(style.overflowY)) return { row, badge, target: element };
      }
      return { row, badge, target: null };
    };
    // What the row and the group of avatars at its end keep free, for a badge
    // that hangs 4px below its avatar and 6px past it (T-361).
    const allowanceOf = (row, badge) => {
      const { paddingBottom, marginBottom } = getComputedStyle(row);
      const group = badge.closest('.todou-board-card-assignees');
      const { paddingRight } = getComputedStyle(group);
      return { paddingBottom, marginBottom, paddingRight };
    };
    const measureBadge = (badge, target) => {
      const box = badge.getBoundingClientRect();
      const ancestors = [];
      let left = 0, right = innerWidth, top = -Infinity, bottom = Infinity;
      for (let element = badge.parentElement, depth = 0; element; element = element.parentElement, depth += 1) {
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
        box: { top: round(box.top), right: round(box.right), bottom: round(box.bottom), left: round(box.left), width: round(box.width), height: round(box.height) },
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
      const { row, badge, target } = found;
      return {
        found: true,
        target: target && describe(target),
        allowance: allowanceOf(row, badge),
        badge: measureBadge(badge, target),
        faultMarker: !!document.querySelector('style[data-badge-clip-fault]'),
      };
    };
    const inject = () => {
      if (!fault || !document.head || document.querySelector('style[data-badge-clip-fault]')) return;
      const style = document.createElement('style');
      style.dataset.badgeClipFault = 'remove-allowance';
      style.textContent = '[data-card-meta] { padding-bottom: 0 !important; margin-bottom: 0 !important; } .todou-board-card-assignees { padding-right: 0 !important; }';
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
    "the seeded card's row with its machine badge did not render",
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
      return [found.row, found.target ?? found.badge].flatMap((element) => {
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
        "the seeded card's row with its machine badge was not found",
        width,
      ),
    ];
  if (!measurement.target)
    return [
      failure(
        "clipping-ancestor-missing",
        "nothing on the card's row clips the badge, so there is nothing here to grade",
        width,
      ),
    ];
  const failures = [];
  const { paddingBottom, paddingRight } = measurement.allowance;
  if (
    !fault &&
    !(
      Number.parseFloat(paddingBottom) > 0 &&
      Number.parseFloat(paddingRight) > 0
    )
  )
    failures.push(
      failure(
        "expected-clipping-allowance-missing",
        `the row keeps no room for the badge: ${JSON.stringify(measurement.allowance)}`,
        width,
      ),
    );
  for (const edge of ["top", "right", "bottom", "left"]) {
    const clipped = measurement.badge.clipped[edge];
    if (clipped > EPSILON)
      failures.push(
        failure(`${edge}-clipping`, `badge clipped ${clipped}px`, width),
      );
  }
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
      scripts: [probeSource(fault)],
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
          allowance?.paddingBottom === "0px" &&
          allowance?.marginBottom === "0px" &&
          allowance?.paddingRight === "0px",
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
  // Each of the two edges the row makes room at has to be seen cut.
  const newlyClipped = ["bottom-clipping", "right-clipping"].every((name) =>
    WIDTHS.every(
      (width) =>
        faultKeys.has(`${name}:${width}`) &&
        !baselineKeys.has(`${name}:${width}`),
    ),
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
        "baseline lacked required row/badge/ancestor coverage",
      ),
    );
  }
  if (fault.failures.some((item) => COVERAGE.has(item.name))) {
    failures.push(
      failure(
        "self-test-fault-coverage",
        "fault pass lacked required row/badge/ancestor coverage",
      ),
    );
  }
  if (restored.failures.some((item) => COVERAGE.has(item.name))) {
    failures.push(
      failure(
        "self-test-restoration-coverage",
        "restored pass lacked required row/badge/ancestor coverage",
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
        "confirmed mutation did not clip the badge below and on the right at every width, over a green, complete baseline",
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
