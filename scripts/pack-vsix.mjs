import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function makeCrcTable() {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[n] = c >>> 0;
  }
  return table;
}

const CRC_TABLE = makeCrcTable();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function escapeXml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function createZip(entries) {
  const localChunks = [];
  const centralChunks = [];
  let offset = 0;

  // Deterministic DOS timestamp (2026-01-01 00:00:00)
  const dosTime = 0;
  const dosDate = ((2026 - 1980) << 9) | (1 << 5) | 1;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name.replace(/\\/g, '/'), 'utf8');
    const raw = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, 'utf8');
    const compressed = zlib.deflateRawSync(raw, { level: 9 });
    const useDeflate = compressed.length < raw.length;
    const payload = useDeflate ? compressed : raw;
    const method = useDeflate ? 8 : 0;
    const crc = crc32(raw);

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(dosTime, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    nameBuf.copy(local, 30);

    localChunks.push(local, payload);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(dosTime, 12);
    central.writeUInt16LE(dosDate, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(payload.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);

    centralChunks.push(central);
    offset += local.length + payload.length;
  }

  const centralDir = Buffer.concat(centralChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localChunks, centralDir, eocd]);
}

function collectFiles(dirRel) {
  const results = [];
  const rootDir = path.join(ROOT, dirRel);
  if (!fs.existsSync(rootDir)) return results;
  for (const name of fs.readdirSync(rootDir).sort()) {
    const abs = path.join(rootDir, name);
    const rel = path.posix.join(dirRel.replace(/\\/g, '/'), name);
    const stat = fs.statSync(abs);
    if (stat.isDirectory()) {
      results.push(...collectFiles(rel));
    } else if (stat.isFile()) {
      results.push(rel);
    }
  }
  return results;
}

function buildContentTypesXml() {
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
    '  <Default Extension=".json" ContentType="application/json" />',
    '  <Default Extension=".js" ContentType="application/javascript" />',
    '  <Default Extension=".css" ContentType="text/css" />',
    '  <Default Extension=".svg" ContentType="image/svg+xml" />',
    '  <Default Extension=".md" ContentType="text/markdown" />',
    '  <Default Extension=".txt" ContentType="text/plain" />',
    '  <Default Extension=".vsixmanifest" ContentType="text/xml" />',
    '  <Override PartName="/extension/LICENSE" ContentType="text/plain" />',
    '</Types>',
    ''
  ].join('\n');
}

function buildVsixManifest(pkg, nls) {
  const displayName = nls.displayName || pkg.displayName || pkg.name;
  const description = nls.description || pkg.description || '';
  const vscodeEngine = (pkg.engines && pkg.engines.vscode) || '^1.90.0';
  const categories = Array.isArray(pkg.categories) && pkg.categories.length
    ? pkg.categories.join(',')
    : 'Other';
  const repoUrl = pkg.repository && pkg.repository.url ? pkg.repository.url : '';
  const keywords = Array.isArray(pkg.keywords) ? pkg.keywords.join(',') : '';

  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011" xmlns:d="http://schemas.microsoft.com/developer/vsx-schema-design/2011">',
    '  <Metadata>',
    `    <Identity Language="en-US" Id="${escapeXml(pkg.name)}" Version="${escapeXml(pkg.version)}" Publisher="${escapeXml(pkg.publisher)}" />`,
    `    <DisplayName>${escapeXml(displayName)}</DisplayName>`,
    `    <Description xml:space="preserve">${escapeXml(description)}</Description>`,
    `    <Categories>${escapeXml(categories)}</Categories>`,
    keywords ? `    <Tags>${escapeXml(keywords)}</Tags>` : '',
    '    <License>extension/LICENSE</License>',
    '  </Metadata>',
    '  <Installation>',
    `    <InstallationTarget Id="Microsoft.VisualStudio.Code" Version="${escapeXml(vscodeEngine)}" />`,
    '  </Installation>',
    '  <Dependencies />',
    '  <Assets>',
    '    <Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true" />',
    '    <Asset Type="Microsoft.VisualStudio.Services.Content.Details" Path="extension/README.md" Addressable="true" />',
    '    <Asset Type="Microsoft.VisualStudio.Services.Content.License" Path="extension/LICENSE" Addressable="true" />',
    repoUrl ? `    <Asset Type="Microsoft.VisualStudio.Services.Links.Source" Path="extension/package.json" Addressable="true" />` : '',
    '  </Assets>',
    '</PackageManifest>',
    ''
  ].filter(Boolean).join('\n');
}

function main() {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const nlsPath = path.join(ROOT, 'package.nls.json');
  const nls = fs.existsSync(nlsPath) ? JSON.parse(fs.readFileSync(nlsPath, 'utf8')) : {};

  const rootFiles = [
    'package.json',
    'package.nls.json',
    'package.nls.zh-cn.json',
    'package.nls.ja.json',
    'LICENSE',
    'README.md',
    'README.zh-CN.md',
    'README.ja.md',
    'CHANGELOG.md'
  ].filter(rel => fs.existsSync(path.join(ROOT, rel)));

  const assetFiles = [
    ...rootFiles,
    ...collectFiles('media'),
    ...collectFiles('src')
  ].sort();

  const entries = [
    { name: '[Content_Types].xml', data: buildContentTypesXml() },
    { name: 'extension.vsixmanifest', data: buildVsixManifest(pkg, nls) }
  ];

  for (const rel of assetFiles) {
    entries.push({
      name: `extension/${rel}`,
      data: fs.readFileSync(path.join(ROOT, rel))
    });
  }

  const distDir = path.join(ROOT, 'dist');
  fs.mkdirSync(distDir, { recursive: true });
  const vsixName = `${pkg.name}-${pkg.version}.vsix`;
  const vsixPath = path.join(distDir, vsixName);
  const vsixBytes = createZip(entries);
  fs.writeFileSync(vsixPath, vsixBytes);

  const sha256 = crypto.createHash('sha256').update(vsixBytes).digest('hex');
  fs.writeFileSync(path.join(distDir, 'SHA256SUMS.txt'), `${sha256}  ${vsixName}\n`, 'utf8');

  console.log(`Packed ${vsixName} (${vsixBytes.length} bytes, ${entries.length} entries)`);
  console.log(`SHA256: ${sha256}`);
}

main();
