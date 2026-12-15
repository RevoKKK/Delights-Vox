import { NextResponse, type NextRequest } from "next/server";

const ALLOWED_LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);
const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function isAllowedHostHeader(hostHeader: string | null): boolean {
  if (!hostHeader) return false;
  const trimmed = hostHeader.trim().toLowerCase();
  if (trimmed.startsWith("[")) {
    const closing = trimmed.indexOf("]");
    if (closing === -1) return false;
    return ALLOWED_LOCAL_HOSTS.has(trimmed.slice(0, closing + 1));
  }
  const hostname = trimmed.split(":")[0];
  return ALLOWED_LOCAL_HOSTS.has(hostname);
}

function isAllowedOrigin(originHeader: string, expectedHost: string | null): boolean {
  try {
    const parsed = new URL(originHeader);
    if (!ALLOWED_LOCAL_HOSTS.has(parsed.hostname.toLowerCase())) {
      return false;
    }
    if (expectedHost) {
      return parsed.host.toLowerCase() === expectedHost.trim().toLowerCase();
    }
    return true;
  } catch {
    return false;
  }
}

export function proxy(request: NextRequest) {
  if (!MUTATING_METHODS.has(request.method.toUpperCase())) {
    return NextResponse.next();
  }

  const host = request.headers.get("host");
  if (!isAllowedHostHeader(host)) {
    return NextResponse.json({ ok: false, error: "Forbidden host." }, { status: 403 });
  }

  const secFetchSite = request.headers.get("sec-fetch-site");
  if (secFetchSite && secFetchSite.toLowerCase() === "cross-site") {
    return NextResponse.json({ ok: false, error: "Cross-site API requests are blocked." }, { status: 403 });
  }

  const origin = request.headers.get("origin");
  if (origin && !isAllowedOrigin(origin, host)) {
    return NextResponse.json({ ok: false, error: "Cross-origin API requests are blocked." }, { status: 403 });
  }

  return NextResponse.next();
}

export const config = {
  matcher: ["/api/:path*"]
};