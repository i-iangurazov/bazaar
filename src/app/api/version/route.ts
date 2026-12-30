export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

/** Public release identity only. This endpoint does not check backing services. */
export const GET = async () => {
  // CLI uploads can have Git metadata on the deployment but no system SHA
  // in the function. The staging command binds the exact archived revision.
  const candidate = process.env.BAZAAR_RELEASE_SHA || process.env.VERCEL_GIT_COMMIT_SHA || "";
  const sha = /^[a-f0-9]{40}$/i.test(candidate) ? candidate.toLowerCase() : null;
  return Response.json({ sha }, {
    headers: {
      "Cache-Control": "no-store, max-age=0",
      "CDN-Cache-Control": "no-store",
      "Vercel-CDN-Cache-Control": "no-store",
    },
  });
};
