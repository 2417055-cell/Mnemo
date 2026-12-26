/**
 * Live document checks against a running Mnemo API and the real model key.
 *
 * Run with the API already started:
 *   API_URL=http://127.0.0.1:8791 node scripts/verify-documents.mjs
 *
 * Use the "failure" phase against a server started with a deliberately bad
 * Gemini key to check the failure path with a real provider rejection.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const API = (process.env.API_URL ?? 'http://127.0.0.1:8787').replace(/\/$/, '');
const PHASE = process.argv[2] ?? 'main';
const PASSWORD = 'verify-password-123';
const fixtures = (name) => resolve('tests/fixtures', name);

let passed = 0;
let failed = 0;
const failures = [];

function check(name, condition, detail = '') {
  if (condition) {
    passed += 1;
    console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`);
  } else {
    failed += 1;
    failures.push(name);
    console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

function scanForKey(text) {
  const key = process.env.GEMINI_API_KEY;
  if (key && key.length > 10 && text.includes(key)) {
    throw new Error('The API key appeared in a response body.');
  }
}

async function raw(path, { token, method = 'GET', body, form } = {}) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(`${API}${path}`, {
    method,
    headers,
    body: form ?? (body !== undefined ? JSON.stringify(body) : undefined),
  });
  const text = await response.text();
  scanForKey(text);
  let payload = {};
  try {
    payload = text ? JSON.parse(text) : {};
  } catch {
    payload = { raw: text };
  }
  return { status: response.status, payload };
}

async function call(path, options) {
  const result = await raw(path, options);
  if (result.status >= 400) {
    throw new Error(`${options?.method ?? 'GET'} ${path} failed (${result.status}): ${result.payload.error ?? 'unknown'}`);
  }
  return result.payload;
}

async function upload(token, name, filename = name) {
  const file = readFileSync(fixtures(name));
  const form = new FormData();
  form.append('file', new Blob([file]), filename);
  return raw('/api/documents', { token, method: 'POST', form });
}

async function ask(token, message, agentId = 'owner') {
  const result = await call('/api/chat', {
    token,
    method: 'POST',
    body: { message, agentId, useLlm: true },
  });
  return result.assistantMessage;
}

async function register(label) {
  const email = `doc-${label}-${Date.now()}@example.com`;
  const result = await call('/api/auth/register', {
    method: 'POST',
    body: { email, password: PASSWORD, firstName: 'Verifier' },
  });
  return { token: result.token, email };
}

function sourceNames(message) {
  return (message.sources ?? []).map((source) => source.documentName);
}

async function main() {
  const health = await call('/api/health');
  check('API is reachable', health.ok === true);
  check('A model key is configured', Boolean(health.llm?.configured), health.llm?.provider ?? 'none');

  const a = await register('a');
  const b = await register('b');
  const baseline = await call('/api/state', { token: a.token });

  // ---- uploads and extraction
  const pdfUpload = await upload(a.token, 'biology.pdf');
  check('PDF upload is accepted', pdfUpload.status === 201, `status ${pdfUpload.status}`);
  const pdf = pdfUpload.payload.document;
  check(
    'PDF text and page numbers are extracted',
    pdf?.kind === 'pdf' && pdf.pageCount === 2 && pdf.sectionCount >= 2 && pdf.wordCount > 20,
    `${pdf?.pageCount} pages, ${pdf?.sectionCount} sections, ${pdf?.wordCount} words`,
  );
  check(
    'PDF upload says documents are not personal memories',
    /separate from personal memory/i.test(pdfUpload.payload.memoryNote ?? ''),
  );

  const pptxUpload = await upload(a.token, 'neural-networks.pptx');
  const pptx = pptxUpload.payload.document;
  check(
    'PPTX slides are extracted',
    pptxUpload.status === 201 && pptx?.kind === 'pptx' && pptx.slideCount === 2 && pptx.sectionCount >= 2,
    `${pptx?.slideCount} slides, ${pptx?.sectionCount} sections`,
  );

  const docxUpload = await upload(a.token, 'biology.docx');
  const docx = docxUpload.payload.document;
  check(
    'DOCX text and headings are extracted',
    docxUpload.status === 201 && docx?.kind === 'docx' && docx.title === 'Photosynthesis Notes',
    `${docx?.sectionCount} sections, title "${docx?.title}"`,
  );

  const physicsUpload = await upload(a.token, 'physics.docx');
  check('Second document upload is accepted', physicsUpload.status === 201);

  const largeUpload = await upload(a.token, 'large-biology.docx');
  const large = largeUpload.payload.document;
  check(
    'Large document is accepted and split into sections',
    largeUpload.status === 201 && large?.sectionCount > 5 && large?.wordCount > 3000,
    `${large?.sectionCount} sections, ${large?.wordCount} words`,
  );

  // ---- rejection
  const fake = await upload(a.token, 'fake.pdf');
  check(
    'File with false PDF name is rejected',
    fake.status === 422 && /not a valid/i.test(fake.payload.error ?? ''),
    fake.payload.error,
  );
  const corrupt = await upload(a.token, 'corrupt.pdf');
  check(
    'Corrupt PDF is rejected with a clear message',
    corrupt.status === 422 && /could not be read|not a valid/i.test(corrupt.payload.error ?? ''),
    corrupt.payload.error,
  );
  const unsupported = await upload(a.token, 'fake.pdf', 'notes.txt');
  check(
    'Unsupported file name is rejected',
    unsupported.status === 400 && /Unsupported file type/i.test(unsupported.payload.error ?? ''),
    unsupported.payload.error,
  );

  const list = await call('/api/documents', { token: a.token });
  check(
    'The owner can see all uploaded document names',
    list.documents.length === 5 && list.documents.some((doc) => doc.name === 'biology.pdf'),
    `${list.documents.length} documents`,
  );

  // ---- real model answers
  const summary = await ask(a.token, 'Summarise biology.pdf. Give the main idea from each page and cite the page numbers.');
  check('Document summary uses the real model', summary.mode === 'llm', `mode ${summary.mode}`);
  check(
    'Summary uses the named PDF, not other uploads',
    (summary.sources ?? []).length > 0 && sourceNames(summary).every((name) => name === 'biology.pdf'),
    sourceNames(summary).join(', '),
  );
  check(
    'Summary cites the real PDF page numbers',
    (summary.sources ?? []).some((source) => source.page === 1) &&
      (summary.sources ?? []).some((source) => source.page === 2),
    (summary.sources ?? []).map((s) => `p.${s.page}`).join(', '),
  );
  check(
    'Summary contains content from the document',
    /mitosis|meiosis|cell division/i.test(summary.text),
    summary.text.slice(0, 100).replace(/\s+/g, ' '),
  );

  const slideAnswer = await ask(
    a.token,
    'In neural-networks.pptx, what does slide 2 say about overfitting? Cite the slide number.',
  );
  check('Slide question uses the real model', slideAnswer.mode === 'llm', `mode ${slideAnswer.mode}`);
  check(
    'Answer cites the real slide number',
    (slideAnswer.sources ?? []).some((source) => source.slide === 2),
    (slideAnswer.sources ?? []).map((s) => `slide ${s.slide}`).join(', '),
  );
  check(
    'Answer talks about overfitting from the slide',
    /overfit/i.test(slideAnswer.text),
    slideAnswer.text.slice(0, 100).replace(/\s+/g, ' '),
  );
  check(
    'No fabricated reference was shown',
    !slideAnswer.text.includes('unverified reference removed'),
  );

  const multi = await ask(
    a.token,
    'Compare photosynthesis in biology.docx with Newton second law in physics.docx. Cite each document.',
  );
  const names = new Set(sourceNames(multi));
  check('Multi-document answer uses the real model', multi.mode === 'llm', `mode ${multi.mode}`);
  check(
    'Both uploaded documents are retrieved for one question',
    names.has('biology.docx') && names.has('physics.docx'),
    [...names].join(', '),
  );
  check(
    'Multi-document answer covers both concepts',
    /photosynthesis/i.test(multi.text) && /newton|force|acceleration/i.test(multi.text),
    multi.text.slice(0, 120).replace(/\s+/g, ' '),
  );

  const notes = await ask(a.token, 'Create revision notes from large-biology.docx.');
  check('Large document question uses the real model', notes.mode === 'llm', `mode ${notes.mode}`);
  check(
    'Large document answer uses only the named document',
    (notes.sources ?? []).length > 0 && sourceNames(notes).every((name) => name === 'large-biology.docx'),
    sourceNames(notes).join(', '),
  );

  // ---- memory separation
  const afterQuestions = await call('/api/state', { token: a.token });
  check(
    'Document uploads and questions did not create personal memories',
    afterQuestions.stats.total === baseline.stats.total,
    `${baseline.stats.total} before, ${afterQuestions.stats.total} after`,
  );
  const remember = await ask(a.token, 'Remember that I am preparing for GATE 2028.');
  check('A personal fact can still be stored', /GATE 2028/.test(remember.text), remember.text.slice(0, 80));
  const afterMemory = await call('/api/state', { token: a.token });
  const memoryText = afterMemory.state.memories.map((memory) => memory.content).join(' | ');
  check(
    'Personal memory contains only the stated fact, not document text',
    /GATE 2028/.test(memoryText) && !/thylakoid|calvin|chlorophyll|mitosis/i.test(memoryText),
    memoryText.slice(0, 100),
  );

  // ---- isolation
  const bList = await call('/api/documents', { token: b.token });
  check('A second account sees no documents', bList.documents.length === 0);
  const bChat = await ask(b.token, 'Summarise biology.pdf.');
  check('A second account cannot use another account document', (bChat.sources ?? []).length === 0);
  const bDelete = await raw(`/api/documents/${pdf.id}`, { token: b.token, method: 'DELETE' });
  check('A second account cannot delete another account document', bDelete.status === 404, `status ${bDelete.status}`);
  const stillThere = await call('/api/documents', { token: a.token });
  check('Owner document survives the other account delete', stillThere.documents.some((doc) => doc.id === pdf.id));

  const demoUpload = await upload(undefined, 'biology.pdf');
  check('The shared demo cannot upload documents', demoUpload.status === 401, `status ${demoUpload.status}`);

  // ---- deletion
  const deleted = await raw(`/api/documents/${pdf.id}`, { token: a.token, method: 'DELETE' });
  check('Owner can delete a document', deleted.status === 200, `status ${deleted.status}`);
  const afterDelete = await call('/api/documents', { token: a.token });
  check(
    'Deleted document leaves the list',
    !afterDelete.documents.some((doc) => doc.id === pdf.id),
    `${afterDelete.documents.length} documents left`,
  );
  const afterDeleteChat = await ask(a.token, 'What does biology.pdf say about mitosis?');
  check(
    'Deleted document is not retrieved again',
    !(afterDeleteChat.sources ?? []).some((source) => source.docId === pdf.id),
  );

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) {
    console.log('Failed checks:', failures.join(', '));
    process.exitCode = 1;
  }
}

async function failure() {
  const health = await call('/api/health');
  check('Failure server is reachable', health.ok === true);
  const a = await register('fail');
  const uploaded = await upload(a.token, 'biology.pdf');
  check('Failure server accepts the document', uploaded.status === 201, `status ${uploaded.status}`);

  const answer = await ask(a.token, 'Explain mitosis in simple language.');
  check('A rejected model key is reported clearly', /rejected the API key/i.test(answer.text), answer.text.slice(-160));
  check('The reply is labelled deterministic, not model-written', answer.mode === 'deterministic', answer.mode);
  check(
    'A safe document excerpt is returned instead of an invented answer',
    /Mitosis produces two genetically identical daughter cells/.test(answer.text),
  );
  check('The fallback keeps the real page reference', (answer.sources ?? []).some((source) => source.page === 1));

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) {
    console.log('Failed checks:', failures.join(', '));
    process.exitCode = 1;
  }
}

const run = PHASE === 'failure' ? failure : main;
run().catch((error) => {
  console.error('Live document checks stopped:', error.message);
  process.exitCode = 1;
});
