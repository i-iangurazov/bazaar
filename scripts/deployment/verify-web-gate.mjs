import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const project = "prj_M1de7oGW6aL0xRTTYlHjz3ATxXbi";
const repo = "i-iangurazov/bazaar";
const repoId = 1152870620;
const gate = "release-gate";
const check = (ok, reason) => {
  if (!ok) throw new Error(reason);
};

export function verifyConfig(info, checks) {
  const link = info.link;
  check(
    info.id === project &&
      link?.type === "github" &&
      link.repoId === repoId &&
      link.org + "/" + link.repo === repo &&
      link.productionBranch === "main",
    "Restore the Vercel Git connection to " + repo + " (main) before releasing.",
  );
  check(
    info.autoAssignCustomDomains === true,
    "Automatic production domain assignment is off. Check for an active rollback before releasing.",
  );
  const matches = checks.filter((c) => c.name === gate && c.targets?.includes("production"));
  const rule = matches[0];
  check(
    matches.length === 1 &&
      rule.id &&
      rule.projectId === project &&
      rule.blocks === "deployment-alias" &&
      rule.source?.kind === "git-provider" &&
      rule.source.provider === "github" &&
      rule.source.externalCheckName === gate,
    "Missing or ambiguous production GitHub release-gate.",
  );
  return rule.id;
}

export function verifyRelease(sha, deployment, ruleId, runs, workflow, jobs) {
  check(
    /^[a-f0-9]{40}$/.test(sha) &&
      deployment.projectId === project &&
      deployment.target === "production" &&
      deployment.readyState === "READY" &&
      (deployment.gitSource?.sha ??
        deployment.meta?.githubCommitSha ??
        deployment.meta?.gitCommitSha) === sha,
    "The live domain does not serve the expected main deployment.",
  );
  check(
    workflow?.event === "push" &&
      workflow.path === ".github/workflows/ci.yml" &&
      workflow.head_branch === "main" &&
      workflow.repository?.id === repoId &&
      workflow.head_sha === sha &&
      workflow.status === "completed" &&
      workflow.conclusion === "success",
    "Expected successful push CI on main for this exact commit.",
  );
  const gates = jobs.filter((job) => job.name === gate);
  const job = gates[0];
  check(
    gates.length === 1 &&
      Number.isSafeInteger(job.id) &&
      job.run_id === workflow.id &&
      job.head_sha === sha &&
      job.status === "completed" &&
      job.conclusion === "success",
    "No unique passing release-gate job.",
  );
  const matches = runs.filter(
    (run) => run.checkId === ruleId && run.deploymentId === deployment.id,
  );
  const run = matches[0];
  check(
    matches.length === 1 &&
      run.status === "completed" &&
      run.conclusion === "succeeded" &&
      String(run.externalId) === String(job.id),
    "Vercel has not confirmed the same GitHub job. Check Git linkage and deployment source (" +
      deployment.source +
      "). Do not promote manually.",
  );
  return job.html_url;
}

const get = (cli, endpoint) =>
  JSON.parse(
    execFileSync(cli, ["api", endpoint], {
      encoding: "utf8",
      timeout: 30000,
      maxBuffer: 4194304,
      stdio: ["ignore", "pipe", "pipe"],
    }),
  );
const vercel = (endpoint) => get(process.env.VERCEL_CLI || "vercel", endpoint);
const github = (endpoint) => get("gh", "repos/" + repo + "/" + endpoint);

function main(args) {
  check(
    args.length <= 1 &&
      (!args.length || args[0] === "--preflight" || /^[a-f0-9]{40}$/.test(args[0])),
    "Usage: stage-web.sh [--preflight | full-main-sha]",
  );
  const rule = verifyConfig(
    vercel("/v9/projects/" + project),
    vercel("/v2/projects/" + project + "/checks").checks,
  );
  console.log("GitHub → Bazaar main → production release-gate connected. No deployment created.");
  if (args[0] === "--preflight") return;
  const sha = github("git/ref/heads/main").object.sha;
  check(!args.length || args[0] === sha, "Expected revision is no longer main.");
  const deployment = vercel("/v13/deployments/www.bazaar.kg");
  const workflow = github(
    "actions/workflows/ci.yml/runs?event=push&branch=main&head_sha=" + sha + "&per_page=1",
  ).workflow_runs[0];
  check(workflow, "No push CI run found on main.");
  const link = verifyRelease(
    sha,
    deployment,
    rule,
    vercel("/v2/deployments/" + deployment.id + "/check-runs").runs,
    workflow,
    github("actions/runs/" + workflow.id + "/jobs?per_page=100").jobs,
  );
  console.log(sha, link);
  execFileSync(process.execPath, ["scripts/deployment/public-smoke.mjs"], {
    env: { ...process.env, SMOKE_EXPECTED_SHA: sha, SMOKE_REQUIRE_EXPECTED_SHA: "1" },
    stdio: "inherit",
  });
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(
      error.code || error.status
        ? "Web verification command failed. Check CLI login and service availability."
        : error.message,
    );
    process.exitCode = 1;
  }
}
