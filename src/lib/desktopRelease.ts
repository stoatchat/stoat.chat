const REPO = "stoatchat/for-desktop";

/** Used until the first fetch, or if GitHub is unreachable which is every few minutes nowdays */
const FALLBACK_VERSION = "1.6.0";

const TTL = 15 * 60 * 1000;
const RETRY_AFTER_FAILURE = 5 * 60 * 1000;
const REQUEST_TIMEOUT = 3000;

const ASSET_NAMES = {
  windowsSetup: () => "stoat-desktop-setup.exe",
  macArm64: (v: string) => `Stoat-darwin-arm64-${v}.zip`,
  macX64: (v: string) => `Stoat-darwin-x64-${v}.zip`,
} as const;

export type DesktopAsset = keyof typeof ASSET_NAMES;

export type DesktopRelease = {
  version: string;
  urls: Record<DesktopAsset, string>;
};

function buildRelease(version: string): DesktopRelease {
  const base = `https://github.com/${REPO}/releases/download/v${version}`;
  const urls = Object.fromEntries(
    Object.entries(ASSET_NAMES).map(([key, name]) => [
      key,
      `${base}/${name(version)}`,
    ]),
  ) as Record<DesktopAsset, string>;
  return { version, urls };
}

let current: DesktopRelease = buildRelease(FALLBACK_VERSION);
let etag: string | null = null;
let nextRefreshAt = 0;
let inflight: Promise<void> | null = null;
let attempted = false;

async function refresh(): Promise<void> {
  try {
    const headers: Record<string, string> = {
      Accept: "application/vnd.github+json",
      "User-Agent": "stoat.chat-site",
    };
    if (etag) headers["If-None-Match"] = etag;
    const token = process.env.GITHUB_TOKEN ?? import.meta.env.GITHUB_TOKEN;
    if (token) headers.Authorization = `Bearer ${token}`;

    const response = await fetch(
      `https://api.github.com/repos/${REPO}/releases/latest`,
      {
        headers,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT),
      },
    );

    if (response.status === 304) {
      nextRefreshAt = Date.now() + TTL;
      return;
    }
    if (!response.ok) {
      throw new Error(
        `GitHub responded ${response.status} ${response.statusText}`,
      );
    }

    const data: { tag_name: string; assets: { name: string }[] } =
      await response.json();
    const version = data.tag_name.replace(/^v/, "");
    const published = new Set(data.assets.map((a) => a.name));

    // Assets are uploaded after the release is created; therefore don't switch over until every file we need actually exists
    const missing = Object.values(ASSET_NAMES)
      .map((name) => name(version))
      .filter((name) => !published.has(name));
    if (missing.length > 0) {
      throw new Error(`v${version} is missing ${missing.join(", ")}`);
    }

    current = buildRelease(version);
    etag = response.headers.get("etag");
    nextRefreshAt = Date.now() + TTL;
  } catch (error) {
    console.error("Error fetching latest desktop release:", error);
    nextRefreshAt = Date.now() + RETRY_AFTER_FAILURE;
  }
}

export async function getDesktopRelease(): Promise<DesktopRelease> {
  if (Date.now() >= nextRefreshAt && !inflight) {
    inflight = refresh().finally(() => {
      inflight = null;
      attempted = true;
    });
  }

  if (inflight && !attempted) {
    await inflight;
  }

  return current;
}
