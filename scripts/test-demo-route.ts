// Verifies the public /demo allowlist and its Next config without starting the
// app or touching the network. Run:
//   npx tsx scripts/test-demo-route.ts

import { NextRequest, NextResponse } from "next/server";
import { hashPassword } from "@/lib/auth";

process.env.AUTH_PASSWORD = "test-password";
process.env.AUTH_SECRET = "test-secret";

let failures = 0;

function check(name: string, condition: boolean, detail?: unknown) {
    if (condition) {
        console.log(`PASS  ${name}`);
    } else {
        failures++;
        console.log(`FAIL  ${name}`);
        if (detail !== undefined) console.log("      got:", typeof detail === "string" ? detail : JSON.stringify(detail));
    }
}

type Outcome = "pass" | "redirect" | "other";

type MiddlewareResult = {
    outcome: Outcome;
    status: number;
    location: string | null;
    next: string | null;
};

type Middleware = (req: NextRequest) => Promise<NextResponse> | NextResponse;

async function runMiddleware(middleware: Middleware, path: string, session?: string): Promise<MiddlewareResult> {
    const headers = session ? { cookie: `warrant_session=${session}` } : undefined;
    const response = await middleware(new NextRequest(`http://localhost:3000${path}`, headers ? { headers } : undefined));
    const location = response.headers.get("location");
    const next = response.headers.get("x-middleware-next");
    let outcome: Outcome = "other";

    if (next === "1") {
        outcome = "pass";
    } else if (response.status === 307 && location) {
        const target = new URL(location, "http://localhost:3000");
        if (target.pathname === "/login") outcome = "redirect";
    }

    return { outcome, status: response.status, location, next };
}

type RewriteRule = { source?: string; destination?: string };
type HeaderEntry = { key?: string; value?: string };
type HeaderRule = { source?: string; headers?: HeaderEntry[] };

function flattenRewrites(value: unknown): RewriteRule[] {
    if (Array.isArray(value)) return value as RewriteRule[];
    if (value && typeof value === "object") {
        const rules = value as Record<string, unknown>;
        return ["beforeFiles", "afterFiles", "fallback"].flatMap((key) =>
            Array.isArray(rules[key]) ? (rules[key] as RewriteRule[]) : []
        );
    }
    return [];
}

function findHeader(rules: HeaderRule[], source: string, name: string): string | null {
    const wanted = name.toLowerCase();
    for (const rule of rules) {
        if (rule.source !== source) continue;
        for (const header of rule.headers ?? []) {
            if ((header.key ?? "").toLowerCase() === wanted) return header.value ?? null;
        }
    }
    return null;
}

async function main() {
    const { middleware } = await import("@/middleware");
    const outcomes: { path: string; kind: string; outcome: Outcome }[] = [];

    const passPaths = ["/demo", "/demo?utm=x", "/login", "/api/auth/login"];
    const redirectPaths = [
        "/",
        "/api/chat",
        "/api/actions/abc",
        "/api/actions/abc/refine",
        "/api/demo",
        "/demonstration",
        "/demo/x",
        "/demo/index.html",
        "/DEMO",
        "/demo.html",
    ];

    for (const path of passPaths) {
        const result = await runMiddleware(middleware, path);
        outcomes.push({ path, kind: "no-cookie", outcome: result.outcome });
        check(`passes without cookie: ${path}`, result.outcome === "pass", result);
    }

    for (const path of redirectPaths) {
        const result = await runMiddleware(middleware, path);
        outcomes.push({ path, kind: "no-cookie", outcome: result.outcome });
        check(`redirects without cookie: ${path}`, result.outcome === "redirect", result);
    }

    const session = await hashPassword(process.env.AUTH_PASSWORD!, process.env.AUTH_SECRET!);
    const authed = await runMiddleware(middleware, "/api/chat", session);
    check("passes with valid session cookie: /api/chat", authed.outcome === "pass", authed);

    check(
        "control: middleware does not pass every request",
        outcomes.some((item) => item.outcome !== "pass"),
        outcomes
    );

    const config = (await import("@/next.config")).default as {
        rewrites?: () => Promise<unknown> | unknown;
        headers?: () => Promise<unknown> | unknown;
    };

    const rewritesValue = typeof config.rewrites === "function" ? await config.rewrites() : null;
    const rewrites = flattenRewrites(rewritesValue);
    check(
        "config: /demo rewrites to /demo.html",
        rewrites.some((rule) => rule.source === "/demo" && rule.destination === "/demo.html"),
        rewritesValue
    );

    const headersValue = typeof config.headers === "function" ? await config.headers() : [];
    const headerRules = Array.isArray(headersValue) ? (headersValue as HeaderRule[]) : [];
    const csp = findHeader(headerRules, "/demo", "Content-Security-Policy");
    check(
        "config: /demo CSP contains default-src 'none' and connect-src 'none'",
        Boolean(csp && csp.includes("default-src 'none'") && csp.includes("connect-src 'none'")),
        csp
    );
    const nosniff = findHeader(headerRules, "/demo", "X-Content-Type-Options");
    check("config: /demo sets X-Content-Type-Options: nosniff", nosniff === "nosniff", nosniff);

    console.log(failures === 0 ? "\nAll checks passed." : `\n${failures} check(s) FAILED.`);
    process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
    console.error("test crashed:", err);
    process.exit(2);
});
