// Runs Ghostscript away from the page, so the page never freezes.
// One job at a time: load, check, or compress.
importScripts('engine/gs.js');

const ENGINE = 'engine/gs.wasm.gz';
const CACHE = 'ghostscript-9.56.0';

const LEVELS = {
  smallest: { dpi: 72, loss: 0.9, chroma: '[2 1 1 2]' },
  balanced: { dpi: 150, loss: 0.55, chroma: '[2 1 1 2]' },
  high: { dpi: 220, loss: 0.3, chroma: '[1 1 1 1]' }
};

// The older PDF reader is used on purpose. In 9.56.0 the newer one drops the
// invisible text layer that makes a scanned page searchable.
const BASE = ['-dNOPAUSE', '-dBATCH', '-dSAFER', '-dNEWPDF=false'];

// Asks Ghostscript for the page count and for form and signature details.
const CHECK = `
(/in/input.pdf) (r) file runpdfbegin
(PAGES ) print pdfpagecount =
Trailer /Root oget
dup /Perms known { (SIGNED) = } if
/AcroForm knownoget {
  dup /SigFlags knownoget { 1 and 0 ne { (SIGNED) = } if } if
  /Fields knownoget { length 0 gt { (FORM) = } if } if
} if
quit
`;

// Ghostscript asks for a few kilobytes at a time. Reading the file in larger
// blocks and keeping the last few is several times faster than going to disk
// for each request, and it never holds all of a large file in memory.
const BLOCK = 4 * 1024 * 1024;
const KEEP = 4;

let engine;

async function load(onProgress) {
  let response;
  let cache;
  try {
    cache = await caches.open(CACHE);
    response = await cache.match(ENGINE);
  } catch {
    // Private windows can block storage. The engine still works without it.
  }
  if (!response) {
    response = await fetch(ENGINE);
    if (!response.ok) throw new Error('engine');
    const total = Number(response.headers.get('content-length'));
    const reader = response.body.getReader();
    const parts = [];
    let done = 0;
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      parts.push(chunk.value);
      done += chunk.value.length;
      onProgress(done, total);
    }
    response = new Response(new Blob(parts));
    try {
      await cache?.put(ENGINE, response.clone());
    } catch {
      // Not enough storage to keep it.
    }
  }
  const body = await response.blob();
  // Some hosts unpack .gz files on the way. Look at the bytes, not the name.
  const head = new Uint8Array(await body.slice(0, 2).arrayBuffer());
  const zipped = head[0] === 0x1f && head[1] === 0x8b;
  const wasm = zipped ? body.stream().pipeThrough(new DecompressionStream('gzip')) : body.stream();
  return WebAssembly.compile(await new Response(wasm).arrayBuffer());
}

function blockReader(file) {
  const disk = new FileReaderSync();
  const blocks = new Map();
  return (from, to) => {
    const index = Math.floor(from / BLOCK);
    const start = index * BLOCK;
    let block = blocks.get(index);
    blocks.delete(index);
    block ||= new Uint8Array(disk.readAsArrayBuffer(file.slice(start, start + BLOCK)));
    blocks.set(index, block);
    if (blocks.size > KEEP) blocks.delete(blocks.keys().next().value);
    // Stopping at the end of a block is fine: the engine asks again.
    return block.subarray(from - start, to - start);
  };
}

// Every run gets a fresh copy of the engine, so nothing is left in memory.
async function run(file, args, onLine) {
  const log = [];
  // This build ignores the usual print options, so collect the raw bytes.
  const collect = () => {
    let text = '';
    return byte => {
      if (byte === 10) {
        log.push(text);
        onLine?.(text);
        text = '';
      } else if (byte) {
        text += String.fromCharCode(byte);
      }
    };
  };
  const gs = await Module({
    noInitialRun: true,
    stdout: collect(),
    stderr: collect(),
    instantiateWasm(imports, done) {
      WebAssembly.instantiate(engine, imports).then(done, error => postMessage({ type: 'fail', reason: reasonFor(String(error)) }));
      return {};
    }
  });
  // Mounted, not copied. "Ua" is where this exact build of gs.js keeps its file
  // reader, so check this line if the engine is ever updated.
  const read = blockReader(file);
  const source = {
    size: file.size,
    slice(from, to) {
      const bytes = read(from, to);
      return { bytes, size: bytes.length };
    }
  };
  gs.WORKERFS.Ua = { readAsArrayBuffer: part => part.bytes };
  gs.FS.mkdir('/in');
  gs.FS.mount(gs.WORKERFS, { blobs: [{ name: 'input.pdf', data: source }] }, '/in');
  let code = 0;
  try {
    code = gs.callMain(args(gs));
  } catch (error) {
    if (error?.name !== 'ExitStatus') {
      code = 1;
      log.push(String(error));
    } else {
      code = error.status;
    }
  }
  return { gs, code, log: log.join('\n') };
}

function reasonFor(log) {
  if (/requires a password/i.test(log)) return 'password';
  if (/VMerror|enlarge memory|out of memory|memory access|allocation failed|RangeError/i.test(log)) return 'memory';
  return 'damaged';
}

async function check(file) {
  const head = new TextDecoder('latin1').decode(await file.slice(0, 1024).arrayBuffer());
  if (!head.includes('%PDF-')) return { type: 'fail', reason: 'type' };
  const { log } = await run(file, gs => {
    gs.FS.writeFile('/check.ps', CHECK);
    return [...BASE, '-q', '-dNODISPLAY', '--permit-file-read=/in/input.pdf', '/check.ps'];
  });
  const pages = Number(log.match(/^PAGES (\d+)/m)?.[1]);
  if (!pages) return { type: 'fail', reason: reasonFor(log) };
  return {
    type: 'checked',
    pages,
    signed: /^SIGNED/m.test(log),
    form: /^FORM/m.test(log),
    repaired: /Output may be incorrect|has been damaged/.test(log)
  };
}

function compressArgs(level, sample) {
  const { dpi, loss, chroma } = LEVELS[level];
  const jpeg = `<</QFactor ${loss}/Blend 1/HSamples ${chroma}/VSamples ${chroma}>>`;
  const args = [...BASE, '-sDEVICE=pdfwrite', '-dCompatibilityLevel=1.7', '-dAutoRotatePages=/None'];
  for (const kind of ['Color', 'Gray']) {
    args.push(
      `-dDownsample${kind}Images=true`,
      `-d${kind}ImageDownsampleType=/Bicubic`,
      `-d${kind}ImageResolution=${dpi}`,
      `-d${kind}ImageDownsampleThreshold=1.0`,
      `-dAutoFilter${kind}Images=false`,
      `-d${kind}ImageFilter=/DCTEncode`
    );
  }
  args.push(
    // Black and white scans turn unreadable below about 300 DPI.
    '-dDownsampleMonoImages=true',
    '-dMonoImageDownsampleType=/Subsample',
    '-dMonoImageResolution=300',
    '-dMonoImageDownsampleThreshold=1.0',
    // Without these two, existing JPEGs are copied over untouched.
    '-dPassThroughJPEGImages=false',
    '-dPassThroughJPXImages=false'
  );
  if (sample) args.push(`-sPageList=${sample.join(',')}`);
  args.push('-sOutputFile=/out.pdf', '-c', `<</ColorImageDict ${jpeg}/GrayImageDict ${jpeg}>> setdistillerparams`, '-f', '/in/input.pdf');
  return args;
}

async function compress({ file, level, pages, sample }) {
  const wanted = sample ? sample.length : pages;
  let seen = 0;
  const { gs, code, log } = await run(file, () => compressArgs(level, sample), text => {
    if (!/^Page \d+/.test(text)) return;
    seen += 1;
    postMessage({ type: 'page', done: seen, total: wanted });
  });
  // A broken file can end with exit code 0 and blank pages, so count them.
  if (code || seen < wanted) return { type: 'fail', reason: reasonFor(log) };
  const blob = new Blob([gs.FS.readFile('/out.pdf')], { type: 'application/pdf' });
  return { type: 'made', blob, size: blob.size, repaired: /Output may be incorrect/.test(log) };
}

onmessage = async ({ data }) => {
  try {
    if (data.job === 'load') {
      engine = data.engine || await load((done, total) => postMessage({ type: 'engine', done, total }));
      postMessage({ type: 'ready', engine });
    }
    if (data.job === 'check') postMessage(await check(data.file));
    if (data.job === 'compress') postMessage(await compress(data));
  } catch (error) {
    postMessage({ type: 'fail', reason: data.job === 'load' ? 'engine' : reasonFor(String(error)) });
  }
};
