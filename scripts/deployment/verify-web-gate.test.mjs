import assert from "node:assert/strict";
import test from "node:test";
import { verifyConfig, verifyRelease } from "./verify-web-gate.mjs";

function fixture() {
  const projectId = "prj_M1de7oGW6aL0xRTTYlHjz3ATxXbi";
  const sha = "a".repeat(40);
  const name = "release-gate";
  const info = {
    id: projectId,
    autoAssignCustomDomains: true,
    link: {
      type: "github",
      repoId: 1152870620,
      org: "i-iangurazov",
      repo: "bazaar",
      productionBranch: "main",
    },
  };
  const rule = {
    id: "check",
    projectId,
    name,
    targets: ["production"],
    blocks: "deployment-alias",
    source: { kind: "git-provider", provider: "github", externalCheckName: name },
  };
  const success = { status: "completed", conclusion: "success", head_sha: sha };
  const workflow = {
    ...success,
    id: 34,
    path: ".github/workflows/ci.yml",
    event: "push",
    head_branch: "main",
    repository: { id: info.link.repoId },
  };
  const job = { ...success, name, run_id: 34, id: 45, html_url: "https://example.org/job/45" };
  const deployment = {
    projectId,
    id: "deployment",
    readyState: "READY",
    target: "production",
    gitSource: { sha },
  };
  const run = {
    checkId: rule.id,
    deploymentId: deployment.id,
    status: "completed",
    conclusion: "succeeded",
    externalId: "45",
  };
  const checks = [rule],
    jobs = [job],
    runs = [run];
  return {
    info,
    rule,
    checks,
    workflow,
    job,
    jobs,
    deployment,
    run,
    runs,
    verify: () => verifyRelease(sha, deployment, verifyConfig(info, checks), runs, workflow, jobs),
  };
}

test("matches the GitHub main job to the exact live Vercel check", () => {
  const f = fixture();
  assert.equal(f.verify(), f.job.html_url);
});

for (const [name, change] of Object.entries({
  pausedAfterRollback: (f) => {
    f.info.autoAssignCustomDomains = false;
  },
  missingRuleId: (f) => {
    delete f.rule.id;
  },
  missingJobIdentity: (f) => {
    delete f.job.id;
    delete f.run.externalId;
  },
  disconnected: (f) => {
    f.info.link = null;
  },
  differentRepo: (f) => {
    f.info.link.repoId++;
  },
  differentBranch: (f) => {
    f.info.link.productionBranch = "staging";
  },
  duplicateGate: (f) => f.checks.push(f.rule),
  nonBlocking: (f) => {
    f.rule.blocks = "none";
  },
  renamedJob: (f) => {
    f.rule.source.externalCheckName = "other";
  },
  wrongDeployment: (f) => {
    f.deployment.gitSource.sha = "b".repeat(40);
  },
  preview: (f) => {
    f.deployment.target = "preview";
  },
  greenPullRequest: (f) => {
    f.workflow.event = "pull_request";
  },
  incompleteCI: (f) => {
    f.workflow.status = "in_progress";
  },
  failedGate: (f) => {
    f.job.conclusion = "failure";
  },
  duplicateJob: (f) => f.jobs.push(f.job),
  noCheck: (f) => f.runs.pop(),
  stillRunning: (f) => {
    f.run.status = "running";
  },
  canceled: (f) => {
    f.run.conclusion = "canceled";
  },
  staleJob: (f) => {
    f.run.externalId = "42";
  },
  staleDeployment: (f) => {
    f.run.deploymentId = "other";
  },
})) {
  test("rejects " + name, () => {
    const f = fixture();
    change(f);
    assert.throws(f.verify);
  });
}
