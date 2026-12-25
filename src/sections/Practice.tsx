import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import type { SectionProps } from '../section-props';
import type { DocumentSummary } from '../../shared/documents';
import { practiceSourceLabel, type McqQuestion, type PracticeKind, type PracticeQuestion, type VivaQuestion } from '../../shared/practice';
import { Badge, Banner, Empty, Panel } from '../ui';
import { Icon } from '../icons';

function isMcq(question: PracticeQuestion): question is McqQuestion {
  return 'options' in question;
}

export default function Practice({ snap, go, openAuth }: SectionProps) {
  const [documents, setDocuments] = useState<DocumentSummary[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [kind, setKind] = useState<PracticeKind>('mcq');
  const [count, setCount] = useState(5);
  const [questions, setQuestions] = useState<PracticeQuestion[]>([]);
  const [mode, setMode] = useState<'llm' | 'deterministic' | null>(null);
  const [fallback, setFallback] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [index, setIndex] = useState(0);
  const [choice, setChoice] = useState<number | null>(null);
  const [answers, setAnswers] = useState<Record<string, number>>({});
  const [done, setDone] = useState(false);
  const [revealed, setRevealed] = useState<string[]>([]);
  const needsAccount = snap.principal.kind !== 'account';

  const load = useCallback(async () => {
    try {
      const result = await api.listDocuments();
      setDocuments(result.documents);
      setSelected(result.documents.map((doc) => doc.id));
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, snap.principal.email]);

  const resetRun = () => {
    setIndex(0);
    setChoice(null);
    setAnswers({});
    setDone(false);
    setRevealed([]);
  };

  const generate = async () => {
    if (documents.length === 0) return;
    setBusy(true);
    setError(null);
    setFallback(null);
    try {
      const result = await api.generatePractice({
        kind,
        count,
        documentIds: selected.length > 0 ? selected : undefined,
      });
      setQuestions(result.questions);
      setMode(result.mode);
      setFallback(result.fallbackReason);
      resetRun();
    } catch (err) {
      setQuestions([]);
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const submit = () => {
    const question = questions[index];
    if (!question || !isMcq(question) || choice === null) return;
    setAnswers((prev) => ({ ...prev, [question.id]: choice }));
  };

  const current = questions[index];
  const answered = current ? answers[current.id] !== undefined : false;
  const correctCount = questions.filter((question) => isMcq(question) && answers[question.id] === question.answerIndex).length;
  const mcqCount = questions.filter(isMcq).length;

  if (documents.length === 0) {
    return (
      <Panel title="Practice & Quiz" sub="Questions from your own documents">
        <div className="empty-state">
          <span className="empty-icon"><Icon name="quiz" size={28} /></span>
          <h3>No questions without a document</h3>
          <p className="muted small">
            Practice questions are generated from your own uploaded files, so every question has a real source.
            Upload a PDF, PPTX or DOCX file first.
          </p>
          <button className="btn primary" onClick={() => (needsAccount ? openAuth?.() : go('files'))}>
            {needsAccount ? 'Sign in to upload' : 'Go to My Files'}
          </button>
        </div>
      </Panel>
    );
  }

  return (
    <>
      <Panel title="Set up practice" sub="Choose a mode and your material">
        <div className="practice-setup">
          <div className="segmented" role="tablist" aria-label="Practice mode">
            <button className={kind === 'mcq' ? 'on' : ''} onClick={() => { setKind('mcq'); setCount(5); resetRun(); setQuestions([]); setMode(null); }}>
              MCQ practice
            </button>
            <button className={kind === 'viva' ? 'on' : ''} onClick={() => { setKind('viva'); setCount(6); resetRun(); setQuestions([]); setMode(null); }}>
              Viva practice
            </button>
          </div>
          <label className="field">
            <span>Questions</span>
            <select className="input" value={count} onChange={(e) => setCount(Number(e.target.value))}>
              {[3, 5, 6, 8, 10].map((value) => <option key={value} value={value}>{value}</option>)}
            </select>
          </label>
          <button className="btn primary" onClick={() => void generate()} disabled={busy || selected.length === 0}>
            {busy ? 'Writing questions…' : questions.length > 0 ? 'New questions' : 'Generate questions'}
          </button>
        </div>

        <div className="inline doc-pills">
          {documents.map((doc) => (
            <button
              key={doc.id}
              className={`chip ${selected.includes(doc.id) ? 'on' : ''}`}
              onClick={() =>
                setSelected((prev) => (prev.includes(doc.id) ? prev.filter((id) => id !== doc.id) : [...prev, doc.id]))
              }
            >
              {doc.name}
            </button>
          ))}
        </div>
        {selected.length === 0 ? <p className="small muted">Select at least one document.</p> : null}
        {error ? <Banner tone="warn">{error}</Banner> : null}
        {mode ? (
          <div className="inline" style={{ marginTop: 8 }}>
            <Badge tone={mode === 'llm' ? 'good' : 'warn'}>{mode === 'llm' ? 'AI generated' : 'Local question builder'}</Badge>
            {fallback ? <span className="dim small">{fallback}</span> : null}
          </div>
        ) : null}
      </Panel>

      {busy ? (
        <Panel title="Writing practice questions" sub="From the selected pages">
          <div className="typing-dots" aria-label="Questions in progress"><span /><span /><span /></div>
          <p className="small muted">This can take up to a minute.</p>
        </Panel>
      ) : null}

      {!busy && questions.length === 0 && mode ? (
        <Panel title="No questions yet">
          <Empty>Press “Generate questions” to start. If a document is very short, upload a longer one.</Empty>
        </Panel>
      ) : null}

      {!busy && questions.length > 0 && kind === 'mcq' ? (
        done ? (
          <Panel
            title="Your result"
            sub={`${correctCount} of ${mcqCount} correct`}
            right={<button className="btn" onClick={resetRun}>Try again</button>}
          >
            <div className="score-row">
              <strong className="score">{Math.round((correctCount / Math.max(1, mcqCount)) * 100)}%</strong>
              <span className="muted small">{correctCount} correct · {mcqCount - correctCount} to review</span>
            </div>
            <div className="stack review-list">
              {questions.filter(isMcq).map((question, position) => {
                const given = answers[question.id];
                const isRight = given === question.answerIndex;
                return (
                  <div key={question.id} className={`review-item ${isRight ? 'right' : 'wrong'}`}>
                    <div className="inline">
                      <Badge tone={isRight ? 'good' : 'bad'}>{isRight ? 'Correct' : 'Review'}</Badge>
                      <span className="dim small">Q{position + 1}</span>
                    </div>
                    <p className="small">{question.question}</p>
                    {!isRight ? <p className="small">Your answer: {question.options[given] ?? 'not answered'}</p> : null}
                    <p className="small"><strong>Correct: </strong>{question.options[question.answerIndex]}</p>
                    <p className="small muted">{question.explanation}</p>
                    <span className="source-badge">{practiceSourceLabel(question.source)}</span>
                  </div>
                );
              })}
            </div>
            <div className="inline" style={{ marginTop: 12 }}>
              <button className="btn" onClick={resetRun}>Retry these questions</button>
              <button className="btn primary" onClick={() => void generate()}>New questions</button>
            </div>
          </Panel>
        ) : current && isMcq(current) ? (
          <Panel
            title={`Question ${index + 1} of ${questions.length}`}
            sub="Choose one answer, then submit"
            right={<span className="dim small">Score so far: {correctCount}</span>}
          >
            <div className="progress-track" aria-hidden="true">
              <span style={{ width: `${((index + (answered ? 1 : 0)) / questions.length) * 100}%` }} />
            </div>
            <p className="question-text">{current.question}</p>
            <div className="option-list">
              {current.options.map((option, optionIndex) => {
                const chosen = (answered ? answers[current.id] : choice) === optionIndex;
                const showRight = answered && optionIndex === current.answerIndex;
                const showWrong = answered && chosen && optionIndex !== current.answerIndex;
                return (
                  <button
                    key={option}
                    className={`option ${chosen ? 'chosen' : ''} ${showRight ? 'right' : ''} ${showWrong ? 'wrong' : ''}`}
                    onClick={() => !answered && setChoice(optionIndex)}
                    disabled={answered}
                  >
                    <span className="option-letter">{String.fromCharCode(65 + optionIndex)}</span>
                    <span>{option}</span>
                  </button>
                );
              })}
            </div>

            {answered ? (
              <div className={`feedback ${answers[current.id] === current.answerIndex ? 'good' : 'bad'}`}>
                <strong>{answers[current.id] === current.answerIndex ? 'Correct.' : 'Not quite.'}</strong>{' '}
                {current.explanation}
                <div style={{ marginTop: 6 }}>
                  <span className="source-badge">{practiceSourceLabel(current.source)}</span>
                </div>
              </div>
            ) : null}

            <div className="inline" style={{ marginTop: 12 }}>
              {!answered ? (
                <button className="btn primary" onClick={submit} disabled={choice === null}>Submit answer</button>
              ) : index < questions.length - 1 ? (
                <button
                  className="btn primary"
                  onClick={() => {
                    const next = index + 1;
                    setIndex(next);
                    setChoice(answers[questions[next].id] ?? null);
                  }}
                >
                  Next question
                </button>
              ) : (
                <button className="btn primary" onClick={() => setDone(true)}>See result</button>
              )}
            </div>
          </Panel>
        ) : null
      ) : null}

      {!busy && questions.length > 0 && kind === 'viva' ? (
        <Panel
          title={`Viva practice · ${questions.length} questions`}
          sub="Say your answer out loud, then reveal the model answer"
          right={<button className="btn small" onClick={() => void generate()}>New set</button>}
        >
          <div className="stack">
            {questions.map((question, position) => {
              const viva = question as VivaQuestion;
              const open = revealed.includes(viva.id);
              return (
                <div key={viva.id} className="viva-item">
                  <div className="inline" style={{ justifyContent: 'space-between' }}>
                    <span className="dim small">Q{position + 1}</span>
                    <span className="source-badge">{practiceSourceLabel(viva.source)}</span>
                  </div>
                  <p className="question-text small">{viva.question}</p>
                  {open ? (
                    <div className="viva-answer">
                      <p className="small">{viva.answer}</p>
                      <button className="link-btn small" onClick={() => setRevealed((prev) => prev.filter((id) => id !== viva.id))}>
                        Hide answer
                      </button>
                    </div>
                  ) : (
                    <button className="btn small" onClick={() => setRevealed((prev) => [...prev, viva.id])}>Reveal answer</button>
                  )}
                </div>
              );
            })}
          </div>
        </Panel>
      ) : null}
    </>
  );
}
