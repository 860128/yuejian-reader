import assert from 'node:assert/strict';

// JS implementation matching src/services/bookIngest.ts
function fnv1aFeedJs(bytes, seed) {
  let h = seed >>> 0;
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i];
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

function fingerprintJs(buf) {
  const chunk = Math.min(65536, buf.length);
  const headBuf = buf.subarray(0, chunk);
  const tailStart = Math.max(0, buf.length - chunk);
  const tailBuf = buf.subarray(tailStart, buf.length);

  let h1 = 0x811c9dc5;
  h1 = fnv1aFeedJs(headBuf, h1);
  h1 = fnv1aFeedJs(tailBuf, h1 ^ 0x9e3779b9);

  let h2 = 0x01000193;
  h2 = fnv1aFeedJs(tailBuf, h2);
  h2 = fnv1aFeedJs(headBuf, h2 ^ buf.length);

  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}_${buf.length}`;
}

// Signed 32-bit Int arithmetic simulation matching Kotlin LanServerController.kt
function fnv1aFeedKt(bytes, seed) {
  let h = seed | 0;
  for (let i = 0; i < bytes.length; i++) {
    h = (h ^ (bytes[i] & 0xff)) | 0;
    h = Math.imul(h, 0x01000193) | 0;
  }
  return h | 0;
}

function fingerprintKt(buf) {
  const size = buf.length;
  const chunk = Math.min(65536, size);
  const headBuf = buf.subarray(0, chunk);
  const tailStart = Math.max(0, size - chunk);
  const tailBuf = buf.subarray(tailStart, size);

  let h1 = 0x811c9dc5 | 0;
  h1 = fnv1aFeedKt(headBuf, h1);
  h1 = fnv1aFeedKt(tailBuf, (h1 ^ (0x9e3779b9 | 0)) | 0);

  let h2 = 0x01000193 | 0;
  h2 = fnv1aFeedKt(tailBuf, h2);
  h2 = fnv1aFeedKt(headBuf, (h2 ^ (size | 0)) | 0);

  const hex1 = (h1 >>> 0).toString(16).padStart(8, '0');
  const hex2 = (h2 >>> 0).toString(16).padStart(8, '0');
  return `${hex1}${hex2}_${size}`;
}

// 1. Fingerprint parity tests
const emptyBuf = new Uint8Array(0);
assert.equal(fingerprintJs(emptyBuf), fingerprintKt(emptyBuf), 'Empty buffer fingerprint parity');

const smallBuf = new TextEncoder().encode('YueJian 阅见测试书籍 1234567890');
assert.equal(fingerprintJs(smallBuf), fingerprintKt(smallBuf), 'Small buffer fingerprint parity');

const largeBuf = new Uint8Array(180 * 1024);
for (let i = 0; i < largeBuf.length; i++) {
  largeBuf[i] = (i * 37 + 13) & 0xff;
}
assert.equal(fingerprintJs(largeBuf), fingerprintKt(largeBuf), 'Large >128KB buffer fingerprint parity');

// Ensure middle-byte change doesn't matter (head+tail 64KB match), tail change DOES matter
const modifiedTail = largeBuf.slice();
modifiedTail[modifiedTail.length - 1] ^= 0xff;
assert.notEqual(fingerprintJs(largeBuf), fingerprintJs(modifiedTail), 'Tail change must alter fingerprint');

// 2. Mirror of mergeBookPair logic from src/services/db.ts
function bookFreshness(book) {
  return Math.max(book.lastReadAt || 0, book.removedAt || 0, book.finishedAt || 0, book.addedAt || 0);
}
function mergeBookPairTest(local, remote, opts) {
  const remoteFresher = bookFreshness(remote) > bookFreshness(local);
  const primary = remoteFresher ? remote : local;
  const secondary = remoteFresher ? local : remote;

  const localProv = Boolean(local.provisional);
  const remoteProv = Boolean(remote.provisional);
  const metaWinner =
    localProv && !remoteProv ? remote : !localProv && remoteProv ? local : primary;
  const bothProvisional = localProv && remoteProv;

  const isRemoved = Boolean(primary.isRemoved);
  const fileKept = isRemoved ? (primary.fileKept ?? secondary.fileKept) : undefined;
  const resolvedNativePath =
    isRemoved && !fileKept
      ? undefined
      : opts?.preferRemoteNativePath
        ? remote.nativePath || local.nativePath
        : local.nativePath || remote.nativePath;

  const mergedShelfIds =
    metaWinner.shelfIds && metaWinner.shelfIds.length > 0
      ? metaWinner.shelfIds
      : primary.shelfIds;
  const mergedManga = Boolean(metaWinner.isMangaMode ?? primary.isMangaMode);

  return {
    ...secondary,
    ...primary,
    id: local.id,
    title: metaWinner.title || primary.title,
    author: metaWinner.author || primary.author,
    publisher: metaWinner.publisher || secondary.publisher,
    category: metaWinner.category || primary.category,
    shelfIds: mergedShelfIds,
    isMangaMode: mergedManga || undefined,
    nativePath: resolvedNativePath,
    coverDataUrl: local.coverDataUrl || remote.coverDataUrl,
    wordCount: mergedManga ? 0 : Math.max(local.wordCount || 0, remote.wordCount || 0),
    readingSeconds: Math.max(local.readingSeconds || 0, remote.readingSeconds || 0),
    addedAt: Math.min(local.addedAt || Date.now(), remote.addedAt || Date.now()),
    lastReadAt: Math.max(local.lastReadAt || 0, remote.lastReadAt || 0),
    isRemoved,
    removedAt: isRemoved ? primary.removedAt ?? secondary.removedAt : undefined,
    fileKept,
    provisional: bothProvisional ? true : undefined,
    contentHash: local.contentHash || remote.contentHash,
  };
}

// Case A: Local provisional (read to page 50 on PC), remote full (ingested by phone earlier)
const pcReadProvisional = {
  id: 'book_1',
  title: 'raw_file_name',
  author: '未知作者',
  format: 'epub',
  fileSize: 1000,
  fileName: 'raw_file_name.epub',
  shelfIds: ['reading'],
  addedAt: 1000,
  lastReadAt: 5000, // fresher PC reading progress!
  progress: 0.42,
  lastLocation: 'cfi:/50',
  readingSeconds: 320,
  notesCount: 2,
  provisional: true,
  contentHash: 'abc_1000',
};
const phoneFullIngested = {
  id: 'book_1',
  title: '三体（精校版）',
  author: '刘慈欣',
  format: 'epub',
  fileSize: 1000,
  fileName: 'raw_file_name.epub',
  coverDataUrl: 'data:image/webp;base64,AAA',
  shelfIds: ['reading'],
  category: '科幻',
  wordCount: 300000,
  addedAt: 1000,
  lastReadAt: 2000,
  progress: 0,
  readingSeconds: 0,
  notesCount: 0,
  provisional: undefined,
  contentHash: 'abc_1000',
};

const mergedA = mergeBookPairTest(pcReadProvisional, phoneFullIngested);
assert.equal(mergedA.title, '三体（精校版）', 'Full metadata should beat provisional placeholder title');
assert.equal(mergedA.author, '刘慈欣', 'Full metadata should beat provisional author');
assert.equal(mergedA.coverDataUrl, 'data:image/webp;base64,AAA', 'Cover should be preserved');
assert.equal(mergedA.progress, 0.42, 'Fresher PC reading progress must be kept');
assert.equal(mergedA.lastLocation, 'cfi:/50', 'Fresher PC location must be kept');
assert.equal(mergedA.readingSeconds, 320, 'Reading seconds must be preserved');
assert.equal(mergedA.provisional, undefined, 'Provisional flag must clear once full metadata arrives');

// Case B: Soft-removed book restored provisionally by re-upload
const localRemoved = {
  id: 'book_old',
  title: '鸭川食堂',
  author: '柏井寿',
  format: 'pdf',
  fileSize: 2000,
  fileName: 'kamogawa.pdf',
  shelfIds: ['pdf'],
  addedAt: 100,
  lastReadAt: 500,
  removedAt: 600,
  isRemoved: true,
  fileKept: false,
  progress: 0.25,
  notesCount: 5,
  readingSeconds: 900,
  contentHash: 'old_2000',
};
const remoteRestoredProv = {
  ...localRemoved,
  isRemoved: false,
  removedAt: undefined,
  fileKept: false,
  nativePath: '/books/new_kamogawa.pdf',
  lastReadAt: 1000,
  provisional: true,
};
const mergedB = mergeBookPairTest(localRemoved, remoteRestoredProv);
assert.equal(mergedB.id, 'book_old', 'Must reuse historical bookId');
assert.equal(mergedB.isRemoved, false, 'Must restore to active shelf');
assert.equal(mergedB.progress, 0.25, 'Must keep historical progress');
assert.equal(mergedB.readingSeconds, 900, 'Must keep historical reading seconds');
assert.equal(mergedB.nativePath, '/books/new_kamogawa.pdf', 'Must bind new physical path');
assert.equal(mergedB.provisional, undefined, 'Full local metadata wins and clears provisional flag');

console.log('V233_SYNC_LOGIC_TEST_PASS');
