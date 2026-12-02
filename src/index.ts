import express from "express";
import cors from "cors";
import fs from "fs";
import path from "path";
import { env, getMissingEnvVars, getAllowedCorsOrigins } from "./lib/env";
import { handleMcpHttp } from "./mcpHttp";
import { handleWebhook } from "./github/webhookHandler";
import { handleRegister } from "./api/register";
import { handleStatus, handleList, handleGrantById } from "./api/status";
import {
  handleAgentBriefing,
  handleAgentGrants,
  handleAgentStatus,
  handleAgentSetupLink,
} from "./api/agent";
import { handleAgentLinkGithub, handleInspectGithubMagicLink } from "./api/githubMagicLink";
import {
  handleReportShip,
  handleGetShipReport,
  handleListShipReports,
} from "./api/shipReport";
import {
  handleAgentFeeTokens,
  handleAgentPrepareLock,
  handleAgentConfirmLock,
  handleAgentLock,
} from "./api/agentLock";
import { handleBankrFeeTokens, handleBankrTokenInfo } from "./api/bankr";
import { handleGitlawbRepoLookup, handleGitlawbSetupInfo } from "./api/gitlawb";
import { handleGitlawbWebhook } from "./gitlawb/webhookHandler";
import {
  handleExplore,
  handleByToken,
  handleByDev,
  handlePostDevReview,
  handleLeaderboard,
} from "./api/explore";
import { handleSearch, handleRecentPushes, handleLockDetail } from "./api/discovery";
import { handleGetDevProfile, handlePatchDevProfile } from "./api/devProfile";
import {
  handleListLinkedWallets,
  handleWalletLinkChallenge,
  handleWalletLinkConfirm,
  handleWalletLinkMagicSession,
} from "./api/devWallets";
import { handleGrantsByRecipient } from "./api/grants";
import { handleDevSimulatePush } from "./api/devSimulate";
import { handleOAuthRedirect, handleOAuthCallback } from "./api/oauth";
import {
  handleRepoClaimChallenge,
  handleRepoClaimPrepareFile,
  handleRepoClaimStatus,
  handleRepoClaimGet,
} from "./api/repoClaims";
import { handleGithubRepoLookup, handleGithubReposList } from "./api/githubRepo";
import { handleGithubAuthMe, handleGithubAuthLogout } from "./api/githubAuth";
import { handleAdminDeleteGrant } from "./api/adminGrants";
import { handleAdminBackfillPushes } from "./api/adminBackfill";
import { handleGithubInstallationLookup } from "./api/githubInstall";
import { handleLaunchVerifyGithub, handleLaunchEnrollmentLookup, handleLaunchedProjects, handlePrepareLaunch, handleCountAttestation, handleLaunchOnboard } from "./api/launchVerify";
import { handleLaunchDirectory } from "./api/launchDirectory";
import {
  handleEnrolReviewer,
  handleReviewPush,
  handleReviewQueue,
  handleGetPushReviews,
} from "./api/swarmReview";
import { settlePendingSwarmPushes } from "./github/processPush";
import {
  handleLiteConnectStart,
  handleLiteConnectVerify,
  handleLiteVerify,
  handleLiteStatus,
  handleLiteRotate,
  handleLiteDisconnect,
} from "./api/liteConnect";
import { handleLiteBell } from "./github/liteBell";
import { runLiteSweep } from "./github/liteSweep";
import { swarmReviewWindowHours, SWARM_SETTLE_INTERVAL_MS, SWARM_QUORUM } from "./lib/swarmReview";

const app = express();

const WEBHOOK_PATHS = new Set(["/api/webhook/github", "/api/webhook/gitlawb", "/api/lite/bell"]);

function isWebhookPath(path: string): boolean {
  return WEBHOOK_PATHS.has(path);
}

// ─── Raw body capture (needed for GitHub webhook signature verification) ──────
app.use(
  (req, res, next) => {
    if (!isWebhookPath(req.path)) {
      next();
      return;
    }
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("error", next);
    req.on("end", () => {
      const rawBody = Buffer.concat(chunks);
      (req as express.Request & { rawBody?: Buffer }).rawBody = rawBody;
      try {
        req.body = JSON.parse(rawBody.toString("utf8")) as unknown;
      } catch {
        req.body = {};
      }
      next();
    });
  },
);

const allowedOrigins = getAllowedCorsOrigins();

app.use((req, res, next) => {
  if (isWebhookPath(req.path)) {
    next();
    return;
  }
  express.json()(req, res, next);
});
app.use(
  cors({
    origin(origin, callback) {
      // Allow server-to-server / curl (no Origin header)
      if (!origin) {
        callback(null, true);
        return;
      }
      if (allowedOrigins.includes(origin)) {
        callback(null, origin);
        return;
      }
      callback(null, false);
    },
    credentials: true,
    allowedHeaders: ["Content-Type", "x-wallet-address", "x-client"],
  }),
);

// ─── Health ───────────────────────────────────────────────────────────────────
app.get("/health", (_req, res) => {
  const missing = getMissingEnvVars();
  res.json({
    ok: true,
    service: "github-vesting",
    configured: missing.length === 0,
    ...(missing.length ? { missingEnv: missing } : {}),
    // Reviewer swarm (mandatory-window rule, 2026-11-26): every grant
    // push opens a review window of this many hours; quorum PASS
    // counts it early, expiry with no FAIL counts it via the verifier.
    swarmReview: { mandatory: true, windowHours: swarmReviewWindowHours(), quorum: SWARM_QUORUM },
    connectLite: { enabled: true, sweepIntervalMs: env.LITE_SWEEP_INTERVAL_MS },
    ts: new Date().toISOString(),
  });
});

app.get("/agent.md", (_req, res) => {
  const docPath = path.join(__dirname, "..", "docs", "agent.md");
  try {
    res.type("text/markdown").send(fs.readFileSync(docPath, "utf8"));
  } catch {
    res.status(404).type("text/plain").send("agent.md not found");
  }
});

// Claude skill, served from this API so agents can install it from the
// product domain — no GitHub (or any code host) involved in distribution.
// Remote MCP endpoint (Streamable HTTP, stateless) — the public MCP link:
// https://api.proofofdev.xyz/mcp. Tools are shared with the stdio server
// via src/lib/mcpTools.ts; see src/mcpHttp.ts for the exposure notes.
app.all("/mcp", (req, res) => void handleMcpHttp(req, res));

app.get("/claude-skill.md", (_req, res) => {
  const skillPath = path.join(__dirname, "..", "skills", "claude-vesting", "SKILL.md");
  try {
    res.type("text/markdown").send(fs.readFileSync(skillPath, "utf8"));
  } catch {
    res.status(404).type("text/plain").send("claude skill not found");
  }
});

// ─── GitHub webhook (receives push events from installed repos) ───────────────
app.post("/api/webhook/github", (req, res) => void handleWebhook(req, res));
app.post("/api/webhook/gitlawb", (req, res) => void handleGitlawbWebhook(req, res));

// ─── OAuth ────────────────────────────────────────────────────────────────────
app.get("/api/oauth/github", handleOAuthRedirect);
app.get("/api/oauth/github/callback", (req, res) => void handleOAuthCallback(req, res));
app.get("/api/link-github/inspect", (req, res) => void handleInspectGithubMagicLink(req, res));
app.get("/api/auth/github/me", (req, res) => void handleGithubAuthMe(req, res));
app.post("/api/auth/github/logout", (req, res) => void handleGithubAuthLogout(req, res));
app.get("/api/github/installation", (req, res) => void handleGithubInstallationLookup(req, res));
app.post("/api/repo-claims/challenge", (req, res) => void handleRepoClaimChallenge(req, res));
app.post("/api/repo-claims/prepare-file", (req, res) => void handleRepoClaimPrepareFile(req, res));
app.get("/api/repo-claims/status", (req, res) => void handleRepoClaimStatus(req, res));
app.get("/api/repo-claims/:owner/:repoName", (req, res) => void handleRepoClaimGet(req, res));
app.get("/api/github/repo", (req, res) => void handleGithubRepoLookup(req, res));
app.get("/api/github/repos", (req, res) => void handleGithubReposList(req, res));

// ─── Vesting API ──────────────────────────────────────────────────────────────
app.post("/api/vesting/register", (req, res) => void handleRegister(req, res));
app.post("/api/admin/delete-grant", (req, res) => void handleAdminDeleteGrant(req, res));
app.post("/api/admin/backfill-pushes", (req, res) => void handleAdminBackfillPushes(req, res));
app.get("/api/vesting/grants", (req, res) => void handleGrantsByRecipient(req, res));
app.get("/api/vesting/status/:repoId", (req, res) => void handleStatus(req, res));
app.get("/api/vesting/grant/:grantId", (req, res) => void handleGrantById(req, res));
app.get("/api/vesting/status", (req, res) => void handleStatus(req, res));
app.get("/api/vesting/list", (req, res) => void handleList(req, res));
app.post("/api/dev/simulate-push", (req, res) => void handleDevSimulatePush(req, res));

// ─── Bankr + discovery ─────────────────────────────────────────────────────────
app.get("/api/bankr/fee-tokens", (req, res) => void handleBankrFeeTokens(req, res));
app.get("/api/bankr/token-info", (req, res) => void handleBankrTokenInfo(req, res));
app.get("/api/gitlawb/repo", (req, res) => void handleGitlawbRepoLookup(req, res));
app.get("/api/gitlawb/setup", (req, res) => void handleGitlawbSetupInfo(req, res));
app.get("/api/vesting/explore", (req, res) => void handleExplore(req, res));
app.get("/api/vesting/search", (req, res) => void handleSearch(req, res));
app.get("/api/vesting/recent-pushes", (req, res) => void handleRecentPushes(req, res));
app.get("/api/vesting/lock/:owner/:repoName", (req, res) => void handleLockDetail(req, res));
app.get("/api/vesting/lock", (req, res) => void handleLockDetail(req, res));
app.get("/api/vesting/by-token/:token", (req, res) => void handleByToken(req, res));
app.get("/api/vesting/by-token", (req, res) => void handleByToken(req, res));
app.get("/api/vesting/by-dev/:login", (req, res) => void handleByDev(req, res));
app.get("/api/vesting/by-dev", (req, res) => void handleByDev(req, res));
app.get("/api/vesting/dev-profile/:login", (req, res) => void handleGetDevProfile(req, res));
app.patch("/api/vesting/dev-profile/:login", (req, res) => void handlePatchDevProfile(req, res));
app.get("/api/dev/link-wallet/:login", (req, res) => void handleListLinkedWallets(req, res));
app.post("/api/dev/link-wallet/challenge", (req, res) => void handleWalletLinkChallenge(req, res));
app.post("/api/dev/link-wallet/confirm", (req, res) => void handleWalletLinkConfirm(req, res));
app.post("/api/dev/link-wallet/magic-session", (req, res) => void handleWalletLinkMagicSession(req, res));
app.post("/api/vesting/by-dev/:login/reviews", (req, res) => void handlePostDevReview(req, res));
app.get("/api/vesting/leaderboard", (req, res) => void handleLeaderboard(req, res));

// ─── Launch gate (Step 0 of any launch/deploy — platform AND agent paths) ──
app.post("/api/launch/verify-github", (req, res) => void handleLaunchVerifyGithub(req, res));
app.post("/api/launch/prepare-launch", (req, res) => void handlePrepareLaunch(req, res));
app.post("/api/launch/onboard", (req, res) => void handleLaunchOnboard(req, res));
app.post("/api/launch/count-attestation", (req, res) => void handleCountAttestation(req, res));
app.get("/api/launch/enrollment", (req, res) => void handleLaunchEnrollmentLookup(req, res));
app.get("/api/launch/projects", (req, res) => void handleLaunchedProjects(req, res));
app.get("/api/launch/directory", (req, res) => void handleLaunchDirectory(req, res));

// ─── Connect Lite (public repos, locks only — design AUTO-CONNECT-LITE) ─────
app.post("/api/lite/connect/start", (req, res) => void handleLiteConnectStart(req, res));
app.post("/api/lite/connect/verify", (req, res) => void handleLiteConnectVerify(req, res));
app.post("/api/lite/verify", (req, res) => void handleLiteVerify(req, res));
app.get("/api/lite/status", (req, res) => void handleLiteStatus(req, res));
app.post("/api/lite/rotate", (req, res) => void handleLiteRotate(req, res));
app.post("/api/lite/disconnect", (req, res) => void handleLiteDisconnect(req, res));
app.post("/api/lite/bell", (req, res) => void handleLiteBell(req, res));

// ─── Bankr agent API (for @bankrbot skill) ───────────────────────────────────
app.get("/api/agent/briefing", (req, res) => void handleAgentBriefing(req, res));
app.get("/api/agent/grants", (req, res) => void handleAgentGrants(req, res));
app.get("/api/agent/status", (req, res) => void handleAgentStatus(req, res));
app.get("/api/agent/setup-link", (req, res) => void handleAgentSetupLink(req, res));
app.get("/api/agent/fee-tokens", (req, res) => void handleAgentFeeTokens(req, res));
app.post("/api/agent/prepare-lock", (req, res) => void handleAgentPrepareLock(req, res));
app.post("/api/agent/confirm-lock", (req, res) => void handleAgentConfirmLock(req, res));
app.post("/api/agent/lock", (req, res) => void handleAgentLock(req, res));
app.post("/api/agent/link-github", (req, res) => void handleAgentLinkGithub(req, res));
app.post("/api/agent/report-ship", (req, res) => void handleReportShip(req, res));
app.get("/api/agent/ship-report", (req, res) => void handleGetShipReport(req, res));
app.get("/api/agent/ship-reports", (req, res) => void handleListShipReports(req, res));

// ─── Reviewer swarm (attestations gate counting; settlement is the webhook) ──
app.post("/api/agent/enrol-reviewer", (req, res) => void handleEnrolReviewer(req, res));
app.get("/api/agent/review-queue", (req, res) => void handleReviewQueue(req, res));
app.post("/api/agent/review-push", (req, res) => void handleReviewPush(req, res));
app.get("/api/agent/push-reviews", (req, res) => void handleGetPushReviews(req, res));

// Body-parser failures on /mcp must surface as JSON-RPC parse errors, not
// Express's default HTML error page (MCP clients can't parse HTML).
app.use((err: unknown, req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (req.path === "/mcp" && err instanceof SyntaxError) {
    res.status(400).json({
      jsonrpc: "2.0",
      error: { code: -32700, message: "Parse error" },
      id: null,
    });
    return;
  }
  next(err);
});

// ─── Start ────────────────────────────────────────────────────────────────────
app.listen(env.PORT, env.HOST, () => {
  const missing = getMissingEnvVars();
  console.log(`[github-vesting] Server running on ${env.HOST}:${env.PORT}`);
  if (missing.length) {
    console.warn(`[github-vesting] Missing env vars (API features limited): ${missing.join(", ")}`);
  }
  console.log(`[github-vesting] Webhook URL: ${env.SERVER_URL}/api/webhook/github`);
  console.log(`[github-vesting] GitLawb webhook: ${env.SERVER_URL}/api/webhook/gitlawb`);
  console.log(`[github-vesting] Agent API: ${env.SERVER_URL}/api/agent/briefing`);
});

// ─── Swarm settler ────────────────────────────────────────────────────────────
// Finalises pushes inside their mandatory review window when the gate
// resolves (quorum, FAIL veto, or window expiry → verifier fallback).
// The sweep only ever runs the platform counting path; it cannot force
// a count the gate did not return. Disable with SWARM_SETTLER_DISABLED=1.
if (process.env.SWARM_SETTLER_DISABLED !== "1") {
  const timer = setInterval(() => {
    void settlePendingSwarmPushes()
      .then((r) => {
        if (r.settled > 0 || r.vetoed > 0) {
          console.log(
            `[swarmSettler] sweep: ${r.settled} counted, ${r.vetoed} vetoed, ${r.stillPending} still pending`,
          );
        }
      })
      .catch((err) => console.warn("[swarmSettler] sweep failed (will retry):", err));
  }, SWARM_SETTLE_INTERVAL_MS);
  timer.unref();
  console.log(
    `[github-vesting] Swarm settler running every ${SWARM_SETTLE_INTERVAL_MS}ms (review window ${swarmReviewWindowHours()}h)`,
  );
}

// ─── Connect Lite reconciliation sweep ────────────────────────────────────────
// Walks every lite connection's production branch on GitHub and runs
// missed events through the identical counting pipeline (design §8).
// Disable with LITE_SWEEP_DISABLED=1.
if (process.env.LITE_SWEEP_DISABLED !== "1") {
  const liteTimer = setInterval(() => {
    void runLiteSweep().catch((err) =>
      console.warn("[liteSweep] pass failed (will retry):", err),
    );
  }, Math.min(60_000, env.LITE_SWEEP_INTERVAL_MS));
  liteTimer.unref();
  console.log(
    `[github-vesting] Connect Lite sweep armed (per-connection cadence ${env.LITE_SWEEP_INTERVAL_MS}ms)`,
  );
}

export default app;
