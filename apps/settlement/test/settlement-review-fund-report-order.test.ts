// spec/settlement/reviewFund.md, "Settlement emits one receipt per counted decision, stops cleanly at cap or budget, and totals each maintainer's payouts"
import { assert, describe, it } from "@effect/vitest";
import { ordinaryFeeBase } from "../src/kernels/fees.ts";
import {
  computePayoutSourceDigest,
  computeReceiptSha256,
  computeReportSha256,
  type ReviewFundGivingReportPayload,
  type ReviewFundMetadataPayload,
  type ReviewFundReceiptPayload,
  verifyGivingReport,
} from "../src/kernels/reviewFundReport.ts";

const fund: ReviewFundMetadataPayload = {
  fundId: "pilot-fund",
  projectId: "demo",
  sponsorName: "Acme Foundation",
  network: "base-sepolia",
  chain: "base",
  vault: "0x555555555555555555555555555555555555abcd",
  assetAddress: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
  assetDecimals: 6,
  createdAt: "2026-12-15T12:00:00.000Z",
};
const period = "2027-01";
const fee = "25000000";

const receipt = (
  sequence: number,
  deciderGithubId: string,
  status: ReviewFundReceiptPayload["status"],
): ReviewFundReceiptPayload => {
  const entry: ReviewFundReceiptPayload = {
    sequence,
    repository: "acme/demo",
    pullNumber: sequence,
    outcome: "merged",
    decidedAt: "2027-01-05T10:00:00.000Z",
    authorLogin: `ext${String(sequence)}`,
    deciderGithubId,
    deciderLogin: `maintainer${deciderGithubId}`,
    status,
    amountBase: status === "paid" ? fee : "0",
    receiptSha256: "0".repeat(64),
  };
  return { ...entry, receiptSha256: computeReceiptSha256(fund, period, entry) };
};

const report = (
  receipts: ReadonlyArray<ReviewFundReceiptPayload>,
  rows: ReadonlyArray<readonly [string, number, number, string]>,
  terms: { readonly cap: string; readonly budget: string },
): ReviewFundGivingReportPayload => {
  const paid = receipts.filter((entry) => entry.status === "paid");
  const base: ReviewFundGivingReportPayload = {
    schemaVersion: "1",
    fund,
    period,
    termsSequence: 1,
    feePerDecisionBase: fee,
    maintainerCapBase: terms.cap,
    monthlyBudgetBase: terms.budget,
    totalPaidBase: String(paid.length * Number(fee)),
    counts: {
      counted: receipts.length,
      paid: paid.length,
      stoppedAtMaintainerCap: receipts.filter((entry) => entry.status === "stopped_at_maintainer_cap").length,
      stoppedAtFundBudget: receipts.filter((entry) => entry.status === "stopped_at_fund_budget").length,
      excluded: receipts.filter((entry) => entry.status === "excluded").length,
    },
    decisionsSha256: "b".repeat(64),
    reportSha256: "0".repeat(64),
    settledAt: "2027-02-01T12:00:00.000Z",
    receipts: [...receipts],
    nextAfter: null,
    payouts: [],
  };
  const reportSha256 = computeReportSha256(base);
  const payouts = rows.map(([githubUserId, decisions, paidDecisions, grossBase]) => {
    const payoutFee = ordinaryFeeBase(BigInt(grossBase));
    return {
      githubUserId,
      githubLogin: `maintainer${githubUserId}`,
      decisions,
      paidDecisions,
      grossBase,
      feeBase: payoutFee.toString(),
      netBase: (BigInt(grossBase) - payoutFee).toString(),
      sourceDigest: computePayoutSourceDigest(fund.fundId, period, githubUserId, grossBase, reportSha256),
      state: "paid" as const,
      paidTransaction: "0xpaidtx01",
    };
  });
  return { ...base, reportSha256, payouts };
};

describe("review fund giving report settlement order", () => {
  it('refuses a budget stop before the budget is spent, even when a later maintainer is paid instead (spec/settlement/reviewFund.md, "Settlement emits one receipt per counted decision, stops cleanly at cap or budget, and totals each maintainer\'s payouts")', () => {
    const verified = verifyGivingReport(
      report(
        [receipt(1, "101", "stopped_at_fund_budget"), receipt(2, "102", "paid")],
        [["102", 1, 1, fee]],
        { cap: "50000000", budget: fee },
      ),
    );
    assert.strictEqual(verified.ok, false);
    assert.strictEqual(verified.checks.monthlyBudget, false);
    assert.deepStrictEqual(verified.violations, [
      'Receipt #1 status "stopped_at_fund_budget" does not follow settlement order: expected "paid" at that point',
    ]);
  });

  it('refuses a maintainer-cap stop before that maintainer reaches the cap (spec/settlement/reviewFund.md, "Settlement emits one receipt per counted decision, stops cleanly at cap or budget, and totals each maintainer\'s payouts")', () => {
    const verified = verifyGivingReport(
      report(
        [receipt(1, "101", "stopped_at_maintainer_cap"), receipt(2, "102", "paid")],
        [["102", 1, 1, fee]],
        { cap: fee, budget: "75000000" },
      ),
    );
    assert.strictEqual(verified.ok, false);
    assert.strictEqual(verified.checks.maintainerCap, false);
    assert.deepStrictEqual(verified.violations, [
      'Receipt #1 status "stopped_at_maintainer_cap" does not follow settlement order: expected "paid" at that point',
    ]);
  });

  it('keeps a report that stops at the cap, then at the budget, verified (spec/settlement/reviewFund.md, "Settlement emits one receipt per counted decision, stops cleanly at cap or budget, and totals each maintainer\'s payouts")', () => {
    const verified = verifyGivingReport(
      report(
        [
          receipt(1, "101", "paid"),
          receipt(2, "101", "stopped_at_maintainer_cap"),
          receipt(3, "102", "paid"),
          receipt(4, "103", "stopped_at_fund_budget"),
          receipt(5, "104", "excluded"),
        ],
        [
          ["101", 2, 1, fee],
          ["102", 1, 1, fee],
        ],
        { cap: fee, budget: "50000000" },
      ),
    );
    assert.strictEqual(verified.ok, true);
    assert.deepStrictEqual(verified.violations, []);
  });
});
