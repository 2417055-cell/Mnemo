import { useState } from 'react';
import { api } from '../api';
import type { SectionProps } from '../section-props';
import type { LabReport } from '../../shared/lab';
import { Panel, Badge, Banner, Empty, Stat, percent } from '../ui';

export default function Lab({ notify }: SectionProps) {
  const [report, setReport] = useState<LabReport | null>(null);
  const [busy, setBusy] = useState(false);

  const run = async () => {
    setBusy(true);
    try {
      const result = await api.runLab();
      setReport(result.report);
      notify(`Lab finished: ${result.report.summary.passed}/${result.report.summary.total} scenarios passed.`);
    } catch (error) {
      notify((error as Error).message, true);
    } finally {
      setBusy(false);
    }
  };

  const metricCards = report
    ? [
        { label: 'Retrieval precision', value: percent(report.metrics.retrievalPrecision, 1) },
        { label: 'Retrieval recall', value: percent(report.metrics.retrievalRecall, 1) },
        { label: 'Precision@5', value: percent(report.metrics.precisionAt5, 1) },
        { label: 'Update accuracy', value: percent(report.metrics.memoryUpdateAccuracy, 1) },
        { label: 'Contradiction accuracy', value: percent(report.metrics.contradictionResolutionAccuracy, 1) },
        { label: 'Deletion leakage rate', value: percent(report.metrics.deletionLeakageRate, 1) },
        { label: 'Unauthorized retrieval rate', value: percent(report.metrics.unauthorizedRetrievalRate, 1) },
        { label: 'Extraction accuracy', value: percent(report.metrics.extractionAccuracy, 1) },
        { label: 'Extraction precision', value: percent(report.metrics.extractionPrecision, 1) },
        { label: 'Portability success', value: percent(report.metrics.portabilitySuccessRate, 1) },
        { label: 'Average retrieval latency', value: `${report.metrics.averageRetrievalLatencyMs} ms` },
        { label: 'Average agent turn', value: `${report.metrics.averageChatTurnLatencyMs} ms` },
      ]
    : [];

  return (
    <>
      <Panel
        title="Memory Intelligence Lab"
        sub="Twelve synthetic scenarios executed against the real engine"
        right={
          <>
            {report ? <Badge tone="info">ran {new Date(report.ranAt).toLocaleTimeString()}</Badge> : null}
            <button className="btn primary" onClick={() => void run()} disabled={busy}>
              {busy ? 'Running…' : report ? 'Run again' : 'Run evaluation'}
            </button>
          </>
        }
      >
        {!report ? (
          <div className="stack">
            <Empty>
              Run the lab to execute the scenarios. Each result is measured in this process: no stored or pre-written numbers.
            </Empty>
            <Banner tone="warn">
              The lab uses synthetic data and deterministic scoring. It evaluates the local engine, not an LLM.
            </Banner>
          </div>
        ) : (
          <div className="stack">
            <div className="inline">
              <Badge tone={report.summary.passRate === 1 ? 'good' : report.summary.passRate >= 0.8 ? 'warn' : 'bad'}>
                {report.summary.passed}/{report.summary.total} passed
              </Badge>
              <Badge>pass rate {percent(report.summary.passRate, 0)}</Badge>
              <Badge>{report.durationMs} ms total</Badge>
            </div>
            <div className="grid cols-4">
              {metricCards.map((metric) => (
                <Stat key={metric.label} label={metric.label} value={metric.value} />
              ))}
            </div>
          </div>
        )}
      </Panel>

      {report ? (
        <>
          <Panel title="Test cases" sub="Expected vs actual, straight from the run">
            <div style={{ overflowX: 'auto' }}>
              <table className="table">
                <thead>
                  <tr>
                    <th>Scenario</th>
                    <th>Group</th>
                    <th>Expected</th>
                    <th>Actual</th>
                    <th>Result</th>
                    <th>Time</th>
                  </tr>
                </thead>
                <tbody>
                  {report.scenarios.map((scenario) => (
                    <tr key={scenario.id}>
                      <td>
                        <div>{scenario.name}</div>
                        <div className="dim small">{scenario.description}</div>
                      </td>
                      <td>{scenario.group}</td>
                      <td className="small muted">{scenario.expected}</td>
                      <td className="small">{scenario.actual}</td>
                      <td>{scenario.pass ? <Badge tone="good">pass</Badge> : <Badge tone="bad">fail</Badge>}</td>
                      <td className="nowrap">{scenario.latencyMs} ms</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Panel>

          <Panel title="Baseline vs Mnemo retrieval" sub="Measured on the same corpus">
            <div className="stack">
              <div className="grid cols-4">
                <Stat label="Mnemo top-1" value={percent(report.baseline.results.mnemoTop1Accuracy, 0)} hint="governed pipeline" />
                <Stat label="Baseline top-1" value={percent(report.baseline.results.baselineTop1Accuracy, 0)} hint="keyword match, no rules" />
                <Stat label="Mnemo restricted leaks" value={report.baseline.results.mnemoRestrictedLeaks} hint="health reads by the Assistant" />
                <Stat label="Baseline restricted leaks" value={report.baseline.results.baselineRestrictedLeaks} hint="health reads by the Assistant" />
              </div>
              <div style={{ overflowX: 'auto' }}>
                <table className="table">
                  <thead>
                    <tr><th>Query</th><th>Agent</th><th>Mnemo answer</th><th>Baseline answer</th></tr>
                  </thead>
                  <tbody>
                    {report.baseline.queries.map((row) => (
                      <tr key={row.query}>
                        <td className="small">{row.query}</td>
                        <td className="mono-sm">{row.agentId}</td>
                        <td className="small">
                          {row.mnemoTop}{' '}
                          {row.mnemoCorrect ? <Badge tone="good">correct</Badge> : <Badge tone="bad">wrong</Badge>}
                          {row.mnemoLeakedRestricted ? <Badge tone="bad">leak</Badge> : null}
                        </td>
                        <td className="small">
                          {row.baselineTop}{' '}
                          {row.baselineCorrect ? <Badge tone="good">correct</Badge> : <Badge tone="bad">wrong</Badge>}
                          {row.baselineLeakedRestricted ? <Badge tone="bad">leak</Badge> : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="small muted">{report.baseline.method}</p>
              <p className="small">{report.baseline.conclusion}</p>
            </div>
          </Panel>

          <Panel title={report.experiment.name} sub="Research experiment: forgetting vs outdated-memory errors">
            <div className="stack">
              <Banner tone="info">{report.experiment.hypothesis}</Banner>
              <div className="grid cols-4">
                <Stat
                  label="Outdated errors — governed"
                  value={percent(report.experiment.results.outdatedErrorRateWithForgetting, 1)}
                  hint="expiry enforced"
                />
                <Stat
                  label="Outdated errors — baseline"
                  value={percent(report.experiment.results.outdatedErrorRateWithoutForgetting, 1)}
                  hint="expiry ignored"
                />
                <Stat label="Sample size" value={report.experiment.results.sampleSize} hint="controlled city pairs" />
                <Stat label="Valid recall" value={percent(report.experiment.results.validRecallWithForgetting, 0)} hint="standing fact still found" />
              </div>
              <table className="table">
                <thead>
                  <tr><th>Case</th><th>Error with forgetting</th><th>Error without forgetting</th></tr>
                </thead>
                <tbody>
                  {report.experiment.cases.map((c) => (
                    <tr key={c.case}>
                      <td className="small">{c.case}</td>
                      <td>{c.errorWithForgetting ? <Badge tone="bad">outdated answer</Badge> : <Badge tone="good">correct</Badge>}</td>
                      <td>{c.errorWithoutForgetting ? <Badge tone="bad">outdated answer</Badge> : <Badge tone="good">correct</Badge>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="small muted">{report.experiment.method}</p>
              <p className="small">{report.experiment.conclusion}</p>
            </div>
          </Panel>

          <div className="split">
            <Panel title="Token efficiency">
              <table className="table">
                <tbody>
                  <tr><td className="dim">Baseline context (all turns)</td><td className="right">{report.metrics.tokenEfficiency.baselineContextTokens} tokens</td></tr>
                  <tr><td className="dim">Memory store (compressed facts)</td><td className="right">{report.metrics.tokenEfficiency.storedMemoryTokens} tokens</td></tr>
                  <tr><td className="dim">Average retrieved tokens</td><td className="right">{report.metrics.tokenEfficiency.averageRetrievedTokens}</td></tr>
                  <tr><td className="dim">Retrieval savings</td><td className="right">{report.metrics.tokenEfficiency.retrievalSavingsPercent}%</td></tr>
                  <tr><td className="dim">Retrieval runs measured</td><td className="right">{report.metrics.counts.retrievalRuns}</td></tr>
                  <tr><td className="dim">Blocked attempts measured</td><td className="right">{report.metrics.counts.blockedAttempts}</td></tr>
                </tbody>
              </table>
            </Panel>
            <Panel title="Method and limits">
              <ul className="small muted" style={{ margin: 0, paddingLeft: 18 }}>
                {report.notes.map((note) => (
                  <li key={note} style={{ marginBottom: 6 }}>{note}</li>
                ))}
              </ul>
            </Panel>
          </div>
        </>
      ) : null}
    </>
  );
}
