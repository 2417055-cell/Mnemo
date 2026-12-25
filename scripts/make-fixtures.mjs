/**
 * Builds the small document fixtures used by tests and live checks.
 * Run: node scripts/make-fixtures.mjs
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import JSZip from 'jszip';

const outDir = join(process.cwd(), 'tests', 'fixtures');
mkdirSync(outDir, { recursive: true });

function pdfEscape(text) {
  return text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

function contentStream(heading, lines) {
  const commands = ['BT', '/F2 20 Tf', '72 720 Td', `(${pdfEscape(heading)}) Tj`, '/F1 11 Tf', '0 -34 Td'];
  lines.forEach((line, index) => {
    if (index > 0) commands.push('0 -17 Td');
    commands.push(`(${pdfEscape(line)}) Tj`);
  });
  commands.push('ET');
  return commands.join('\n');
}

/** A small, valid PDF with two pages and real page numbers. */
function makePdf() {
  const pages = [
    {
      heading: 'Cell Division',
      lines: [
        'Mitosis produces two genetically identical daughter cells.',
        'The cell cycle has four main phases: G1, S, G2 and M.',
        'DNA is copied during the S phase of the cell cycle.',
      ],
    },
    {
      heading: 'Meiosis',
      lines: [
        'Meiosis produces four haploid gametes.',
        'Crossing over during prophase I increases genetic variation.',
        'Meiosis has two rounds of division, meiosis I and meiosis II.',
      ],
    },
  ];

  const objects = [];
  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objects[2] = `<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>`;
  objects[3] =
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 7 0 R /F2 8 0 R >> >> /Contents 4 0 R >>';
  objects[4] = null; // content, filled below
  objects[5] =
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 7 0 R /F2 8 0 R >> >> /Contents 6 0 R >>';
  objects[6] = null; // content
  objects[7] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
  objects[8] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>';
  objects[9] = '<< /Title (Cell Division Notes) /Author (Mnemo Test) >>';

  const streams = pages.map((page) => contentStream(page.heading, page.lines));
  objects[4] = `<< /Length ${Buffer.byteLength(streams[0])} >>\nstream\n${streams[0]}\nendstream`;
  objects[6] = `<< /Length ${Buffer.byteLength(streams[1])} >>\nstream\n${streams[1]}\nendstream`;

  const header = '%PDF-1.4\n%\u00e2\u00e3\u00cf\u00d3\n';
  let body = '';
  const offsets = [];
  for (let i = 1; i < objects.length; i += 1) {
    offsets[i] = Buffer.byteLength(header + body);
    body += `${i} 0 obj\n${objects[i]}\nendobj\n`;
  }
  const xrefOffset = Buffer.byteLength(header + body);
  let xref = `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < objects.length; i += 1) {
    xref += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  const trailer = `trailer\n<< /Size ${objects.length} /Root 1 0 R /Info 9 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(header + body + xref + trailer, 'latin1');
}

const CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
  <Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>
  <Override PartName="/ppt/slides/slide2.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>
  <Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
</Types>`;

const ROOT_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

function docParagraph(text, heading = false) {
  const style = heading ? '<w:pPr><w:pStyle w:val="Heading1"/></w:pPr>' : '';
  return `<w:p>${style}<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
}

function coreXml(title, creator) {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <dc:title>${title}</dc:title>
  <dc:creator>${creator}</dc:creator>
</cp:coreProperties>`;
}

async function makeDocx(path, title, blocks) {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', CONTENT_TYPES);
  zip.file('_rels/.rels', ROOT_RELS);
  zip.file(
    'word/document.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${blocks.join('')}</w:body></w:document>`,
  );
  zip.file('docProps/core.xml', coreXml(title, 'Mnemo Test'));
  writeFileSync(path, await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
}

function slideXml(title, paragraphs) {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree>
    <p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
      <p:txBody><a:bodyPr/><a:p><a:r><a:t>${title}</a:t></a:r></a:p></p:txBody></p:sp>
    <p:sp><p:nvSpPr><p:cNvPr id="3" name="Body"/><p:cNvSpPr/><p:nvPr><p:ph idx="1"/></p:nvPr></p:nvSpPr>
      <p:txBody><a:bodyPr/>${paragraphs.map((text) => `<a:p><a:r><a:t>${text}</a:t></a:r></a:p>`).join('')}</p:txBody></p:sp>
  </p:spTree></p:cSld>
</p:sld>`;
}

async function makePptx(path, title, slides, order = slides.map((_, index) => index + 1)) {
  const zip = new JSZip();
  const slideIds = order
    .map((fileNumber, index) => `<p:sldId id="${256 + index}" r:id="rId${fileNumber}"/>`)
    .join('');
  zip.file('[Content_Types].xml', CONTENT_TYPES);
  zip.file('_rels/.rels', ROOT_RELS);
  zip.file(
    'ppt/presentation.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <p:sldIdLst>${slideIds}</p:sldIdLst>
</p:presentation>`,
  );
  zip.file(
    'ppt/_rels/presentation.xml.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/>
</Relationships>`,
  );
  slides.forEach((slide, index) => {
    zip.file(`ppt/slides/slide${index + 1}.xml`, slideXml(slide.title, slide.paragraphs));
  });
  zip.file('docProps/core.xml', coreXml(title, 'Mnemo Test'));
  writeFileSync(path, await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
}

/** Legacy .ppt: OLE container marker plus PowerPoint text atoms. */
function makePpt(path) {
  const atoms = [
    'Photosynthesis',
    'Chlorophyll absorbs light energy in the chloroplast.',
    'The light reactions produce ATP and NADPH.',
    'The Calvin cycle fixes carbon dioxide into glucose.',
    'Stomata allow carbon dioxide to enter the leaf.',
  ];
  const parts = [];
  const powersPoint = Buffer.from('PowerPoint Document', 'utf16le');
  parts.push(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]));
  parts.push(powersPoint);
  for (const text of atoms) {
    const payload = Buffer.from(text, 'utf16le');
    const record = Buffer.alloc(8);
    record.writeUInt16LE(0, 0);
    record.writeUInt16LE(0x0fa0, 2);
    record.writeUInt32LE(payload.length, 4);
    parts.push(record, payload);
    parts.push(Buffer.alloc(8)); // spacer between atoms
  }
  writeFileSync(path, Buffer.concat(parts));
}

const PNG = 'not-a-document';

await writeFileSync(join(outDir, 'biology.pdf'), makePdf());

await makeDocx(join(outDir, 'biology.docx'), 'Photosynthesis Notes', [
  docParagraph('Photosynthesis', true),
  docParagraph('Photosynthesis converts light energy into chemical energy in plants.'),
  docParagraph('The light reactions happen in the thylakoid membranes and produce ATP and NADPH.'),
  docParagraph('The Calvin cycle', true),
  docParagraph('The Calvin cycle fixes carbon dioxide in the stroma. It does not need light directly.'),
  docParagraph('Chlorophyll is the green pigment that absorbs light.'),
]);

await makeDocx(join(outDir, 'physics.docx'), 'Motion Notes', [
  docParagraph('Newton laws', true),
  docParagraph('Newton first law says an object stays at rest or in uniform motion unless a force acts on it.'),
  docParagraph('Newton second law says force equals mass times acceleration.'),
  docParagraph('Acceleration', true),
  docParagraph('Acceleration is the rate of change of velocity with time.'),
]);

await makePptx(join(outDir, 'neural-networks.pptx'), 'Neural Networks Lecture', [
  {
    title: 'Neural Networks',
    paragraphs: [
      'A neuron computes a weighted sum of inputs and applies an activation function.',
      'Backpropagation updates weights using the gradient of the loss.',
    ],
  },
  {
    title: 'Overfitting',
    paragraphs: [
      'Overfitting means a model learns training data noise instead of the general pattern.',
      'Regularisation, dropout and more data reduce overfitting.',
    ],
  },
]);

makePpt(join(outDir, 'photosynthesis.ppt'));

await makePptx(
  join(outDir, 'reordered.pptx'),
  'Reordered Deck',
  [
    { title: 'File One', paragraphs: ['This is the first file in the archive.'] },
    { title: 'File Two', paragraphs: ['This is the second file but the first slide in the deck.'] },
  ],
  [2, 1],
);

const largeBlocks = [docParagraph('Large Biology Chapter', true)];
for (let i = 1; i <= 220; i += 1) {
  largeBlocks.push(
    docParagraph(
      `Section ${i} discusses biological process number ${i} in detail. It describes structures, inputs, outputs and regulation for this process in a typical cell.`,
    ),
  );
}
largeBlocks.push(docParagraph('The Calvin cycle fixes carbon dioxide into glucose in the stroma.'));
await makeDocx(join(outDir, 'large-biology.docx'), 'Large Biology Chapter', largeBlocks);

writeFileSync(join(outDir, 'fake.pdf'), Buffer.from(PNG, 'utf8'));
writeFileSync(join(outDir, 'corrupt.pdf'), Buffer.from('%PDF-1.4\nthis is not a real pdf\n', 'latin1'));

console.log('Fixtures written to', outDir);
