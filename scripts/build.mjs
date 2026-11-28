import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const SITE_DIR = path.join(ROOT, 'site');
const DIST_DIR = path.join(ROOT, 'dist');
const BOOK_OUT_DIR = path.join(DIST_DIR, 'book');
const CHUNKS_OUT_DIR = path.join(BOOK_OUT_DIR, 'chunks');

const CHUNK_SIZE = 20; // chapters per JSON chunk (~200KB raw, ~70KB gzipped)

function findSourceTxt() {
  const preferred = path.join(ROOT, '已扫 蛊真人 校对@sosdbot.txt');
  if (fs.existsSync(preferred)) return preferred;
  const files = fs.readdirSync(ROOT).filter((f) => f.toLowerCase().endsWith('.txt'));
  if (files.length === 0) {
    throw new Error('未在项目根目录找到小说 TXT 文件');
  }
  // Pick the largest .txt file
  files.sort((a, b) => fs.statSync(path.join(ROOT, b)).size - fs.statSync(path.join(ROOT, a)).size);
  return path.join(ROOT, files[0]);
}

function decodeText(buffer) {
  // Try UTF-8 first (strict), fallback to GB18030
  try {
    const utf8 = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    return { text: utf8.replace(/^\uFEFF/, ''), encoding: 'utf-8' };
  } catch {
    const gb = new TextDecoder('gb18030').decode(buffer);
    return { text: gb.replace(/^\uFEFF/, ''), encoding: 'gb18030' };
  }
}

function parseNovel(text) {
  const lines = text.split(/\r?\n/);

  const volRe = /^(第[零一二三四五六七八九十百千万0-9]+卷[：:].*|序)$/;
  const secRe = /^(第[零一二三四五六七八九十百千万0-9]+节[：:].*|序[：:].*)$/;

  let title = '蛊真人';
  let author = '蛊真人';
  const synopsis = [];
  const notes = [];
  let headerSection = null;

  const volumes = [];
  const chapters = [];

  let currentVol = null;
  let currentChapter = null;

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();
    const isIndented = raw.startsWith('\u3000') || raw.startsWith('  ');

    // Match volume heading
    if (!isIndented && trimmed && volRe.test(trimmed)) {
      currentVol = {
        index: volumes.length,
        title: trimmed,
        startChapter: chapters.length,
        chapterCount: 0,
        wordCount: 0,
      };
      volumes.push(currentVol);
      continue;
    }

    // Match chapter/section heading
    if (!isIndented && trimmed && secRe.test(trimmed)) {
      if (!currentVol) {
        currentVol = {
          index: volumes.length,
          title: '正文',
          startChapter: chapters.length,
          chapterCount: 0,
          wordCount: 0,
        };
        volumes.push(currentVol);
      }

      const chapterIndex = chapters.length;
      currentChapter = {
        index: chapterIndex,
        volumeIndex: currentVol.index,
        title: trimmed,
        paragraphs: [],
        wordCount: 0,
      };
      chapters.push(currentChapter);
      currentVol.chapterCount++;
      continue;
    }

    // Before first volume/chapter: parse header metadata
    if (!currentVol && !currentChapter) {
      if (!trimmed) continue;
      if (trimmed.startsWith('书名：') || trimmed.startsWith('书名:')) {
        title = trimmed.slice(3).trim() || title;
        headerSection = null;
      } else if (trimmed.startsWith('作者：') || trimmed.startsWith('作者:')) {
        author = trimmed.slice(3).trim() || author;
        headerSection = null;
      } else if (trimmed.startsWith('内容简介')) {
        headerSection = 'synopsis';
      } else if (trimmed.startsWith('整理说明')) {
        headerSection = 'notes';
      } else if (trimmed.startsWith('扫书报告')) {
        headerSection = 'report';
      } else if (headerSection === 'synopsis') {
        synopsis.push(trimmed);
      } else if (headerSection === 'notes') {
        notes.push(trimmed);
      }
      continue;
    }

    // Inside chapter body
    if (currentChapter && trimmed) {
      currentChapter.paragraphs.push(trimmed);
      currentChapter.wordCount += trimmed.length;
      if (currentVol) {
        currentVol.wordCount += trimmed.length;
      }
    }
  }

  const totalWords = chapters.reduce((acc, ch) => acc + ch.wordCount, 0);

  return {
    title,
    author,
    synopsis,
    notes,
    volumes,
    chapters,
    totalWords,
  };
}

function copyDirRecursive(src, dest, transformFn) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, destPath, transformFn);
    } else {
      if (transformFn) {
        const result = transformFn(srcPath, destPath);
        if (result !== null) {
          fs.writeFileSync(destPath, result);
          continue;
        }
      }
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function main() {
  const startTime = Date.now();
  const sourcePath = findSourceTxt();
  console.log(`[build] Reading source novel: ${path.basename(sourcePath)}`);

  const rawBuf = fs.readFileSync(sourcePath);
  const { text, encoding } = decodeText(rawBuf);
  console.log(`[build] Decoded (${encoding}): ${text.length.toLocaleString()} characters`);

  const book = parseNovel(text);
  console.log(
    `[build] Parsed "${book.title}" by ${book.author}: ${book.volumes.length} volumes, ${book.chapters.length} chapters, ${book.totalWords.toLocaleString()} words`
  );

  // Clean and prepare dist/
  fs.rmSync(DIST_DIR, { recursive: true, force: true });
  fs.mkdirSync(CHUNKS_OUT_DIR, { recursive: true });

  // Create book hash + build version for Service Worker cache busting
  const bookId = crypto.createHash('sha1').update(`${book.title}:${book.author}:${book.chapters.length}`).digest('hex').slice(0, 12);
  const buildVersion = crypto.createHash('sha1').update(`${bookId}:${Date.now()}`).digest('hex').slice(0, 8);

  // Write chunks
  const chunkCount = Math.ceil(book.chapters.length / CHUNK_SIZE);
  const chunkFiles = [];
  let totalChunkBytes = 0;

  for (let c = 0; c < chunkCount; c++) {
    const start = c * CHUNK_SIZE;
    const end = Math.min(start + CHUNK_SIZE, book.chapters.length);
    const slice = book.chapters.slice(start, end).map((ch) => ({
      i: ch.index,
      v: ch.volumeIndex,
      t: ch.title,
      w: ch.wordCount,
      p: ch.paragraphs,
    }));

    const fileName = `c-${String(c).padStart(3, '0')}.json`;
    const jsonStr = JSON.stringify({ chunk: c, start, end: end - 1, chapters: slice });
    fs.writeFileSync(path.join(CHUNKS_OUT_DIR, fileName), jsonStr, 'utf8');
    totalChunkBytes += Buffer.byteLength(jsonStr, 'utf8');
    chunkFiles.push(fileName);
  }

  // Write meta.json (compact TOC: [title, volumeIndex, wordCount] per chapter)
  const meta = {
    bookId,
    buildVersion,
    title: book.title,
    author: book.author,
    synopsis: book.synopsis,
    notes: book.notes,
    totalChapters: book.chapters.length,
    totalWords: book.totalWords,
    chunkSize: CHUNK_SIZE,
    chunkCount,
    volumes: book.volumes,
    // Compact chapter index: [title, volumeIndex, wordCount]
    toc: book.chapters.map((ch) => [ch.title, ch.volumeIndex, ch.wordCount]),
  };

  const metaJson = JSON.stringify(meta);
  fs.writeFileSync(path.join(BOOK_OUT_DIR, 'meta.json'), metaJson, 'utf8');

  // Copy site assets and inject build version into sw.js and index.html
  if (fs.existsSync(SITE_DIR)) {
    copyDirRecursive(SITE_DIR, DIST_DIR, (srcPath) => {
      const base = path.basename(srcPath);
      if (base === 'sw.js' || base === 'index.html') {
        const content = fs.readFileSync(srcPath, 'utf8');
        return content.replaceAll('__BUILD_VERSION__', buildVersion);
      }
      return null;
    });
  }

  // Create .nojekyll so GitHub Pages serves everything cleanly without Jekyll processing
  fs.writeFileSync(path.join(DIST_DIR, '.nojekyll'), '', 'utf8');

  const elapsed = ((Date.now() - startTime) / 1000).toFixed(2);
  console.log(
    `[build] Wrote meta.json (${(Buffer.byteLength(metaJson) / 1024).toFixed(1)} KB) and ${chunkCount} chunks (${(totalChunkBytes / 1024 / 1024).toFixed(2)} MB) in ${elapsed}s`
  );
}

main();
