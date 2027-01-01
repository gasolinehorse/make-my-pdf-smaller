// The page: picking a file, showing progress and offering the results.
// All PDF work happens in worker.js.

// The AGPL asks for a link to the source, so it has to work on any address.
const SOURCE = 'https://github.com/gasolinehorse/make-my-pdf-smaller';

const ORDER = ['balanced', 'smallest', 'high'];
const NAMES = { smallest: 'Smallest', balanced: 'Balanced', high: 'High Quality' };
const LARGE = 50e6;
const PROBLEMS = {
  password: ['This PDF has a password', 'Open it in a PDF app, save a copy without the password, then choose that copy here.'],
  damaged: ['This PDF can’t be read', 'The file may be damaged or incomplete. Try downloading it again, or open it in a PDF app and save a new copy.'],
  type: ['That isn’t a PDF', 'This tool only works with PDF files. Export your file as a PDF first, then choose it here.'],
  memory: ['Your device ran out of memory', 'This PDF is too big to compress here. Close other tabs and try again, or use a computer if you’re on a phone.'],
  engine: ['The compressor didn’t download', 'Check your connection and try again. Your PDF hasn’t been sent anywhere.'],
  browser: ['This browser is too old', 'Update your browser, or open this page in a recent version of Chrome, Edge, Firefox or Safari.']
};

const $ = id => document.getElementById(id);
const panels = ['start', 'ask', 'work', 'problem'];

let worker;
let engine;
let file;
let results = {};
let link;
let task = 0;

const show = id => panels.forEach(panel => { $(panel).hidden = panel !== id; });
const announce = text => { $('live').textContent = text; };

function sizeText(bytes) {
  if (bytes < 1e6) return `${Math.max(1, Math.round(bytes / 1e3))} KB`;
  return `${(bytes / 1e6).toFixed(1)} MB`;
}

function savedText(bytes) {
  const saved = 100 * (1 - bytes / file.size);
  // Rounding 99.6 up to 100 would claim the file is gone.
  return saved > 99 ? `${Math.min(99.9, saved).toFixed(1)}%` : `${Math.max(1, Math.round(saved))}%`;
}

const chosen = () => document.querySelector('[name=level]:checked').value;
const smaller = result => result?.size < file.size * 0.99;

// Sends one job to the worker and waits for its answer.
function send(message, onProgress) {
  return new Promise(resolve => {
    worker.onmessage = ({ data }) => {
      if (data.type === 'engine' || data.type === 'page') onProgress?.(data);
      else resolve(data);
    };
    worker.onerror = event => {
      event.preventDefault();
      resolve({ type: 'fail', reason: message.job === 'load' ? 'engine' : 'memory' });
    };
    worker.postMessage(message);
  });
}

function stopWorker() {
  worker?.terminate();
  worker = null;
}

function progress(text, done, total) {
  $('step').textContent = text;
  if (total) {
    $('bar').max = total;
    $('bar').value = done;
  } else {
    $('bar').removeAttribute('value');
  }
}

function reset() {
  task += 1;
  stopWorker();
  file = null;
  results = {};
  if (link) URL.revokeObjectURL(link);
  link = null;
  $('file').value = '';
  announce('');
  $('sheet').hidden = true;
  $('caption').hidden = true;
  $('paper').className = 'empty';
  $('original').textContent = 'Drop a PDF here';
  show('start');
}

function fail(reason) {
  stopWorker();
  const [title, text] = PROBLEMS[reason] || PROBLEMS.damaged;
  $('problem-title').textContent = title;
  $('problem-text').textContent = text;
  show('problem');
  $('problem-title').focus();
}

function askFirst({ signed, form }) {
  $('ask-title').textContent = signed ? 'This PDF is signed' : 'This PDF has form fields';
  $('ask-text').textContent = signed
    ? 'Compressing it will break the digital signature. Keep the original if you need to prove it was signed.'
    : 'What’s already filled in will stay visible, but nobody will be able to type in the fields of the smaller copy.';
  if (signed && form) $('ask-text').textContent += ' Any form fields will stop working too.';
  show('ask');
  $('ask-title').focus();
  return new Promise(resolve => { $('go').onclick = resolve; });
}

// Three to five pages spread through the file.
function samplePages(pages) {
  const count = Math.min(5, pages);
  return [...new Set(Array.from({ length: count }, (_, i) => 1 + Math.round(i * (pages - 1) / Math.max(1, count - 1))))];
}

function draw() {
  const level = chosen();
  const result = results[level];
  for (const name of ORDER) {
    const item = results[name];
    const cell = document.querySelector(`[data-size=${name}]`);
    if (!item) cell.textContent = 'Waiting';
    else if (item.stopped) cell.textContent = 'Stopped';
    else if (item.failed) cell.textContent = 'Too big for this device';
    else if (item.estimate) cell.textContent = `Estimate: ${sizeText(item.size)}`;
    else cell.textContent = smaller(item) ? `${sizeText(item.size)}, ${savedText(item.size)} saved` : 'Not smaller';
  }

  const ready = result?.blob && smaller(result);
  const known = result?.size;
  if (known) {
    const side = Math.min(1, Math.sqrt(result.size / file.size)) * 100;
    $('sheet').style.width = `${side}%`;
    $('sheet').style.height = `${side}%`;
    const beside = side < 50;
    $('caption').style.left = beside ? `calc(${side}% + 12px)` : '16px';
    $('caption').style.bottom = '12px';
    $('caption').textContent = smaller(result) ? `${result.estimate ? 'About ' : ''}${sizeText(result.size)}` : 'Same size';
  }
  $('sheet').hidden = !known;
  $('caption').hidden = !known;

  if (ready) {
    $('headline').textContent = `${savedText(result.size)} smaller`;
    $('detail').textContent = `${file.name} went from ${sizeText(file.size)} to ${sizeText(result.size)}.`;
  } else if (result?.blob) {
    const none = ORDER.every(name => results[name]?.blob && !smaller(results[name]));
    $('headline').textContent = none ? 'Already small' : 'Not smaller';
    $('detail').textContent = none
      ? `${file.name} is ${sizeText(file.size)}, and compressing it doesn’t help. Keep your original.`
      : 'This version isn’t smaller than your file. Pick another version, or keep your original.';
  } else if (result?.estimate) {
    $('headline').textContent = smaller(result) ? `About ${savedText(result.size)} smaller` : 'Probably not much smaller';
    $('detail').textContent = 'This is an estimate from a few sample pages. The real size is on its way.';
  } else {
    $('headline').textContent = 'Compressing your PDF';
    $('detail').textContent = file.name;
  }

  if (link) URL.revokeObjectURL(link);
  link = ready ? URL.createObjectURL(result.blob) : null;
  $('download').hidden = !ready;
  if (ready) {
    $('download').href = link;
    $('download').download = `${file.name.replace(/\.pdf$/i, '')}-${level === 'high' ? 'high-quality' : level}.pdf`;
    $('download').textContent = `Download ${sizeText(result.size)} PDF`;
  }
  $('finish').hidden = !ready && !$('busy').hidden;
}

async function open(picked) {
  reset();
  if (!picked) return;
  const mine = task;
  const current = () => mine === task;
  file = picked;
  $('paper').className = '';
  $('original').textContent = `${sizeText(file.size)} original`;
  $('versions').hidden = true;
  $('finish').hidden = true;
  $('caution').hidden = true;
  $('busy').hidden = false;
  $('cancel').textContent = 'Cancel';
  $('headline').textContent = 'Getting ready';
  $('detail').textContent = file.name;
  progress('Checking the file', 0, 0);
  show('work');
  $('headline').focus();

  if (!('DecompressionStream' in window) || !('WebAssembly' in window)) return fail('browser');
  // Turn away anything that isn't a PDF before the big download starts.
  const head = new TextDecoder('latin1').decode(await file.slice(0, 1024).arrayBuffer().catch(() => new ArrayBuffer(0)));
  if (!current()) return;
  if (!head.includes('%PDF-')) return fail('type');

  worker = new Worker('worker.js');
  const loaded = await send({ job: 'load', engine }, ({ done, total }) => {
    progress(`Downloading the compressor: ${sizeText(done)}${total ? ` of ${sizeText(total)}` : ''}. You only do this once.`, done, total);
  });
  if (!current()) return;
  if (loaded.type === 'fail') return fail(loaded.reason);
  engine = loaded.engine;

  progress('Checking the file', 0, 0);
  const facts = await send({ job: 'check', file });
  if (!current()) return;
  if (facts.type === 'fail') return fail(facts.reason);
  if (facts.signed || facts.form) {
    await askFirst(facts);
    if (!current()) return;
    show('work');
    $('headline').focus();
  }

  let repaired = facts.repaired;
  $('versions').hidden = false;
  document.querySelector('[value=balanced]').checked = true;
  draw();

  const sample = samplePages(facts.pages);
  if (file.size >= LARGE && facts.pages > sample.length) {
    for (const [i, level] of ORDER.entries()) {
      progress('Trying a few pages first', i, ORDER.length);
      const made = await send({ job: 'compress', file, level, pages: facts.pages, sample });
      if (!current()) return;
      if (made.type === 'fail') break;
      results[level] = { estimate: true, size: made.size / sample.length * facts.pages };
      draw();
    }
    if (results.balanced) announce(`Estimate for Balanced: about ${sizeText(results.balanced.size)}.`);
  }

  for (const [i, level] of ORDER.entries()) {
    const label = page => `Making ${NAMES[level]}: page ${page} of ${facts.pages}`;
    progress(label(1), i * facts.pages, 3 * facts.pages);
    const made = await send({ job: 'compress', file, level, pages: facts.pages }, ({ done }) => {
      progress(label(done), i * facts.pages + done, 3 * facts.pages);
    });
    if (!current()) return;
    if (made.type === 'fail') {
      if (!Object.values(results).some(item => item.blob)) return fail(made.reason);
      results[level] = { failed: true };
      stopWorker();
      worker = new Worker('worker.js');
      await send({ job: 'load', engine });
      if (!current()) return;
    } else {
      results[level] = made;
      repaired ||= made.repaired;
      $('cancel').textContent = 'Stop here';
      if (level === chosen()) announce(smaller(made) ? `${NAMES[level]} is ready: ${sizeText(made.size)}.` : `${NAMES[level]} isn’t smaller.`);
    }
    draw();
  }
  finish(repaired);
}

function finish(repaired, stopped) {
  stopWorker();
  $('busy').hidden = true;
  const none = ORDER.every(name => results[name]?.blob && !smaller(results[name]));
  $('versions').hidden = none;
  $('caution').hidden = !repaired || none;
  $('caution').textContent = 'Your file has some damage that was repaired along the way. Check every page before you use the new copy.';
  draw();
  const made = ORDER.filter(name => results[name]?.blob).map(name => NAMES[name]);
  if (stopped) announce(`Stopped. Finished: ${made.join(' and ')}.`);
  else if (none) announce('This PDF is already small. Keep your original.');
  else announce(made.length === ORDER.length ? 'All versions are done.' : `Done. Finished: ${made.join(' and ')}.`);
}

$('cancel').onclick = () => {
  if (!Object.values(results).some(item => item.blob)) {
    reset();
    announce('Canceled.');
    $('choose').focus();
    return;
  }
  task += 1;
  for (const name of ORDER) if (!results[name]?.blob) results[name] = { stopped: true };
  if (results[chosen()].stopped) document.querySelector(`[value=${ORDER.find(name => results[name].blob)}]`).checked = true;
  finish(false, true);
  $('headline').focus();
};

for (const id of ['choose', 'again', 'retry', 'stop']) $(id).onclick = () => $('file').click();
$('paper').onclick = () => { if ($('paper').className.includes('empty')) $('file').click(); };
$('file').onchange = () => { if ($('file').files[0]) open($('file').files[0]); };
$('versions').onchange = draw;

let depth = 0;
addEventListener('dragenter', event => { event.preventDefault(); depth += 1; document.body.classList.add('over'); });
addEventListener('dragleave', () => { depth -= 1; if (depth < 1) document.body.classList.remove('over'); });
addEventListener('dragover', event => event.preventDefault());
addEventListener('drop', event => {
  event.preventDefault();
  depth = 0;
  document.body.classList.remove('over');
  if (event.dataTransfer.files[0]) open(event.dataTransfer.files[0]);
});

$('source').hidden = false;
$('source').querySelector('a').href = SOURCE;

reset();
