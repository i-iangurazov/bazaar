import { installers } from "@/lib/installers";

const origin = "https://github.com/i-iangurazov/bazaar/releases/download/bazaar-apps-1.0.2/";
type Context = { params: Promise<{ filename: string }> };

async function asset({ params }: Context) {
  const { filename } = await params;
  const file = Object.values(installers).find(
    (item) => item.enabled && item.path === "/downloads/" + filename,
  );
  return file && { ...file, url: origin + filename };
}

export async function GET(_: Request, context: Context) {
  const file = await asset(context);
  return file ? Response.redirect(file.url, 307) : new Response(null, { status: 404 });
}

// Keep installer bytes off the web server and never forward browser credentials.
export async function HEAD(_: Request, context: Context) {
  const file = await asset(context);
  if (!file) return new Response(null, { status: 404 });
  try {
    const result = await fetch(file.url, { method: "HEAD", signal: AbortSignal.timeout(5000) });
    const type = result.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
    if (
      result.status === 200 &&
      result.headers.get("content-length") === file.size &&
      (type === file.mime ||
        type === "application/octet-stream" ||
        (file.mime === installers.Windows.mime && type === "application/x-msdos-program"))
    ) {
      return new Response(null, {
        headers: {
          "Content-Type": file.mime,
          "X-Installer-Size": file.size,
          "Cache-Control": "public, max-age=60, s-maxage=300",
        },
      });
    }
  } catch {
    // Keep the browser option available during a provider outage.
  }
  return new Response(null, { status: 503, headers: { "Cache-Control": "no-store" } });
}
