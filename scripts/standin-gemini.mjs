// Stand-in Gemini endpoint used by scripts/verify-live.mjs.
// It is NOT Gemini. It proves the server-side transport, auth header, retry,
// timeout and response parsing paths when a real key is not available.
import http from 'node:http';

let mode = 'ok';
let calls = 0;

function extract(text) {
  const out = [];
  const gate = text.match(/preparing for (GATE \d{4})/i);
  if (gate) {
    out.push({
      content: `I am preparing for ${gate[1]}.`,
      category: 'study',
      subject: 'user.exam_preparation',
      tags: ['exam', 'learning'],
      origin: 'explicit',
      confidence: 0.95,
      rationale: 'Direct user statement.',
    });
  }
  if (/different examination/i.test(text)) {
    out.push({
      content: 'I am now preparing for a different examination.',
      category: 'study',
      subject: 'user.exam_preparation',
      tags: ['exam', 'learning'],
      origin: 'explicit',
      confidence: 0.8,
      rationale: 'Correction stated by the user.',
    });
  }
  const struggle = text.match(/struggling with ([a-z0-9 ]+?)[.!?]*$/i);
  if (struggle) {
    const topic = struggle[1].trim().toLowerCase();
    out.push({
      content: `I am struggling with ${topic}.`,
      category: 'study',
      subject: `learning.topic.${topic.replace(/\s+/g, '-')}`,
      tags: ['learning', 'struggling'],
      origin: 'explicit',
      confidence: 0.9,
      rationale: 'Topic progress stated by the user.',
    });
  }
  const understand = text.match(/now understand ([a-z0-9 ]+?)[.!?]*$/i);
  if (understand) {
    const topic = understand[1].trim().toLowerCase();
    out.push({
      content: `I now understand ${topic}.`,
      category: 'study',
      subject: `learning.topic.${topic.replace(/\s+/g, '-')}`,
      tags: ['learning', 'completed'],
      origin: 'explicit',
      confidence: 0.9,
      rationale: 'Topic progress stated by the user.',
    });
  }
  const prefer = text.match(/i prefer ([^.]*)\./i);
  if (prefer) {
    out.push({
      content: `I prefer ${prefer[1]}.`,
      category: 'preference',
      subject: 'user.answer_style',
      tags: ['communication', 'learning'],
      origin: 'explicit',
      confidence: 0.9,
      rationale: 'Direct user statement.',
    });
  }
  if (/antihistamines/i.test(text)) {
    out.push({
      content: 'I take antihistamines for a dust allergy.',
      category: 'health',
      subject: 'user.medication',
      tags: ['health'],
      origin: 'explicit',
      confidence: 0.95,
      rationale: 'Direct user statement.',
    });
  }
  return out;
}

const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (chunk) => {
    body += chunk;
  });
  req.on('end', () => {
    if (req.url === '/__mode') {
      mode = JSON.parse(body).mode;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ mode }));
      return;
    }
    if (req.url === '/__stats') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ calls, mode }));
      return;
    }
    calls += 1;

    if (mode === 'slow') {
      setTimeout(() => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'late answer' }] } }] }));
      }, 5000);
      return;
    }
    if (mode === '401') {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { code: 401, message: 'API key not valid.', status: 'UNAUTHENTICATED' } }));
      return;
    }
    if (mode === '500') {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { code: 500, message: 'Internal error.' } }));
      return;
    }

    let parsed;
    try {
      parsed = JSON.parse(body);
    } catch {
      res.writeHead(400);
      res.end('bad json');
      return;
    }
    const system = parsed.systemInstruction?.parts?.[0]?.text ?? '';
    const user = parsed.contents?.[0]?.parts?.[0]?.text ?? '';

    if (parsed.generationConfig?.responseMimeType === 'application/json') {
      const memories = extract(user);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: JSON.stringify({ memories }) }] }, finishReason: 'STOP' }],
        }),
      );
      return;
    }

    const memoryLines = (user.match(/^\d+\. \[[^\]]+\] .*$/gm) ?? []).join(' ');
    const learning = /Learning context/.test(user)
      ? (user.split('Learning context')[1] ?? '').split('\n\n')[0]
      : '';
    const text = [
      'STAND-IN MODEL ANSWER.',
      `Question seen: ${(user.match(/Question: (.*)$/m) ?? [])[1] ?? '(none)'}`,
      memoryLines ? `Memories I was given: ${memoryLines}` : 'No memory was given for this question.',
      learning ? 'Learning context I was given: yes.' : 'No learning context was given.',
      system.includes('Mnemo') ? 'System prompt: Mnemo study assistant.' : 'System prompt: unknown.',
    ].join('\n');

    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text }] }, finishReason: 'STOP' }] }));
  });
});

server.listen(8790, '0.0.0.0', () => console.log('stand-in gemini on 8790'));
