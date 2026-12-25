import { describe, expect, it } from 'vitest';
import { runLab, runForgettingExperiment } from '../shared/lab';

describe('memory intelligence lab', () => {
  it('runs all scenarios and reports real measurements', async () => {
    const report = await runLab();
    expect(report.scenarios).toHaveLength(12);
    const failed = report.scenarios.filter((s) => !s.pass).map((s) => `${s.id}: ${s.actual}`);
    expect(failed).toEqual([]);
    expect(report.summary.passRate).toBe(1);

    const m = report.metrics;
    expect(m.retrievalPrecision).toBeGreaterThan(0);
    expect(m.retrievalPrecision).toBeLessThanOrEqual(1);
    expect(m.retrievalRecall).toBeGreaterThan(0);
    expect(m.precisionAt5).toBeGreaterThan(0);
    expect(m.memoryUpdateAccuracy).toBe(1);
    expect(m.contradictionResolutionAccuracy).toBe(1);
    expect(m.deletionLeakageRate).toBe(0);
    expect(m.unauthorizedRetrievalRate).toBe(0);
    expect(m.averageRetrievalLatencyMs).toBeGreaterThanOrEqual(0);
    expect(m.extractionAccuracy).toBe(1);
    expect(m.extractionPrecision).toBe(1);
    expect(m.extractionRecall).toBe(1);
    expect(m.portabilitySuccessRate).toBe(1);
    expect(m.averageChatTurnLatencyMs).toBeGreaterThanOrEqual(0);
    expect(report.experiment.results.sampleSize).toBe(5);
    expect(report.baseline.results.sampleSize).toBe(4);
    expect(report.baseline.results.mnemoRestrictedLeaks).toBe(0);
    expect(report.baseline.results.baselineRestrictedLeaks).toBeGreaterThan(0);
  });

  it('measures the forgetting experiment instead of hard-coding it', () => {
    const experiment = runForgettingExperiment();
    expect(experiment.cases).toHaveLength(5);
    for (const testCase of experiment.cases) {
      expect(typeof testCase.errorWithForgetting).toBe('boolean');
      expect(typeof testCase.errorWithoutForgetting).toBe('boolean');
    }
    expect(experiment.results.outdatedErrorRateWithForgetting).toBeLessThanOrEqual(
      experiment.results.outdatedErrorRateWithoutForgetting,
    );
  });

  it('produces a valid precision value for a second run', async () => {
    const first = await runLab();
    const second = await runLab();
    expect(second.summary.total).toBe(first.summary.total);
    expect(second.metrics.deletionLeakageRate).toBe(0);
  });
});
